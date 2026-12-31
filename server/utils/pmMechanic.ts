// The engine's mechanical moves, every minute (server/plugins/pm.ts): for each
// working or waiting task, the facts (its PR and checks, its agent busy or not,
// a login back), then at most one move (shared/pm/mechanic.ts). A move is
// noted on the task before it runs, so it is never made twice. A move that
// tries to fix a block counts (shared/pm/selfFix.ts): past its tries, or with
// nothing left to try, the coordinator is woken once, with what was tried.
import { CODE, SCRIPT, errorText, guardAction, readPrInfo, taskGuards, type PrInfo } from '../../shared/pm/actions'
import { CATCH_UP_TRIES, catchUpGaveUp, ciOf, infraLog, nextMove, redCiText, type MechFacts, type Move } from '../../shared/pm/mechanic'
import { FIX_MOVE, blockOf, escalation, fixOf, mayTry, noteFix } from '../../shared/pm/selfFix'
import { addSkip, wakesFor } from '../../shared/pm/wakes'
import { MAIN } from '../../shared/pm/coordinator'
import { inMergeQueue, mergeAfterWake, mergeOrder, ordinal, queueOut } from '../../shared/pm/mergeQueue'
import { awaitsHolder, backToWork } from '../../shared/pm/blocked'
import { currentPrWait, observePrWait } from '../../shared/pm/agentWaiting'
import { explicitAgentWait } from '../../shared/agentWaiting'
import { lostToRestart } from '../../shared/coreInventory'
import { caughtUpSettled, onEvent, reviewedCommit, waitsToMerge, type PlannedStep, type StepEvent } from '../../shared/pm/steps'
import { taskRun, taskWorker } from '../../shared/pm/attempts'
import { LABEL, followsPr, isLoginPrompt, refusedModelOf, linkedMerge, linkedPr, prLink, taskPlan, trustKeys, waitOf, type LabelledTerminal, type Run, type Task } from '../../shared/pm/run'
import { agyTrustKeys } from './agyLaunch'
import { PATH_SETUP } from './coreCreate'
import { HerdrError } from './herdr'
import { CoreError } from './core'
import { actionShell, takeUpdate } from './pmActions'
import { actionRunning, prSeen, startAction } from './pmBoard'
import type { PmStore } from './pmStore'
import type { Pane } from '../../shared/types'
import { prNow, requiredChecks } from '../../shared/pm/board'
import { dueCorrection, exec, runOn, startTask, type PmLaunchDeps, launched } from './pmLaunch'
import { busyNext, busyQueue, coordinatorStartRefusal, keepsBusy, AUTOPILOT_STARTED, UNCONFIRMED } from '../../shared/pm/autopilot'
import { originOf, pacedStart, paceRefusal } from '../../shared/pm/pace'
import { holdStart, paceOf, pilotOf, placeFor, throttleFor } from './pmPlace'
import { coordinatorKey, handledBy, isWorkspace } from '../../shared/pm/workspace'
import { CHAIN_WAIT, chainState } from '../../shared/pm/advance'
import { repliedAnswered } from '../../shared/pm/elsewhere'
import { isResumeWait, resumeWait } from '../../shared/pm/recovery'
import { loginExpired, resumeInterrupted, wakeIncidents } from './pmRecovery'
import { advanceTick, sameTurn } from './pmAdvance'
import { forgetMemory } from './pmMemory'
import { samplePeaks } from './pmPeaks'
import { releaseIdle, reviveWorker, startQueuedRevive } from './pmRelease'
import { resumeParked } from './pmPark'
import { noteSessions } from './pmSession'
import { watchAgents } from './pmWatchdog'
import { startFileWaits, syncFiles } from './pmFiles'
import { agentBack, agentWaits, fixWatch, handToAgent, handedWatch, MACHINE_OFFLINE, MACHINE_PAUSED, retriesAction, roomWakeDue, type WorkerNow } from '../../shared/pm/release'
import { isRoomHold, waitsForRoom } from '../../shared/pm/placement'
import { isThrottleHold, throttleOf } from '../../shared/pm/throttle'
import { byBoardOrder } from '../../shared/pm/boardOrder'
import { resumeTask } from './pmStop'
import { stoppedText } from '../../shared/pm/stop'
import { reviveWeight, weightOf } from '../../shared/pm/weight'
import { isPaused, type Project } from '../../shared/pm/project'
import { noteStall } from './pmStall'
import { asksTrust } from './coreScreen'
import { askedQuestion } from './pmRead'
import { showIds, shownTaskId } from '../../shared/pm/projectKey'
import { killTerminal } from './pmProcs'
import { wakeCoordinators } from './pmWakes'
import { noteCannotFollow, noteTaskError, sentinelTick } from './pmSentinel'

export const LOGIN_SCRIPT = `export DISABLE_AUTOUPDATER=1; case $1 in claude) claude auth status;; codex) codex login status;; *) exit 2;; esac >/dev/null 2>&1`

const lastLine = (out: string) => out.trim().split('\n').pop()?.trim().slice(0, 300) || ''

const WAITS = { question: 'The agent asks a question', permission: 'The agent asks for a permission', auth: 'The agent is not logged in' } as const

// What each running agent waits for, from its terminal (wherdr.report label or
// a permission prompt): its task waits with that kind, and works again once it is gone.
const trusted = new Set<string>() // runs whose trust dialog the engine answered
const TRUST_WAIT = 'The agent asks whether to trust a folder: answer it in its conversation'

export async function syncWaits(deps: PmLaunchDeps) {
  const { store } = deps
  const install = await store.install()
  const { terminals } = await deps.call<{ terminals: (LabelledTerminal & { turn?: number, status?: { state?: string, msg?: string } })[] }>('terminal.list', { all: true, labels: { [LABEL.install]: install } }, 8000)
  const runs = await store.runs()
  const tasks = await store.tasks()
  // Runs at another trust box (a folder added with --add-dir, WHR-648): the user's to answer, their task waits.
  const trustAsked = new Set<string>()
  const trustedNow = new Set<string>()
  const asking = (r: Run) => tasks.some(t => t.run === r.id && t.waiting === TRUST_WAIT)
  // A new agent stopped on the folder trust dialog of its own worktree (no status yet; agy: blocked): "Yes".
  for (const run of runs.filter(r => r.terminal && r.state !== 'ended' && (Date.now() - r.startedAt < 10 * 60_000 || asking(r)))) {
    const term = terminals.find(x => x.address === run.terminal)
    if (!term || term.state === 'finished') continue
    const agy = run.program === 'agy'
    if (agy ? (run.role !== 'worker' && run.role !== 'reviewer') || term.status?.state !== 'blocked' || trusted.has(run.id) : term.status?.state) continue
    const screen = String((await deps.call<{ text?: string }>('terminal.read', { terminal: run.terminal, lines: agy ? 0 : 40 }, 3000).catch(() => null))?.text || '')
    const keys = agy ? agyTrustKeys(screen, run.worktree) : trusted.has(run.id) ? undefined : trustKeys(screen, run.worktree)
    if (!agy && !keys && asksTrust(screen)) trustAsked.add(run.id)
    if (!keys) continue
    trusted.add(run.id)
    await deps.call('terminal.keys', { terminal: run.terminal, keys }, 10000)
      .then(() => { if (agy) trustedNow.add(run.id) }, () => {})
    const task = await store.task(run.task)
    if (task) await store.logTask(task, 'engine', `trusted the task's worktree for the ${run.role} (${run.worktree})`)
  }
  for (const task of tasks) {
    const run = runs.find(r => r.id === task.run)
    // The blocked sample predates the keys we just sent for agy's trust menu.
    const term = run?.terminal && run.state !== 'ended' && !trustedNow.has(run.id) ? terminals.find(x => x.address === run.terminal) : undefined
    if (!term || term.state === 'finished') continue
    if (task.state === 'working' && await refusedModel(deps, task, run!)) continue
    const kind = waitOf(term) ?? (trustAsked.has(run!.id) ? 'permission' : undefined)
    // A login prompt, not a permission: one login incident for the machine's account, the task waits for the engine.
    if (kind === 'permission' && (task.state === 'working' || task.waitKind === 'permission')) {
      const screen = String((await deps.call<{ text?: string }>('terminal.read', { terminal: run!.terminal, lines: 10 }, 3000).catch(() => null))?.text || '')
      if (isLoginPrompt(`${term.status && typeof term.status === 'object' ? term.status.msg ?? '' : ''}\n${screen}`) && await loginExpired(deps, task, run!)) continue
    }
    // What herdr-core says is asked ("approve Bash: npm test"), else the kind.
    const msg = trustAsked.has(run!.id) ? TRUST_WAIT : typeof term.status === 'object' ? term.status?.msg?.trim().slice(0, 300) : undefined
    // A question carries its text, for the board and the coordinator's wake; it closes the mark of a direct reply (Task.replied).
    // A question waiting from before its whole message was kept: read once more.
    const asked = kind === 'question' && (task.state === 'working' || (task.waitKind === 'question' && !task.question)) ? await askedQuestion(deps, run!.terminal!) : undefined
    // Core counts a turn when it ends: a report made while the agent works belongs to the turn about to end.
    const waitOn = asked && term.turn !== undefined ? { terminal: run!.terminal!, turn: term.turn + (term.status?.state === 'working' ? 1 : 0) } : undefined
    // Each change is made on the task as it is now, and only if a stop, an
    // answer or an archive did not change it during the reads above.
    const set = (change: Partial<Task>) => store.updateTask(task.id, x => (sameWait(x, task) ? { ...x, ...change } : null))
    if (task.state === 'waiting' && task.waitKind === 'question' && kind === 'question' && asked && !task.question) { await set({ question: asked.full, waitOn, replied: repliedAnswered(task, 'question') }); continue }
    if (task.state === 'working' && kind) await set({ state: 'waiting', waiting: (kind === 'permission' && msg) || (asked ? `${WAITS.question}: ${asked.line}` : WAITS[kind]), waitKind: kind, question: asked?.full, waitAt: Date.now(), waitOn, ...(asked ? { replied: repliedAnswered(task, 'question') } : {}) })
    else if (!kind) await clearWait(store, task)
  }
}

// The agent's question or permission gone from its terminal: its task works
// again; the answered question gone, the next one wakes the coordinator again.
const goneWait = (task: Task): Partial<Task> | undefined =>
  task.state === 'waiting' && (task.waitKind === 'question' || task.waitKind === 'permission') ? { state: 'working', waiting: undefined, waitKind: undefined, waitAt: undefined, waitOn: undefined, answered: undefined, question: undefined }
    : task.answered && task.state === 'working' ? { answered: undefined } : undefined
const clearWait = async (store: PmStore, task: Task) => {
  const change = goneWait(task)
  if (change) await store.updateTask(task.id, x => (sameWait(x, task) ? { ...x, ...change } : null))
}

// The same clearing from the state the server already polls for the
// interface (state.ts: every 5 s and on core's events, so at once after an
// answer, a tell or a restart), without waiting for the engine's pass. Only
// clears: a wait is set by syncWaits. One pass at a time.
let clearing = false
export async function clearGoneWaits(store: PmStore, panes: Pick<Pane, 'coreAddress' | 'wait'>[]) {
  if (clearing) return
  clearing = true
  try {
    if (!(await store.enabled())) return
    const tasks = (await store.tasks()).filter(t => goneWait(t))
    if (!tasks.length) return
    const runs = await store.runs()
    for (const task of tasks) {
      const run = runs.find(r => r.id === task.run)
      const pane = run?.terminal && run.state !== 'ended' ? panes.find(p => p.coreAddress === run.terminal) : undefined
      if (pane && !pane.wait) await clearWait(store, task)
    }
  } finally { clearing = false }
}

// Nothing a wait depends on moved since `read`: its state, wait, stop, answer, question, run and step.
const sameWait = (fresh: Task, read: Task) => fresh.state === read.state && fresh.waitKind === read.waitKind && fresh.stopped?.at === read.stopped?.at
  && fresh.answered === read.answered && !!fresh.question === !!read.question && fresh.run === read.run && JSON.stringify(fresh.step) === JSON.stringify(read.step)

// A young agent that refused its model sits at its prompt without exiting, so
// the quick-exit retry never fires: the task waits with why, its coordinator
// woken once (none: the user's). No retry, the same model would be refused again.
const refused = new Set<string>() // runs already said to have refused their model
async function refusedModel(deps: PmLaunchDeps, task: Task, run: Run, now = Date.now()) {
  if (refused.has(run.id) || now - run.startedAt > 10 * 60_000) return false
  const screen = String((await deps.call<{ text?: string }>('terminal.read', { terminal: run.terminal, lines: 30 }, 3000).catch(() => null))?.text || '')
  const named = refusedModelOf(screen)
  if (named === undefined) return false
  refused.add(run.id)
  const model = named || run.model || 'its default model'
  const why = `The agent refused model ${model} (${run.program}): start it again with another model.`
  const woken = await wakeCoordinators(deps, task, showIds(await deps.store.projects(), `${task.id} (${task.title}): ${why}`), now)
  await deps.store.logTask({ ...task, state: 'waiting', waiting: why, waitKind: undefined }, 'engine', `${why} ${woken.length ? `Woke ${woken.join(' and ')}.` : 'In Your turn.'}`)
  return true
}

// A task with "after" starts once those tasks are done, within its
// coordinator's autopilot limits and hours (one per tick and project): the
// order is the user's. One of them failed or stopped: it waits for the user, with why.
// Started another way meanwhile (the user, the coordinator): the engine's own start is dropped, not logged as a failure.
const startedElsewhere = (e: Error) => e instanceof HerdrError && e.code === 'busy'

// One project's starts failing (its workflow unreadable, ...): said once in its
// log, and the other projects' starts go on.
async function perProject(store: PmLaunchDeps['store'], key: string, fn: () => Promise<unknown>) {
  try { await fn() } catch (e) {
    const text = `could not start its tasks: ${e instanceof Error ? e.message : String(e)}`
    const log = await store.projectLog(key).catch(() => [])
    if (log.at(-1)?.text !== text) await store.logProject(key, { by: 'engine', text }).catch(() => {})
  }
}

export async function startChained(deps: PmLaunchDeps, now = Date.now()) {
  const { store } = deps
  const tasks = await store.tasks(), started: string[] = [], projects = await store.projects()
  for (const t of tasks.filter(x => x.after && !x.step?.started && !x.recovery?.waits)) {
    const c = chainState(t, tasks, projects)
    const held = c && c !== 'go' && 'wait' in c ? c.wait : undefined
    // One before it is resumed by the engine after an incident: it waits quietly, still to do.
    const quiet = c && c !== 'go' && 'resumes' in c ? resumeWait(c.resumes) : undefined
    let patch: Partial<Task> | undefined, text: string | undefined
    if (t.state === 'todo' && held) {
      patch = { state: 'waiting', waiting: held }
      text = held
    // Held by its chain, and the task before it goes on again: to do, the engine starts it once that one is done.
    } else if (t.state === 'waiting' && !held && t.waiting?.includes(CHAIN_WAIT)) {
      patch = { state: 'todo', waiting: undefined, held: quiet }
      text = 'to do again: the tasks before it go on'
    } else if (t.state === 'todo' && quiet && t.held !== quiet) patch = { held: quiet }
    else if (t.state === 'todo' && !quiet && isResumeWait(t.held)) patch = { held: undefined }
    // This pass does not need the workflow; write onto the current row in case its type was renamed.
    if (patch) await store.updateTask(t.id, x => x.after === t.after && !x.step?.started && x.state === t.state
      && x.waiting === t.waiting && x.held === t.held ? { ...x, ...patch } : null, text ? { by: 'engine', text } : undefined)
  }
  const machines = new Set<string>() // one start per machine and tick: the next reading counts the new agent
  for (const p of projects) await perProject(store, p.key, () => store.withWorkflowPlan(p.key, async () => {
    // A member's: its workspace's autopilot, whose limits count all its projects' tasks.
    // Runs read again: a member started above counts in its workspace's limits.
    const { ap, all, holds } = await pilotOf(store, projects, p.key), runs = await store.runs()
    const mine = all.filter(t => t.project === p.key)
    // A chain the coordinator or an automation made is automatic work: held by the pace.
    let next: typeof mine[number] | undefined, pace: Awaited<ReturnType<typeof paceOf>> | undefined
    const chain = mine.filter(x => x.after && x.state === 'todo' && !x.sameFiles && !x.step?.started && !x.recovery?.waits && x.startWait?.kind !== 'manual')
    if (throttleOf(p) !== undefined) chain.sort(byBoardOrder)
    for (const t of chain) {
      pace = pacedStart(t, 'engine') ? await paceOf(store, p, t, now) : undefined
      const why = coordinatorStartRefusal(ap, t, all, runs, now, false, { pace: pace?.verdict, engine: true, holds })
      if (!why) { next = t; break }
      // Held by the autopilot's limits, hours or pace: why, on its card.
      if (t.held !== why) await store.updateTask(t.id, x => (x.state === 'todo' && x.held !== why ? { ...x, held: why } : null))
    }
    if (!next) return
    // No room on any allowed machine: held, with why on its card, until a later tick finds room.
    const placed = await placeFor(deps, next, { waits: pace?.waits })
    if ('hold' in placed) { if (next.held !== placed.hold) await store.logTask({ ...next, held: placed.hold }, 'engine', placed.hold); return }
    if (machines.has(placed.machine)) return
    machines.add(placed.machine)
    forgetMemory(placed.machine)
    const r = await startTask(deps, next.id, { on: placed.machine }).catch((e: Error) => startedElsewhere(e) ? null : ({ ...next, state: 'waiting' as const, waiting: e.message }))
    if (!r) return
    if (!r.sameFiles) await store.logTask((await store.task(next.id))!, 'engine', r.state === 'working' ? `started: ${next.after} done` : `could not start after ${next.after}: ${r.waiting ?? r.held ?? ''}`)
    started.push(next.id)
  }))
  return started
}

// Explicit starts, wakes and automation held by placement, in board order.
// Chains, Keep the board busy, recovery, parked and reviewer restarts have
// their own passes. Each remaining start holds to its original limits.
const heldStart = (t: Task) => t.state === 'todo' && !!t.held && !t.step?.done && !t.sameFiles && (!t.after || !!t.step?.started || t.startWait?.kind === 'manual')
  && !t.recovery?.waits && t.startWait?.kind !== 'busy' && t.startWait?.kind !== 'reviewer'
  && !(t.startWait?.kind === 'revive' && (t.parked || t.startWait.parked))

export async function startHeld(deps: PmLaunchDeps, now = Date.now()) {
  const { store } = deps
  const projects = await store.projects(), started: string[] = [], machines = new Set<string>()
  for (const pick of (await store.tasks()).filter(heldStart).sort(byBoardOrder)) await perProject(store, pick.project, () => store.withWorkflowPlan(pick.project, async () => {
    const t = await store.task(pick.id)
    if (!t || t.project !== pick.project || !heldStart(t)) return
    const p = projects.find(x => x.key === t.project)
    if (!p) return
    if (t.startWait?.kind === 'revive') {
      const on = t.machine ?? p.machine
      if (machines.has(on)) return
      const revived = await startQueuedRevive(deps, t, false, true)
      if (revived?.state === 'working') { machines.add(on); started.push(t.id) }
      return
    }
    // An already authorized start only waits for an eligible machine ('' is a machine key).
    const authorized = t.machineWait !== undefined, manual = t.startWait?.kind === 'manual' ? t.startWait : undefined
    if (manual && t.after && !t.step?.started && chainState(t, await store.tasks(), projects) !== 'go') return
    const pace = !manual && pacedStart(t, 'wake') ? await paceOf(store, p, t, now) : undefined
    const why = authorized ? undefined : originOf(t) === 'automation' ? paceRefusal(pace?.verdict)
      : await Promise.all([pilotOf(store, projects, p.key), store.runs()]).then(([o, runs]) =>
        coordinatorStartRefusal(o.ap, t, o.all, runs, now, true, { pace: pace?.verdict, holds: o.holds }))
    if (why && /autopilot on/.test(why)) {
      await store.logTask({ ...t, held: undefined, ...(t.stopped ? { state: 'waiting' as const, waiting: stoppedText(t.stopped) } : {}) }, 'engine', `no longer held: ${why}`)
      return
    }
    const placed = why ? { hold: `Waits: ${why}` } : await placeFor(deps, t, { waits: pace?.waits })
    // A manual start queued by the throttle may still override ordinary room,
    // but not a machine that is offline, no longer eligible, or still throttled.
    const on = 'machine' in placed ? placed.machine : manual && 'best' in placed && isRoomHold(placed.hold) ? placed.best : undefined
    if (on === undefined) {
      if ('hold' in placed && placed.hold !== t.held) {
        if (authorized && !manual && isThrottleHold(placed.hold)) await holdStart(store, t, 'engine', placed.hold, { retry: t.machineWait })
        else await store.saveTask({ ...t, held: placed.hold })
      }
      return
    }
    if (machines.has(on)) return
    machines.add(on)
    forgetMemory(on)
    const continueTask = t.stopped || (manual && t.parked?.room)
    const r = await (continueTask
      ? resumeTask(deps, t.id, 'continue', authorized ? { who: 'user' } : { who: 'coordinator', wake: true }, 'engine', true)
      : startTask(deps, t.id, { on, ...(manual?.anyway ? { anyway: true } : {}) }))
      .catch((e: Error) => startedElsewhere(e) ? null : ({ ...t, state: 'waiting' as const, waiting: e.message }))
    if (!r) return
    if (!r.sameFiles) await store.logTask((await store.task(t.id))!, 'engine', r.state === 'working' ? (manual ? 'started: a machine is under the throttle' : authorized ? 'started: a machine is back' : t.autopilot && !(await launched(store, r)) ? UNCONFIRMED : AUTOPILOT_STARTED.room) : `could not start: ${r.waiting ?? r.held ?? ''}`)
    started.push(t.id)
  }))
  return started
}

const terminalStatus = (t: LabelledTerminal | null) => typeof t?.status === 'string' ? t.status : t?.status?.state

// The worker fixing a failed step action (release.ts fixWatch): its quiet
// time kept; stopped or ended without its report, the step is the user's again.
async function noteFixWork(deps: PmLaunchDeps, task: Task, plan: PlannedStep[], run: Run, now: number): Promise<Task> {
  if (!task.step || !retriesAction(plan, task.step)) return task
  let status: Parameters<typeof fixWatch>[2] = 'gone'
  if (run.terminal && run.state !== 'ended') {
    const st = await deps.call<LabelledTerminal>('terminal.get', { terminal: run.terminal }, 3000).catch(() => null)
    const s = terminalStatus(st)
    status = !st ? undefined : st.state === 'finished' || lostToRestart(st) ? 'gone'
      : explicitAgentWait(st, now) ? 'working' : s === 'idle' || s === 'done' ? 'idle' : 'working'
  }
  const step = fixWatch(plan, task.step, status, now)
  if (!step) return task
  return step.yourTurn ? deps.store.logTask({ ...task, step }, 'engine', step.yourTurn.badge) : deps.store.saveTask({ ...task, step })
}

// The task's worker as this pass sees it; undefined: unknown (unread, still
// starting, the task stopped by the user). Ended on a machine paused for its project:
// 'paused'. Stopped, then the task started again (its step held by no agent): gone.
async function workerNow(deps: PmLaunchDeps, run: Run): Promise<WorkerNow | undefined> {
  const task = await deps.store.task(run.task)
  const gone = async () => {
    const p = (await deps.store.projects()).find(x => x.key === task?.project)
    return p && isPaused(p, run.machine) ? 'paused' as const : 'gone' as const
  }
  if (run.state === 'ended') return run.endedBy === 'stopped' && (!task || task.stopped) ? undefined : gone()
  const m = deps.machines().find(x => x.key === run.machine)
  if (m && !m.local && m.status !== 'online') return 'offline'
  if (!run.terminal) return
  const st = await deps.call<{ state?: string }>('terminal.get', { terminal: run.terminal }, 3000)
    .catch((e: unknown) => (e instanceof CoreError && e.kind === 'not_found' ? { state: 'finished' } : null))
  return !st ? undefined : st.state === 'finished' ? gone() : 'alive'
}

// Work the engine handed the worker (handedWatch): its worker ended, started
// again with it; it cannot be, the step says why it waits and the
// coordinator is woken once (none: it is the user's).
async function noteHandedWork(deps: PmLaunchDeps, task: Task, plan: PlannedStep[], run: Run, now: number): Promise<Task> {
  const s = task.step
  if (!s?.agent || task.state !== 'working' || s.done || run.ending) return task
  const todo = handedWatch(plan, s, await workerNow(deps, run))
  if (!todo) return task
  if ('back' in todo) return deps.store.logTask({ ...task, step: agentWaits(s, undefined) }, 'engine', `${s.agent.kind}: the worker is back on it`)
  if ('waits' in todo) return handedWaits(deps, task, todo.waits, now)
  if (run.state !== 'ended') await deps.store.saveRun({ ...run, state: 'ended', endedBy: 'exit' })
  let hold: string | undefined
  await reviveWorker(deps, task.id, `${s.agent.kind}: its agent ended`, s.agent.text, h => { hold = h }, undefined, undefined, true)
  const fresh = (await deps.store.task(task.id))!
  if (isThrottleHold(hold)) return fresh
  if (hold) return handedWaits(deps, fresh, hold, now)
  if (!fresh.step?.agent) return fresh
  // Started (or not: the task waits with why): never started again for this work.
  const step = agentWaits(fresh.step, undefined)
  return deps.store.saveTask({ ...fresh, step: { ...step, agent: { ...step.agent!, revived: now } } })
}

// The user's Start the worker on a merge that waits on it (board.ts mergeStuck):
// the worker, started again in its worktree when it ended, gets the work the
// engine handed it, else the conflict or the red checks. The merge goes on once it is in.
export async function startWorkerFor(deps: PmLaunchDeps, id: string, by = 'user'): Promise<Task> {
  const { store } = deps
  const task = await store.task(id), s = task?.step
  const run = task && taskWorker(await store.runs(), task)
  if (!s?.started || s.done || !run) throw new HerdrError('not_found', 'The task has no merge waiting on its worker')
  const base = s.catchUp?.base
  const text = s.agent?.text ?? (base
    ? `The PR conflicts with ${base}. Merge origin/${base} into your branch, resolve the conflicts, commit, then stop: the engine pushes it.`
    : redCiText(['the PR'], task!.ci?.head ?? 'HEAD'))
  const kind = s.agent?.kind ?? (base ? 'catch-up' : 'ci-to-agent')
  if (await workerNow(deps, run) === 'alive') await deps.call('terminal.send', { terminal: run.terminal, text: showIds(await store.projects(), text) }, 30000)
  else {
    if (run.state !== 'ended') await store.saveRun({ ...run, state: 'ended', endedBy: 'exit' })
    let hold: string | undefined
    const started = await reviveWorker(deps, id, `${kind}: the ${by} started it`, text, h => { hold = h })
    if (started?.state === 'todo' && isThrottleHold(started.held)) {
      const step = handToAgent(started.step!, kind, s.agent?.head ?? s.catchUp?.from ?? task!.ci?.head, Date.now(), text)
      return store.saveTask({ ...started, step })
    }
    if (hold) throw new HerdrError('refused', `The worker cannot start now: ${hold}`)
    if (started?.state !== 'working') throw new HerdrError('refused', `The worker could not start: ${started?.waiting ?? 'unknown reason'}`)
  }
  const fresh = (await store.task(id))!
  const step = handToAgent(fresh.step!, kind, s.agent?.head ?? s.catchUp?.from ?? task!.ci?.head, Date.now(), text)
  return store.logTask({ ...fresh, step: { ...step, agent: { ...step.agent!, revived: Date.now() } } }, by, `${kind}: the ${by} started the worker with it`)
}

// The task's machine offline, or paused for its project: why it waits; undefined: up.
async function machineDown(deps: PmLaunchDeps, task: Task, run: Run) {
  const m = deps.machines().find(x => x.key === run.machine)
  if (m && !m.local && m.status !== 'online') return MACHINE_OFFLINE
  const p = (await deps.store.projects()).find(x => x.key === task.project)
  return p && isPaused(p, run.machine) ? MACHINE_PAUSED : undefined
}

// A wake the engine does not send: noted for each coordinator it would have woken (autopilot show); how many.
async function skipWake(deps: PmLaunchDeps, task: Task, why: string, now: number) {
  const { store } = deps
  const own = coordinatorKey(task.project, await store.projects()) // a member's: its workspace's
  const coords = new Map([[own, await store.coordinator(own)], [MAIN, await store.coordinator(MAIN)]])
  const keys = wakesFor([own, MAIN], k => coords.get(k) ?? undefined, now)
  for (const key of keys) {
    const c = coords.get(key)!, skips = addSkip(c.skips, { at: now, what: 'engine', why })
    if (skips) await store.saveCoordinator({ ...c, skips })
  }
  return keys.length
}

// The handed work waits for `why`: said on the step, the coordinator woken once (none: the user's).
// Waiting only for its machine (offline, paused): no wake; the engine starts the
// worker again with it once the machine is back, and wakes only if that fails
// (no coordinator to wake: the user's, as before). Waiting for room: no wake
// either, until it has lasted 30 minutes (roomWakeDue), then once.
async function handedWaits(deps: PmLaunchDeps, task: Task, why: string, now: number): Promise<Task> {
  const work = task.step!.agent!
  const room = waitsForRoom(why)
  if (work.waits === why && !(room && roomWakeDue(work, now))) return task
  if (why === MACHINE_OFFLINE || why === MACHINE_PAUSED) {
    const n = await skipWake(deps, task, showIds(await deps.store.projects(), `${task.id} (${task.title}): ${work.kind} handed to its worker, which ${why.toLowerCase()}.`), now)
    return deps.store.logTask({ ...task, step: agentWaits(task.step!, why, work.told ?? (n ? undefined : 'user'), now) }, 'engine', `${work.kind}: ${why}.${n ? ' No wake: the engine goes on once the machine is back.' : ' In Your turn.'}`)
  }
  const step = agentWaits(task.step!, why, work.told, now)
  if (room && !roomWakeDue(step.agent!, now)) {
    // Its numbers changed (free memory): saved, not logged again.
    return work.waits && waitsForRoom(work.waits) ? deps.store.saveTask({ ...task, step })
      : deps.store.logTask({ ...task, step }, 'engine', `${work.kind}: ${why}. The coordinator is woken if that lasts 30 minutes.`)
  }
  const cannot = room ? 'which has waited 30 minutes for room on its machine' : 'which cannot do it'
  const told = work.told ?? ((await wakeCoordinators(deps, task, showIds(await deps.store.projects(), `${task.id} (${task.title}): ${work.kind} was handed to its worker, ${cannot}: ${why}. \`wherdr pm tell ${task.id} "<what to do>" --fix ${work.kind === 'catch-up' ? 'base' : 'ci'} --reason "<why>"\` starts it again with it.`), now)).length ? 'coordinator' : 'user')
  const woke = work.told ? '' : told === 'coordinator' ? ' Woke its coordinator.' : ' In Your turn.'
  return deps.store.logTask({ ...task, step: agentWaits(task.step!, why, told, now) }, 'engine', `${work.kind}: ${why}.${woke}`)
}

// Keep the board busy (shared/pm/autopilot.ts busyNext): each project's next
// to-do task starts by itself while a machine it allows has room, within its
// autopilot's limits, hours and pace; no coordinator wake for it. One per
// project, one per machine and tick. Started another way meanwhile: dropped.
// A workspace's: one autopilot for it and its members, their tasks in board order.
export async function startNext(deps: PmLaunchDeps, now = Date.now()) {
  const { store } = deps
  const started: string[] = [], machines = new Set<string>(), projects = await store.projects()
  const queue = busyQueue(await store.tasks())
  for (const p of projects.filter(x => coordinatorKey(x.key, projects) === x.key)) await perProject(store, p.key, async () => {
    const scope = handledBy(p.key, projects)
    const first = queue.find(t => scope.some(x => x.key === t.project && !isWorkspace(x)))
    if (!first) return
    // The initial queue only picks a project to lease. Read the actual
    // dispatch candidate and every occupied slot again under that lease.
    await store.withWorkflowPlan(first.project, async () => {
      const { ap, all: mine, holds, held } = await pilotOf(store, projects, p.key)
      const task = busyQueue(mine)[0]
      if (!task || task.project !== first.project) return
      const clearThrottle = () => task.startWait?.kind === 'busy' && store.updateTask(task.id, t =>
        t.state === 'todo' && t.startWait?.kind === 'busy' ? { ...t, held: undefined, startWait: undefined } : null)
      if (!keepsBusy(ap)) { await clearThrottle(); return }
      const runs = await store.runs(), pace = await paceOf(store, held.find(x => x.key === task.project)!, task, now)
      const next = busyNext(ap, mine, runs, now, { pace: pace.verdict, holds })
      if (!('task' in next)) return
      const placed = await placeFor(deps, task, { waits: pace.waits })
      if ('hold' in placed) {
        if (isThrottleHold(placed.hold)) await holdStart(store, task, 'engine', placed.hold, { startWait: { kind: 'busy' } })
        else await clearThrottle()
        return
      }
      if (machines.has(placed.machine)) return
      machines.add(placed.machine)
      forgetMemory(placed.machine)
      const r = await startTask(deps, task.id, { on: placed.machine })
        .catch((e: Error) => (startedElsewhere(e) ? null : { ...task, state: 'waiting' as const, waiting: e.message }))
      if (!r || r.sameFiles) return
      const label = deps.machines().find(m => m.key === placed.machine)?.label ?? placed.machine
      const t = (await store.task(task.id))!
      await store.logTask(r.state === 'working' ? { ...t, autopilot: true } : t, 'engine', r.state === 'working' ? (await launched(store, r) ? `${AUTOPILOT_STARTED.busy}room on ${label}` : UNCONFIRMED) : `the autopilot could not start it: ${r.waiting ?? r.held ?? ''}`)
      started.push(task.id)
    })
  })
  return started
}

// Kept for the board: since when the agent holding the step sits idle while
// the step waits for its report (pm/blocked.ts), also past its timeout. Unread
// status: unchanged. Idle, then seen working, or a timeout in Your turn while it works: back to work (backToWork).
// Null, nothing written: the task moved on while its terminal was read (another step, run or state, or a
// workflow saved with its step elsewhere), or `runs` is older than its agent: the sample or the plan is not its own.
export async function noteIdle(deps: PmLaunchDeps, task: Task, plan: PlannedStep[], runs: Run[], now: number): Promise<Task | null> {
  const open = task.step?.yourTurn?.reason === 'timeout' ? { ...task, step: { ...task.step, yourTurn: undefined } } : task
  const step = awaitsHolder(open, plan) ? plan[task.step!.at] : undefined
  const holder = (step?.holder === 'worker' || step?.holder === 'reviewer') && taskRun(runs.filter(r => r.state !== 'ended' && r.terminal), task, step.holder)
  // Its recorded agent started after `runs` was read, or had no terminal yet: never another run's reading in its place.
  const recorded = runs.find(r => r.id === task.run)
  if (step && task.run && (!recorded || (holder && recorded.role === holder.role && recorded.state !== 'ended' && recorded.id !== holder.id))) return null
  let idle: number | undefined, liveReview: Task['liveReview']
  // On the task as it is now: what was written while its terminal was read stays.
  const save = () => deps.store.updateTask(task.id, x => (sameTurn(x, task) ? { ...x, idle, liveReview } : null))
  if (holder) {
    const st = await deps.call<LabelledTerminal>('terminal.get', { terminal: holder.terminal }, 3000).catch(() => null)
    // Unread: what the last reading noted stays.
    if (!st) return asItIsNow(deps, task)
    const s = terminalStatus(st)
    const present = st.state !== 'finished' && !lostToRestart(st)
    const external = explicitAgentWait(st, now) || (holder.role === 'worker' && currentPrWait(task, plan, now, holder))
    if (present && holder.role === 'reviewer' && st.state === 'live' && s === 'working')
      liveReview = { run: holder.id, observedAt: now }
    // A confirmed external wait or a question is not an idle agent whose report is due.
    if (present && !external && !waitOf(st) && (s === 'idle' || s === 'done')) idle = task.idle ?? now
    // A timeout in Your turn goes too when its agent is seen working, even if it was never seen idle
    // (the user wrote to it, the coordinator moved the task on, or the idle reading was lost meanwhile).
    if (present && s === 'working' && (task.idle !== undefined || task.step?.yourTurn?.reason === 'timeout')) {
      const back = await deps.store.updateTask(task.id, x => (sameTurn(x, task) ? backToWork({ ...x, idle, liveReview }, plan, now) ?? null : null),
        { by: 'engine', text: `back to work: the ${step!.holder} is working again` })
      return back ?? save()
    }
  }
  if (idle !== task.idle || liveReview?.run !== task.liveReview?.run || liveReview?.observedAt !== task.liveReview?.observedAt) return save()
  return holder ? asItIsNow(deps, task) : task
}

// The task as it is now goes on through the pass, which saves it whole; not when it moved on
// or something was logged on it since this copy was read.
async function asItIsNow(deps: PmLaunchDeps, task: Task) {
  const fresh = await deps.store.task(task.id)
  return fresh && sameTurn(fresh, task) && JSON.stringify(fresh.log?.at(-1)) === JSON.stringify(task.log?.at(-1)) ? fresh : null
}

// doing: told each stage, for the log of a pass that outlasts its interval (server/plugins/pm.ts).
// A feature runs no agent: one a refused start left waiting (a failed start saved its reason) is to do again.
export async function clearFeatures({ store }: PmLaunchDeps) {
  for (const t of await store.tasks()) {
    if (t.kind === 'feature' && t.state === 'waiting' && !t.closed) await store.updateTask(t.id, x => (x.state === 'waiting' ? { ...x, state: 'todo', waiting: undefined, waitKind: undefined } : null))
  }
}

export async function mechanicTick(deps: PmLaunchDeps, now = Date.now(), doing: (what: string) => void = () => {}) {
  const { store } = deps
  if (!(await store.enabled())) return []
  const stage = <T>(what: string, fn: () => Promise<T>) => { doing(what); return fn().catch(() => null) }
  await stage('clearFeatures', () => clearFeatures(deps))
  await stage('syncWaits', () => syncWaits(deps))
  await stage('noteSessions', () => noteSessions(deps))
  await stage('advanceTick', () => advanceTick(deps, now))
  // Before the chain: a resumed task's followers then see it working.
  const resumes = await stage('resumeInterrupted', () => resumeInterrupted(deps, now))
  if (resumes) await stage('wakeIncidents', () => wakeIncidents(deps, resumes.busy, now))
  await stage('releaseIdle', () => releaseIdle(deps, now))
  await stage('resumeParked', () => resumeParked(deps, now))
  await stage('startChained', () => startChained(deps, now))
  await stage('startHeld', () => startHeld(deps, now))
  await stage('syncFiles', () => syncFiles(deps, now))
  await stage('startFileWaits', () => startFileWaits(deps))
  await stage('startNext', () => startNext(deps, now))
  await stage('samplePeaks', () => samplePeaks(deps))
  await stage('watchAgents', () => watchAgents(deps, (task, why) => wakeCoordinators(deps, task, why, now), now))
  doing('the tasks\' moves')
  const runs = await store.runs()
  const made: { task: string, move: Move['kind'] }[] = []
  const seen: Seen[] = []
  for (const each of await store.tasks()) {
    // One task's error is logged on it, once, and never stops the others' pass.
    const one = await followTask(deps, each.id, runs, now).catch(async (e) => { await noteTaskError(store, each.id, e) })
    if (one) seen.push(one)
  }
  await queueTick(deps, seen)
  for (const { facts, run, sh } of seen) {
    const t = await moveTask(deps, facts, run, sh, now).catch(async (e) => { await noteTaskError(store, facts.task.id, e) })
    if (t) made.push(t)
  }
  // Last: every working task quiet with no stated reason is re-entered (pmSentinel.ts).
  await stage('sentinelTick', () => sentinelTick(deps, now))
  return made
}

// One task's facts for this tick; undefined: nothing to move (why, if any, on its card).
async function followTask(deps: PmLaunchDeps, id: string, runs: Run[], now: number): Promise<Seen | undefined> {
  const { store } = deps
  const { task: current, p, t } = await store.taskWorkflow(id)
  if (!current) return
  let task = current
  if (task.state === 'todo' || task.step?.done) {
    prSeen.delete(task.id)
    if (task.queue) { const { queue: _, queueOut: __, ...t } = task; await store.saveTask(t) }
    return
  }
  // Its step action runs (outside the tick): followed once it ended, never from an older copy.
  // Parked on another task (park.ts): no move until it goes on.
  if (actionRunning(task.id) || task.parked) return
  if (!p || !t) { await noteCannotFollow(store, task, 'its project or workflow is missing'); return }
  const run = taskWorker(runs, task)
  if (!run) { await noteCannotFollow(store, task, 'it has no worker run'); return }
  const plan = taskPlan(t, task, p)
  const guards = taskGuards(t, task.type)
  // Before the machine is reached: work handed to a worker on a machine gone offline says so.
  task = await noteHandedWork(deps, task, plan, run, now)
  if (task.state === 'todo') return
  let on: string | undefined
  try { on = runOn(deps, run) } catch (e) { await noteCannotFollow(store, task, `its machine: ${(e as Error).message}`); return }
  const sh = actionShell(deps, on)
  const sampled = await noteIdle(deps, task, plan, runs, now)
  // Moved on meanwhile: the next tick reads it again, with its plan.
  if (!sampled) return
  task = await noteFixWork(deps, sampled, plan, run, now)
  const facts: MechFacts = { task, plan, guards, branch: run.branch, agentBusy: false, now }
  if (task.state === 'waiting' && task.waitKind === 'auth') {
    facts.loggedIn = (await exec(deps, on, `${PATH_SETUP}\n${LOGIN_SCRIPT}`, [run.program]).catch(() => null))?.code === 0
  } else if (task.step?.noChange) {
    // Its worker found nothing to change: no PR is its own, none is read.
    prSeen.delete(task.id)
  } else if (task.step && followsPr(plan, task.step)) {
    const link = linkedMerge(plan, task.step)
    const r = await sh(SCRIPT.prInfo, [run.worktree, run.branch, ...(link ? [link] : [])])
    const info = r.code === 0 ? readPrInfo(r.out) : undefined
    // Its action ran or started while the PR was read: this copy is old, the next tick follows it.
    if (await changed(deps, task)) return
    if (!info) {
      // A failed read neither renews a pending wait nor confirms red CI, but
      // the step's holder can still stall once that evidence has expired.
      task = await noteStall(deps, task, plan, runs, run.worktree, sh, now, undefined, false).catch(() => task)
      await noteCannotFollow(store, task, `could not read the PR: ${lastLine(r.out) || (r.code === 0 ? 'unreadable answer' : `exit ${r.code}`)}`)
      return
    }
    facts.pr = info.prs[0]
    facts.head = info.head
    const ci = ciOf(facts.pr, facts.head)
    facts.task = task = await notePrWait(store, task, run, facts.pr, facts.head, now, ci)
    // The worker pushed the work the engine handed it: the step's Your turn, if any, comes back.
    const work = task.step?.agent
    if (work?.head && facts.pr && facts.pr.headRefOid !== work.head) {
      const retry = retriesAction(plan, task.step!)
      facts.task = task = await store.logTask({ ...task, step: agentBack(task.step!, plan) }, 'engine', `${work.kind}: the worker pushed it${retry ? `, ${plan[task.step!.at]!.id} is tried again` : ''}`)
      // Started outside the tick: nothing more is written from this copy, the next tick follows it.
      if (retry) { startAction(deps, task.id); return }
    }
    const seen = prNow(facts.pr, requiredChecks(plan))
    if (seen) prSeen.set(task.id, seen)
    else prSeen.delete(task.id)
    facts.task = task = await keepPrBase(store, task, facts.pr)
    // Updated with its base and read clean by GitHub at that commit: the user's turn again.
    const settled = task.step?.caughtUp && caughtUpSettled(task.step.caughtUp, facts.pr, now) ? task.step.caughtUp : undefined
    if (settled) facts.task = task = (await store.updateTask(task.id, (x) => {
      if (!x.step || JSON.stringify(x.step.caughtUp) !== JSON.stringify(settled)) return x
      const { caughtUp: _, ...step } = x.step
      return { ...x, step }
    })) ?? task
    const st = run.terminal && run.state !== 'ended' ? await deps.call<LabelledTerminal>('terminal.get', { terminal: run.terminal }, 3000).catch(() => null) : null
    const s = terminalStatus(st)
    facts.agentBusy = s === 'working' || s === 'blocked'
    // Red, neither re-run nor sent back yet: its log says whether the code failed or the infrastructure.
    if (ci?.red && !facts.agentBusy && !task.mech?.[`rerun:${ci.head}`] && !task.mech?.[`red:${ci.head}`])
      facts.infra = infraLog((await sh(SCRIPT.failedLog, [run.worktree, ci.head]).catch(() => null))?.out ?? '')
  } else if (prLink(task)) {
    // A PR its worker opened, before its merge step (or with none): read for its base and
    // what it waits on; the one linked, not another PR of the branch. Not found: left as it was.
    const link = prLink(task), r = await sh(SCRIPT.prInfo, [run.worktree, run.branch, link!, 'base']).catch(() => null)
    // Unreadable: read again next tick.
    const info = r?.code === 0 ? readPrInfo(r.out) : undefined, pr = linkedPr(info?.prs ?? [], link)
    if (pr) {
      facts.task = task = await notePrWait(store, task, run, pr, info!.head, now, ciOf(pr, info!.head))
      facts.task = task = await keepPrBase(store, task, pr)
    }
  }
  if (await changed(deps, task)) return
  // A stall: the coordinator's wake, one nudge, then the user's (pmStall.ts).
  facts.task = task = await noteStall(deps, task, plan, runs, run.worktree, sh, now).catch(() => task)
  facts.task = task = await noteCannotFollow(store, task)
  return { facts, run, sh }
}

// The PR's CI (a task is stalled only while it is still red, pm/blocked.ts) and what
// it waits on, from the read the tick already made. An unreadable PR never gets here:
// the old evidence stays and expires on its own.
async function notePrWait(store: PmStore, task: Task, worker: Run, pr: PrInfo | undefined, head: string, at: number, ci: Task['ci']) {
  const prWait = observePrWait(task, worker, pr, head, at)
  if (prWait === task.prWait && (!ci || (ci.head === task.ci?.head && ci.red === task.ci.red && ci.running === task.ci.running))) return task
  return (await store.updateTask(task.id, x => (sameTurn(x, task) ? { ...x, ...(ci ? { ci } : {}), prWait } : null))) ?? task
}

// The task moved on since this copy was read (its step action started, ran or
// ended meanwhile): nothing is written from the copy, the next tick reads it again.
async function changed(deps: PmLaunchDeps, task: Task) {
  if (actionRunning(task.id)) return true
  const fresh = await deps.store.task(task.id)
  return !fresh || JSON.stringify(fresh.step) !== JSON.stringify(task.step) || JSON.stringify(fresh.log?.at(-1)) !== JSON.stringify(task.log?.at(-1))
}

// Why a correction worker cannot start yet once its login is back: its room or its account's pace.
async function loginHold(deps: PmLaunchDeps, task: Task, run: Run, plan: PlannedStep[]): Promise<string | undefined> {
  if (!dueCorrection(plan, task, await deps.store.runs())) return
  const p = await deps.store.project(task.project), t = p && await deps.store.workflow(p.key)
  if (!p || !t) return
  const placed = await placeFor(deps, task, {
    weight: reviveWeight(weightOf(t, task).weight, plan[task.step!.at], task.step!.shots),
    waits: (await paceOf(deps.store, p, task)).waits, replace: !!run.terminal && run.state !== 'ended',
  })
  return 'hold' in placed ? placed.hold : undefined
}

// At most one mechanical move for a followed task; returns it, if made.
async function moveTask(deps: PmLaunchDeps, facts: MechFacts, run: Run, sh: Seen['sh'], now: number): Promise<{ task: string, move: Move['kind'] } | undefined> {
  const { store } = deps
  let task = facts.task
  // Its step action runs, or ran since the task was read: no move beside it, the next tick reads its result.
  if (await changed(deps, task)) return
  const block = blockOf(task)
  if (block && !fixOf(task, block)) task = (await store.updateTask(task.id, x => ({ ...x, selfFix: noteFix(x, block, now) }))) ?? task
  const next = nextMove({ ...facts, task })
  const fix = block && next && FIX_MOVE[block] === next.move.kind ? block : undefined
  // No move, or past its tries: the coordinator's, once.
  if (!next || (fix && !mayTry(task, fix))) { await escalate(deps, task, run, now); return }
  // Before the move is noted: noted, it is never made again, and a restart or an error in between would lose it.
  if (next.move.kind === 'restart') {
    const hold = await loginHold(deps, task, run, facts.plan)
    if (hold && task.held !== hold) await store.updateTask(task.id, x => (x.waitKind === 'auth' ? { ...x, held: hold } : null), { by: 'engine', text: `the login is back; the worker starts once it can: ${hold}` })
    // Moved on while its room was read: the next tick reads it again.
    if (hold || await changed(deps, task)) return
  }
  const tried = fix && { selfFix: noteFix(task, fix, now, TRY_TEXT[next.move.kind]) }
  const noted = (await store.updateTask(task.id, x => ({ ...x, mech: { ...x.mech, [next.key]: now }, ...tried })))!
  const text = await perform(deps, noted, run, next.move, facts, sh).catch((e: Error) => `failed: ${e.message}`)
  // Not delivered (the agent's terminal is gone): tried again on a later tick.
  if (text === null) {
    await store.updateTask(task.id, (x) => { const { [next.key]: _, ...mech } = x.mech ?? {}; return { ...x, mech } })
    return
  }
  await store.updateTask(task.id, x => x, { by: 'engine', text: `${next.move.kind}: ${text}` })
  return { task: task.id, move: next.move.kind }
}

// The step's action, started outside the tick: its result is logged when it ends.
const actionStarted = (deps: PmLaunchDeps, id: string) =>
  startAction(deps, id) ? 'the step action started' : 'the step action runs already'

// What a try on a block is, in the coordinator's wake.
const TRY_TEXT: Partial<Record<Move['kind'], string>> = {
  'catch-up': 'an update with the base (a conflict goes to the worker)',
  'sync-push': 'a sync of the branch with its remote, then the push again',
  'retry-action': 'the action again',
}

// The engine gives up on a block: the project's coordinator and the main one
// woken once with what was tried, each whose autopilot wakes it for stuck
// tasks (as its 'stuck' event would have); else the user's (Your turn).
// Its machine offline or paused: no wake, the incident covers it; tried again once the machine is back.
async function escalate(deps: PmLaunchDeps, task: Task, run: Run, now: number) {
  const why = showIds(await deps.store.projects(), escalation(task, now))
  if (!why) return
  const down = await machineDown(deps, task, run)
  if (down) { await skipWake(deps, task, `${why} Not sent: it ${down.toLowerCase()}.`, now); return }
  const woken = await wakeCoordinators(deps, task, why, now)
  await deps.store.logTask({ ...task, selfFix: { ...task.selfFix!, woke: now } }, 'engine', `gave up: ${why}${woken.length ? ` Woke ${woken.join(' and ')}.` : ''}`)
}

async function perform(deps: PmLaunchDeps, task: Task, run: Run, move: Move, f: MechFacts, sh: ReturnType<typeof actionShell>): Promise<string | null> {
  // A worker that ended (released, or on its own) starts again with it; no
  // room on its machine: handed all the same, waiting with why (null: not delivered, tried again later).
  const tell = async (text: string): Promise<string | { hold: string } | null> => {
    const now = await workerNow(deps, run)
    if (now === 'alive') return deps.call('terminal.send', { terminal: run.terminal, text: showIds(await deps.store.projects(), text) }, 30000).then(() => 'sent to the agent', () => null)
    if (now !== 'gone') return now === 'offline' ? { hold: MACHINE_OFFLINE } : now === 'paused' ? { hold: MACHINE_PAUSED } : null
    if (run.state !== 'ended') await deps.store.saveRun({ ...run, state: 'ended', endedBy: 'exit' })
    let hold: string | undefined
    const t = await reviveWorker(deps, task.id, move.kind, text, h => { hold = h }, undefined, undefined, true)
    return hold ? { hold } : t ? (t.state === 'working' ? 'started the worker again with it' : 'could not start the worker again') : null
  }
  // Work handed to the worker: the task leaves Your turn, its agents stay, until a push or its report.
  const hand = async (text: string) => {
    const r = await tell(text)
    if (!r || (typeof r === 'string' && r.startsWith('could not'))) return r
    const t = (await deps.store.task(task.id))!
    if (!t.step) return typeof r === 'string' ? r : r.hold
    const step = handToAgent(t.step, move.kind, f.pr?.headRefOid ?? f.head!, Date.now(), text)
    const revived = r === 'started the worker again with it' ? { ...step, agent: { ...step.agent!, revived: Date.now() } } : step
    const saved = await deps.store.saveTask({ ...t, step: revived })
    if (typeof r === 'string') return r
    if (isThrottleHold(r.hold)) return `queued for the worker: ${r.hold}`
    await handedWaits(deps, saved, r.hold, f.now ?? Date.now())
    return `handed to the worker, which waits: ${r.hold}`
  }
  switch (move.kind) {
    case 'restart': {
      const p = await deps.store.project(task.project)
      // The agent stopped on its login may still sit in its terminal: one agent per task.
      if (run.terminal && run.state !== 'ended') await killTerminal(deps, run.terminal).catch(() => {})
      await deps.store.saveRun({ ...run, state: 'ended', endedBy: 'exit' })
      await deps.store.saveTask({ ...task, waitKind: undefined })
      const throttle = p && await throttleFor(deps, p, task)
      if (throttle) {
        await holdStart(deps.store, { ...task, waitKind: undefined }, 'engine', throttle.hold, { retry: throttle.waitFor, startWait: { kind: 'manual' } })
        return throttle.hold
      }
      return `the login is back; ${(await startTask(deps, task.id)).state}`
    }
    case 'retry-action': case 'merge':
      return actionStarted(deps, task.id)
    case 'sync-push': {
      // The remote's commits in the worktree, then the push again; a conflict is the worker's.
      const r = await sh(SCRIPT.sync, [run.worktree, run.branch])
      if (r.code === CODE.SEND_BACK) return hand(`${lastLine(errorText(r))}. Merge origin/${run.branch} into your branch, resolve the conflicts, commit, then say you are done.`)
      if (r.code !== 0) return lastLine(errorText(r))
      return `${lastLine(r.out)}; ${actionStarted(deps, task.id)}`
    }
    case 'fix-base': {
      const refused = guardAction(f.guards, { kind: 'github.pr', base: move.base }, { branch: run.branch, by: 'engine' })
      if (refused) return refused
      const r = await sh(SCRIPT.pr, [run.worktree, run.branch, move.base, `${shownTaskId(await deps.store.projects(), task.id)}: ${task.title}`], task.description || task.title)
      return r.code === 0 ? `PR base set to ${move.base}` : lastLine(errorText(r))
    }
    case 'catch-up': {
      // A merge step waiting for the user: the card says it is updating, until the PR is clean.
      const waiting = waitsToMerge(f.plan[task.step!.at])
      const from = task.step!.catchUp?.from ?? f.head!
      if (waiting && !task.step!.catchUp) await stepEvent(deps, task.id, f.plan, { kind: 'catch-up', base: move.base, head: f.head! })
      const r = await sh(SCRIPT.catchUp, [run.worktree, move.base, run.branch])
      if (r.code === CODE.SEND_BACK) {
        return hand(waiting
          ? `${lastLine(errorText(r))}. Merge origin/${move.base} into your branch, resolve the conflicts, commit, then stop: the engine pushes it.`
          : `${lastLine(errorText(r))}. Merge origin/${move.base} into your branch, fix it, commit, then say you are done.`)
      }
      if (waiting) {
        const head = r.code === 0 ? lastLine(r.out) : undefined
        const since = reviewedCommit(f.plan, task.step!) ?? from
        await stepEvent(deps, task.id, f.plan, head
          ? { kind: 'caught-up', head, ...(f.head !== from ? { review: { since, head } } : {}) }
          : { kind: 'caught-up', error: `update with ${move.base}: ${lastLine(errorText(r))}` })
      }
      if (r.code === 0) return `caught up with ${move.base}`
      return catchUpGaveUp(task, f.head) ? `${lastLine(errorText(r))} (failed ${CATCH_UP_TRIES} times: wherdr stops updating this commit)` : lastLine(errorText(r))
    }
    case 'take-update': {
      const at = await sh(SCRIPT.headOf, [run.worktree, f.pr!.headRefOid, f.pr!.baseRefName])
      if (at.code !== 0 || lastLine(at.out) !== 'update') return 'the PR head is not a GitHub update: left as it is'
      const u = await takeUpdate(sh, run.worktree, run.branch, f.guards, 'engine')
      if (!u.ok && u.toAgent) return hand(`${u.error}. Merge origin/${run.branch} into your branch, resolve the conflicts, commit, then say you are done.`)
      if (!u.ok) return u.error
      // A merge step waiting for the user: recorded as a clean update with its base, the reviewed commit moving with it.
      if (waitsToMerge(f.plan[task.step!.at]) && !task.step!.catchUp) {
        await stepEvent(deps, task.id, f.plan, { kind: 'catch-up', base: f.pr!.baseRefName, head: f.head! })
        await stepEvent(deps, task.id, f.plan, { kind: 'caught-up', head: u.head })
      }
      return `took GitHub's update of the PR in, fixed and pushed at ${u.head.slice(0, 7)}`
    }
    case 'rerun-ci': {
      const r = await sh(SCRIPT.rerun, [run.worktree, f.head!])
      return r.code === 0 ? `ran ${move.checks.join(', ')} again` : lastLine(errorText(r))
    }
    case 'ci-to-agent': return hand(redCiText(move.checks, f.head!))
  }
}

interface Seen { facts: MechFacts, run: Run, sh: ReturnType<typeof actionShell> }

// Each project's merge queue (shared/pm/mergeQueue.ts): every task's place,
// and why it stepped out of line, kept on it; logged as it enters or comes first.
// One that merges after a stopped or abandoned task wakes its coordinator once.
async function queueTick(deps: PmLaunchDeps, seen: Seen[], now = Date.now()) {
  const queued = seen.filter(x => inMergeQueue(x.facts.task, x.facts.plan, x.facts.guards, x.facts.pr))
  const all = queued.some(x => x.facts.task.mergeAfter) ? await deps.store.tasks() : []
  for (const project of new Set(seen.map(x => x.facts.task.project))) {
    const mine = queued.filter(x => x.facts.task.project === project)
    for (const x of mine) {
      x.facts.queueOut = queueOut(x.facts, all)
      const wake = mergeAfterWake(x.facts.task, all)
      if (!wake) continue
      await wakeCoordinators(deps, x.facts.task, wake.why, now)
      x.facts.task = (await deps.store.updateTask(x.facts.task.id, t => ({ ...t, mech: { ...t.mech, [wake.key]: now } }), { by: 'engine', text: wake.why })) ?? x.facts.task
    }
    const order = mergeOrder(mine.map(({ facts: { task, pr, queueOut: out } }) => ({
      id: task.id, files: (pr!.files ?? []).map(f => f.path), size: (pr!.additions ?? 0) + (pr!.deletions ?? 0), out, order: task.order,
    })))
    for (const x of mine) {
      const place = order.indexOf(x.facts.task.id) + 1, out = x.facts.queueOut
      x.facts.queue = place
      if (x.facts.task.queue === place && x.facts.task.queueOut === out) continue
      const said = !x.facts.task.queue ? `in the merge queue${out ? `, out of line: ${out}` : `, ${ordinal(place)}`}`
        : place === 1 && !out && (x.facts.task.queue !== 1 || x.facts.task.queueOut) ? 'first in the merge queue: it merges now' : undefined
      // Its place only, on the task as it is now: a step action that ended meanwhile stays.
      x.facts.task = (await deps.store.updateTask(x.facts.task.id, (fresh) => {
        const { queueOut: _, ...t } = { ...fresh, queue: place }
        return out ? { ...t, queueOut: out } : t
      }, said ? { by: 'engine', text: said } : undefined)) ?? x.facts.task
    }
  }
  // Out of the queue (merged, stopped, waiting for the user): its place goes.
  for (const x of seen.filter(y => y.facts.task.queue && !queued.includes(y))) {
    x.facts.task = (await deps.store.updateTask(x.facts.task.id, ({ queue: _, queueOut: __, ...t }) => t)) ?? x.facts.task
  }
}

// A step event the mechanic gives a task, on its fresh state; its log lines go to the task's log.
async function stepEvent(deps: PmLaunchDeps, id: string, plan: PlannedStep[], ev: StepEvent) {
  const task = (await deps.store.task(id))!
  const r = onEvent(plan, task.step!, ev, Date.now())
  if (r.refused) return
  const log = r.effects.flatMap(e => (e.kind === 'log' ? [e.text] : [])).join('; ')
  await (log ? deps.store.logTask({ ...task, step: r.state }, 'engine', log) : deps.store.saveTask({ ...task, step: r.state }))
}

// The PR's base and commit count kept on the task (the branch line), saved only
// when they change; kept once the task is done, so it still says where it went.
export async function keepPrBase(store: PmStore, task: Task, pr: PrInfo | undefined): Promise<Task> {
  const want = pr ? { base: pr.baseRefName, ...(pr.commits ? { commits: pr.commits.length } : {}) } : undefined
  if (JSON.stringify(want) === JSON.stringify(task.prBase)) return task
  // On the task as it is now: a step action that ended meanwhile stays.
  return (await store.updateTask(task.id, ({ prBase: _, ...rest }) => (want ? { ...rest, prBase: want } : rest))) ?? task
}
