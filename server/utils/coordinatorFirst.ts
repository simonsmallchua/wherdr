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
import { createHash } from 'node:crypto'
import { HerdrError } from './herdr'
import { programRuns, type CoreTerminal } from '../../shared/coreInventory'
import { sendFirstMessage, type CoreAdminDeps } from './coreCreate'
import { asksTrust } from './coreScreen'
import { userWroteTo } from './pmFinish'
import type { CoordinatorRecord, PmStore } from './pmStore'

export type FirstDeps = CoreAdminDeps & { store: FirstStore, startGapMs?: number, dialogWatchMs?: number }
// texts: never typed, so the next start gives them again. unsure: maybe given (a send herdr-core did not confirm, a command line never seen up), never given again: only looked for.
// sending: the first of the queued texts is being typed, since sentAt. unsureAt: when each unsure one was sent;
// at: for unsure ones, no later than the earliest (records saved before unsureAt).
export interface Undelivered { texts: string[], why: string, at: number, queued?: true, sending?: true, sentAt?: number, user?: true, unsure?: string[], unsureAt?: number[] }
// One message maybe typed at `at`.
export interface Attempt { text: string, at: number }
export const attempts = (u?: Undelivered): Attempt[] => (u?.unsure ?? []).map((text, i) => ({ text, at: u!.unsureAt?.[i] ?? u!.at }))
export type FirstStore = Pick<PmStore, 'coordinator' | 'coordinators' | 'saveCoordinator' | 'updateCoordinator' | 'logProject'>

const BY = 'wherdr'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const log = (deps: FirstDeps, key: string, text: string) => deps.store.logProject(key, { by: BY, text }).catch(() => {})

// The record of this conversation only: a later start replaced it otherwise. What an earlier send left unsure stays.
async function mark(deps: FirstDeps, key: string, address: string, undelivered?: Undelivered) {
  await deps.store.updateCoordinator(key, (rec) => {
    if (rec?.terminal !== address || (!undelivered && !rec.undelivered)) return null
    const { undelivered: old, ...rest } = rec
    const now = withUnsure(undelivered, [...attempts(undeliveredOf(rec)), ...attempts(undelivered)], old)
    return { ...rest, ...(now ? { undelivered: now } : {}) }
  })
}

// Still queued: what is left to type, kept on its record (a restart delivers it); sentAt: the first one's send is under way since then.
async function left(deps: FirstDeps, key: string, address: string, texts: string[], sentAt?: number) {
  await deps.store.updateCoordinator(key, (rec) => {
    if (rec?.terminal !== address || !rec.undelivered?.queued) return null
    const { sending: _, sentAt: __, ...u } = rec.undelivered
    return { ...rec, undelivered: { ...u, texts, ...(sentAt ? { sending: true as const, sentAt } : {}) } }
  })
}

// herdr-core gives a send no receipt: a line of the session's own conversation holding that exact message, dated since
// it was sent, is one, for one send only (the record's firstReceipts). Clock skew is not proof of delivery.
// A line that could be any of several identical sends confirms none. A conversation not read proves nothing either way.
const TAKEN_KEPT = 100
interface Line { id: string, text: string, ts: number }
async function userLines(deps: Pick<FirstDeps, 'chat' | 'panes'>, address: string | undefined, tries: Attempt[]): Promise<Line[]> {
  const pane = address && tries.length && deps.chat && deps.panes().find(p => p.coreAddress === address)
  if (!pane) return []
  const since = Math.min(...tries.map(t => t.at))
  const items = await deps.chat!(pane, since).catch(() => null)
  const wanted = new Set(tries.map(t => t.text.trim()))
  const lines: Line[] = []
  for (const item of items ?? []) {
    if (item.role !== 'user') continue
    const text = item.text.trim(), ts = Date.parse(item.ts ?? '')
    if (!wanted.has(text) || !(ts >= since)) continue
    lines.push({ id: `${ts}:${createHash('sha256').update(text).digest('hex').slice(0, 16)}`, text, ts })
  }
  return lines.sort((x, y) => x.ts - y.ts)
}

// For identical texts, take the earliest eligible line per attempt. A prefix is
// certain only if all its lines precede the next attempt, or every attempt has
// a line. Otherwise that next attempt could have produced the last match.
function proven(lines: Line[], tries: Attempt[], taken: string[] = []) {
  const used = new Map<string, number>()
  for (const id of taken) used.set(id, (used.get(id) ?? 0) + 1)
  const byText = new Map<string, Line[]>()
  for (const line of lines) {
    const n = used.get(line.id)
    if (n) { used.set(line.id, n - 1); continue }
    const group = byText.get(line.text)
    if (group) group.push(line)
    else byText.set(line.text, [line])
  }
  const found = new Map<Attempt, string>()
  for (const [text, group] of byText) {
    const sends = tries.filter(t => t.text.trim() === text).sort((a, b) => a.at - b.at)
    let matched = 0, certain = 0
    const ids: string[] = []
    for (const line of group) {
      if (matched === sends.length) break
      if (line.ts < sends[matched]!.at) continue
      ids.push(line.id)
      matched++
      if (matched === sends.length || line.ts < sends[matched]!.at) certain = matched
    }
    for (let i = 0; i < certain; i++) found.set(sends[i]!, ids[i]!)
  }
  return found
}
const keepTaken = (taken: string[] = [], ids: string[]) => [...taken, ...ids].slice(-TAKEN_KEPT)

// Every send a line of the record's conversation may come from: the unsure ones, the confirmed ones of the same words,
// and, unless the caller asks about it, the one under way.
function pending(rec: CoordinatorRecord | null, underWay = true): Attempt[] {
  const u = undeliveredOf(rec)
  return [...attempts(u), ...(rec?.firstSent ?? []), ...(underWay && u?.sending && u.texts.length ? [{ text: u.texts[0]!, at: u.sentAt ?? u.at }] : [])]
}

// A send herdr-core confirmed also has its line: kept while an identical one is unsure, which must not take it.
async function noteSent(deps: FirstDeps, key: string, address: string, sent: Attempt) {
  await deps.store.updateCoordinator(key, rec => (rec?.terminal === address && attempts(undeliveredOf(rec)).some(t => t.text.trim() === sent.text.trim())
    ? { ...rec, firstSent: [...(rec.firstSent ?? []), sent].slice(-TAKEN_KEPT) }
    : null))
}

// Did the send under way reach the conversation? Its line is then taken. Another terminal's record by now: not known.
async function received(deps: FirstDeps, key: string, address: string, attempt: Attempt) {
  const lines = await userLines(deps, address, [...pending(await deps.store.coordinator(key), false), attempt])
  if (!lines.length) return false
  let got = false
  await deps.store.updateCoordinator(key, (rec) => {
    if (rec?.terminal !== address) return null
    const id = proven(lines, [...pending(rec, false), attempt], rec.firstReceipts).get(attempt)
    got = !!id
    return id ? { ...rec, firstReceipts: keepTaken(rec.firstReceipts, [id]) } : null
  })
  return got
}

// What a record's start would still type: queued, not given up.
export const queuedFirst = (texts: string[], user = false, at = Date.now()): Undelivered => ({ texts, why: 'not typed yet', at, queued: true, ...(user ? { user } : {}) })

const ENDED = 'its session ended before it was ready'
const UNSURE = 'herdr-core did not confirm it was typed: check the conversation before sending it again'
// `u` with the unsure sends `tries`, kept from `old`; none of either: nothing is undelivered.
export function withUnsure(u: Undelivered | undefined, tries: Attempt[], old?: Undelivered): Undelivered | undefined {
  if (!tries.length) return u
  const now = u ?? { texts: [], why: UNSURE, at: old?.at ?? Date.now(), ...(old?.user ? { user: true as const } : {}) }
  // at: never later than the earliest unsure send, which its receipt is dated after.
  return { ...now, ...(old?.unsure ? { at: Math.min(now.at, old.at) } : {}), unsure: tries.map(t => t.text), unsureAt: tries.map(t => t.at) }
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
export async function deliverFirst(deps: FirstDeps, key: string, address: string, texts: string[], up: () => void = () => {}, inArgv = false, user = false, ranAt?: number): Promise<'sent' | 'failed'> {
  const limit = deps.queueWatchMs ?? 600_000
  const start = Date.now(), cap = start + (deps.dialogWatchMs ?? 30 * 60_000)
  let end = start + limit
  let i = 0, why = '', queued = false, toldDialog = false, sentAt = start, sending = false
  // The record says a send is under way before core is asked: a restart in between must not type it again.
  const marked: FirstDeps = { ...deps, call: (async (m, p, t) => {
    if (m === 'terminal.send') { sentAt = Date.now(); sending = true; await left(deps, key, address, texts.slice(i), sentAt) }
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
        if (sent === 'sent') await noteSent(deps, key, address, { text: texts[i]!, at: sentAt })
        else if (sent === 'uncertain' && await received(deps, key, address, { text: texts[i]!, at: sentAt })) sent = 'sent'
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
    if (inArgv) await noteSent(deps, key, address, { text: texts.join('\n\n'), at: ranAt ?? start })
    if (texts.length) await log(deps, key, `first message ${inArgv ? 'given at its start, its session is up' : 'sent'}${texts.length > 1 ? ` (${texts.length} messages)` : ''}`)
    await mark(deps, key, address)
    return 'sent'
  }
  if (!texts.length) return 'failed'
  await log(deps, key, `first message not delivered: ${why}`)
  // A command line went with the start: unless its session ended, one never seen ready may have it, as that one message.
  const unsure = inArgv ? (why === ENDED ? [] : [texts.join('\n\n')]) : why === UNSURE ? [texts[i]!] : []
  const untyped = inArgv ? (unsure.length ? [] : texts) : texts.slice(i + unsure.length)
  // A command line was given when its terminal was started (ranAt), before this watch.
  const at = inArgv ? ranAt ?? start : sentAt
  await mark(deps, key, address, withUnsure({ texts: untyped, why, at: unsure.length ? at : Date.now(), ...(user ? { user } : {}) }, unsure.map(text => ({ text, at }))))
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

// Looks for the unsure messages of `rec` in its conversation and clears those found there. The record is matched as
// it is once the conversation is read: one of another conversation by then is left alone. Returns how many stay unsure.
async function confirm(deps: FirstDeps, key: string, rec: CoordinatorRecord) {
  if (!undeliveredOf(rec)?.unsure?.length) return 0
  const lines = await userLines(deps, rec.terminal, pending(rec))
  let got = false, user = false
  if (lines.length) await deps.store.updateCoordinator(key, (f) => {
    const u = undeliveredOf(f)
    if (!f || f.terminal !== rec.terminal || !u || u.at !== rec.undelivered?.at) return null
    const all = pending(f), tries = all.slice(0, u.unsure?.length ?? 0)
    const found = proven(lines, all, f.firstReceipts), ids = tries.flatMap(t => found.get(t) ?? [])
    if (!ids.length) return null
    got = true
    user = !!u.user
    const { unsure: _, unsureAt: __, ...known } = u
    // Only untyped ones left: UNSURE on them would read as an older record's unsure one (undeliveredOf).
    const untyped = known.queued || known.texts.length ? { ...known, ...(known.why === UNSURE ? { why: 'not typed yet' } : {}) } : undefined
    const now = withUnsure(untyped, tries.filter(t => !found.has(t)), u)
    const { undelivered: ___, ...r } = f
    return { ...r, firstReceipts: keepTaken(f.firstReceipts, ids), ...(now ? { undelivered: now } : {}) }
  })
  if (got) {
    if (user) await userWroteTo(deps.store, rec.terminal).catch(() => {})
    await log(deps, key, 'first message found in its conversation')
  }
  return attempts(undeliveredOf(await deps.store.coordinator(key))).length
}

// Send again: the messages never typed, queued again to its running conversation; its
// session ended (or never came up): `restart` starts a new one, which takes them
// (startCoordinator replays a record's undelivered messages at any start). An unsure one is
// never typed again: its receipt is looked for, and it stays unconfirmed without one.
// One call at a time per coordinator: a second one shares its answer.
export interface Resent { queued: number, restarted?: true, unconfirmed?: number }
const resending = new Map<string, Promise<Resent>>()
export function resendFirst(deps: FirstDeps, key: string, restart: () => Promise<unknown>): Promise<Resent> {
  let run = resending.get(key)
  if (!run) resending.set(key, run = resend(deps, key, restart).finally(() => resending.delete(key)))
  return run
}

// Check delivery: only looks for the unsure messages' receipts. Never types, queues or starts anything, even when
// the record it was asked about has since been replaced by one with messages never typed.
export async function checkFirst(deps: FirstDeps, key: string): Promise<Resent> {
  const rec = await deps.store.coordinator(key)
  if (!rec || !undeliveredOf(rec)?.unsure?.length) throw new HerdrError('not_found', 'No first message waits to be checked')
  const unconfirmed = await confirm(deps, key, rec)
  return { queued: 0, ...(unconfirmed ? { unconfirmed } : {}) }
}

async function resend(deps: FirstDeps, key: string, restart: () => Promise<unknown>): Promise<Resent> {
  const rec = await deps.store.coordinator(key), was = undeliveredOf(rec)
  if (!rec || !was || was.queued) throw new HerdrError('not_found', 'No first message waits to be sent again')
  const unconfirmed = await confirm(deps, key, rec)
  const left = unconfirmed ? { unconfirmed } : {}
  const texts = was.texts
  if (!texts.length) return { queued: 0, ...left }
  if (!rec.terminal || !(await coordinatorRuns(deps, rec.terminal))) {
    await restart()
    return { restarted: true, queued: texts.length, ...left }
  }
  const claimed = await deps.store.updateCoordinator(key, (f) => {
    const u = undeliveredOf(f)
    return f && f.terminal === rec.terminal && u?.at === was.at && !u.queued
      ? { ...f, undelivered: withUnsure(queuedFirst(texts, was.user), attempts(u), u) }
      : null
  })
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
    const { queued: _, sending, sentAt, ...kept } = q
    if (rec.terminal && (t === undefined || programRuns(t))) {
      let texts = q.texts
      // Its send was under way: never typed again, unconfirmed without a receipt.
      if (sending && texts.length) {
        const first = { text: texts[0]!, at: sentAt ?? q.at }, got = await received(deps, rec.project, rec.terminal, first)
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
    const tries = [...attempts(q), ...first.map(text => ({ text, at: sentAt ?? q.at }))]
    await deps.store.saveCoordinator({ ...rec, undelivered: withUnsure({ ...kept, texts: q.texts.slice(first.length), why, at: Date.now() }, tries) })
  }
}
