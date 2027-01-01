// What the server typed into each agent (coreInput.ts coreSend): the app's id
// for the message ("w-…", app/utils/outbox.ts) and a hash of its text, kept
// DELIVERED_TTL_MS in DATA_DIR/delivered.json (a restart keeps it), at most
// DELIVERED_MAX records. A record is written as `sending` just before the
// paste, then becomes a receipt once the native send succeeds; dropped only
// when the send is known to have typed nothing. One still `sending` after
// its send ended (an error after the paste, a restart mid-send) is uncertain:
// a retry of that id is refused ('delivery_unconfirmed'), never typed again.
// - While retained, the same id, terminal and text sent again (Retry after
//   a lost answer, from any device) is answered as sent without typing.
// - The pane state lists the ids (Pane.delivered): the app drops their
//   "Not sent" records, also for a conversation never opened again.
// - A new message with the same text as a delivered one (Cancel then Send, a
//   second device) is refused with its time, unless sent anyway (`repeatChecked`).
// - A text that reads as an agent's message (`hc`) is kept past that, the last
//   OWN_MAX of them: the conversation shows it as the user's (agentMessages.ts).
// - A message taken back by a Stop (back in the app's field) is forgotten.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { sentWrapperHash } from './agentMessages'
import { DELIVERED_TTL_MS } from '../../shared/delivery'
import { uploadNames } from '../../shared/queuedMatch'
import { writeJsonAtomicSync } from './atomicWrite'
import { DATA_DIR } from './env'
import { HerdrError } from './herdr'
import type { PastedSpan, QueuedMessage } from '../../shared/types'

// hc: the text reads as an agent's message (agentMessages.ts): the user's all the same.
export interface DeliveredRecord { id: string, terminal: string, hash: string, textHash?: string, hc?: string, at: number, state?: 'sending', endedAt?: number, pastedAt?: number }
// `required`: a failed write throws (the note before a paste), else it is only lost after a restart.
export interface DeliveredStore { load: () => unknown, save: (list: DeliveredRecord[], required?: boolean) => void }

export const DELIVERED_MAX = 500
const OWN_MAX = 500
export const CLIENT_ID = /^w-[a-z0-9]{1,32}$/
// Short repeats ("yes", "continue") are legitimate: only a message with
// uploads or a long text is checked.
const LONG = 200
export const repeatChecked = (text: string) => uploadNames(text).length > 0 || text.trim().length >= LONG

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex')
const exactHashOf = (text: string) => hashOf(JSON.stringify(text))
export const matchesDeliveryText = (r: DeliveredRecord, text: string) => r.textHash === undefined
  ? r.hash === hashOf(text.trim()) // Older receipts retained only the trimmed hash.
  : r.textHash === exactHashOf(text)
const valid = (r: unknown): r is DeliveredRecord => {
  const x = r as DeliveredRecord
  return Boolean(x) && typeof x.id === 'string' && typeof x.terminal === 'string' && typeof x.hash === 'string' && typeof x.at === 'number'
}

export function deliveredFile(file: string): DeliveredStore {
  return {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } },
    save: (list, required) => { try { writeJsonAtomicSync(file, list) } catch (e) { if (required) throw e } },
  }
}

export function createDelivered(store?: DeliveredStore, now = Date.now) {
  const raw = store?.load()
  let list: DeliveredRecord[] = Array.isArray(raw) ? raw.filter(valid) : []
  // Those out of `list` whose text reads as an agent's message: still the user's
  // in the conversation (ownSends), long after a Retry or a repeat is checked.
  let own: DeliveredRecord[] = []
  const sift = (all: DeliveredRecord[]) => {
    const t = now(), cut = all.length - DELIVERED_MAX
    const recent = (r: DeliveredRecord, i: number) => i >= cut && t - r.at < DELIVERED_TTL_MS
    return { list: all.filter(recent), own: [...own, ...all.filter((r, i) => r.hc && !recent(r, i))].slice(-OWN_MAX) }
  }
  const save = (l = list, o = own, required?: boolean) => store?.save([...o, ...l], required)
  const fresh = () => {
    ({ list, own } = sift(list))
    return list
  }
  const put = (terminal: string, id: string, text: string, sending: boolean) => {
    const hc = sentWrapperHash(text)
    // A receipt keeps when its paste started (the `sending` record's time).
    const was = !sending && list.findLast(x => x.id === id && x.state === 'sending')
    const r: DeliveredRecord = { id, terminal, hash: hashOf(text.trim()), textHash: exactHashOf(text), ...(hc ? { hc } : {}), at: now(), ...(sending ? { state: 'sending' as const } : was ? { pastedAt: was.at } : {}) }
    const next = sift([...fresh().filter(x => x.id !== id), r])
    // Not on disk, a restart would forget it was pasted: nothing is typed.
    if (sending) {
      try { save(next.list, next.own, true) } catch { throw new HerdrError('io', 'wherdr could not note the send on disk: nothing was typed, check its data folder') }
    } else save(next.list, next.own)
    ;({ list, own } = next)
  }
  const sent = () => fresh().filter(r => r.state !== 'sending')
  return {
    find: (id: string) => fresh().findLast(r => r.id === id),
    // Just before the paste: on disk, so a restart mid-send leaves it uncertain.
    begin: (terminal: string, id: string, text: string) => put(terminal, id, text, true),
    record: (terminal: string, id: string, text: string) => put(terminal, id, text, false),
    // The send typed nothing after all: its Retry types it.
    drop(id: string) {
      const before = fresh().length
      list = list.filter(r => !(r.id === id && r.state === 'sending'))
      if (list.length !== before) save()
    },
    // Taken back by a Stop (coreInterrupt): no longer typed into the agent,
    // so sending that text again is no repeat. Only the newest receipt of that
    // text: an older one still answers its own Retry, never typed twice.
    forget(terminal: string, text: string) {
      const i = fresh().findLastIndex(r => r.state !== 'sending' && r.terminal === terminal && matchesDeliveryText(r, text))
      if (i < 0) return
      list = list.filter((_, j) => j !== i)
      save()
    },
    // All of them: a device back after many sends still drops its records.
    ids: (terminal: string) => sent().filter(r => r.terminal === terminal).map(r => r.id),
    // Count an image only during this paste, never a later screenshot with the
    // same caption. A restart mid-send leaves no end time: no match is safe.
    pasted: (terminal: string, running: (id: string) => boolean = () => false): PastedSpan[] => {
      const spans: PastedSpan[] = []
      for (const r of list) {
        if (r.terminal !== terminal || r.state !== 'sending' || r.endedAt === undefined || running(r.id) || now() - r.at >= DELIVERED_TTL_MS) continue
        let to = r.endedAt
        for (const x of list) {
          const start = x.pastedAt ?? x.at
          if (x.terminal === terminal && start > r.at && start < to) to = start
        }
        spans.push({ id: r.id, from: r.at, to })
      }
      return spans
    },
    end(id: string) {
      const r = list.findLast(x => x.id === id)
      if (!r || r.state !== 'sending' || r.endedAt !== undefined) return
      list = list.map(x => (x === r ? { ...x, endedAt: now() } : x))
      save()
    },
    // One from before `hc`, found to be an agent's message as typed (ownSends).
    keep(r: DeliveredRecord, hc: string) {
      list = list.map(x => (x === r ? { ...x, hc } : x))
      save()
    },
    // Those the agent has, or may have.
    to: (terminal: string) => [fresh(), own].reverse().flat().filter(r => r.terminal === terminal),
    // When the same text last went to this terminal, if it did.
    sentAt: (terminal: string, text: string) => {
      const h = hashOf(text.trim())
      return sent().findLast(r => r.terminal === terminal && r.hash === h)?.at
    },
  }
}
export type DeliveredMemory = ReturnType<typeof createDelivered>

// A new message whose text waits there to be typed (`held`, coreHeld.ts), short
// ones included, or one (uploads or long text) whose text was typed there or may
// have been ('unseen'), is refused with that time, unless `force`: never held,
// then typed, twice.
export function checkRepeat(mem: DeliveredMemory, terminal: string, text: string, force: unknown, held: QueuedMessage[] = []) {
  if (force === true) return
  const waits = held.find(q => (q.state !== 'failed' || repeatChecked(text)) && q.text.trim() === text.trim())?.at
  const at = repeatChecked(text) ? mem.sentAt(terminal, text) ?? waits : waits
  if (at) throw Object.assign(new HerdrError('already_sent', 'This message was already sent'), { at })
}

let memory: DeliveredMemory | undefined
export const deliveredMemory = () => (memory ||= createDelivered(deliveredFile(path.join(DATA_DIR, 'delivered.json'))))
