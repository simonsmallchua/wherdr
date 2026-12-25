// Messages sent but not yet in the conversation (dotted bubbles under it):
// wherdr's own records (server and local sends) + Claude's own queue
// (messages typed on the computer while it works), without duplicates, each
// with its photos and its phase (see shared/queuedPhase.ts).
//
// Photos alone have no text: their record is matched by its photos (see
// shared/queuedMatch.ts). Claude's queue only keeps "[Image #1]": an entry of
// it gets the photos of wherdr's record of the same message, from the server
// (`sent`) or remembered here.
import type { ChatItem, ClaudeQueueEntry, ClaudeScreen } from '../../shared/types'
import type { OutboxItem } from './outbox'
import { type QueuedPhase, queuedPhases } from '../../shared/queuedPhase'
import { fieldHolds, photosLanded, photosOnly, uploadNames, withoutImageTags, withoutUploads } from '../../shared/queuedMatch'
import { sameSent } from '../../shared/reference'
import { CARD_NOTE } from '../../shared/uiActions'
import { WAKE_LABEL, type WakeKind, wakeKindOf } from '../../shared/pm/wakes'

// A note wherdr itself typed into the agent (a card's outcome, a wake): never
// the user's bubble, a small row tagged like its row in the conversation.
export interface WherdrNote { kind: WakeKind | 'card', text: string }
export function wherdrNoteOf(raw: string): WherdrNote | null {
  if (raw.startsWith(CARD_NOTE)) return { kind: 'card', text: raw.slice(CARD_NOTE.length) }
  const kind = wakeKindOf(raw)
  if (!kind) return null
  // Its head line, without a <pasted_content> wrapper nor its label.
  const head = raw.replace(/^\s*<pasted_content[^>]*>\s*/, '').trimStart().split('\n')[0]!
  return { kind, text: head.slice(WAKE_LABEL[kind].length + 2) }
}

export interface PendingMessage {
  id: string
  // Text as sent (photo lines included), for Cancel.
  raw: string
  // Sent from wherdr (Claude's own entries have ids "cc-…").
  mine: boolean
  phase: QueuedPhase
  // 'sending': shown from the tap, the server has not answered yet (see outbox.ts).
  state: 'held' | 'failed' | 'sending' | null
  // Never reached the server: Retry / Cancel act on the app's copy.
  local?: boolean
  // Its answer lost ("Not confirmed"), or refused as a repeat ("Already sent"), see outbox.ts.
  lost?: boolean
  repeatAt?: number
  // Stored names of its photos.
  photos: string[]
  // Photos Claude's queue counts but whose files are unknown.
  missing: number
  // Long pasted texts of `raw`, as the server lists them (QueuedMessage.pasted).
  pasted?: string[]
  // Delivered, but held in the agent's own queue (Claude's transcript lists it as
  // enqueued and not yet taken): it reads it at its next step or when the turn ends.
  inAgentQueue?: boolean
  // Typed into Claude's input field and still there, not submitted: never
  // "sent" nor "read" (see `input` of pendingQueue).
  inInput?: boolean
  // wherdr's own note (see wherdrNoteOf).
  note?: WherdrNote
}

const normText = (s: string) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()
// `text` holds the message `sent`: the same reference at its start, then the
// first words of `sent` (see sameSent).
const holds = (text: string, sent: string) => sameSent(normText(text), normText(sent), (a, b) => a.includes(b.slice(0, 60)))

// Records with photos seen for a pane (most recent last), to give Claude's
// entries their photos. Plain memory of this page, outside reactivity.
const MEMORY = 30
const memories = new Map<string, OutboxItem[]>()
export function rememberSent(paneId: string, list: OutboxItem[]): OutboxItem[] {
  const out = (memories.get(paneId) || []).filter(m => !list.some(q => q.id === m.id))
  out.push(...list.filter(q => uploadNames(q.text).length))
  memories.set(paneId, out.slice(-MEMORY))
  return memories.get(paneId)!
}

// The record's message is in the loaded conversation, for sure: a user message
// written at or after the record's time (LANDED_SKEW_MS of clock margin, as
// inChat) that is the whole message, the same text (spacing aside, Claude's
// "[Image #N]" tags left out) and the same photos. Claude turns each photo
// line it reads into an image: the transcript then has the text alone and
// `images` (WHR-660). An image count does not tell photos apart (the same
// caption with other photos would match): a photo counted as an image only
// counts when the server confirmed it typed this very send (`receipt`:
// Pane.delivered; a paste it is unsure of is not enough), never for photos alone.
// Stricter than pendingQueue's display match, since the record is then
// deleted (useOutbox.ts outboxLanded): a false match would lose a message that
// truly failed.
export const LANDED_SKEW_MS = 10000
const bareText = (text: string) => normText(withoutImageTags(withoutUploads(text)))
function samePhotos(names: string[], i: ChatItem, sent: string, receipt: boolean): boolean {
  const found = uploadNames(i.text)
  if (found.some(n => !names.includes(n))) return false
  return found.length === names.length || (receipt && Boolean(sent) && found.length + (i.images || 0) === names.length)
}
export function landedIn(q: Pick<OutboxItem, 'text' | 'at'>, items: ChatItem[], receipt = false): boolean {
  const names = uploadNames(q.text)
  const sent = bareText(q.text)
  if (!q.at || (!names.length && !sent)) return false
  return items.some(i => i.role === 'user' && Boolean(i.ts) && Date.parse(i.ts!) >= q.at! - LANDED_SKEW_MS
    && bareText(i.text) === sent && samePhotos(names, i, sent, receipt))
}

type Entry = OutboxItem & { missing?: number }
const timeOf = (ts: string | null) => (ts && Date.parse(ts)) || undefined
// Both sources in sending order, the oldest first. Each is in order already;
// Claude's entries go between wherdr's records by time, since a message may be
// listed by Claude alone (its wherdr record pruned once Claude got it) while
// a later one is still one of wherdr's records. Without a time on either
// side, wherdr's record goes first.
function bySendingOrder(own: Entry[], theirs: Entry[]): Entry[] {
  const out: Entry[] = []
  let i = 0
  let j = 0
  while (i < own.length || j < theirs.length) {
    const a = own[i]
    const b = theirs[j]
    if (b && (!a || (a.at && b.at && b.at < a.at))) { out.push(b); j++ }
    else { out.push(a!); i++ }
  }
  return out
}

export function pendingQueue(o: {
  mine: OutboxItem[]
  claude: ClaudeQueueEntry[]
  items: ChatItem[]
  screen: ClaudeScreen | null
  memory?: OutboxItem[]
  // Agent idle with nothing holding it back: Claude has emptied its queue.
  idle?: boolean
  // Text left in Claude's own input field (Pane.draft).
  input?: string | null
}): PendingMessage[] {
  // Already in the conversation (the server has not noticed yet): we do not
  // show two copies. "! cmd" appears there as a command without "!" (omp:
  // also "!!cmd", "$ code").
  const inChat = (q: OutboxItem) => {
    const after = (i: ChatItem) => !q.at || !i.ts || Date.parse(i.ts) >= q.at - 10000
    if (photosOnly(q.text)) return o.items.some(i => after(i) && photosLanded(q.text, i))
    const sent = withoutUploads(q.text)
    const nb = normText(q.text.replace(/^\s*(?:!!?|\$\$?)\s*/, '')).slice(0, 60)
    return Boolean(normText(sent)) && o.items.some(i => after(i)
      && (i.role === 'user' ? holds(i.text, sent) : i.role === 'bash' && Boolean(nb) && normText(i.text).includes(nb)))
  }
  // Sending order, whatever the source (server or local send).
  const mine = [...o.mine].sort((a, b) => (a.at && b.at ? a.at - b.at : 0))
  const own: Entry[] = mine.filter(q => !inChat(q))
  const theirs: Entry[] = []
  // Claude's entries: one of wherdr's records (listed, or already in the
  // conversation) is the same message. Photos alone: one entry per record
  // still waiting in Claude's queue (not held here, not already sent).
  const minePhases = queuedPhases(own.map(q => q.text), o.screen)
  let ownPhotos = own.filter((q, i) => photosOnly(q.text) && !q.state && minePhases[i] === 'queued').length
  const memPhotos = (o.memory || []).filter(m => photosOnly(m.text) && !mine.some(q => q.id === m.id))
  // wherdr did not send these: shown only while Claude may still read them
  // (never once idle), and not once in the conversation (a scheduled prompt
  // shows there as a note).
  for (const q of o.idle ? [] : o.claude) {
    // Another agent's message: shown once the agent takes it, as a notice.
    if (q.agent) continue
    const images = q.images || 0
    if (!q.text) {
      if (!images) continue
      if (ownPhotos > 0) { ownPhotos--; continue }
      // Remembered ones are taken in order, even when the server knows the entry.
      const remembered = memPhotos.shift()
      const known = q.sent || remembered?.text
      theirs.push({ id: `cc-${q.ts}`, text: known || '', missing: known ? 0 : images, at: timeOf(q.ts) })
      continue
    }
    if (!normText(q.text) || mine.some(x => holds(x.text, q.text))) continue
    if (o.items.some(i => (!q.ts || !i.ts || i.ts >= q.ts) && (i.role === 'user' || i.role === 'notice') && holds(i.text, q.text))) continue
    const known = images ? q.sent || [...(o.memory || [])].reverse().find(m => holds(withoutUploads(m.text), q.text))?.text : null
    theirs.push({ id: `cc-${q.ts}`, text: known || q.text, missing: known ? 0 : images, at: timeOf(q.ts) })
  }
  const list = bySendingOrder(own, theirs)
  const phases = queuedPhases(list.map(q => q.text), o.screen)
  // Claude's transcript queue is the truth on what it has not taken yet: its
  // screen may show a queued message where a sent one stands (Claude Code
  // 2.1.3xx draws its queue above the spinner).
  const queued = o.idle ? [] : o.claude
  // Photos alone: an entry with as many images, each taken once.
  const queuedPhotos = queued.filter(c => !c.text && (c.images || 0) > 0).map(c => c.images)
  const held = (q: OutboxItem) => {
    if (q.id.startsWith('cc-')) return true
    if (q.state) return false
    if (!photosOnly(q.text)) return queued.some(c => Boolean(c.text) && holds(q.text, c.text))
    const i = queuedPhotos.indexOf(uploadNames(q.text).length)
    return i >= 0 && queuedPhotos.splice(i, 1).length > 0
  }
  return list.map((q, i) => {
    const inAgentQueue = held(q)
    // Sent from here and still in Claude's field: the send left it there (a
    // paste Claude did not submit). Waiting there, whatever the agent's state.
    // Refused by the server ('failed', not_submitted) but there all the same:
    // one bubble with the field's Send now / Clear, not "Not sent" + Retry
    // (refused while the field holds it) next to the field's own card.
    const note = wherdrNoteOf(q.text)
    const inInput = !q.id.startsWith('cc-') && q.state !== 'sending' && fieldHolds(o.input, q.text, false, true)
    return {
      id: q.id,
      raw: q.text,
      mine: !q.id.startsWith('cc-'),
      // Held or failed on the server: never typed yet, so never "sent". Answered
      // with no record (herdr-core types it at once, see outbox.ts settle) while
      // the agent is idle: the agent has it, it is just not in the transcript yet.
      phase: q.state || inAgentQueue || inInput ? 'queued' : q.settledAt && o.idle && !o.screen && !q.id.startsWith('cc-') ? 'sent' : phases[i]!,
      state: q.state || null,
      ...(q.local ? { local: true } : {}),
      ...(q.lost ? { lost: true } : {}),
      ...(q.repeatAt ? { repeatAt: q.repeatAt } : {}),
      photos: uploadNames(q.text),
      missing: q.missing || 0,
      ...(q.pasted ? { pasted: q.pasted } : {}),
      ...(inAgentQueue ? { inAgentQueue } : {}),
      ...(inInput ? { inInput } : {}),
      ...(note ? { note } : {}),
    }
  })
}

// Claude's field holds exactly messages already shown as waiting there: its
// own "Not sent" bubble would show the same message twice (Send now / Clear stay).
// Matched without its photos: the field's "[Image #N]" tags may not count them.
// A message still being sent counts too: the server waits for Claude to show
// its photos, then submits it (once more if it stays), so it is "sending",
// not "Not sent", until the server answers.
export const inputShown = (list: Pick<PendingMessage, 'raw' | 'inInput' | 'state'>[], input: string | null | undefined) =>
  Boolean(input) && list.some(q => (q.inInput || q.state === 'sending') && fieldHolds(input, q.raw, true, true))

// What a waiting message is waiting on (see waitingOn in ChatView.vue).
export type WaitingOn = 'stopped' | 'question' | 'working' | 'sending' | 'installing'
export type PendingLabel =
  | { kind: 'sending' }
  | { kind: 'stopped' }
  | { kind: 'installing' }
  | { kind: 'question' }
  | { kind: 'agent-queue', agent: string }
  | { kind: 'queued' }
  | { kind: 'input' }

// The tag under a waiting message: only what the app knows (WHR-471). Until
// the message is in the agent's transcript (then it is no longer waiting), it
// is "sending", whatever the server's send call returned or the screen shows:
// never "read". A message the agent holds in its own queue says so (read from
// its transcript queue). Left in the agent's input field: "sending" while the
// server still submits it (`serverSending`, Pane.sending: its Enters), "Not
// sent" only once the server is done and it is still there.
export function pendingLabel(q: Pick<PendingMessage, 'phase' | 'state' | 'inAgentQueue' | 'inInput'>, waitFor: WaitingOn, agent: string | null | undefined, serverSending = false): PendingLabel {
  if (q.state === 'sending') return { kind: 'sending' }
  if (q.inInput) return serverSending ? { kind: 'sending' } : { kind: 'input' }
  if (q.phase === 'sent' && !q.inAgentQueue) return { kind: 'sending' }
  if (waitFor === 'stopped') return { kind: 'stopped' }
  if (waitFor === 'installing') return { kind: 'installing' }
  if (waitFor === 'question') return { kind: 'question' }
  if (q.inAgentQueue) return { kind: 'agent-queue', agent: agent || '' }
  // Held on the server (a known state); anything else is unconfirmed: sending.
  return q.state === 'held' && waitFor === 'working' ? { kind: 'queued' } : { kind: 'sending' }
}
