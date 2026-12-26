// Several attempts at one task, side by side (shared/pm/attempts.ts): started from one
// commit read once, each placed and held for room on its own, each ended with its report.
// The task itself goes no further: choosing an attempt is what moves it on.
// What happens to one (its agent gone, its machine out of reach, blocked, paused) is that one's only.
import { dirname } from 'node:path'
import { ATTEMPTS, attemptAtWork, attemptNamed, attemptOfRun, attemptTask, attemptsText, openAttempts, racing, withAttempt, type Attempt, type AttemptKey } from '../../shared/pm/attempts'
import { coordinatorStartRefusal } from '../../shared/pm/autopilot'
import { byBoardOrder } from '../../shared/pm/boardOrder'
import { fileConflict } from '../../shared/pm/files'
import { isNoChange, parseNoChange } from '../../shared/pm/noChange'
import { CAUSE_TEXT } from '../../shared/pm/incident'
import { BLOCKED_ON_CMD, canTakeUp, isBlockedOn, parkOf, parseBlockedOn, resumeText as unblockedText, roomResumeText, type ParkResult } from '../../shared/pm/park'
import { IN_A_ROW_MS, interruptedWhy, loginRestartText, resumeText } from '../../shared/pm/recovery'
import { DONE_CMD } from '../../shared/pm/advance'
import { allowedMachines, cloneOn, type Project } from '../../shared/pm/project'
import { showIds } from '../../shared/pm/projectKey'
import { LABEL, specText, startBase, taskPlan, workerPlan, type LabelledTerminal, type Run, type Task } from '../../shared/pm/run'
import { initialState, onEvent } from '../../shared/pm/steps'
import { handoverText, notStarted, type Stopper } from '../../shared/pm/stop'
import { isPublic, leakText } from '../../shared/pm/visibility'
import type { Prefs, Template } from '../../shared/pm/workflow'
import { CoreError } from './core'
import { homeOf } from './coreCreate'
import { HerdrError } from './herdr'
import { checkAttemptBranch, inAttemptWorktree, placeAttempt, startCommit } from './pmAttempts'
import { attemptTerminal, ignoreAttemptEvent, wakeForAttempt } from './pmAttemptWaits'
import { filesNow, mergingOf, oneStart, runOn, startTask, type PmLaunchDeps, type StartOpts } from './pmLaunch'
import { atWork, forgetMemory, placesTaken, startingOn, workerStarting } from './pmMemory'
import { placeFor } from './pmPlace'
import { killTerminal } from './pmProcs'
import { attemptWaitsFor, backByCore } from './pmRecovery'
import { codexSession } from './pmRelease'
import { attemptAnswered } from './pmReply'
import { keptSession, lostNote, noteSession } from './pmSession'
import { endAgents } from './pmStop'
import { branchLeaks } from './pmVisibility'
import { namedAgents } from './settings'

function no(why: string): never { throw new HerdrError('refused', why) }

// Every observation of a live terminal expires when the attempt rests or changes agents.
const noteRun = ({ store }: PmLaunchDeps, run: Run, to: Partial<Attempt>, text: string) =>
  store.updateTask(run.task, t => (attemptOfRun(t, run) ? withAttempt(t, run.variant!, to) : null), { by: 'engine', text: `attempt ${run.variant!.toUpperCase()}: ${text}` })

// The attempts this task may start with, by the workflow and the tasks as they are now; else refused.
async function opening(task: Task, t: Template | null, p: Project | undefined, tasks: Task[], runs: Run[], merging: (t: Task) => boolean, named: Awaited<ReturnType<typeof namedAgents>>, count: number, prefs?: Prefs[]) {
  const max = t?.taskTypes[task.type]?.attempts, id = task.id
  if (!t || !p || !max) no(`Task type "${task.type}" does not allow attempts: its workflow sets no "attempts"`)
  if (!Number.isInteger(count) || count < 2 || count > max) no(`Task type "${task.type}" takes 2 to ${max} attempts`)
  if (task.kind === 'feature' || task.state !== 'todo' || task.attempts || !notStarted(task, runs)) no(`${id} is not a task still to start: attempts are asked for at its first start`)
  if (task.fromBranch) no(`${id} continues the branch ${task.fromBranch}: attempts start from one commit of the base`)
  const chain = coordinatorStartRefusal(undefined, task, tasks, runs, Date.now(), false)
  if (chain) no(chain)
  const plan = taskPlan(t, task, p), first = onEvent(plan, initialState(), { kind: 'start' }, Date.now()).state, step = plan[first.at]
  if (step?.holder !== 'worker' || step.ends !== 'report') no(`Task type "${task.type}" does not begin with a worker's step that ends with its report`)
  const same = fileConflict(task, tasks, merging, workerStarting)
  if (same) no(`${id} waits for ${same.task}: same files (${same.files.join(', ')})`)
  const agents: string[] = []
  const list = ATTEMPTS.slice(0, count).map((key, i): Attempt => {
    // Its own agent never runs with the model the task names for another one.
    const own = prefs ? { ...task.prefs, model: undefined, ...prefs[i] } : task.prefs, w = workerPlan(t, { ...task, prefs: own }, named)
    if ('reason' in w) no(`Attempt ${key.toUpperCase()}: ${w.reason}`)
    agents.push(`${key.toUpperCase()} ${w.agent ?? w.program} ${w.model}`)
    return { key, state: 'held', ...(own ? { prefs: own } : {}) }
  })
  const base = startBase(t, task, p).base ?? ''
  return { p, list, agents, base, ref: t.taskTypes[task.type]!.start ?? base, first }
}

// prefs: each attempt's agent and model, in order (none: the task's own for all).
export async function startAttempts(deps: PmLaunchDeps, id: string, who: Stopper, by: string, count: number, prefs?: Prefs[]): Promise<Task> {
  const { store } = deps
  if (who.who === 'coordinator' && who.wake) no('Attempts start only in a turn of the user, never in a wake')
  await oneStart(id, 'worker', async () => {
    const { task, t, p: project } = await store.taskWorkflow(id)
    if (!task) throw new HerdrError('not_found', 'Unknown task')
    const named = await namedAgents(), runs = await store.runs(), { tasks, merging } = await filesNow(store)
    const { p, ref } = await opening(task, t, project, tasks, runs, merging, named, count, prefs), why: string[] = []
    let from = ''
    for (const machine of allowedMachines(p)) {
      const r = await (async () => {
        const on = runOn(deps, { machine }), home = await homeOf(deps, on), repo = home && cloneOn(p, machine, home)
        return repo ? startCommit(deps, on, repo, ref) : { why: 'no clone of the project there' }
      })().catch((e: Error) => ({ why: e.message }))
      if ('commit' in r) { from = r.commit; break }
      why.push(r.why)
    }
    if (!from) no(why.join('; '))
    // Asked again at the write: the workflow and the other tasks may have changed while git was read.
    const saved = await store.updateTask(id, async (x, all, now) => {
      const o = await opening(x, await now.workflow(x.project), (await now.projects()).find(y => y.key === x.project), await all(), runs, await mergingOf({ readWorkflowSnapshot: fn => fn(now) }), named, count, prefs)
      if (o.ref !== ref) throw new HerdrError('busy', `The branch ${id} starts from changed meanwhile: try again`)
      const text = `started ${count} attempts from ${from.slice(0, 7)}: ${o.agents.join(', ')}`
      return { ...x, state: 'working', waiting: undefined, waitKind: undefined, held: undefined, sameFiles: undefined, machineWait: undefined, startWait: undefined, base: o.base, step: { ...o.first, told: o.first.since }, attempts: { from, at: Date.now(), by, list: o.list }, log: [...(x.log ?? []), { at: Date.now(), by, text }].slice(-200) }
    })
    if (!saved) throw new HerdrError('not_found', 'Unknown task')
  })
  await pass(deps, id)
  return (await store.task(id))!
}

// One attempt as the only worker of the task, for the ordinary start: what that start
// writes on the task goes to the attempt. Once it ended, was held again (a pause, a block, a login), or its task
// was stopped or archived, nothing is written and the start is over; an agent it had started ends.
// since: what the attempt rested on as this start began (Attempt.rest).
const starting = (t: Task | null | undefined, key: AttemptKey, since: number | undefined) => {
  const a = attemptAtWork(t, key)
  return a?.rest && a.rest.at !== since ? undefined : a
}
function attemptDeps(deps: PmLaunchDeps, was: Attempt): PmLaunchDeps {
  const { store } = deps, { key } = was, since = was.rest?.at
  let current = was.run, retry = false
  const view = (t: Task) => (racing(t) ? attemptTask(t, key) : t)
  const keep = async (t: Task, text?: string) => {
    const saved = await store.updateTask(t.id, (x) => {
      const a = starting(x, key, since)
      if (!a || a.run !== current) return null
      if (a.state === 'asks' && t.state === 'working' && a.run === t.run) return x
      const [why, ...output] = t.waiting?.split('\n') ?? []
      const state = t.state === 'working' ? 'working' : t.state === 'waiting' ? 'failed' : 'held'
      return withAttempt({ ...x, wsFiles: t.wsFiles, shotToken: t.shotToken }, key, {
        machine: t.machine, run: t.run, branch: t.branch, state, why,
        ...(retry ? { tried: true } : {}), ...(state === 'failed' ? { output: output.join('\n') || undefined } : {}),
        ...(a.run !== t.run ? { needsHuman: undefined, replied: undefined, away: undefined } : {}),
      })
    }, text ? { by: 'engine', text: `attempt ${key.toUpperCase()}: ${text}` } : undefined)
    if (!saved) return ended(t.id, key)
    current = t.run
    return view(saved)
  }
  return { ...deps, store: {
    ...store, saveTask: t => keep(t), logTask: (t, _by, text) => keep(t, text),
    // Written first, then looked at: a stop either sees this run and ends it, or is seen here.
    saveRun: async (r) => {
      await store.saveRun(r)
      if (r.state === 'starting') retry = r.attempt > 1
      if (r.state === 'ended' || starting(await store.task(r.task), key, since)) return
      await endRun(deps, r)
      ended(r.task, key)
    },
    task: async (id) => { const t = await store.task(id); return t && view(t) },
    taskWorkflow: async (id) => { const c = await store.taskWorkflow(id); return c.task ? { ...c, task: view(c.task) } : c },
  } }
}

const ended = (id: string, key: AttemptKey): never => no(`Attempt ${key.toUpperCase()} of ${id} has ended or waits: it does not start`)
// A run nothing waits for; its terminal not ended (its machine out of reach), it stays for the next tick.
async function endRun(deps: PmLaunchDeps, r: Run) {
  if (r.terminal) await killTerminal(deps, r.terminal).catch(async (e) => { if (!await over(deps, r)) throw e })
  await deps.store.updateRun(r.id, x => (x.state === 'ended' ? null : { ...x, state: 'ended', endedBy: x.endedBy ?? 'stopped' }))
}

const reached = (deps: PmLaunchDeps, machine: string) => !machine || deps.machines().some(m => m.key === machine && (m.local || m.status === 'online'))
// Its agent is over: only when herdr-core says so, never for a machine out of reach.
async function over(deps: PmLaunchDeps, r: Run) {
  if (!r.terminal) return r.state === 'ended' ? 'missing' : undefined
  if (!reached(deps, r.machine)) return
  const st = await deps.call<LabelledTerminal>('terminal.get', { terminal: r.terminal }, 3000)
    .catch(e => (e instanceof CoreError && e.kind === 'not_found' ? 'missing' as const : undefined))
  if (!st || st === 'missing') return st
  if (!attemptTerminal(await deps.store.install(), r, { ...st, address: st.address ?? r.terminal })) {
    const task = await deps.store.task(r.task)
    if (task) await ignoreAttemptEvent(deps.store, task, r, 'a terminal exit')
    return
  }
  if (r.state === 'ended') return st.state === 'finished' ? true : 'missing'
  return st.state === 'finished'
}

// Tasks whose attempts are looked at now: never two at once, a start may take minutes.
const passing = new Set<string>()
async function pass(deps: PmLaunchDeps, id: string) {
  if (passing.has(id)) return
  passing.add(id)
  try { await look(deps, id) } finally { passing.delete(id) }
}

async function look(deps: PmLaunchDeps, id: string) {
  const { store } = deps
  const runs = (await store.runs()).filter(r => r.task === id && r.variant), task = await store.task(id)
  if (!task || !racing(task)) return
  // Stopped: one whose start was under way ends too.
  if (task.stopped) return void (runs.some(r => r.state !== 'ended') && await endAgents(deps, task, 'stopped'))
  for (const a of task.attempts!.list) {
    // Over, or held (a login, a pause, a block), its agent still there: what ended it was cut short.
    if (a.state !== 'working' && a.state !== 'asks') {
      for (const r of runs.filter(x => x.variant === a.key && x.state !== 'ended')) {
        if (a.run === r.id && a.rest?.why === 'gone' && a.rest.cause !== 'login') continue
        await endRun(deps, r).catch(() => {})
      }
      continue
    }
    const r = runs.find(x => x.id === a.run)
    if (r) await lookAt(deps, a, r)
  }
  for (const { key } of task.attempts!.list) {
    const now = await store.task(id), a = now?.attempts?.list.find(x => x.key === key)
    if (!now || !racing(now) || now.stopped) return
    if (a?.state !== 'held') continue
    const d = attemptDeps(deps, a), last = a.run ? (await store.runs()).find(r => r.id === a.run) : undefined
    const waits = a.rest && last ? await resting(deps, now, a, last) : undefined
    if (waits === true) continue // herdr-core took its agent up again
    let { hold, on, started } = waits ? { hold: waits } : await inPlaceTurn(() => place(d, now, a))
    if (on !== undefined) {
      let again: Again | undefined
      try {
        again = a.rest && last ? await goingOn(deps, d, now, a, last) : undefined
        await startTask(d, id, { on, anyway: true, attempt: opts(deps, now, a), ...again?.opts })
      } catch (e) { hold = (e as Error).message } finally { started!() }
      if (again) await startedAgain(deps, id, a, again)
      forgetMemory(on)
      // Over, or held again, before it was recorded as at work: what it left ends too.
      if (!starting(await store.task(id), key, a.rest?.at)) {
        for (const r of (await store.runs()).filter(x => x.task === id && x.variant === key && x.state !== 'ended')) await endRun(deps, r).catch(() => {})
        continue
      }
    }
    if (hold && hold !== a.why) await store.updateTask(id, t => {
      const held = starting(t, key, a.rest?.at)
      return held?.state === 'held' && held.run === a.run ? withAttempt(t, key, { why: hold }) : null
    }, a.why ? undefined : { by: 'engine', text: `attempt ${key.toUpperCase()}: waits: ${hold}` })
  }
}

// One at work: its machine out of reach, it waits for it; its agent gone, it starts again once the cause is over
// (a crash, or no report: once ever; another cause: not again right after), else it has failed, with its last output.
async function lookAt(deps: PmLaunchDeps, a: Attempt, r: Run) {
  const { store } = deps
  if (r.state !== 'ended' && !reached(deps, r.machine)) {
    if (!a.away) await noteRun(deps, r, { away: true, why: `Waits for ${labelOf(deps, r.machine)} (offline)` }, 'its machine is offline: it waits for it')
    return
  }
  const gone = await over(deps, r)
  if (gone === undefined || (!gone && !a.away)) return
  const latest = (await store.incidents()).findLast(x => x.runs.includes(r.id))
  const i = latest?.id === r.recoveredIncident ? undefined : latest
  if (!gone) {
    if (i) await store.updateRun(r.id, x => x.state === 'ended' ? null : { ...x, recoveredIncident: i.id })
    await noteRun(deps, r, { away: undefined, why: undefined }, 'its machine is back: it goes on')
    return
  }
  const cause = i?.cause ?? 'unknown', now = Date.now()
  const crash = cause === 'killed' || cause === 'out-of-memory' || cause === 'unknown', what = i ? CAUSE_TEXT[cause] : 'its agent ended without a report'
  const again = crash ? !a.tried : !(a.back?.cause === cause && now - a.back.at < IN_A_ROW_MS)
  const output = !again && gone === true && r.terminal ? String((await deps.call<{ text?: string }>('terminal.read', { terminal: r.terminal, lines: 20 }, 3000).catch(() => null))?.text ?? '').trim().slice(-4000) : ''
  const saved = again
    ? await noteRun(deps, r, { state: 'held', rest: { why: 'gone', cause, ...(i ? { id: i.id } : {}), at: now }, ...(crash ? { tried: true } : {}) }, `its agent is gone (${what}): started again`)
    : await noteRun(deps, r, { state: 'failed', why: `its agent ended again: ${what}`, output: output || undefined }, `failed: its agent ended again (${what})`)
  if (!saved) return
  // Not after a restart of herdr-core: it may be taking that very terminal up again (resting).
  if (crash && gone === true && r.terminal && r.state !== 'ended') await killTerminal(deps, r.terminal).catch(() => {})
  await store.updateRun(r.id, x => (x.state === 'ended' ? null : { ...x, state: 'ended', endedBy: 'lost' }))
}

const labelOf = (deps: PmLaunchDeps, machine: string) => deps.machines().find(m => m.key === machine)?.label || machine || 'its machine'
// A paused one leaves its room to others first; without a taker, it goes on after this long.
const PAUSE_MS = 10 * 60_000

// Recheck the process itself before accepting its report or sending it the current spec.
async function inOwnTerminal(deps: PmLaunchDeps, run: Run) {
  if (!run.terminal) return false
  const install = await deps.store.install()
  const term = await deps.call<LabelledTerminal>('terminal.get', { terminal: run.terminal }, 3000)
  return term.state !== 'finished' && attemptTerminal(install, run, { ...term, address: term.address ?? run.terminal }) && inAttemptWorktree(run, term)
}

// What an attempt held after its agent ended still waits for, before it is placed; true: it is back at work already.
async function resting(deps: PmLaunchDeps, task: Task, a: Attempt, last: Run): Promise<string | true | undefined> {
  const { store } = deps, w = a.rest!
  if (w.why === 'blocked') return unblocked(await store.tasks(), await store.projects(), task, w) ? undefined : a.why ?? `Waits for ${w.on}: ${w.need}`
  if (w.why === 'paused') return Date.now() - w.at < PAUSE_MS ? a.why ?? `Paused for room on ${w.room}: ${w.need}` : undefined
  if (w.why !== 'gone') return
  const waits = await attemptWaitsFor(deps, w, last)
  if (waits) return waits
  const at = w.cause === 'login' ? undefined : await backByCore(deps, last)
  if (at === 'wait') return 'Waits for herdr-core to take its agent up again'
  if (!at) {
    // The hold was saved just before a restart interrupted the end of the run.
    if (last.state !== 'ended' && w.cause !== 'login') await store.updateRun(last.id, r => ({ ...r, state: 'ended', endedBy: 'lost' }))
    return
  }
  const why = await branchRefusal(deps, task, a, last)
  const resumed: Run = { ...last, terminal: at, state: 'running', endedBy: undefined, recoveredIncident: w.id ?? last.recoveredIncident }
  if (!why) {
    if (!await inOwnTerminal(deps, resumed)) return 'Waits for herdr-core to take its agent up again'
    // Make the worker a recipient of edits before reading the current spec. A restart here
    // leaves a protected recovery, not a stray running agent to kill.
    await store.saveRun(resumed)
    const projects = await store.projects(), fresh = await store.task(task.id)
    const held = attemptAtWork(fresh, a.key)
    if (!fresh || held?.run !== last.id || held.rest?.at !== w.at) {
      await endRun(deps, resumed)
      return true
    }
    const text = showIds(projects, `Continue with this task spec from your restart. Apply any later edits you receive over it:\n\n${fresh.title}\n\n${specText(fresh)}`)
    await deps.call('terminal.send', { terminal: at, text }, 30000)
  }
  const saved = await store.updateTask(task.id, t => {
    const held = attemptAtWork(t, a.key)
    if (held?.state !== 'held' || held.run !== last.id || held.rest?.why !== 'gone' || held.rest.at !== w.at) return null
    return withAttempt(t, a.key, why ? { state: 'failed', why } : { state: 'working', back: { cause: w.cause, ...(w.id ? { id: w.id } : {}), at: Date.now() } })
  }, { by: 'engine', text: `attempt ${a.key.toUpperCase()}: ${why ?? 'herdr-core took its agent up again: not started again'}` })
  if (why || !saved) await endRun(deps, resumed)
  return true
}

// What it is told once the task it waits for is done or gone; undefined: not yet.
const unblocked = (tasks: Task[], projects: Project[], task: Task, w: { on: string, need: string, at: number }) =>
  unblockedText({ ...task, after: w.on, parked: { on: w.on, need: w.need, at: w.at, before: [] } }, tasks, projects)

interface Again { opts: Pick<StartOpts, 'resume' | 'handover'>, note: string }
// How the agent of a held attempt goes on where the one before stopped: its conversation when it can be taken up
// again, else a note in its instructions. The user's own Start again is a new conversation.
async function goingOn(deps: PmLaunchDeps, d: PmLaunchDeps, task: Task, a: Attempt, last: Run): Promise<Again> {
  const { store } = deps, w = a.rest!, c = await store.taskWorkflow(task.id)
  const said = w.why === 'blocked' ? unblocked(await store.tasks(), await store.projects(), task, w)!
    : w.why === 'paused' ? roomResumeText({ on: last.machine, before: [], ...w })
      : w.why === 'again' ? undefined : w.cause === 'login' ? loginRestartText('worker') : resumeText(w, last.instructions)
  const kin: { session?: string, lost?: string } = !said ? {} : last.program === 'codex' ? { session: last.session ?? await codexSession(deps, last) } : last.program === 'claude' || last.program === 'omp' ? await keptSession(d, last) : {}
  const why = w.why === 'gone' ? interruptedWhy(w) : w.why === 'again' ? `this attempt had failed (${w.said}) and the user starts it again` : 'this attempt had to wait'
  const handover = handoverText({ ...task, stopped: { by: 'the engine', why, at: w.at } }, c.t ? taskPlan(c.t, task, c.p) : [], last.branch) + (said && !kin.session ? `\nWhat to do now:\n\n${said}\n` : '')
  const text = `Reread ${last.instructions} before continuing: the task may have changed while you were away.\n${said}`
  return { opts: { handover, ...(kin.session ? { resume: { session: kin.session, text, program: last.program, agent: last.agent, model: last.model } } : {}) }, note: `${kin.session ? ', its conversation taken up again' : ''}${lostNote(kin.lost)}` }
}

async function startedAgain(deps: PmLaunchDeps, id: string, was: Attempt, { note: how }: Again) {
  const w = was.rest!, a = attemptAtWork(await deps.store.task(id), was.key)
  if (!a || a.state === 'held' || a.run === was.run) return
  await deps.store.updateTask(id, t => (attemptAtWork(t, was.key)?.run === a.run ? withAttempt(t, was.key, w.why === 'gone' ? { back: { cause: w.cause, ...(w.id ? { id: w.id } : {}), at: Date.now() } } : {}) : null),
    { by: 'engine', text: `attempt ${was.key.toUpperCase()}: started again${w.why === 'gone' ? ` after its agent was gone (${w.cause})` : w.why === 'blocked' ? `: ${w.on} is over` : w.why === 'paused' ? ' after its pause' : ''}${how}` })
}

// A failed one again, asked by the user: a new agent on the work it left.
export async function startAgain(deps: PmLaunchDeps, id: string, key: unknown, who: Stopper, by: string): Promise<Task> {
  const { store } = deps
  if (who.who === 'coordinator' && who.wake) no('A failed attempt starts again only in a turn of the user, never in a wake')
  const saved = await store.updateTask(id, (t) => {
    const a = attemptNamed(t, key)
    if (typeof a === 'string') no(a)
    if (!racing(t)) no(`${id} is over: none of its attempts starts again`)
    if (t.stopped) no(`${id} is stopped: archive it`)
    if (a.state !== 'failed') no(`Attempt ${a.key.toUpperCase()} of ${id} has not failed: it is ${attemptsText({ attempts: { ...t.attempts!, list: [a] } }).slice(2)}`)
    return { ...withAttempt(t, a.key, { state: 'held', back: undefined, ...(a.run ? { rest: { why: 'again', said: a.why ?? 'its agent ended', at: Date.now() } } : {}) }), log: [...(t.log ?? []), { at: Date.now(), by, text: `attempt ${a.key.toUpperCase()}: started again after it failed` }].slice(-200) }
  })
  if (!saved) throw new HerdrError('not_found', 'Unknown task')
  await pass(deps, id)
  return (await store.task(id))!
}

// A task with attempts paused for room (task stop --for-room): one attempt only. A finished one whose agent is still
// there goes first; else the named one, or the one at work that started last, whose conversation can be taken up again.
export async function pauseAttempt(deps: PmLaunchDeps, task: Task, key: unknown, reason: string, by: string): Promise<Task> {
  const { store } = deps
  if (task.stopped) no(`${task.id} is stopped: it holds no room`)
  if (key !== undefined) { const a = attemptNamed(task, key); if (typeof a === 'string') no(a) }
  const live = (await store.runs()).filter(r => r.task === task.id && r.variant && r.state !== 'ended' && (key === undefined || r.variant === key))
  const done = live.find(r => !openAttempts(task).some(a => a.key === r.variant))
  if (done) {
    await endRun(deps, done)
    return store.logTask(task, by, `ended the agent of attempt ${done.variant!.toUpperCase()}, over already, to free room: ${reason}`)
  }
  const noted = await Promise.all(live.filter(r => r.terminal && attemptOfRun(task, r)?.state === 'working').map(r => noteSession(deps, r)))
  const r = noted.filter(canTakeUp).sort((x, y) => y.startedAt - x.startedAt)[0]
  if (!r) no(`No attempt of ${task.id} can be paused: only one at work, asking nothing, whose conversation can be taken up again later (Claude, omp). ${attemptsText(task)}`)
  const room = labelOf(deps, r.machine)
  const saved = await store.updateTask(task.id, t => (attemptOfRun(t, r)?.state === 'working' ? withAttempt(t, r.variant!, { state: 'held', rest: { why: 'paused', need: reason, room, at: Date.now() }, why: `Paused for room on ${room}: ${reason}` }) : null),
    { by, text: `paused attempt ${r.variant!.toUpperCase()} for room on ${room}: ${reason}` })
  if (!saved) throw new HerdrError('busy', `${task.id} changed meanwhile: try again`)
  await endRun(deps, r)
  return (await store.task(task.id))!
}

// Attempts are placed one after the other, whatever their task: each sees the place the one before took.
let turn: Promise<unknown> = Promise.resolve()
function inPlaceTurn<T>(fn: () => Promise<T>): Promise<T> {
  const mine = turn.then(fn)
  turn = mine.catch(() => {})
  return mine
}

// Where this attempt goes, its place there taken until `started` is called; else what it waits for.
async function place(d: PmLaunchDeps, task: Task, a: Attempt): Promise<{ hold: string, on?: string, started?: () => void }> {
  const workers = placesTaken.workers, placed = await placeFor(d, attemptTask(task, a.key), { starting: true })
  if ('hold' in placed) return { hold: placed.hold }
  const on = placed.machine
  // Too big for any machine, it runs anyway, but only where no other agent does.
  const beside = placed.anyway ? await atWork(d.store, on, true) : []
  if (beside.length) return { hold: beside.some(x => x.task === task.id) ? 'Waits for another attempt to end: no machine has room for two' : 'Waits for the agents at work to end: no machine has room for it beside them' }
  if (workers !== placesTaken.workers) return place(d, task, a) // a task's worker took a place meanwhile
  forgetMemory(on) // the next one is placed with this one counted
  return { hold: '', on, started: startingOn({ task: task.id, machine: on, agent: a.prefs?.agent ?? 'attempt', key: a.key }) }
}

const opts = (deps: PmLaunchDeps, task: Task, was: Attempt): NonNullable<StartOpts['attempt']> => ({
  key: was.key, tried: was.tried,
  atWork: async run => !!attemptOfRun(await deps.store.task(task.id), run),
  offline: async (run, predecessor) => {
    const why = `Waits for ${labelOf(deps, run.machine)} (offline)`
    const rest: Attempt['rest'] = predecessor ? { why: 'gone', cause: 'unknown', at: Date.now() } : was.rest
    await noteRun(deps, run, { state: 'held', run: predecessor ?? was.run, rest, why }, why)
  },
  place: async (on, repo, paths) => {
    const r = await placeAttempt(deps, on, repo, paths, task.attempts!.from)
    return 'env' in r ? { env: { ...r.env, WHERDR_ATTEMPT: was.key } } : r
  },
  text: instructions => [`## Attempt ${was.key.toUpperCase()} of ${task.attempts!.list.length}`, '',
    'Other agents make their own attempt at this same task now, each in its own folder; the user keeps one. Work alone, and change nothing outside this worktree: '
    + 'no push, no pull request, no deployment, no change to a shared service or its data, whatever the task or its step says.',
    ...(was.key === 'a' ? [] : [`Where a text names the task's folder \`tasks/${task.id}\`, yours is \`${dirname(instructions)}\`.`]), ''],
})

// A terminal's word that is not one attempt's current agent's: said on the task, and moves nothing.
export async function untied(deps: PmLaunchDeps, run: Run, said: string) {
  const text = `ignored a report (${said.slice(0, 100)}) from ${run.variant ? `an earlier agent of attempt ${run.variant.toUpperCase()}` : 'an agent of no attempt'} (run ${run.id}): it cannot be tied to one attempt`
  await deps.store.updateTask(run.task, t => t, { by: 'engine', text })
}

// Blocked on another task: this attempt only waits for it, the task is not parked. Undefined: it cannot wait (a
// repository no task covers has nothing to wait for), so it fails with what it said.
async function blockAttempt(deps: PmLaunchDeps, task: Task, run: Run, said: string): Promise<true | undefined> {
  const { store } = deps, projects = await store.projects(), key = run.variant!, asked = parseBlockedOn(said)
  const tell = (text: string) => deps.call('terminal.send', { terminal: run.terminal, text: showIds(projects, text) }, 30000)
  if (!asked) { await tell(`Not understood. Say it as: ${BLOCKED_ON_CMD}`); return true }
  const live = await noteSession(deps, run)
  let result: ParkResult | undefined
  const saved = await store.updateTask(task.id, async (t, all, now) => {
    if (!attemptOfRun(t, run)) return null
    const tasks = await all(), at = Date.now()
    result = parkOf(t, asked.on, asked.need, tasks, await now.projects(), at)
    if ('refused' in result) return null
    const on = result.park.parked!.on
    if (!tasks.some(x => x.id === on)) return null
    return withAttempt(t, key, { state: 'held', rest: { why: 'blocked', on, need: asked.need, at }, why: `Waits for ${on}: ${asked.need}` })
  }, { by: 'engine', text: `attempt ${key.toUpperCase()}: waits for ${asked.on}: ${asked.need}` })
  if (!result) { await untied(deps, run, said); return true }
  if ('refused' in result) {
    if (await noteRun(deps, run, {}, `blocked on ${asked.on}: refused. ${result.refused}`)) {
      if (result.wake) await wakeForAttempt(deps, task, key, result.wake)
      await tell(result.refused)
    }
    return true
  }
  if (!saved) return // a repository no task covers
  const on = result.park.parked!.on
  await wakeForAttempt(deps, task, key, `its agent waits for ${on}: ${asked.need}. It goes on by itself once ${on} is done; the other attempts go on now. If ${on} does not cover it, tell the user.`)
  await endRun(deps, live)
  return true
}

async function branchRefusal(deps: PmLaunchDeps, task: Task, a: Attempt, run: Run) {
  if (a.branch !== run.branch) return `Expected branch ${a.branch}, not ${run.branch}`
  return checkAttemptBranch(deps, runOn(deps, run), run, task)
}

// An attempt's agent reported: it ends, its work stays. The task's step does not move.
export async function endAttempt(deps: PmLaunchDeps, run: Run, said: string) {
  const { store } = deps, blocked = parseBlockedOn(said), ready = !isBlockedOn(said)
  const { task, p } = await store.taskWorkflow(run.task)
  const a = attemptOfRun(task, run)
  if (!a) return untied(deps, run, said)
  if (!await inOwnTerminal(deps, run)) {
    await ignoreAttemptEvent(store, task!, run, said)
    return false
  }
  if (!ready && await blockAttempt(deps, task!, run, said)) return
  if (ready) {
    const refusal = await branchRefusal(deps, task!, a, run)
    if (refusal) {
      if (await noteRun(deps, run, {}, `report refused: ${refusal}`))
        await deps.call('terminal.send', { terminal: run.terminal, text: `Report refused: ${refusal}. Check your worktree and branch before reporting again. If you cannot restore them safely, ask for help.` }, 30000)
      return
    }
  }
  // A public repository with no leak check of its own: scanned first, where this attempt works, as any worker's report.
  if (ready && p && isPublic(p)) {
    const leaks = await branchLeaks(deps, runOn(deps, run), run, task!.attempts!.from)
    if (leaks.length) {
      await deps.call('terminal.send', { terminal: run.terminal, text: showIds([p], `${leakText(leaks)}\n\nWhen done: ${DONE_CMD}`) }, 30000)
      return void await noteRun(deps, run, {}, `leak scan, ${leaks.length} finding(s)`)
    }
  }
  const r = await noteSession(deps, run) // readable only while it runs
  const why = ready ? isNoChange(said) ? `nothing to change: ${parseNoChange(said) ?? 'no reason given'}` : undefined : `blocked on ${blocked ? `${blocked.on}: ${blocked.need}` : 'something it does not name'}`
  // Said before its agent ends: a start still watching it does not take that end for a failure.
  if (!await noteRun(deps, run, { state: ready ? 'ready' : 'failed', why }, [ready ? 'ready' : 'failed', why].filter(Boolean).join(', '))) return untied(deps, run, said)
  await attemptAnswered(store, task!, a, why ?? 'it reported (see the task)', Date.now())
  await killTerminal(deps, r.terminal!)
  await store.saveRun({ ...r, state: 'ended', endedBy: ready ? 'released' : 'stopped', endedAt: Date.now() })
}

// Agents of attempts that ended before herdr-core said where they run (its answer to the launch was lost): found by
// their run's label, at whichever tick they show up, also after a restart of wherdr or once their machine is back.
export async function endLateAttempts(deps: PmLaunchDeps, terminals: LabelledTerminal[]) {
  const runs = await deps.store.runs()
  for (const x of terminals.filter(t => t.state !== 'finished')) {
    const run = runs.find(r => r.id === x.labels?.[LABEL.run])
    if (!run?.variant || run.state !== 'ended' || !attemptTerminal(await deps.store.install(), run, x)) continue
    const a = attemptAtWork(await deps.store.task(run.task), run.variant)
    // A kept terminal can respawn between ticks, before resting() gets to adopt it.
    if (a?.run === run.id && a.rest?.why === 'gone' && a.rest.cause !== 'login') continue
    await killTerminal(deps, x.address).then(() => { x.state = 'finished' }, () => {})
  }
}

// Every tick: attempts whose agent is gone, those that waited for room, and the end of the last one.
export async function attemptsTick(deps: PmLaunchDeps) {
  for (const { id } of (await deps.store.tasks()).filter(racing).sort(byBoardOrder)) await pass(deps, id).catch(() => {}) // tried again at the next tick
}
