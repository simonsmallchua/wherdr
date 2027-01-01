// Messages shown in the conversation from the tap on Send, before the server
// answers (see composables/useOutbox.ts). Each one has an id made here
// ("w-…"), which the server keeps for its own record of the message: the bubble keeps its identity from the tap
// until it lands in the transcript, with no duplicate and no jump.
import { DELIVERED_TTL_MS } from '../../shared/delivery'
import type { QueuedMessage } from '../../shared/types'

export interface OutboxItem extends Omit<QueuedMessage, 'state'> {
  // 'sending': the server has not answered yet.
  state?: QueuedMessage['state'] | 'sending'
  // The server never got it (network, refusal): Retry / Cancel stay here.
  local?: boolean
  // When the server answered (a slow send must not shorten its stay).
  settledAt?: number
  // When a state first no longer listed this record (the agent took it).
  goneAt?: number
  // Saved while sending (see toSave): it may have reached the agent.
  unsure?: boolean
  // The tab that saved it while sending (see tabOwns).
  tab?: string
  // Only the answer was lost (network, deadline): "Not confirmed". Its Retry
  // is never typed twice (the server knows the id, server/utils/delivered.ts).
  // It stays until resolved (server, conversation) or cancelled.
  lost?: boolean
  // Lost for so long that the server may have forgotten the id: no Retry.
  expired?: boolean
  // Refused: the same message was sent there at this time ("Already sent at
  // HH:MM", Send anyway / Cancel).
  repeatAt?: number
}

// A record the server no longer lists (the agent took the message) stays
// until a transcript read that started this long after it left: the message
// is in the conversation by then (shown there, see pendingQueue.ts) or it will
// never be (typed into a menu…). Until such a read, it stays: a slow or failing
// read of the conversation must not make a sent message vanish.
export const SETTLED_MS = 10000
// Never re-read (conversation not open, reads failing for that long): it goes anyway.
export const GONE_MAX_MS = 5 * 60_000
// A "Not sent" record (known not typed: not `lost`) still there a day after its
// send goes, never back as "Not sent" long after the agent may have answered
// (WHR-660). A "Not confirmed" one may be the only copy of the text: it stays.
// The conversation can confirm it only with a line written within that day.
export const LOCAL_MAX_MS = 24 * 3600_000

let seq = 0
export const newOutboxId = () => `w-${Date.now().toString(36)}${(seq++ % 1296).toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 6)}`

export function addSending(list: OutboxItem[], id: string, text: string, at: number): OutboxItem[] {
  return [...list, { id, text, at, state: 'sending' }]
}

// The server answered: its record replaces the bubble (same id; the time of
// the tap is kept, so messages typed in a row stay in order). No record
// (herdr-core keeps no queue: the message was typed into the agent): the
// bubble stays as a sent message, unlisted, until the transcript has been read
// again (see prune) — it shows there once in it (see pendingQueue.ts).
export function settle(list: OutboxItem[], id: string, server: QueuedMessage | null, now: number): OutboxItem[] {
  return list.map(q => (q.id !== id ? q : server ? { ...server, id, at: q.at ?? server.at, settledAt: now } : { id, text: q.text, at: q.at, settledAt: now }))
}

// The request failed: the bubble stays, "Not sent" (or `why`: "Not
// confirmed", "Already sent"), with Retry / Cancel. Once lost, a message stays
// so: a refused Retry says nothing about the earlier attempt.
export function failLocal(list: OutboxItem[], id: string, why: Pick<OutboxItem, 'lost' | 'repeatAt'> = {}): OutboxItem[] {
  return list.map(q => (q.id === id ? { id: q.id, text: q.text, at: q.at, state: 'failed', local: true, ...kept({ ...why, lost: why.lost || q.lost }) } : q))
}
const kept = (q: Pick<OutboxItem, 'lost' | 'repeatAt'>) => ({ ...(q.lost ? { lost: true } : {}), ...(typeof q.repeatAt === 'number' ? { repeatAt: q.repeatAt } : {}) })

// Retry of a message the server never got: sending again, same bubble.
export function resend(list: OutboxItem[], id: string): OutboxItem[] {
  return list.map(q => (q.id === id ? { id: q.id, text: q.text, at: q.at, state: 'sending', ...kept({ lost: q.lost }) } : q))
}

// The server may no longer know this id: sending it again could type it twice.
export const receiptExpired = (q: OutboxItem, now: number) => Boolean(q.lost && q.at && now - q.at >= DELIVERED_TTL_MS)
const aged = (q: OutboxItem, now: number) => (!q.expired && receiptExpired(q, now) ? { ...q, expired: true } : q)

// A new server state: the records it lists win (shown from its state from now
// on); records it returned but no longer lists go after a read of the
// conversation made long enough after they left (`readAt`: when the last
// successful read of this conversation started, see SETTLED_MS). A bubble
// still sending only goes on its own outcome. A bubble whose request failed
// stays "Not sent", unless the server lists it: then it got the message after
// all (the answer was lost on the way), and its record decides from now on,
// so that once the message lands the old "Not sent" does not come back.
// A "Not sent" one older than LOCAL_MAX_MS goes. One the server lists as typed (`delivered`, its answer lost) is a sent
// message from then on, gone after the next read like any other.
export function prune(list: OutboxItem[], server: QueuedMessage[], now: number, readAt = 0, delivered: string[] = []): OutboxItem[] {
  const known = new Map(server.map(q => [q.id, q]))
  const typed = new Set(delivered)
  const out: OutboxItem[] = []
  for (const q0 of list) {
    const q = q0.local && typed.has(q0.id) ? { id: q0.id, text: q0.text, at: q0.at, settledAt: now } : q0
    if (q.state === 'sending') out.push(q)
    // Held on the server for a Codex not ready yet: the local copy stays until
    // it is typed, or comes back into the field (see returnHeld).
    // A lost answer while draining a held message is still ambiguous. Keep its
    // original id for Retry, even after a long absence, while the server lists it.
    else if (known.get(q.id)?.reason === 'unseen' && q.id.startsWith('w-') && !typed.has(q.id)) {
      out.push(aged(q.lost ? q : { id: q.id, text: q.text, at: q.at, state: 'failed', local: true, lost: true }, now))
    }
    else if (known.has(q.id)) { if (q.state === 'held') out.push(q) }
    else if (q.local) { if (q.lost || !(q.at && now - q.at >= LOCAL_MAX_MS)) out.push(aged(q, now)) }
    else {
      // No longer listed, Codex still there: typed. Never "held" again.
      const left = q.state === 'held' ? { ...q, state: undefined } : q
      const gone = left.goneAt ?? Math.max(now, left.settledAt ?? left.at ?? 0)
      if (readAt - gone >= SETTLED_MS || now - gone >= GONE_MAX_MS) continue
      out.push(left.goneAt === gone && left === q ? q : { ...left, goneAt: gone })
    }
  }
  return out
}

// What outlives a page reload (useOutbox.ts keeps it in localStorage): the
// messages the user still has to act on. "Not sent" (the server never got it)
// comes back as it is, with Retry / Cancel; "Sending…" whose answer the reload
// lost may have been typed, so it is marked `unsure`: the owning tab restores
// it as "Not confirmed", keeping the original delivery id for a safe Retry.
// A message held on the server for Codex (coreHeld.ts) is kept as held: shown
// again after the reload, and back into the field if Codex went meanwhile
// (returnHeld). Any other confirmed message is not kept. Each one sending is
// saved with its tab's id (`tab`): only that tab, after its own reload, takes
// it back, never another tab while that one is still sending it (tabOwns).
export type SavedOutbox = Record<string, OutboxItem[]>
export function toSave(list: OutboxItem[], tab?: string): OutboxItem[] {
  return list.filter(q => q.local || q.state === 'sending' || q.state === 'held')
    .map(q => q.state === 'held' && !q.local ? { id: q.id, text: q.text, at: q.at, state: 'held' as const } : ({ id: q.id, text: q.text, at: q.at, state: 'failed' as const, local: true, ...kept(q), ...(q.unsure || q.state === 'sending' ? { unsure: true, ...(tab ? { tab } : {}) } : {}) }))
}
const isHeld = (q: OutboxItem) => q.state === 'held' && !q.local
export function fromSaved(raw: unknown, mine: (q: OutboxItem) => boolean = () => true): SavedOutbox {
  const boxes: SavedOutbox = {}
  if (!raw || typeof raw !== 'object') return boxes
  for (const [paneId, list] of Object.entries(raw as Record<string, unknown>)) {
    // Another live tab's send stays in storage without becoming a second bubble.
    const still = savedItems(list).filter(q => !q.unsure || mine(q)).map(q => isHeld(q)
      ? { id: q.id, text: q.text, at: q.at, state: 'held' as const }
      : { id: q.id, text: q.text, at: q.at, state: 'failed' as const, local: true, ...kept(q), ...(q.unsure ? { lost: true } : {}) })
    if (still.length) boxes[paneId] = still
  }
  return boxes
}
const savedItems = (list: unknown): OutboxItem[] => (Array.isArray(list) ? list.filter((q): q is OutboxItem => Boolean(q) && typeof q.id === 'string' && typeof q.text === 'string') : [])
// Each open tab notes in storage when it was last alive (`tabs`, its id ->
// time, every TAB_BEAT_MS). A record sending in a tab is this tab's after its
// own reload (same id, kept in sessionStorage), or one left by a tab gone for
// TAB_GONE_MS (closed mid-send), or an older record with no tab.
export const TAB_BEAT_MS = 5000
export const TAB_GONE_MS = 20_000
export function beat(raw: unknown, tab: string, now: number): Record<string, number> {
  const tabs: Record<string, number> = { [tab]: now }
  for (const [k, at] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    if (k !== tab && typeof at === 'number' && now - at < TAB_GONE_MS) tabs[k] = at
  }
  return tabs
}
export const tabOwns = (tab: string, tabs: Record<string, number>, now: number) => (q: OutboxItem) =>
  !q.tab || q.tab === tab || !(now - (tabs[q.tab] ?? -Infinity) < TAB_GONE_MS)
// Several tabs share the stored list of a conversation: a tab replaces only the
// records it owns (made or loaded there, `owned`), another tab's stay as they are.
export function mergeSaved(stored: unknown, owned: Set<string>, mine: OutboxItem[]): OutboxItem[] {
  return [...savedItems(stored).filter(q => !owned.has(q.id)), ...mine]
}
// Records of `mine` another tab removed from storage (`seen`: the ids this tab
// last found or wrote there; now missing): settled or found in the
// conversation over there, so never written back from here.
export function removedElsewhere(stored: unknown, seen: Set<string>, mine: OutboxItem[]): Set<string> {
  const now = new Set(savedItems(stored).map(q => q.id))
  return new Set(mine.filter(q => seen.has(q.id) && !now.has(q.id)).map(q => q.id))
}

// What the user still has to act on ("Not sent", or "Sending…") is dropped once
// its message is in the conversation (`landed`, see pendingQueue.ts landedIn):
// it was delivered, so it never comes back as "Not sent" once the conversation
// has moved past it.
export function dropLanded(list: OutboxItem[], landed: (q: OutboxItem) => boolean): OutboxItem[] {
  return list.filter(q => !((q.local || q.state === 'sending') && landed(q)))
}

// Messages held on the server for Codex (coreHeld.ts) that come back as texts,
// for the message field. Codex gone (`gone`: exited, or stopped by its update):
// the server dropped them, so those it no longer lists. Codex still there: only
// an 'unseen' message without an app delivery id can come back as a draft;
// an app send keeps its id in the outbox (prune).
export function returnHeld(list: OutboxItem[], server: QueuedMessage[], gone = true): { kept: OutboxItem[], back: string[] } {
  const known = new Set(server.map(q => q.id))
  const unseen = new Set(server.filter(q => q.reason === 'unseen' && !q.id.startsWith('w-')).map(q => q.id))
  const back = list.filter(q => q.state === 'held' && !q.local && (gone ? !known.has(q.id) : unseen.has(q.id)))
  return { kept: list.filter(q => !back.includes(q)), back: back.map(q => q.text) }
}

// The messages the server holds for that Codex (`server`, the pane's queued
// list) that this device does not show yet (sent from another device, or
// before a reload): shown with the same bubble, in the order they were sent.
// Only those still waiting: one whose send timed out ('unseen') comes back
// into the field on the devices that showed it held (returnHeld), never here.
export function adoptHeld(list: OutboxItem[], server: QueuedMessage[]): OutboxItem[] {
  const add = server.filter(q => q.state === 'held' && !list.some(x => x.id === q.id && !x.local))
  if (!add.length) return list
  // A held send whose acknowledgement was lost replaces its local failure.
  const keep = list.filter(x => !add.some(q => q.id === x.id))
  return [...keep, ...add.map(q => ({ id: q.id, text: q.text, at: q.at, state: 'held' as const }))].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
}

// What the conversation shows: the server's records (its state wins), then the
// app's bubbles it does not list yet.
export function withOutbox(server: QueuedMessage[], local: OutboxItem[]): OutboxItem[] {
  return [...server, ...local.filter(q => !server.some(x => x.id === q.id))]
}

// A dictation app pastes the text and presses Enter for the user; when the
// page lags, that can happen more than once for one message. A submit whose
// text is exactly the one sent to the same conversation less than REPEAT_MS
// ago is that echo, not a new message. Any change in the text sends.
export const REPEAT_MS = 3000

export interface RecentSend { text: string, at: number }

// The sends still recent enough to catch an echo.
export function recentSends(list: RecentSend[], now: number): RecentSend[] {
  return list.filter(s => now - s.at < REPEAT_MS && s.at <= now)
}

export function isRepeat(list: RecentSend[], text: string, now: number): boolean {
  return recentSends(list, now).some(s => s.text === text)
}

// The send's answer was lost (network, deadline, a proxy's error) while the
// server may have typed it: before "Not confirmed", the server's record of that
// id (GET /api/delivery, server/utils/coreInput.ts deliveryOutcome) is asked
// for. Typed ('sent') or held for Codex ('queued'): keep that state. Still being typed
// ('pending'), or the question itself unanswered: asked again, RECEIPT_EVERY_MS
// apart, until RECEIPT_WAIT_MS. Unknown to the server: 'lost'. Each question
// (its answer's body included) is aborted after RECEIPT_ASK_MS, or what is
// left of the wait: a stalled one never leaves the message "Sending…".
export const RECEIPT_EVERY_MS = 3000
export const RECEIPT_ASK_MS = 10_000
export const RECEIPT_WAIT_MS = 130_000
export type DeliveryAnswer = { delivery?: string }
export async function askReceipt(ask: (signal: AbortSignal) => Promise<DeliveryAnswer>, wait: (ms: number) => Promise<unknown>, now: () => number = Date.now, after: (ms: number) => Promise<unknown> = wait): Promise<'sent' | 'queued' | 'lost'> {
  const end = now() + RECEIPT_WAIT_MS
  for (;;) {
    const ctl = new AbortController()
    const gaveUp = after(Math.max(0, Math.min(RECEIPT_ASK_MS, end - now()))).then(() => { ctl.abort(); return null })
    const d = (await Promise.race([ask(ctl.signal).catch(() => null), gaveUp]))?.delivery
    ctl.abort()
    if (d === 'sent' || d === 'queued') return d
    if (d !== 'pending' && d !== undefined) return 'lost'
    if (now() + RECEIPT_EVERY_MS > end) return 'lost'
    await wait(RECEIPT_EVERY_MS)
  }
}

// Sends of a conversation go one after the other. Each waits for the earlier
// one whatever its outcome, so a message behind a failed one still goes. A
// send with no answer after SEND_DEADLINE_MS frees the ones behind it while
// the app checks its receipt (askReceipt). The server answers
// within about 80 s at worst (herdr-core's send, the wait for a photo, the
// Enters, WHR-454): this only catches a request lost on the way. The send
// itself runs on the server and goes on whatever the page does.
export const SEND_DEADLINE_MS = 120000

export class SendTimeout extends Error {
  constructor() {
    super('No answer from the server')
    this.name = 'SendTimeout'
  }
}

export function chainSend<T>(prev: Promise<unknown> | undefined, send: (signal: AbortSignal) => Promise<T>, ms = SEND_DEADLINE_MS): Promise<T> {
  return (prev || Promise.resolve()).catch(() => {}).then(() => {
    const ctl = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // Also when `send` does not honour the signal.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err = new SendTimeout()
        ctl.abort(err)
        reject(err)
      }, ms)
    })
    return Promise.race([send(ctl.signal), deadline]).finally(() => clearTimeout(timer))
  })
}
