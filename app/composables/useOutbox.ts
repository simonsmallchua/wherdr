// Messages of each conversation shown before the server confirms them (see
// utils/outbox.ts). Sends of a conversation go out one after the other, in
// the order they were typed, whatever each one takes on the server.
import { reactive, watch } from 'vue'
import type { ChatItem, Pane, QueuedMessage } from '#shared/types'
import { type OutboxItem, type RecentSend, SendTimeout, TAB_BEAT_MS, addSending, adoptHeld, beat, chainSend, dropLanded, failLocal, fromSaved, isRepeat, mergeSaved, newOutboxId, prune, recentSends, removedElsewhere, resend, returnHeld, settle, tabOwns, toSave } from '~/utils/outbox'
import { tl } from '~/utils/i18n'
import { sendMessage } from './useActions'
import { ApiError, connecting, herdrState, toast, untilLive } from './useHerdr'
import { viaPrompt } from '#shared/sendRoute'
import { useDraft } from './useDraft'
import { restoreDraft } from '~/utils/queuedCancel'
import { landedIn } from '~/utils/pendingQueue'

// Plain module state: it outlives the views (switching conversations while sending).
const boxes = reactive(new Map<string, OutboxItem[]>())
// What still needs the user also outlives a reload (utils/outbox.ts toSave):
// stored per conversation, gone once confirmed. Other tabs share that storage:
// each one writes only its own records (mergeSaved).
const KEY = 'outbox:'
// Sending when the page went away: back into its field at the first read of
// its conversation, unless it is there (outboxLanded).
const unsure = new Map<string, OutboxItem[]>()
// The ids of each conversation this tab made or loaded.
const owned = new Map<string, Set<string>>()
const own = (paneId: string, list: OutboxItem[]) => {
  const ids = owned.get(paneId) || new Set<string>()
  for (const q of list) ids.add(q.id)
  owned.set(paneId, ids)
}
// The ids of each conversation this tab last found or wrote in storage: one
// missing there now was removed by another tab (removedElsewhere).
const seen = new Map<string, Set<string>>()
const stored = (paneId: string): unknown => {
  try { return JSON.parse(localStorage.getItem(KEY + paneId) || 'null') } catch { return null }
}
// This tab's id, kept across its reloads (sessionStorage), and when each open
// tab was last alive. A page going away releases its id (pagehide): one still
// alive at load belongs to another live page (sessionStorage copied by
// window.open or a duplicated tab), so this page takes a new one.
const TABS = 'outbox-tabs'
let tab = ''
const tabs = (): unknown => {
  try { return JSON.parse(localStorage.getItem(TABS) || 'null') } catch { return null }
}
if (import.meta.client) {
  const before = beat(tabs(), '', Date.now())
  try {
    tab = sessionStorage.getItem('outbox-tab') || ''
    if (!tab || tab in before) tab = newOutboxId()
    sessionStorage.setItem('outbox-tab', tab)
  } catch { tab = newOutboxId() }
  const live = beat(before, tab, Date.now())
  const alive = () => { try { localStorage.setItem(TABS, JSON.stringify(beat(tabs(), tab, Date.now()))) } catch { /* not shared */ } }
  addEventListener('pagehide', () => {
    try {
      const rest = beat(tabs(), tab, Date.now())
      delete rest[tab]
      localStorage.setItem(TABS, JSON.stringify(rest))
    } catch { /* not shared */ }
  })
  const raw: Record<string, unknown> = {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith(KEY)) raw[k.slice(KEY.length)] = stored(k.slice(KEY.length))
    }
  } catch { /* nothing restored */ }
  // Read before this tab notes itself alive again: its own records stay its own.
  const saved = fromSaved(raw, tabOwns(tab, live, Date.now()))
  alive()
  setInterval(alive, TAB_BEAT_MS)
  for (const [id, list] of Object.entries(saved.boxes)) { boxes.set(id, list); own(id, list) }
  for (const [id, list] of Object.entries(saved.back)) { unsure.set(id, list); own(id, list) }
  for (const id of new Set([...boxes.keys(), ...unsure.keys()])) seen.set(id, new Set([...outboxFor(id), ...(unsure.get(id) || [])].map(q => q.id)))
}
const setList = (map: Map<string, OutboxItem[]>, paneId: string, list: OutboxItem[]) => {
  if (list.length) map.set(paneId, list)
  else map.delete(paneId)
}
function save(paneId: string) {
  if (!import.meta.client) return
  const now = stored(paneId)
  let mine = [...toSave(boxes.get(paneId) || [], tab), ...(unsure.get(paneId) || []).map(q => ({ ...q, tab }))]
  const gone = removedElsewhere(now, seen.get(paneId) || new Set(), mine)
  if (gone.size) {
    setList(boxes, paneId, outboxFor(paneId).filter(q => !gone.has(q.id)))
    setList(unsure, paneId, (unsure.get(paneId) || []).filter(q => !gone.has(q.id)))
    mine = mine.filter(q => !gone.has(q.id))
  }
  own(paneId, [...(boxes.get(paneId) || []), ...mine])
  const keep = mergeSaved(now, owned.get(paneId)!, mine)
  try {
    if (keep.length) localStorage.setItem(KEY + paneId, JSON.stringify(keep))
    else localStorage.removeItem(KEY + paneId)
    seen.set(paneId, new Set(mine.map(q => q.id)))
  } catch { /* storage full or blocked: kept for this page only */ }
}
const chains = new Map<string, Promise<unknown>>()
const recent = new Map<string, RecentSend[]>()
// When the last successful read of each conversation started (see utils/outbox.ts prune).
const reads = new Map<string, number>()

// ChatView: a read of this conversation's transcript, started at `at`, answered.
export function outboxRead(paneId: string, at: number) {
  if (at > (reads.get(paneId) ?? 0)) reads.set(paneId, at)
}

// The composer's submit, before it sends: false when the same text went to
// this conversation a moment ago (utils/outbox.ts isRepeat), true otherwise,
// and the send is remembered for the next one.
export function claimSend(paneId: string, text: string, now = Date.now()): boolean {
  const list = recent.get(paneId) || []
  if (isRepeat(list, text, now)) return false
  recent.set(paneId, [...recentSends(list, now), { text, at: now }])
  return true
}

// A send that did not go (refused, failed): the same text may go again at once.
export function releaseSend(paneId: string, text: string) {
  const list = (recent.get(paneId) || []).filter(s => s.text !== text)
  if (list.length) recent.set(paneId, list)
  else recent.delete(paneId)
}

const update = (paneId: string, f: (l: OutboxItem[]) => OutboxItem[]) => {
  setList(boxes, paneId, f(boxes.get(paneId) || []))
  save(paneId)
}

export function outboxFor(paneId: string): OutboxItem[] { return boxes.get(paneId) || [] }

// ChatView, after a read of the conversation (`items`: its loaded pages): a
// "Not sent" or "Sending…" record whose message is there was delivered, so it
// goes, here and in storage (utils/outbox.ts dropLanded). A message that was
// still sending when the page reloaded comes back into the field only if it
// is not there.
// A photo Claude turned into an image counts only for a send the server
// confirmed it typed (Pane.delivered, pendingQueue.ts landedIn).
export function outboxLanded(paneId: string, items: ChatItem[]) {
  const p = herdrState.value.panes.find(x => x.id === paneId)
  const receipts = new Set(p?.delivered || [])
  const landed = (q: OutboxItem) => landedIn(q, items, receipts.has(q.id))
  const lost = unsure.get(paneId)
  if (lost) {
    unsure.delete(paneId)
    // Another tab may have found it already (and removed it from storage).
    const elsewhere = removedElsewhere(stored(paneId), seen.get(paneId) || new Set(), lost)
    const back = lost.filter(q => !elsewhere.has(q.id) && !landed(q))
    for (const q of back) restoreDraft(useDraft(paneId), q.text, [], true)
    if (back.length) toast(tl('A message was still sending when the page reloaded: it is back in the field, check the conversation before sending it again'))
  }
  const list = outboxFor(paneId)
  const next = dropLanded(list, landed)
  if (next.length !== list.length) update(paneId, () => next)
  else if (lost) save(paneId)
}

// Send after the earlier sends of this conversation (utils/outbox.ts
// chainSend); the bubble moves to the server's record, or to "Not sent" if the
// request fails, "Not confirmed" if its answer was lost (the network, no
// answer in time), "Already sent at HH:MM" if the server refused it as a
// repeat (error rethrown).
// Sent while the app is still connecting, it leaves once the live state is in, and
// only as a message to that agent; otherwise it goes back to the field, never sent.
class NotSent extends Error {}
function deliver(p: Pane | undefined, paneId: string, id: string, text: string, force = false): Promise<QueuedMessage | null> {
  let live = true
  const held = connecting.value
  const before = chains.get(paneId)
  const run = chainSend(held ? Promise.allSettled([before, untilLive().then((v) => { live = v })]) : before, async (signal) => {
    if (!live) throw new NotSent(tl('No connection: your message was not sent, it is back in the field', 'Pas de connexion : ton message n’est pas parti, il est de retour dans le champ'))
    const now = held ? herdrState.value.panes.find(x => x.id === paneId) : p
    if (held && !viaPrompt(now)) throw new NotSent(tl('The agent changed meanwhile: your message was not sent, it is back in the field', 'L’agent a changé entre-temps : ton message n’est pas parti, il est de retour dans le champ'))
    return sendMessage(now, paneId, text, id, signal, force)
  })
  chains.set(paneId, run)
  return run.then(
    (q) => { update(paneId, l => settle(l, id, q, Date.now())); return q },
    (err) => {
      if (err instanceof NotSent) {
        update(paneId, l => l.filter(q => q.id !== id))
        releaseSend(paneId, text)
        restoreDraft(useDraft(paneId), text)
        throw err
      }
      // Typed, its Enter lost (or no answer from core): never "Not sent" with a
      // Retry that would type it again; it stays as sent, the toast says to check.
      if (err instanceof ApiError && (err.unconfirmed || err.code === 'timeout')) update(paneId, l => settle(l, id, null, Date.now()))
      else if (err instanceof ApiError && err.code === 'already_sent' && err.at) update(paneId, l => failLocal(l, id, { repeatAt: err.at }))
      // No answer from wherdr itself (network, deadline, a proxy's 502, a body
      // that is not JSON): maybe sent, "Not confirmed"; its Retry never types it twice.
      else update(paneId, l => failLocal(l, id, { lost: !(err instanceof ApiError) || err.unanswered }))
      throw err instanceof SendTimeout
        ? new Error(tl('No answer from the server: check the conversation before sending it again.', 'Pas de réponse du serveur : vérifie la conversation avant de le renvoyer.'))
        : err
    },
  )
}

// A message: its bubble at once ("Sending…"), then the send.
export function outboxSend(p: Pane | undefined, paneId: string, text: string): Promise<QueuedMessage | null> {
  const id = newOutboxId()
  update(paneId, l => addSending(l, id, text, Date.now()))
  return deliver(p, paneId, id, text)
}

// Retry of a message the server never got (or may have: the server never
// types an id twice). `force`: Send anyway, past "Already sent".
export function outboxRetry(p: Pane | undefined, paneId: string, id: string, force = false): Promise<QueuedMessage | null> {
  const q = outboxFor(paneId).find(x => x.id === id)
  if (!q) return Promise.resolve(null)
  update(paneId, l => resend(l, id))
  return deliver(p, paneId, id, q.text, force)
}

// Cancel of a message the server never got: its text (photo paths included).
export function outboxDrop(paneId: string, id: string): string {
  const q = outboxFor(paneId).find(x => x.id === id)
  update(paneId, l => l.filter(x => x.id !== id))
  return q ? q.text : ''
}

// A record the server returned for a send made outside the outbox (the
// conversation's run buttons, a file dropped on the terminal…).
export function outboxAdd(paneId: string, q: QueuedMessage) {
  update(paneId, l => [...l.filter(x => x.id !== q.id), { ...q, settledAt: Date.now() }])
}

// A Stop took this message back into the field (Composer.interrupt): its
// sent bubble goes, never shown twice nor "Sending…" for good.
export function outboxTakenBack(paneId: string, text: string) {
  const gone = (q: OutboxItem) => q.settledAt !== undefined && !q.local && q.state !== 'held' && q.text.trim() === text.trim()
  if (outboxFor(paneId).some(gone)) update(paneId, l => l.filter(q => !gone(q)))
}

export function outboxPrune(paneId: string, server: QueuedMessage[], delivered?: string[]) {
  if (boxes.has(paneId)) update(paneId, l => prune(l, server, Date.now(), reads.get(paneId) ?? 0, delivered))
}

// With each state, for every conversation with messages here or held for it on
// the server (open or not): the messages the server holds for its Codex show
// here too, from any device and after a reload (adoptHeld). Codex gone (exited,
// or stopped by its update) while messages waited for it on the server: they
// come back into that conversation's message field, after what is typed there,
// on each device that showed them, in one of its tabs (one that gave it back
// removed it from storage). A held message whose sending timed out ('unseen':
// it may have reached Codex) comes back too, for the user to check. Then the
// server's records prune the rest. A failed or partial state (stateOk false)
// changes nothing.
export function outboxSync(paneId: string, p: Pane | undefined, stateOk: boolean) {
  if (!stateOk) return
  const server = p?.queued || []
  const gone = !p || Boolean(p.stopped)
  const shown = outboxFor(paneId)
  const adopted = adoptHeld(shown, server)
  if (adopted !== shown) update(paneId, () => adopted)
  const list = outboxFor(paneId)
  const elsewhere = removedElsewhere(stored(paneId), seen.get(paneId) || new Set(), list.filter(q => q.state === 'held' && !q.local))
  const { kept, back } = returnHeld(list.filter(q => !elsewhere.has(q.id)), server, gone)
  if (back.length || elsewhere.size) update(paneId, () => kept)
  if (back.length) {
    for (const text of back) restoreDraft(useDraft(paneId), text, [], true)
    toast(gone
      ? tl('Codex stopped before your message reached it: it is back in the field')
      : tl('Codex may not have received your message: it is back in the field, check before sending it again'))
  }
  outboxPrune(paneId, server, p?.delivered)
}
watch(herdrState, (s) => {
  const held = s.ok ? s.panes.filter(p => p.queued?.some(q => q.state === 'held')).map(p => p.id) : []
  for (const id of new Set([...boxes.keys(), ...unsure.keys(), ...held])) outboxSync(id, s.panes.find(x => x.id === id), s.ok)
})
