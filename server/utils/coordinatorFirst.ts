// A coordinator's first messages (its start prompt, the first-start workflow proposal,
// card notes): typed one after another once its session is ready, however long it takes
// to start (bounded by queueWatchMs), never dropped silently. Each outcome goes to the
// project's log; one not delivered stays on its record (undelivered) so that the
// coordinator row and Alfred say so, with Send again (resendFirst). Typed ones wait on
// the record (undelivered, queued) until each is sent, so that a wherdr restart during
// the watch delivers what is left (resumeFirst) instead of losing them.
// Coordinators start one after another: each start waits until the one before is up
// (its first message typed or failed), at most startGapMs, so that several Claude
// sessions starting at once (the v2 import card) do not slow each other past the bound.
import { HerdrError } from './herdr'
import { programRuns, type CoreTerminal } from '../../shared/coreInventory'
import { sendFirstMessage, type CoreAdminDeps } from './coreCreate'
import { asksTrust } from './coreScreen'
import { userWroteTo } from './pmFinish'
import type { PmStore } from './pmStore'

export type FirstDeps = CoreAdminDeps & { store: FirstStore, startGapMs?: number, dialogWatchMs?: number }
// texts: never typed, so the next start gives them again. unsure: maybe given (a send herdr-core did not confirm, a command line never seen up), never given again: only looked for.
// sending: the first of the queued texts is being typed. at: for unsure ones, when the earliest was sent.
export interface Undelivered { texts: string[], why: string, at: number, queued?: true, sending?: true, user?: true, unsure?: string[] }
export type FirstStore = Pick<PmStore, 'coordinator' | 'coordinators' | 'saveCoordinator' | 'updateCoordinator' | 'logProject'>

const BY = 'wherdr'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const log = (deps: FirstDeps, key: string, text: string) => deps.store.logProject(key, { by: BY, text }).catch(() => {})

// The record of this conversation only: a later start replaced it otherwise. What an earlier send left unsure stays.
async function mark(deps: FirstDeps, key: string, address: string, undelivered?: Undelivered) {
  await deps.store.updateCoordinator(key, (rec) => {
    if (rec?.terminal !== address || (!undelivered && !rec.undelivered)) return null
    const { undelivered: old, ...rest } = rec
    const now = withUnsure(undelivered, [...(old?.unsure ?? []), ...(undelivered?.unsure ?? [])], old)
    return { ...rest, ...(now ? { undelivered: now } : {}) }
  })
}

// Still queued: what is left to type, kept on its record (a restart delivers it); sending: the first one's send is under way.
async function left(deps: FirstDeps, key: string, address: string, texts: string[], sending = false) {
  await deps.store.updateCoordinator(key, (rec) => {
    if (rec?.terminal !== address || !rec.undelivered?.queued) return null
    const { sending: _, ...u } = rec.undelivered
    return { ...rec, undelivered: { ...u, texts, ...(sending ? { sending: true as const } : {}) } }
  })
}

// herdr-core gives a send no receipt: the session's own conversation holding that exact message, dated since it was
// sent (a few seconds of another machine's clock allowed), is one. A conversation not read proves nothing either way.
const CLOCK_SKEW_MS = 5000
async function received(deps: Pick<FirstDeps, 'chat' | 'panes'>, address: string, text: string, since: number) {
  const pane = deps.chat && deps.panes().find(p => p.coreAddress === address)
  if (!pane) return false
  const items = await deps.chat!(pane, since - CLOCK_SKEW_MS).catch(() => null)
  return !!items?.some(i => i.role === 'user' && i.text.trim() === text.trim() && Date.parse(i.ts ?? '') >= since - CLOCK_SKEW_MS)
}

// What a record's start would still type: queued, not given up.
export const queuedFirst = (texts: string[], user = false, at = Date.now()): Undelivered => ({ texts, why: 'not typed yet', at, queued: true, ...(user ? { user } : {}) })

const ENDED = 'its session ended before it was ready'
const UNSURE = 'herdr-core did not confirm it was typed: check the conversation before sending it again'
// `u` with the unsure messages `unsure`, kept from `old`; none of either: nothing is undelivered.
export function withUnsure(u: Undelivered | undefined, unsure: string[], old?: Undelivered): Undelivered | undefined {
  if (!unsure.length) return u
  const now = u ?? { texts: [], why: UNSURE, at: old?.at ?? Date.now(), ...(old?.user ? { user: true as const } : {}) }
  // at: never later than the earliest unsure send, which its receipt is dated after.
  return { ...now, ...(old?.unsure ? { at: Math.min(now.at, old.at) } : {}), unsure }
}
// A record's, one saved before `unsure` existed included: its first message is the one not confirmed.
export const undeliveredOf = (rec?: { undelivered?: Undelivered } | null): Undelivered | undefined => {
  const u = rec?.undelivered
  return u?.why === UNSURE && !u.unsure ? { ...u, texts: u.texts.slice(1), unsure: u.texts.slice(0, 1) } : u
}
const WHY = { dialog: 'a dialog waits for an answer', installing: 'it is installing an update', skipped: 'not ready yet', unreachable: 'its machine does not answer' }
const statusOf = (t: { status?: string | { state?: string } | null }) => (typeof t.status === 'string' ? t.status : t.status?.state)

// up: called once with the first outcome (the session is up, or gone).
// inArgv: the messages went on its command line (a fresh Claude, Codex or omp): only watched
// until its session is up (idle or working), so that a start that never comes up says so.
// user: the user's own message or start is among them (pmFinish.ts).
// A terminal.get that fails (a timeout, the machine briefly unreachable) is retried.
// A question on its screen (core says blocked, or Claude's live trust box for the repository
// added with --add-dir, WHR-648) is the user's to answer: held past queueWatchMs while it
// waits, its log says so once, up to dialogWatchMs (WHR-659), then given up as any start.
// A screen that only looks like a dialog (a resumed conversation's text) holds nothing.
export async function deliverFirst(deps: FirstDeps, key: string, address: string, texts: string[], up: () => void = () => {}, inArgv = false, user = false): Promise<'sent' | 'failed'> {
  const limit = deps.queueWatchMs ?? 600_000
  const start = Date.now(), cap = start + (deps.dialogWatchMs ?? 30 * 60_000)
  let end = start + limit
  let i = 0, why = '', queued = false, toldDialog = false, sentAt = start, sending = false
  // The record says a send is under way before core is asked: a restart in between must not type it again.
  const marked: FirstDeps = { ...deps, call: (async (m, p, t) => {
    if (m === 'terminal.send') { sentAt = Date.now(); sending = true; await left(deps, key, address, texts.slice(i), true) }
    return deps.call(m, p, t)
  }) as FirstDeps['call'] }
  while (inArgv || i < texts.length) {
    let r: keyof typeof WHY | 'sent' = 'unreachable'
    const t = await deps.call<CoreTerminal>('terminal.get', { terminal: address }, 3000).catch(() => undefined)
    if (t !== undefined) {
      // Ended, or herdr-core restarted and kept only a shell: nothing is typed into it.
      if (!programRuns(t)) { why = ENDED; break }
      if (inArgv) {
        const s = statusOf(t)
        if (s === 'idle' || s === 'working') break
        const screen = s === 'blocked' ? '' : String((await deps.call<{ text?: string }>('terminal.read', { terminal: address, lines: 40 }, 3000).catch(() => null))?.text || '')
        r = s === 'blocked' || asksTrust(screen) ? 'dialog' : 'skipped'
      } else {
        const seen: { held?: boolean } = {}
        let sent = await sendFirstMessage(marked, address, texts[i]!, seen).catch(() => 'skipped' as const)
        if (sent === 'uncertain' && await received(deps, address, texts[i]!, sentAt)) sent = 'sent'
        if (sent === 'sent') { i++; up(); if (i < texts.length) await left(deps, key, address, texts.slice(i)); continue }
        // Maybe typed (core did not answer in time): never typed again.
        if (sent === 'uncertain') { why = UNSURE; break }
        r = sent === 'dialog' && !seen.held ? 'skipped' : sent
        // Core refused the send: nothing is under way.
        if (sending && sent === 'skipped') { sending = false; await left(deps, key, address, texts.slice(i)) }
      }
    }
    if (r === 'dialog') end = Math.max(end, Math.min(Date.now() + limit, cap))
    if (Date.now() >= end) { why = `it was not ready after ${Math.round((Date.now() - start) / 60_000)} min`; break }
    if (texts.length && (!queued || (r === 'dialog' && !toldDialog))) {
      const then = r === 'dialog' ? 'waits until it is answered' : inArgv ? 'given at its start, watched until its session is up' : 'typed once it is ready'
      await log(deps, key, `first message ${queued ? 'still queued' : 'queued'} (${WHY[r as keyof typeof WHY]}): ${then}`)
      queued = true
      toldDialog ||= r === 'dialog'
    }
    await sleep((deps.pollMs ?? 500) * 2)
  }
  up()
  if (user && (!why || why === UNSURE)) await userWroteTo(deps.store, address).catch(() => {})
  if (!why) {
    if (texts.length) await log(deps, key, `first message ${inArgv ? 'given at its start, its session is up' : 'sent'}${texts.length > 1 ? ` (${texts.length} messages)` : ''}`)
    await mark(deps, key, address)
    return 'sent'
  }
  if (!texts.length) return 'failed'
  await log(deps, key, `first message not delivered: ${why}`)
  // A command line went with the start: unless its session ended, one never seen ready may have it, as that one message.
  const unsure = inArgv ? (why === ENDED ? [] : [texts.join('\n\n')]) : why === UNSURE ? [texts[i]!] : []
  const untyped = inArgv ? (unsure.length ? [] : texts) : texts.slice(i + unsure.length)
  await mark(deps, key, address, withUnsure({ texts: untyped, why, at: unsure.length ? (inArgv ? start : sentAt) : Date.now(), ...(user ? { user } : {}) }, unsure))
  return 'failed'
}

// One start at a time: resolves once the start before is up (or after startGapMs);
// the caller calls the returned function once its own session is up.
let previous: Promise<void> = Promise.resolve()
export async function startTurn(deps: Pick<FirstDeps, 'startGapMs'>): Promise<() => void> {
  const before = previous
  let done!: () => void
  previous = new Promise<void>(r => (done = r))
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([before, new Promise<void>(r => (timer = setTimeout(r, deps.startGapMs ?? 20_000)))])
  clearTimeout(timer)
  return done
}

// herdr-core no longer knows the terminal.
export const isGone = (e: unknown) => /not.?found|unknown terminal/i.test(`${(e as { kind?: string }).kind} ${(e as Error).message}`)

// Does a coordinator's terminal run it? Only an ended or forgotten one is a no (a shell kept across a herdr-core
// restart is no coordinator): no answer is an error, never a reason to start a second one in its place.
export async function coordinatorRuns(deps: Pick<CoreAdminDeps, 'call'>, terminal: string) {
  try { return programRuns(await deps.call<CoreTerminal>('terminal.get', { terminal }, 3000)) }
  catch (e) {
    if (isGone(e)) return false
    throw new HerdrError('unreachable', 'The coordinator did not answer: nothing was sent. Try again in a moment.')
  }
}

// Send again: the messages never typed, queued again to its running conversation; its
// session ended (or never came up): `restart` starts a new one, which takes them
// (startCoordinator replays a record's undelivered messages at any start). An unsure one is
// never typed again: its receipt is looked for (Check delivery), and it stays unconfirmed
// without one. One call at a time per coordinator: a second one shares its answer.
export interface Resent { queued: number, restarted?: true, unconfirmed?: number }
const resending = new Map<string, Promise<Resent>>()
export function resendFirst(deps: FirstDeps, key: string, restart: () => Promise<unknown>): Promise<Resent> {
  let run = resending.get(key)
  if (!run) resending.set(key, run = resend(deps, key, restart).finally(() => resending.delete(key)))
  return run
}

async function resend(deps: FirstDeps, key: string, restart: () => Promise<unknown>): Promise<Resent> {
  const rec = await deps.store.coordinator(key), was = undeliveredOf(rec)
  if (!rec || !was || was.queued) throw new HerdrError('not_found', 'No first message waits to be sent again')
  const { unsure: sent = [], ...known } = was, unsure: string[] = []
  for (const text of sent) if (!rec.terminal || !(await received(deps, rec.terminal, text, was.at))) unsure.push(text)
  const got = sent.length - unsure.length
  const rest = withUnsure(was.texts.length ? known : undefined, unsure, was)
  if (got) {
    await deps.store.updateCoordinator(key, (f) => {
      if (!f || f.terminal !== rec.terminal || f.undelivered?.at !== was.at || f.undelivered.queued) return null
      const { undelivered: _, ...r } = f
      return { ...r, ...(rest ? { undelivered: rest } : {}) }
    })
    if (was.user) await userWroteTo(deps.store, rec.terminal).catch(() => {})
    await log(deps, key, 'first message found in its conversation')
  }
  const left = unsure.length ? { unconfirmed: unsure.length } : {}
  const texts = was.texts
  if (!texts.length) return { queued: 0, ...left }
  if (!rec.terminal || !(await coordinatorRuns(deps, rec.terminal))) {
    await restart()
    return { restarted: true, queued: texts.length, ...left }
  }
  const claimed = await deps.store.updateCoordinator(key, f => (f && f.terminal === rec.terminal && f.undelivered?.at === was.at && !f.undelivered.queued
    ? { ...f, undelivered: withUnsure(queuedFirst(texts, was.user), unsure, was) }
    : null))
  if (!claimed) throw new HerdrError('not_found', 'No first message waits to be sent again')
  void deliverFirst(deps, key, rec.terminal, texts, undefined, false, was.user)
  return { queued: texts.length, ...left }
}

// After a wherdr restart: first messages still queued are typed into their running
// conversation; its session gone, they are given up (logged, kept for Send again).
export async function resumeFirst(deps: CoreAdminDeps & { store: FirstStore }) {
  for (const rec of await deps.store.coordinators()) {
    const q = rec.undelivered
    if (!q?.queued) continue
    // A lookup that fails (a timeout, its machine briefly unreachable) is no ended session:
    // deliverFirst retries it within its bound, and records the outcome.
    const t = !rec.terminal ? null : await deps.call<CoreTerminal>('terminal.get', { terminal: rec.terminal }, 3000).catch(() => undefined)
    const { queued: _, sending, ...kept } = q
    if (rec.terminal && (t === undefined || programRuns(t))) {
      let texts = q.texts
      // Its send was under way: never typed again, unconfirmed without a receipt.
      if (sending && texts.length) {
        const first = texts[0]!, got = await received(deps, rec.terminal, first, q.at)
        texts = texts.slice(1)
        const unsure = got ? [] : [first]
        await mark(deps, rec.project, rec.terminal, withUnsure(texts.length ? queuedFirst(texts, q.user, q.at) : undefined, unsure, q))
        if (!got) await log(deps, rec.project, `first message not delivered: ${UNSURE}`)
        if (!texts.length) continue
      }
      void deliverFirst(deps, rec.project, rec.terminal, texts, undefined, false, q.user).catch(() => {})
      continue
    }
    const why = 'its session ended while wherdr restarted'
    await log(deps, rec.project, `first message given up: ${why}`)
    const first = sending ? q.texts.slice(0, 1) : []
    await deps.store.saveCoordinator({ ...rec, undelivered: withUnsure({ ...kept, texts: q.texts.slice(first.length), why, at: Date.now() }, [...(kept.unsure ?? []), ...first]) })
  }
}
