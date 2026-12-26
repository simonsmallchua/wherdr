// Composer, keys, interrupt and stop on herdr-core: terminal.send / keys /
// interrupt / kill on the pane's full core address. Never retried: a timeout
// does not prove the text or key did not reach the program.
import { coreCall, CoreError } from './core'
import { HerdrError } from './herdr'
import { keepPastes } from './pastes'
import { fieldGap, fieldHolds, fieldHoldsRawPhoto, isBareBang, isSlashCommand, PASTE_TAG, pasteCollapses, uploadNames, withoutUploads } from '../../shared/queuedMatch'
import { corePaint, pasting, readDraft, sameText } from './coreDraft'
import { noteSubmitting, type Submitting } from './submitting'
import { clearKeys } from './unqueue'
import { inTurn, typingInto } from './terminalTurns'
import { wakeWith } from './wake'
import { CLIENT_ID, checkRepeat, deliveredMemory, matchesDeliveryText, type DeliveredMemory } from './delivered'
import { mayHaveReached, type createHeld } from './coreHeld'
import type { Pane, QueuedMessage } from '../../shared/types'

type Call = <T>(method: string, params: object, timeout: number) => Promise<T>
export interface CoreInputDeps {
  call: Call
  pane: (id: string) => Pane | undefined
  panes: () => Pane[]
  refresh: () => void
  /** After a Stop from the conversation: the prompt Claude put back into its field, taken out of it. */
  takeBack?: (p: Pane) => Promise<{ text: string, lost: number } | null>
  /** Claude: text in its input field now (its gray suggestion left out), null when empty. */
  field?: (p: Pane) => Promise<string | null>
  /** Claude: its plain screen, to tell an empty field from a Claude reading nothing (see `unread`). */
  screen?: (p: Pane) => Promise<string | undefined>
  /** Notes a message to Claude being submitted, for a restart to resume it (submitting.ts); returns what forgets it. */
  submitting?: (terminal: string, text: string) => () => void
  /** Around a terminal's end by Close (a coordinator's Stop). */
  stop?: (terminal: string, kill: () => Promise<unknown>) => Promise<unknown>
  /** Wakes a sleeping agent with this message; false: it is awake (wake.ts). `before`: just before it is handed over. */
  wake?: (terminal: string, text: string, before: () => void) => Promise<boolean>
  settleMs?: number
  /** Longest wait for a message's photos to show, from its paste (PHOTO_WAIT_MS). */
  photoWaitMs?: number
  /** Longest time before typing starts (its turn, the looks at the field), from the request (START_BY_MS). */
  startByMs?: number
  /** What was typed, by the app's message id (delivered.ts). */
  delivered?: DeliveredMemory
  held?: Pick<ReturnType<typeof createHeld>, 'find' | 'hold'>
  /** Quiet time after a send before the next writer of the terminal (see terminalTurns.ts). */
  turnSettleMs?: number
}

const KEY_RE = /^[a-z0-9+\-]{1,24}$/i
const MAX_TEXT = 256 * 1024

export function coreInputDeps(held?: CoreInputDeps['held']): CoreInputDeps {
  const call: Call = (method, params, timeout) => {
    const endpoint = process.env.HC_SOCKET
    if (!endpoint) return Promise.reject(new CoreError('unavailable', 'Missing core endpoint'))
    return coreCall(endpoint, method, params, timeout)
  }
  return {
    call,
    pane: id => findPane(id),
    panes: () => getState().panes,
    refresh: () => { setTimeout(() => { void poll() }, 100) },
    field: async (p) => {
      const endpoint = process.env.HC_SOCKET || ''
      const plain = String(((await coreCall(endpoint, 'terminal.read', { terminal: p.coreAddress, lines: 0 }, 4000)) as { text?: string }).text || '')
      const seen = readDraft(plain, p.agent)
      // The plain screen draws Claude's gray suggestion like typed text: the colored one tells them apart.
      const typed = seen && readDraft(await corePaint(endpoint, p.coreAddress || ''), p.agent)
      if (typed && sameText(typed.text, seen.text)) return typed.text
      // Empty while Claude takes in a paste: not read yet, the text is coming.
      if (pasting(plain)) throw new HerdrError('pasting', 'Claude is still pasting')
      return null
    },
    screen: async p => ((await coreCall(process.env.HC_SOCKET || '', 'terminal.read', { terminal: p.coreAddress, lines: 0 }, 4000)) as { text?: string }).text,
    submitting: noteSubmitting,
    wake: (terminal, text, before) => wakeWith(call, terminal, text, before),
    delivered: deliveredMemory(),
    held,
    takeBack: (p) => {
      const call = (method: string, params: object, t: number) => coreCall(process.env.HC_SOCKET || '', method, params, t)
      return takeBackFromClaude(p, {
        // Core's plain screen: Claude's field starts with "❯" + a space (a non-breaking one in ANSI).
        screen: async () => String(((await call('terminal.read', { terminal: p.coreAddress, lines: 0 }, 4000)) as { text?: string }).text || '').replace(/^❯ /gm, '❯\u00a0'),
        keys: async (keys) => { await call('terminal.keys', { terminal: p.coreAddress, keys }, 10000) },
      }).then(item => (item ? takeBack(p.id, item) : null))
    },
  }
}

function target(deps: CoreInputDeps, id: unknown) {
  const p = typeof id === 'string' ? deps.pane(id) : undefined
  if (!p?.coreAddress) throw new HerdrError('bad_pane', 'Pane not found')
  return p
}

// Kinds of a refusal with no message of their own in failure(), in plain words.
const REFUSED: Record<string, string> = {
  config: 'its configuration has a problem',
  conflict: 'this conflicts with the current state',
  internal: 'it hit an internal error',
  invalid_params: 'it did not accept this request',
  invalid_template: 'it did not accept the launch template',
  io: 'it could not read or write a file',
  needs_update: 'herdr-core on that machine needs an update',
  not_found: 'the folder or program was not found',
  spawn_failed: 'the program could not start: check the folder and that it is installed',
}

// What herdr-core said: its kind, its message (often only the kind again) and
// its hint, never an empty reason.
export function refusedText(e: CoreError) {
  const said = (e.message || '').trim()
  const detail = said && said !== e.kind ? said : ''
  const reason = [REFUSED[e.kind], detail].filter(Boolean).join(': ') || 'it gave no reason'
  const hint = typeof e.hint === 'string' && e.hint.trim() ? ` (${e.hint.trim()})` : ''
  return `herdr-core refused${e.kind === 'rpc' ? '' : ` (${e.kind})`}: ${reason}${hint}`
}

// A start refused: not_found is about what it launches, there is no terminal yet.
export function startFailure(e: unknown): never {
  if (e instanceof CoreError && ['not_found', 'finished', 'spawn_failed'].includes(e.kind)) throw new HerdrError(e.kind, refusedText(e))
  failure(e)
}

// Core's stable error kinds, as the interface's messages.
export function failure(e: unknown): never {
  if (e instanceof HerdrError) throw e
  const kind = e instanceof CoreError ? e.kind : 'internal'
  if (kind === 'not_found' || kind === 'finished') throw new HerdrError('stale', 'This terminal has ended')
  if (kind === 'blocked') throw new HerdrError('blocked', 'The agent is waiting for an answer: reply in the terminal')
  if (kind === 'name_taken') throw new HerdrError('name_taken', 'A terminal with this name already exists')
  if (kind === 'spawn_failed') throw new HerdrError('spawn_failed', 'The program could not start: check the folder and that it is installed')
  if (kind === 'timeout') throw new HerdrError('timeout', 'herdr-core did not confirm in time: check the terminal before sending again')
  if (kind === 'unreachable' || kind === 'machine_unknown') throw new HerdrError('unreachable', 'The machine of this terminal is unreachable')
  if (kind === 'unavailable') throw new HerdrError('unreachable', 'herdr-core is unreachable')
  // Lost during a call: the request may have reached herdr-core (see coreHeld.ts).
  if (kind === 'disconnected') throw Object.assign(new HerdrError('unreachable', 'herdr-core is unreachable'), { unconfirmed: true })
  // wherdr's own words about the connection, not a refusal.
  if (e instanceof CoreError && kind !== 'protocol' && kind !== 'incompatible') throw new HerdrError(kind, refusedText(e))
  throw new HerdrError(kind, (e instanceof Error && e.message) || 'The request to herdr-core failed, with no reason given')
}

// Message from the composer: pasted, then submitted with Enter once nobody types.
// It waits its turn behind wherdr's other writers of this terminal (a wake
// being typed, see terminalTurns.ts), then goes.
// Claude: never typed into an input field that already holds text (a message
// left there, a draft typed in the terminal): Claude would submit both as one
// message. It is refused instead, and the conversation shows that text with
// Send now / Clear (see coreDraft.ts): the user decides, then sends again.
// With the app's id for the message (`client_id`, see delivered.ts): one
// already typed is answered as sent, and one still being typed gets that
// send's own answer, after checking the terminal and text. A new message with the text of one
// delivered there is refused ('already_sent', with its time) unless `force`:
// checked again and recorded inside the terminal's turn, so two sends of the
// same text in a row never both type it. A supplied `client_id` that is not valid is
// refused ('bad_delivery', suppliedClientId); with none, the send is unprotected.
// An ID that is supplied (anything but absent or null) must be a valid one: a
// malformed one is refused ('bad_delivery') before anything is noted, held or
// typed, never sent as if it had no ID, which would leave the message
// unprotected against a second submission. Left out, the send is the legacy one.
export function suppliedClientId(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'string' && CLIENT_ID.test(raw)) return raw
  throw new HerdrError('bad_delivery', 'The client ID must be w- followed by 1–32 lowercase letters or digits, or left out')
}

interface SendOptions {
  beforeSend?: () => Promise<void>
  /** The message reached the terminal, or may have: never for one refused with nothing typed. */
  typed?: () => Promise<unknown>
  holdWhileInstalling?: boolean
  /** Only the held worker can advance its queue entry to a send. */
  held?: QueuedMessage
}

export async function coreSend(deps: CoreInputDeps, b: { pane_id?: unknown, text?: unknown, pastes?: unknown, client_id?: unknown, force?: unknown }, options: SendOptions = {}) {
  // The held queue types with its own entry's id, which may be one it numbered itself ("held-…"): no ID of the sender's.
  const id = options.held ? (typeof b.client_id === 'string' && CLIENT_ID.test(b.client_id) ? b.client_id : null) : suppliedClientId(b.client_id)
  const text = typeof b.text === 'string' ? b.text : ''
  const mem = deps.delivered
  const recorded = id && mem?.find(id)
  // A retry of a message already typed (same ID and text) is answered as sent
  // before the pane is looked up: the pane may have closed, or its terminal
  // moved, since the answer was lost.
  if (recorded && !recorded.state && matchesDeliveryText(recorded, text)) return { ok: true, started: null, delivered: true }
  const running = id && sending.get(id)
  // Pasted, its send over with no receipt (an error after the paste, a
  // restart mid-send): it may be in the terminal, never typed again.
  if (recorded && !running && matchesDeliveryText(recorded, text)) throw unconfirmedDelivery()
  const p = target(deps, b.pane_id)
  const terminal = p.coreAddress!
  const waiting = id && deps.held?.find(id)
  if ((recorded && !running) ||
      (running && (running.terminal !== terminal || running.text !== text)) ||
      (waiting && (waiting.terminal !== terminal || waiting.queued.text !== text))) {
    throw new HerdrError('delivery_conflict', 'This delivery ID belongs to a different terminal or message')
  }
  if (running) return running.run
  if (waiting && waiting.queued !== options.held) {
    if (waiting.queued.state === 'failed') throw unconfirmedDelivery()
    return { ok: true, queued: waiting.queued }
  }
  if (!text.trim() || isBareBang(text)) throw new HerdrError('empty', 'Empty message')
  if (text.length > MAX_TEXT) throw new HerdrError('too_large', 'Message too large')
  if (options.holdWhileInstalling && p.installing && deps.held) {
    if (mem) checkRepeat(mem, terminal, text, b.force, p.queued)
    keepPastes(text, b.pastes)
    const queued = deps.held.hold(p, text, id)
    deps.refresh()
    return { ok: true, queued }
  }
  if (!id || !mem) return sendOnce(deps, p, text, b.pastes, options)
  const check = () => checkRepeat(mem, terminal, text, b.force)
  check()
  const at = Date.now()
  const run = sendOnce(deps, p, text, b.pastes, options, {
    check,
    paste: () => mem.begin(terminal, id, text),
    none: () => mem.drop(id),
    done: () => mem.record(terminal, id, text),
  }).finally(() => sending.delete(id))
  sending.set(id, { terminal, text, at, run })
  return run
}
const unconfirmedDelivery = () => Object.assign(new HerdrError('delivery_unconfirmed', 'Delivery was not confirmed: check the terminal before sending again'), { unconfirmed: true })
const sending = new Map<string, { terminal: string, text: string, at: number, run: ReturnType<typeof sendOnce> }>()

// Read only the evidence tied to this ID and terminal. The pane's current
// status and its transcript do not link a turn or a reply to a client ID.
export function deliveryOutcome(deps: Pick<CoreInputDeps, 'pane' | 'delivered' | 'held'>, paneId: unknown, id: unknown) {
  if (typeof paneId !== 'string' || !paneId || typeof id !== 'string' || !CLIENT_ID.test(id)) {
    throw new HerdrError('bad_delivery', 'A pane ID and a valid client ID are required')
  }
  const reply = 'unknown' as const
  const unknown = { delivery: 'unknown', reply } as const
  const terminal = deps.pane(paneId)?.coreAddress
  if (!terminal) return unknown
  const recorded = deps.delivered?.find(id)
  if (recorded && !recorded.state) return recorded.terminal === terminal ? { delivery: 'sent', reply, observed_at: recorded.at } : unknown
  const running = sending.get(id)
  if (running) return running.terminal === terminal ? { delivery: 'pending', reply, observed_at: running.at } : unknown
  const waiting = deps.held?.find(id, terminal)
  if (waiting?.queued.state === 'held') {
    return { delivery: 'queued', reply, observed_at: waiting.queued.at }
  }
  return unknown
}

// `turn`: run in the terminal's turn, before typing (`check`), just before
// the paste (`paste`), when that paste typed nothing (`none`) and once typed (`done`).
type Turn = { check: () => void, paste: () => void, none: () => void, done: () => void }
async function sendOnce(deps: CoreInputDeps, p: Pane, text: string, pastes: unknown, { beforeSend, typed }: SendOptions, turn?: Turn) {
  if (beforeSend) await beforeSend()
  const waited = typingInto(p.coreAddress!)
  const queuedAt = Date.now()
  // Bounded under the app's SEND_DEADLINE_MS (app/utils/outbox.ts, 120 s).
  // Not typed within START_BY_MS (its turn behind another writer, the looks at
  // a busy field): refused, nothing typed, and its turn, when it comes, does
  // nothing. Once typed, every step has its own timeout (about 30 s at most,
  // a terminal.send) and none starts after SEND_BUDGET_MS: no look, clear,
  // Backspace or Enter, nor a second paste without 30 s left (the message
  // stays in the field, with Send now / Clear).
  const startBy = queuedAt + (deps.startByMs ?? START_BY_MS)
  const late = () => new HerdrError('busy', 'Another message to this terminal took too long: nothing was typed, send again.')
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const mine = inTurn(p.coreAddress!, () => {
    clearTimeout(timer)
    if (expired || Date.now() >= startBy) throw late()
    turn?.check()
    // Lost or timed out before the paste (a look at the field): nothing was typed.
    let pasted = false
    const noted = { paste: () => { pasted = true; turn?.paste() }, none: () => { pasted = false; turn?.none() } }
    return typeIn(deps, p, text, pastes, waited, startBy, queuedAt + SEND_BUDGET_MS, noted).then(
      async (r) => { turn?.done(); await typed?.().catch(() => {}); return r },
      async (e) => { if (pasted && mayHaveReached(e)) await typed?.().catch(() => {}); throw e },
    )
  }, deps.turnSettleMs)
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { expired = true; reject(late()) }, Math.max(0, startBy - Date.now()))
  })
  // The timer only refuses a request still waiting for its turn: once typing started it is cleared.
  return Promise.race([mine, deadline])
}
const START_BY_MS = 25_000
// The longest step started before it (a key and a field read, ~27 s) still ends under 120 s.
export const SEND_BUDGET_MS = 85_000
const PASTE_STEP_MS = 30_000

// Claude turns a pasted photo path into "[Image #N]" a moment after the
// paste; core's Enter right after it may come first, and Claude then submits
// the path as plain text (WHR-440, mostly after a few idle minutes). A lone
// "\" ends the paste: Claude reads "\" + Enter as a new line, never as a
// submit, and the message waits in its field until submitLeftInput sees each
// photo as its placeholder and presses Enter. Only on a paste Claude leaves
// as it is: collapsed into "[Pasted text #N]", the "\" is inside it, holds no
// Enter (Claude takes the photos with the paste, then core's Enter) and would
// reach Claude (WHR-549).
export const holdEnter = (text: string) => (uploadNames(text).length && !pasteCollapses(`${withoutUploads(text)}\n\\`) ? `${text}\n\\` : text)
// The field shows a stand-in with the "\" inside (a photo missed as its path
// made the paste long enough): no Backspace reaches it, so the message is
// pasted again without it rather than sent with it.
const hidesHold = (field: string, text: string) => PASTE_TAG.test(field) && holdEnter(text) !== text

// Behind another writer (or just after it), Claude may still be taking its
// text out of the field: a few looks before calling the field busy.
const BUSY_LOOKS = 5

// An empty field proves nothing while Claude reads nothing (stalled after an
// idle, a loaded machine): the message still waits in the terminal's input, and
// the next one typed behind it reaches Claude in the same read, as one message.
// Its screen is then unchanged since before the send: a message counts as taken
// only once the field is empty on a screen drawn again, and nothing is typed
// without that screen read first. By terminal: the screen before a send Claude
// is not yet seen to have read, however that send ended; nothing is typed while
// it is still there (WHR-619).
const unread = new Map<string, string>()
// Plain screen, undefined when not read.
const screenOf = async (deps: CoreInputDeps, p: Pane) => deps.screen?.(p).catch(() => undefined)

async function typeIn(deps: CoreInputDeps, p: Pane, text: string, pastes: unknown, waited: boolean, startBy = Infinity, until = Infinity, turn?: Pick<Turn, 'paste' | 'none'>) {
  // Asleep since it was looked up, maybe: the message wakes it, there is no field.
  const now = deps.pane(p.id), asleep = !!now?.asleep
  if (deps.wake && now?.sleeps) {
    try {
      const woke = await deps.wake(p.coreAddress!, text, () => { if (!isSlashCommand(text)) keepPastes(text, pastes); turn?.paste() })
      if (woke) { deps.refresh(); return { ok: true, started: null } }
    } catch (e) {
      if (!mayHaveReached(e)) turn?.none()
      deps.refresh()
      failure(e)
    }
  }
  const field = p.agent === 'claude' && !asleep ? deps.field : undefined
  for (let left = unread.get(p.coreAddress!); field && left !== undefined; left = unread.get(p.coreAddress!)) {
    const now = await screenOf(deps, p)
    if (now !== undefined && now !== left) unread.delete(p.coreAddress!)
    else if (Date.now() >= startBy) throw new HerdrError('input_busy', 'Claude has not read the previous message yet: nothing was typed, send again.')
    // Drawn again: a moment more, for that message to show in the field.
    await new Promise(res => setTimeout(res, deps.settleMs ?? 400))
  }
  // A failed read (Claude still taking in a paste included) is no empty field:
  // looked at again, then refused, never typed over.
  for (let i = 0; field; i++) {
    const seen = await field(p).then(t => (t ? 'text' : null), (e: unknown) => e)
    if (seen === null) break
    if (Date.now() >= startBy) throw new HerdrError('input_busy', 'Claude’s input could not be confirmed empty in time: nothing was typed, send again.')
    if (seen === 'text' ? !waited || i >= BUSY_LOOKS : i >= BUSY_LOOKS) {
      if (seen === 'text' || (seen as HerdrError)?.code === 'pasting') throw new HerdrError('input_busy', 'Claude’s input still holds text that was not sent: send it or clear it first, then send again.')
      failure(seen)
    }
    await new Promise(res => setTimeout(res, deps.settleMs ?? 400))
  }
  let before: string | undefined
  for (let i = 0; field && deps.screen && (before = await screenOf(deps, p)) === undefined; i++) {
    if (i >= BUSY_LOOKS || Date.now() >= startBy) throw new HerdrError('input_busy', 'Claude’s screen could not be read: nothing was typed, send again.')
    await new Promise(res => setTimeout(res, deps.settleMs ?? 400))
  }
  const sent = () => { if (before !== undefined) unread.set(p.coreAddress!, before) }
  if (!isSlashCommand(text)) keepPastes(text, pastes)
  // Noted before the send: a restart during it or during the Enters resumes it.
  const forget = field && deps.submitting ? deps.submitting(p.coreAddress!, text) : () => {}
  try {
    const send = (hold = true) => deps.call<{ started?: boolean | null, status?: string | null }>('terminal.send', { terminal: p.coreAddress, text: field && hold ? holdEnter(text) : text }, 30000)
    // The photo wait counts from here: before core's send returns (WHR-472).
    const pastedAt = Date.now()
    turn?.paste()
    // A send with no answer may have been typed too.
    const r = await send().catch((e: unknown) => {
      if (e instanceof CoreError && (e.kind === 'timeout' || e.kind === 'disconnected')) sent()
      else turn?.none()
      throw e
    })
    sent()
    let started = r?.started ?? null
    // Claude takes a multi-line send (photo lines, text + "\n@file") as a paste and
    // may leave it in its input: core reports no turn started. A large photo is
    // read and resized before its "[Image #N]" shows, and an Enter pressed before
    // that is lost. Our text alone there, each photo as its placeholder (also
    // during a turn, where Enter queues it): Enter, again while it stays.
    // `started` is "went working within a few seconds": sent while Claude was
    // already working (or ending its turn), it is true whether or not Claude
    // took the message (WHR-398). So the field is always looked at: empty, the
    // message was taken; holding it, it is submitted (WHR-413).
    if (field) {
      const enters = await submitLeftInput(deps, p, field, text, async (hold) => { await send(hold) }, pastedAt, until, before)
      if (enters || unread.has(p.coreAddress!)) started = null // unconfirmed: Enter pressed, no turn observed yet
    } else if (started === false && text.includes('\n') && !asleep) {
      // Without a field reading: on an empty input, one more Enter is harmless.
      await new Promise(res => setTimeout(res, deps.settleMs ?? 400))
      const t = await deps.call<{ status?: string | { state?: string } | null }>('terminal.get', { terminal: p.coreAddress }, 3000).catch(() => null)
      const state = typeof t?.status === 'string' ? t.status : t?.status?.state
      if (state === 'idle' || state === 'done') {
        // The text is typed: a failed Enter must never lead to typing it again.
        await deps.call('terminal.keys', { terminal: p.coreAddress, keys: ['enter'] }, 10000).catch(typedNotSubmitted)
        started = null // unconfirmed: Enter pressed, no turn observed yet
      }
    }
    return { ok: true, started }
  } catch (e) { failure(e) } finally { forget(); deps.refresh() }
}

// The message is in the terminal, only its Enter failed: unconfirmed (the held
// queue and the conversation's Retry never type it again, see coreHeld.ts and
// app/composables/useOutbox.ts).
function typedNotSubmitted(): never {
  throw Object.assign(new HerdrError('not_submitted', 'The message was typed but its Enter failed: check the terminal, it may need Enter.'), { unconfirmed: true })
}

// After a restart: the sends it interrupted are submitted the same way, only
// if Claude's field holds that message alone (never twice). One at a time per
// terminal, in the order they were sent.
export async function resumeSubmitting(deps: CoreInputDeps, list: Submitting[]) {
  const field = deps.field
  if (!field) return
  const terminals = [...new Set(list.map(s => s.terminal))]
  await Promise.all(terminals.map(async (terminal) => {
    for (const s of list.filter(x => x.terminal === terminal)) {
      const p = { id: terminal, coreAddress: terminal, agent: 'claude' } as Pane
      const forget = deps.submitting ? deps.submitting(terminal, s.text) : () => {}
      try {
        console.warn(`[wherdr] message to ${terminal}: resumed after a restart`)
        // Pasted again only without its "\": one hidden in a stand-in is never sent (WHR-549).
        await submitLeftInput(deps, p, field, s.text, async () => { await deps.call('terminal.send', { terminal, text: s.text }, 30000) })
      } catch { /* the field's own "Not sent" remains */ } finally { forget(); deps.refresh() }
    }
  }))
}

// Looks at Claude's field after a send: up to this many, settleMs apart,
// for the photos to show, and never longer than PHOTO_WAIT_MS from the paste:
// a slow field read (an idle Claude) never stretches the wait to minutes.
const SUBMIT_LOOKS = 60
// 18 s from the first paste, whatever happens meanwhile (clears, a second
// paste): then the message goes as it is (its photo as a path), or is refused
// for Retry when its field could not be confirmed (WHR-472). It is cleared
// and pasted again only with AGAIN_WAIT_MS still left for that paste to show;
// otherwise it goes as it is at once.
export const PHOTO_WAIT_MS = 18_000
const AGAIN_WAIT_MS = 6_000
// Claude Code (2.1.319) checks a pasted photo path, then reads it, each
// within 1 s; one that misses it (its process slowed after an idle, a loaded
// machine) is put in the field as typed text, never turned into an image
// later (WHR-454). Seen there this many looks in a row (about 1.6 s), the
// message is cleared and pasted once more: the file and Claude are warm now.
const RAW_LOOKS = 4
// Clears pressed at most to empty the field before that second paste.
const CLEARS = 3
// After each Enter, the look that decides on the next one, in settleMs: the
// field may still be drawing, or Claude switching turns, and drop an Enter.
// After a long idle, Claude ignored Enter for 2-3 s with "[Image #N]" already
// shown (WHR-413): Enters keep coming for about 16 s.
const RESUBMIT_AFTER = [1, 2, 3, 4, 5, 5, 5, 5, 5, 5]

// Our message left in Claude's field: waits (bounded) until the field holds
// it whole, placeholders included, then presses Enter, and again (backing
// off, at most RESUBMIT_AFTER.length times) while it holds our message alone.
// The field was empty before the send, so other text there is ours still
// being drawn (a photo path not yet an "[Image #N]"); Enter is never pressed
// on it. Never sent twice: the field holds one copy, and an empty field (the
// message taken, or queued during a turn; on a screen changed since `before`,
// see `unread`) ends it; an empty field under
// "Pasting…" is not read yet (WHR-419). Returns the Enters pressed.
// A photo left as its path: pasted `again` once (RAW_LOOKS); still a path
// then, or when the wait ends, the message goes as it is, which the agent
// can still open, the lone "\" of holdEnter taken out first (WHR-454).
async function submitLeftInput(deps: CoreInputDeps, p: Pane, field: (p: Pane) => Promise<string | null>, text: string, again?: (hold: boolean) => Promise<void>, pastedAt = Date.now(), until = Infinity, before?: string): Promise<number> {
  const settle = deps.settleMs ?? 400
  const started = pastedAt
  const waitMs = deps.photoWaitMs ?? PHOTO_WAIT_MS
  const deadline = started + waitMs
  let last: string | undefined
  let raw = false
  const look = async (times = 1) => {
    await new Promise(res => setTimeout(res, settle * times))
    // A failed read is no empty field: not taken, no Enter on it either.
    const now = await field(p).catch(() => undefined)
    if (now) last = now
    return now === '' ? null : now
  }
  const holds = async (times = 1) => {
    const now = await look(times)
    return now === undefined ? false : now ? fieldHolds(now, text, true) || (raw && fieldHoldsRawPhoto(now, text)) : null
  }
  // Evidence for the next report: sizes, never the text.
  const why = () => (last === undefined ? 'field never read with text' : `field held ${fieldGap(last, text)}`)
  const keys = (k: string[]) => deps.call('terminal.keys', { terminal: p.coreAddress, keys: k }, 10000)
  // Cleared to be pasted again, the message is only in wherdr: a field never
  // seen empty after that is refused, so the conversation offers Retry with it whole.
  const lost = () => new HerdrError('not_submitted', 'The photo could not be added and the message was taken out of Claude’s input: send it again.')
  // The wait ended on a field never seen holding our message alone: it may
  // hold part of it, or other text. Refused, so the conversation says "Not
  // sent" (its Retry is refused while the field holds text, which then shows
  // with Send now / Clear), never "Sending…" for good (WHR-472).
  const giveUp = (clearing: number): never => {
    console.warn(`[wherdr] message to ${p.coreAddress}: not submitted after ${Date.now() - started} ms, ${clearing ? 'its field never seen empty after a clear' : 'never held the message alone'}: ${why()}`)
    if (clearing) throw lost()
    throw new HerdrError('not_submitted', 'Claude’s input did not show the message in time: check the terminal, then send it again.')
  }
  // Wait for it whole (null: the field emptied, the message was taken). Every
  // decision is on the latest read; a failed read decides nothing.
  const over = (need = 0) => Date.now() + need >= until
  let plain = false
  let stalled = false
  for (let i = 0, rawLooks = 0, clearing = 0; ; i++) {
    if (i >= SUBMIT_LOOKS || over()) giveUp(clearing)
    await new Promise(res => setTimeout(res, settle))
    // The screen first: the field read after it is at least as recent.
    const screen = before === undefined || clearing ? undefined : await screenOf(deps, p)
    const now = await look(0)
    const late = i + 1 >= SUBMIT_LOOKS || Date.now() >= deadline
    if (now === undefined) {
      if (late) giveUp(clearing)
      continue
    }
    if (clearing) {
      // Pasted again only on a field seen empty: never twice in it.
      // The wait is over before the field emptied: the message is no longer whole there, refused for Retry.
      // Pasted again without its "\", it needs no wait: core's Enter sends it.
      if (late && !plain) giveUp(clearing)
      if (now === null) {
        if (over(PASTE_STEP_MS)) giveUp(clearing)
        console.warn(`[wherdr] message to ${p.coreAddress}: a photo stayed a path after ${Date.now() - started} ms, pasted again`)
        const paste = again!
        again = undefined
        clearing = rawLooks = 0
        last = undefined
        await paste(!plain)
        continue
      }
      // What is left is ours (the field held our message alone): cleared again, a few times.
      if (clearing >= CLEARS) {
        console.warn(`[wherdr] message to ${p.coreAddress}: not submitted, its field could not be emptied to paste it again: ${why()}`)
        throw lost()
      }
      await keys(clearKeys(now.split('\n').length))
      clearing++
      continue
    }
    if (now === null) {
      const read = before === undefined || (screen !== undefined && screen !== before)
      // Just back from a stall: one more look, it may not have taken it all in.
      if (read && !stalled) {
        unread.delete(p.coreAddress!)
        return 0
      }
      stalled = !read
      if (!late) continue
      if (!read) console.warn(`[wherdr] message to ${p.coreAddress}: not read by Claude after ${Date.now() - started} ms, its screen unchanged`)
      return 0
    }
    // Text in a field seen empty before the send: Claude read it.
    unread.delete(p.coreAddress!)
    if (fieldHolds(now, text, true)) break
    rawLooks = fieldHoldsRawPhoto(now, text) ? rawLooks + 1 : 0
    const hidden = rawLooks > 0 && hidesHold(now, text) && (rawLooks >= RAW_LOOKS || late)
    if (again && !over(PASTE_STEP_MS) && (hidden || (rawLooks >= RAW_LOOKS && deadline - Date.now() >= Math.min(AGAIN_WAIT_MS, waitMs / 3)))) {
      plain = hidesHold(now, text)
      await keys(clearKeys(now.split('\n').length))
      clearing = 1
      continue
    }
    if (!rawLooks && late) giveUp(0)
    if (rawLooks >= RAW_LOOKS || (rawLooks && late)) {
      raw = true
      const gap = fieldGap(now, text)
      // The lone "\" (and only it): one Backspace at a time while the field
      // ends with it; Enter only on a field read holding our message whole.
      for (let k = 0, cur = now; /\\\s*$/.test(cur); k++) {
        if (over()) {
          console.warn(`[wherdr] message to ${p.coreAddress}: not submitted, out of time while its "\\" was taken out: ${why()}`)
          return 0
        }
        if (k < 3) await keys(['backspace'])
        const after = k < 3 ? await look() : undefined
        if (after === null) return 0
        if (after === undefined || !fieldHoldsRawPhoto(after, text)) {
          console.warn(`[wherdr] message to ${p.coreAddress}: not submitted, its field changed while its "\\" was taken out: ${why()}`)
          return 0
        }
        cur = after
      }
      console.warn(`[wherdr] message to ${p.coreAddress}: a photo stayed a path, sent as it is after ${Date.now() - started} ms: field held ${gap}`)
      break
    }
  }
  let enters = 0
  let left = true
  for (const after of RESUBMIT_AFTER) {
    if (Date.now() >= until) break
    await deps.call('terminal.keys', { terminal: p.coreAddress, keys: ['enter'] }, 10000)
    enters++
    if (!await holds(after)) { left = false; break }
  }
  // Evidence for the next report, no message text.
  if (left || enters > 1) console.warn(`[wherdr] message to ${p.coreAddress}: ${left ? `still in input after ${enters} Enters: ${why()}` : `submitted after ${enters} Enters`}`)
  // Still in Claude's input: not sent, so no receipt; it may be submitted
  // later from the field's own Send now, never typed again.
  if (left) typedNotSubmitted()
  return enters
}

// Raw route: text + Enter is a message, named keys go through terminal.keys.
export async function coreInput(deps: CoreInputDeps, b: { pane_id?: unknown, text?: unknown, keys?: unknown, client_id?: unknown }, options: SendOptions = {}) {
  const keys = Array.isArray(b.keys) ? b.keys : []
  if (typeof b.text === 'string' && b.text) {
    if (keys.length !== 1 || keys[0] !== 'enter') throw new HerdrError('unsupported', 'Type this text in the terminal')
    return coreSend(deps, b, options)
  }
  const p = target(deps, b.pane_id)
  if (!keys.length || keys.length > 32 || !keys.every(k => typeof k === 'string' && KEY_RE.test(k))) throw new HerdrError('bad_keys', 'Invalid keys')
  try {
    await deps.call('terminal.keys', { terminal: p.coreAddress, keys }, 10000)
    return { ok: true }
  } catch (e) { failure(e) } finally { deps.refresh() }
}

// Stop button: the stop key, then what core observed. Never escalates to a kill.
export async function coreInterrupt(deps: CoreInputDeps, b: { pane_id?: unknown, restore?: unknown }) {
  const p = target(deps, b.pane_id)
  try {
    const r = await deps.call<{ outcome: string }>('terminal.interrupt', { terminal: p.coreAddress, timeout: 10 }, 15000)
    const stopped = r.outcome === 'stopped' || r.outcome === 'exited'
    // Claude puts the message it had not sent back into its field: it leaves the
    // conversation and returns to wherdr's field (see interruptRestore.ts).
    const back = stopped && b.restore === true && p.agent === 'claude' && deps.takeBack ? await deps.takeBack(p).catch(() => null) : null
    // Never processed: its receipt goes, so sending it again is no repeat.
    if (back) deps.delivered?.forget(p.coreAddress!, back.text)
    return { ok: true, outcome: r.outcome, stopped, background: 0, shell: !p.agent, ...(back ? { restored: back.text, ...(back.lost ? { lost: back.lost } : {}) } : {}) }
  } catch (e) { failure(e) } finally { deps.refresh() }
}

// Close: ends the program (hangup, terminate, kill). A group ends each of its terminals.
export async function coreKill(deps: CoreInputDeps, b: { pane_id?: unknown, close_group?: unknown }) {
  const p = target(deps, b.pane_id)
  const list = b.close_group === true ? deps.panes().filter(x => x.workspace === p.workspace && x.coreAddress) : [p]
  try {
    for (const x of list) {
      const kill = () => deps.call('terminal.kill', { terminal: x.coreAddress }, 15000)
      await (deps.stop ? deps.stop(x.coreAddress!, kill) : kill())
    }
    return { ok: true }
  } catch (e) { failure(e) } finally { deps.refresh() }
}

// "Keep after restart": a kept terminal comes back as a shell when core restarts or loses it.
// terminal.list does not carry the flag, so it is read on demand with terminal.get.
export async function coreKeepGet(deps: CoreInputDeps, id: unknown) {
  const p = target(deps, id)
  try {
    const t = await deps.call<{ keep?: boolean }>('terminal.get', { terminal: p.coreAddress }, 5000)
    return { keep: t.keep === true }
  } catch (e) { failure(e) }
}

export async function coreKeepSet(deps: CoreInputDeps, b: { pane_id?: unknown, keep?: unknown }) {
  if (typeof b.keep !== 'boolean') throw new HerdrError('bad_keep', 'Invalid value')
  const p = target(deps, b.pane_id)
  try {
    await deps.call('terminal.keep', { terminal: p.coreAddress, keep: b.keep }, 5000)
    return { keep: b.keep }
  } catch (e) { failure(e) }
}
