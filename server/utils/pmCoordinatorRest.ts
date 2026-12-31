// A wake starts a stopped coordinator (or one never started, once its agent is
// chosen or its autopilot on), which stops again once there is nothing
// left to coordinate: wherdr's setting `stopWokenCoordinators`, or the
// project's own choice (stopsWoken; a workspace member's for a wake about its tasks). Off, a stopped one is
// left alone and its wakes wait for it. Only one started this way is stopped (`wokenBy` on its
// record): one the user started, wrote to or opened since stays up. Alfred is never
// one, nor a coordinator whose program cannot take its conversation up again.
// "Stop after … hours idle" (Autopilot.idleStop, off unless the user sets it) stops any of them, whoever started it, that
// long after the last message to it or visit of its conversation. Wakes do not count, and any later one starts it again.
import { randomUUID } from 'node:crypto'
import { GUARDED_PROGRAMS, MAIN, TOOL_GUARDED_PROGRAMS, canResume, defaultProjectProgram, type CoordinatorAgent } from '../../shared/pm/coordinator'
import { offeredAgents, offersAgents, readAgentOrder, readHiddenAgents } from '../../shared/agentList'
import { stopsWoken } from '../../shared/pm/autopilot'
import { programRuns, type CoreTerminal } from '../../shared/coreInventory'
import { resumesAfterRestart, type EndedTerminal } from '../../shared/pm/coordinatorResume'
import { answeredElsewhere, type Elsewhere } from '../../shared/pm/elsewhere'
import type { Project } from '../../shared/pm/project'
import { WAKE, enqueue, splitWakes, startingWake, wakesSettled } from '../../shared/pm/wakes'
import { isAgentMessage } from '../../shared/agentMessage'
import { asksIn } from '../../shared/questions'
import type { ChatItem, Pane } from '../../shared/types'
import { coreMachineConfigs, kindsOf, type CoreAdminDeps } from './coreCreate'
import type { CoordinatorRecord, PmStore } from './pmStore'
import { coordinatorUrls, isStarting, launchAlone, launchCoordinator, launchSettled, serverPort, type CoordinatorUrls } from './pmCoordinator'
import { coordinatorRuns, isGone } from './coordinatorFirst'
import { mayHaveReached } from './coreHeld'
import { HerdrError } from './herdr'
import { VISIT_EVERY_MS, talkOf, wasVisited } from './pmTalk'
import { readSettings } from './settings'
import { inTurn, lastInTurn, typingInto } from './terminalTurns'

// at: when it was started for `what`. terminal: the one it runs in. userAt: the
// record's at that moment (a later one: the user, or Alfred for them, came to
// it). up: its terminal's start when a restart took it up again since. projects: those the wake started it for.
// idle: it was stopped after its hours idle, whose clock goes on.
export interface WokenBy { what: string, at: number, terminal: string, userAt?: number, up?: number, projects?: string[], idle?: true }
type Deps = CoreAdminDeps & { store: PmStore }
type Coord = CoordinatorRecord
const BY = 'engine'
// Its machine cannot run it now: tried again at the next tick.
const TRANSIENT = ['unreachable', 'offline', 'busy']

// about: the projects of its wake (Wake.asked); one On is enough. A member that left the workspace counts as the coordinator's own.
function eligible(c: Coord, projects: Project[], setting: string | undefined, about: string[] = [c.project]) {
  // Never started: the user has at least chosen its agent or turned its autopilot on.
  if (c.project === MAIN || !(c.ran || c.agent || c.autopilot?.on) || !canResume((c.ran ?? c.agent)?.program ?? 'claude')) return false
  return about.some(k => stopsWoken(c.autopilot, setting, projects.find(p => p.key === k && p.workspace === c.project)))
}
// Unreadable settings: off, as before the setting existed.
const setting = async () => (await readSettings()).stopWokenCoordinators

// Does a wake about `project` reach this coordinator? It has run (stopped, the wake waits for it), or the wake may start it.
export async function hearsWakes(store: PmStore, key: string, project = key) {
  const c = await store.coordinator(key)
  return !!c && (!!c.terminal || eligible(c, await store.projects(), await setting(), [project]))
}

// Started by a wake and the user has not come to it since.
export const stillWoken = (c: Coord) => !!c.wokenBy && c.wokenBy.terminal === c.terminal && c.userAt === c.wokenBy.userAt && !wasVisited(c.wokenBy.terminal)

const unmark = (store: PmStore, key: string, terminal: string, more: Partial<Coord> = {}) => store.updateCoordinator(key, (f) => {
  if (f?.wokenBy?.terminal !== terminal) return null
  const { wokenBy: _, ...rest } = f
  return { ...rest, ...more }
})
const saveVisit = (store: PmStore, key: string, terminal: string, at: number) =>
  store.updateCoordinator(key, f => (f?.terminal === terminal && (f.visitedAt ?? 0) < at ? { ...f, visitedAt: at } : null))
// The user came to `terminal`: saved at once, since pmTalk.ts forgets it at a restart.
export async function visitedCoordinator(store: PmStore, terminal: string, at = Date.now()) {
  for (const c of await store.coordinators()) {
    if (c.autopilot?.idleStop && c.terminal === terminal) await saveVisit(store, c.project, terminal, at)
    if (c.wokenBy?.terminal === terminal) await unmark(store, c.project, terminal)
  }
}

// `terminal` ended at `at`: kept on its coordinator's record, the first time known (it replaces a guessed one, or a stop for idleness).
const noteEnd = (store: PmStore, key: string, { guessed, ...end }: NonNullable<Coord['rested']>) =>
  store.updateCoordinator(key, f => (f?.terminal === end.terminal && (f.rested?.terminal !== end.terminal || ((f.rested.guessed || f.rested.idle || f.rested.unread) && !guessed)) ? { ...f, rested: { ...end, ...(guessed ? { guessed } : {}) } } : null))
// The user's Stop in wherdr, once its terminal is ended: saved at once, before herdr-core may forget it.
export async function coordinatorStopped(store: PmStore, terminal: string, at = Date.now()) {
  for (const c of await store.coordinators()) if (c.terminal === terminal) await noteEnd(store, c.project, { terminal, at })
}
// While that Stop runs, no tick guesses when the terminal ended (a wake from before it would start it again).
// Terminal → how many run: two at once may close the same one.
const stopping = new Map<string, number>()
export async function stopTerminal(store: PmStore, terminal: string, kill: () => Promise<unknown>) {
  stopping.set(terminal, (stopping.get(terminal) ?? 0) + 1)
  try {
    await kill()
    await coordinatorStopped(store, terminal).catch(() => {})
  } finally {
    const left = stopping.get(terminal)! - 1
    left ? stopping.set(terminal, left) : stopping.delete(terminal)
  }
}

// Every tick, before its reasons: each coordinator whose terminal ended since the last one, and when (`rested`), saved
// so that what waited before never starts it again, whatever herdr-core still says of that terminal later.
// Not one a restart ended: it resumes by itself (pmCoordinatorResume.ts).
export async function noteStopped(deps: Deps, now: number) {
  const { store } = deps, live = new Set(deps.panes().map(p => p.coreAddress))
  await Promise.all((await store.coordinators()).map(async (c) => {
    const terminal = c.terminal
    if (!terminal || c.rested?.terminal === terminal || live.has(terminal) || isStarting(c.project)) return
    let at = now, guessed: true | undefined = true
    try {
      const t = await deps.call<EndedTerminal>('terminal.get', { terminal }, 3000)
      if (t?.state !== 'finished' || resumesAfterRestart(c, t)) return
      // May be after `now`, read before what the tick awaited; never in the future (another machine's clock).
      at = Math.min(Math.max(now, Date.now()), t.finished_ms ?? now)
      if (t.finished_ms !== undefined) guessed = undefined
    } catch (e) { if (!isGone(e)) return }
    if (!stopping.has(terminal)) await noteEnd(store, c.project, { terminal, at, guessed })
  }))
}

// Its conversation, for a start that brings a message: taken up again rather than a new one, unless the user chose another program since.
export const takenUp = (c: Coord | null | undefined) =>
  c?.terminal && c.ran && canResume(c.ran.program) && (!c.agent || c.agent.program === c.ran.program) ? { resume: true } : undefined

// How long a message waits for the ones its start still has to type.
const STARTING_MS = 30_000
async function firstTyped(deps: Deps, key: string, terminal: string) {
  const waits = async () => { const c = await deps.store.coordinator(key); return c?.terminal === terminal && !!c.undelivered?.queued }
  for (const end = Date.now() + STARTING_MS; await waits(); await new Promise(r => setTimeout(r, deps.pollMs ?? 500)))
    if (Date.now() >= end) throw new HerdrError('busy', 'The coordinator is still starting: nothing was sent. Try again in a moment.')
}

// `text` to the coordinator, whether it runs or not: typed, or given to its start ('started'). start: makes it, calling
// `check` once no other start or stop of it is under way: one that runs by then gets the text instead.
export async function sendOrStart(deps: Deps, key: string, text: string, start: (c: Coord | null, check: () => Promise<void>) => Promise<unknown>, before?: () => Promise<unknown>): Promise<'sent' | 'started'> {
  const runs = new Error('It runs')
  const check = async () => {
    const terminal = (await deps.store.coordinator(key))?.terminal
    if (terminal && await coordinatorRuns(deps, terminal)) throw runs
  }
  for (;;) {
    if (await sendToRunning(deps, key, text, before)) return 'sent'
    try { await start(await deps.store.coordinator(key), check); return 'started' }
    catch (e) { if (e !== runs) throw e }
  }
}

// The user's tap on a stopped one: its last conversation again. A start that came first is theirs too, never replaced.
export const resumeStopped = (deps: Deps, key: string, urls: CoordinatorUrls) => launchAlone(key, async () => {
  const terminal = (await deps.store.coordinator(key))?.terminal
  if (terminal && await coordinatorRuns(deps, terminal)) return { terminal }
  return launchCoordinator(deps, key, { resume: true }, urls, [])
})

// Types `text` into the coordinator while it runs; false: it does not, nothing was typed. A start or a stop under way is
// waited for, and one that ends while the text waits its turn is looked at again. before: run just before each try.
async function sendToRunning(deps: Deps, key: string, text: string, before?: () => Promise<unknown>): Promise<boolean> {
  for (;;) {
    await launchSettled(key)
    const terminal = (await deps.store.coordinator(key))?.terminal
    if (!terminal || !(await coordinatorRuns(deps, terminal))) return false
    await firstTyped(deps, key, terminal)
    try {
      await before?.()
      await deps.call('terminal.send', { terminal, text }, 30000)
      return true
    } catch (e) { if (mayHaveReached(e) || await coordinatorRuns(deps, terminal).catch(() => true)) throw e }
  }
}

// The agent its first start takes: the one its row shows (coordinatorAgent, app/composables/useAgentList.ts), the
// chosen one while offered, else the default among those installed on the reachable machines and not unchecked.
async function shownAgent(deps: Deps, own: CoordinatorAgent | undefined): Promise<CoordinatorAgent> {
  // The machines as the app gets them (config.get.ts): none listed, this one alone.
  const [s, machines] = await Promise.all([readSettings(), coreMachineConfigs(deps).catch(() => undefined)])
  const installed = machines ? machines.filter(m => offersAgents(m, !!m.online)).flatMap(m => m.kinds ?? []) : await kindsOf(deps).catch(() => [])
  const offered = offeredAgents(installed.length ? installed : [...GUARDED_PROGRAMS, ...TOOL_GUARDED_PROGRAMS], readHiddenAgents(s.hiddenAgents ?? null), readAgentOrder(s.agentOrder ?? null))
  if (own && offered.includes(own.program)) return own
  const program = defaultProjectProgram(offered)
  return program ? { program } : own ?? { program: 'claude' }
}

// Its coordinator is stopped and a wake that came since waits: started with its last
// conversation, once per wake (the user's Stop meanwhile is kept). The wake
// itself goes at a later tick, once it is idle. True: started.
export async function startForWake(deps: Deps, c: Coord, now: number): Promise<boolean> {
  const { store } = deps
  // When it stopped is not known yet (noteStopped), or whether it did (endAtRest): nothing starts it.
  if (isStarting(c.project) || (c.terminal && (c.rested?.terminal !== c.terminal || c.rested.unread))) return false
  const raw = await setting(), projects = await store.projects()
  // Stopped for idleness: any wake starts it, whatever is chosen for one the user stopped.
  const idle = (r: Coord) => r.project !== MAIN && !!r.rested?.idle && r.rested.terminal === r.terminal
  const waiting = async (r: Coord) => startingWake(await store.wakes(), c.project, now, r.rested?.at ?? 0, k => idle(r) || eligible(r, projects, raw, [k]))
  if (!(await waiting(c))) return false
  return launchAlone(c.project, async () => {
    // The user may have started it while this waited.
    const cur = await store.coordinator(c.project)
    if (!cur || cur.terminal !== c.terminal || cur.rested?.unread) return false
    const s = await waiting(cur)
    if (!s || !(await store.updateWake(s.wake.id, x => (x.started || x.endedAt !== undefined ? null : { ...x, started: true })))) return false
    const w = s.wake
    try {
      const agent = cur.ran ? { resume: true } : await shownAgent(deps, cur.agent)
      await launchCoordinator(deps, c.project, agent, coordinatorUrls(new URL(`http://127.0.0.1:${serverPort()}`)), [], { what: `wake ${w.id}`, at: now, projects: s.projects, ...(idle(cur) ? { idle: true as const } : {}) })
      await store.logProject(c.project, { by: BY, text: `started the ${cur.terminal ? 'stopped ' : ''}coordinator for wake ${w.id}` }).catch(() => {})
      return true
    } catch (e) {
      if (e instanceof HerdrError && TRANSIENT.includes(e.code)) await store.updateWake(w.id, ({ started: _, ...x }) => x)
      else await store.logProject(c.project, { by: BY, text: `could not start the ${cur.terminal ? 'stopped ' : ''}coordinator for wake ${w.id}: ${(e as Error).message}` }).catch(() => {})
      return false
    }
  })
}

// Does its conversation since `since` leave something to the user, or is it not
// read or not over (one of its last tool calls, several at once maybe, has no result)?
// A turn that only ran tools (an ack) leaves nothing. A card
// (choices, questions) is closed by what the user did on its task elsewhere, as in the conversation.
export function leftOpen(items: ChatItem[], since: number, elsewhere: readonly Elsewhere[] = []): boolean {
  const recent = items.filter(i => Date.parse(i.ts ?? '') >= since)
  if (!recent.some(i => i.role === 'assistant' || i.role === 'tool')) return true
  const words = recent.findLastIndex(i => i.role === 'assistant' || i.role === 'user' || isAgentMessage(i))
  if (recent.some((i, n) => n > words && i.toolPending)) return true
  return recent.some((i) => {
    if (i.role !== 'assistant') return false
    const { card, question } = asksIn(i.text)
    return question || (card && !answeredElsewhere(elsewhere, { text: i.text, at: Date.parse(i.ts!) }))
  })
}

// On its screen: at rest, nothing it asks, runs or waits for.
const quiet = (p: Pane | undefined) => !!p && (p.status === 'idle' || p.status === 'done')
  && !p.prompt && !p.pendingPrompt && !p.menu && !p.wait && !p.background && !p.queued?.length && !p.sending && !p.draft && !p.usageLimit && !p.restart
const calm = (deps: Deps, c: Coord) => !c.undelivered?.queued && !c.proposal && quiet(deps.panes().find(p => p.coreAddress === c.terminal))
// Its wakes are over and it proposes nothing.
const settled = async ({ store }: Deps, key: string) => wakesSettled(await store.wakes(), key) && !(await store.automations(key)).proposals?.some(p => !p.outcome)

// Terminal → since when it is seen at rest. In memory: a restart starts it again.
const restSince = new Map<string, number>()
const HOUR_MS = 3_600_000
// One kept up past its hours by something in its conversation is read again this much later.
const IDLE_AGAIN_MS = 10 * 60_000

// The last message to it that wherdr knows of; the turn of a wake's own start is none.
const messageAt = (c: Coord) => Math.max((stillWoken(c) ? 0 : c.userAt) ?? 0, c.heardAt ?? 0)
// What its hours idle count from: that message, a visit, or its start by the user.
const activeAt = (c: Coord) => Math.max(messageAt(c), c.wroteAt ?? 0, c.visitedAt ?? 0, (c.wokenBy ? 0 : c.since) ?? 0)
// When each message to it since `from` came, its wakes apart: the user's, or another agent's (`hc send`, or omp's own mail).
const heardIn = (items: ChatItem[], from: number) => items
  .filter(i => isAgentMessage(i) || (i.role === 'notice' && i.name === 'irc:incoming') || (i.role === 'user' && (!i.text || splitWakes(i.text).some(p => !p.wake))))
  .map(i => Date.parse(i.ts ?? '')).filter(at => at >= from)

// from: what was read of its conversation, `items`, starts there. still: does its record still allow the stop?
interface Ending { terminal: string, pane: Pane, from: number, items: ChatItem[], idle: boolean, still: (c: Coord) => boolean, log: string }
// Terminal → the stop under way, for its last read. In memory: after a restart of wherdr that read counts as unreadable.
const endings = new Map<string, Pick<Ending, 'from' | 'items' | 'log'> & { read: () => Promise<ChatItem[] | null | undefined> }>()
// It runs after all: no longer marked as stopped by wherdr.
const unmarkEnd = (store: PmStore, key: string, terminal: string) => {
  endings.delete(terminal)
  return store.updateCoordinator(key, (f) => {
    if (f?.rested?.terminal !== terminal || !(f.rested.idle || f.rested.unread)) return null
    const { rested: _, ...rest } = f
    return rest
  })
}

// Ends it, as Stop the coordinator does. No start of it runs meanwhile, and wherdr's own messages wait their turn: sent
// before, they keep it up; after, they go to the conversation taken up again (sendOrStart). An end herdr-core does not
// confirm now stays marked (`unread`), for a later tick.
const endAtRest = (deps: Deps, key: string, ending: Ending) => launchAlone(key, async (): Promise<End> => {
  const { store } = deps, { terminal, pane, from, items, idle, still, log } = ending, at = Date.now()
  const asked = await inTurn(terminal, async () => {
    // A new wake may have come during the reads; one that comes from here on finds it stopped, and starts it again.
    if (!(await settled(deps, key))) return false
    const t = await deps.call<CoreTerminal>('terminal.get', { terminal }, 3000).catch(() => null), status = typeof t?.status === 'string' ? t.status : t?.status?.state
    if (!programRuns(t) || (status !== 'idle' && status !== 'done')) return false
    // Said before the end, so that a restart of wherdr in between does not read it as the user's Stop. A pass that finds it running drops it.
    const last = await store.updateCoordinator(key, f => (f && still(f) ? { ...f, rested: { terminal, at, ...(idle ? { idle: true as const } : {}), unread: true } } : null))
    // The user may have come too: looked at last, nothing awaited between this and the stop.
    if (!last || !still(last) || !calm(deps, last) || !lastInTurn(terminal)) return false
    endings.set(terminal, { from, items, log, read: async () => deps.chat?.(pane, from) })
    return deps.call('terminal.kill', { terminal }, 15000).then(() => 'maybe' as const, e => (mayHaveReached(e) ? 'maybe' as const : 'refused' as const))
  }, 0)
  if (!asked) { await unmarkEnd(store, key, terminal); return 'no' }
  // All it took in is written once its program is gone.
  for (const until = Date.now() + 20 * (deps.pollMs ?? 500); ; await new Promise(r => setTimeout(r, deps.pollMs ?? 500))) {
    const runs = await stillRuns(deps, terminal)
    if (runs === false) return readAtEnd(deps, key, terminal)
    if (runs && asked === 'refused') { await unmarkEnd(store, key, terminal); return 'no' }
    if (Date.now() >= until) return 'no'
  }
})
// Undefined: herdr-core does not say.
const stillRuns = (deps: Deps, terminal: string) => coordinatorRuns(deps, terminal).catch(() => undefined)

// 'late': a message from outside wherdr came between the last look and the end; the wake that has it answered is saved.
type End = 'no' | 'ended' | 'late'
const LATE = 'A message may have come in just as wherdr stopped you: if the last one above has no answer yet, answer it now.'
// In launchAlone only, once its program is gone: what came in it since it was last read.
async function readAtEnd({ store }: Pick<Deps, 'store'>, key: string, terminal: string): Promise<End> {
  const c = await store.coordinator(key), e = endings.get(terminal)
  // Started again, or stopped by the user, since.
  if (c?.terminal !== terminal || !c.rested?.unread) { endings.delete(terminal); return 'no' }
  const after = await e?.read().catch(() => null)
  // Not readable: as if one had come, rather than a message left unanswered.
  const came = e && after ? heardIn(after, e.from) : [Date.now()]
  const late = !e || !after || came.length > heardIn(e.items, e.from).length
  await store.logProject(key, { by: BY, text: e?.log ?? 'stopped at rest' }).catch(() => {})
  if (late) await store.saveWakes([enqueue(await store.wakes(), key, [LATE], Date.now(), randomUUID().slice(0, 8), false, { kind: 'engine', projects: c.wokenBy?.projects })])
  await store.updateCoordinator(key, (f) => {
    if (f?.terminal !== terminal || !f.rested) return null
    const { wokenBy: _, rested: { unread: _u, ...rested }, ...rest } = f
    return { ...rest, rested, ...(late ? { heardAt: Math.max(...came) } : {}) }
  })
  endings.delete(terminal)
  return late ? 'late' : 'ended'
}
// In launchAlone only, before a start takes the conversation up again: a stop whose last read is still to do gets it
// now, and the wake it may save goes to that start. No answer from herdr-core refuses the start.
export async function settleEnd(deps: Deps, key: string) {
  const c = await deps.store.coordinator(key)
  if (c?.terminal && c.rested?.terminal === c.terminal && c.rested.unread && !(await coordinatorRuns(deps, c.terminal))) await readAtEnd(deps, key, c.terminal)
}

// Every tick, after the wakes went: those started by a wake and at rest for 2 min stop, and those past their hours idle.
export async function restCoordinators(deps: Deps, now: number): Promise<string[]> {
  const { store } = deps, stopped: string[] = []
  const some = (await store.coordinators()).filter(c => c.project !== MAIN && c.terminal && (c.wokenBy || c.autopilot?.idleStop || c.rested?.idle || c.rested?.unread))
  if (!some.length) return stopped
  const raw = await setting(), projects = await store.projects()
  const over = async (key: string, terminal: string, end: End) => {
    if (end === 'no') return
    restSince.delete(terminal)
    const cur = end === 'late' ? await store.coordinator(key) : null
    if (!cur || !(await startForWake(deps, cur, Date.now()))) stopped.push(key)
  }
  for (let c of some) {
    const key = c.project, terminal = c.terminal!
    if (typingInto(terminal) || isStarting(key)) { restSince.delete(terminal); continue }
    // Marked as stopped: its end may have failed (it runs), or be seen only now.
    if ((c.rested?.idle || c.rested?.unread) && c.rested.terminal === terminal) {
      const runs = await stillRuns(deps, terminal)
      if (runs === false && c.rested.unread) await over(key, terminal, await launchAlone(key, () => readAtEnd(deps, key, terminal)))
      if (!runs) continue
      c = await unmarkEnd(store, key, terminal) ?? c
    }
    if (c.wokenBy && !stillWoken(c)) c = await unmark(store, key, c.wokenBy.terminal) ?? c
    const by = c.wokenBy, hours = canResume(c.ran?.program ?? 'claude') ? c.autopilot?.idleStop : undefined
    // After a wake that did not find it stopped for idleness: wherdr's setting, or the project's choice.
    // With hours set, another message since that wake counts as in any conversation: the hours apply.
    let woken = by && !(hours && (by.idle || (c.heardAt ?? 0) >= by.at)) && eligible(c, projects, raw, by.projects) ? by : undefined
    const due = (r: Coord) => now - activeAt(r) >= hours! * HOUR_MS
    if (!woken && hours && talkOf([terminal], now).open && now - (c.visitedAt ?? 0) >= VISIT_EVERY_MS) c = await saveVisit(store, key, terminal, now) ?? c
    // Also when its terminal is gone (no pane): a restart may take it up again.
    if (!(woken || hours) || !calm(deps, c) || !(await settled(deps, key))) { restSince.delete(terminal); continue }
    const since = restSince.get(terminal)
    if (since === undefined) { restSince.set(terminal, now); continue }
    if (now - since < WAKE.IDLE_MS || !(woken || due(c))) continue
    // Its conversation, read only now: something open there is looked at again later.
    const pane = deps.panes().find(p => p.coreAddress === terminal)
    if (!pane) continue
    // No message known yet: its whole conversation, once.
    let from = woken ? woken.at : messageAt(c)
    const up = woken ? woken.up ?? woken.at : c.since ?? 0
    const [items, jobs] = await Promise.all([
      Promise.resolve(deps.chat?.(pane, from)).catch(() => null),
      Promise.resolve(deps.openJobs?.(pane, up)).catch(() => null),
    ])
    restSince.set(terminal, woken ? now : now + IDLE_AGAIN_MS - WAKE.IDLE_MS)
    if (!items || jobs !== 0) continue
    if (hours) {
      // One that came outside wherdr restarts the clock, and what was asked before it is answered.
      const heard = Math.max(0, ...heardIn(items, from))
      if (heard > from) {
        from = heard
        woken = undefined
        c = await store.updateCoordinator(key, f => (f?.terminal === terminal ? { ...f, heardAt: heard } : null)) ?? c
        if (!due(c)) continue
      }
    }
    if (leftOpen(items, from, c.elsewhere)) continue
    const still = woken
      ? stillWoken
      : (r: Coord) => r.terminal === terminal && r.autopilot?.idleStop === hours && due(r) && !talkOf([terminal]).open
    await over(key, terminal, await endAtRest(deps, key, { terminal, pane, from, items, idle: !woken, still, log: woken ? `stopped again after ${woken.what}: nothing to coordinate` : `stopped after ${hours} h idle` }))
  }
  return stopped
}
