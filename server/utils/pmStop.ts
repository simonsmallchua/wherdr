// Stops a task (its agents end through herdr-core; worktree, branch and work
// stay), takes a stopped one up again, and removes one never started. Never
// merges, never deletes a branch; Archive removes the worktree (pmCleanup.ts).
import { HerdrError } from './herdr'
import { dueCorrection, startTask, type PmLaunchDeps } from './pmLaunch'
import { cleanTask } from './pmCleanup'
import { initialState, onEvent } from '../../shared/pm/steps'
import { archivedStep, continueText, doneTurnRepair, stepShapeRepair, handoverText, removeRefusal, resumeRefusal, stopRefusal, stoppedTask, type Resume, type Stopper } from '../../shared/pm/stop'
import { taskPlan, type Run, type Task } from '../../shared/pm/run'
import { ownLast, taskWorker } from '../../shared/pm/attempts'
import { killTerminal } from './pmProcs'
import { keptSession, lostNote, noteSession } from './pmSession'
import { roomParked, roomPauseRefusal, roomResumeText } from '../../shared/pm/park'
import { currentStep } from '../../shared/pm/steps'
import { holdStart, throttleFor } from './pmPlace'
import { startQueuedRevive } from './pmRelease'
import { clearRoomWait } from './pmPark'

export async function load(deps: PmLaunchDeps, id: unknown) {
  const { task, p, t } = await deps.store.taskWorkflow(id)
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  return { task, plan: t ? taskPlan(t, task, p) : [], workflow: t, project: p }
}

// logBy: the task log's author ('user', 'coordinator KEY').
export async function stopTask(deps: PmLaunchDeps, id: unknown, by: Stopper, why: string, logBy: string): Promise<Task> {
  const { store } = deps
  const { task } = await load(deps, id)
  const refused = stopRefusal(task, by)
  if (refused) throw new HerdrError('refused', refused)
  const reason = why.trim().slice(0, 300) || 'no reason given'
  // Saved first: from now on the engine's passes leave the task alone.
  // On the task as it is now: a start may have claimed it meanwhile.
  const saved = (await store.updateTask(task.id, t => stoppedTask(t, { by: by.who === 'user' ? 'the user' : 'the coordinator', why: reason, at: Date.now() }), { by: logBy, text: `stopped: ${reason}` }))!
  return endAgents(deps, saved, 'stopped')
}

// A coordinator pauses a started task to free its machine (task stop --for-room):
// parked, its agents end, nothing asked of the user; resumeParked (pmPark.ts) takes it up again once there is room.
export async function pauseForRoom(deps: PmLaunchDeps, id: string, why: string, by: string) {
  const { store } = deps
  const { task, plan } = await load(deps, id)
  const holder = task.step ? currentStep(plan, task.step)?.holder : undefined
  const live = await Promise.all((await store.runs()).filter(r => r.task === task.id && r.state !== 'ended').map(r => noteSession(deps, r)))
  const worker = taskWorker(live, task)
  const refused = roomPauseRefusal(task, holder, live.length > 0, worker)
  if (refused) throw new HerdrError('refused', refused)
  const machine = worker!.machine // refused without one
  const label = deps.machines().find(m => m.key === machine)?.label || machine || 'its machine'
  const reason = why.trim().slice(0, 300) || 'no reason given'
  const saved = await store.logTask(roomParked(task, machine, label, reason, Date.now()), by, `paused for room on ${label}: ${reason}`)
  return endAgents(deps, saved, 'released', ' to free room on its machine')
}

// Ends the task's agents through herdr-core, one log line each; the worktree,
// the branch and the files stay. `why`: added to the line ("after 10 minutes idle").
export async function endAgents(deps: Pick<PmLaunchDeps, 'store' | 'call'> & Parameters<typeof noteSession>[0], task: Task, endedBy: 'stopped' | 'released', why = '', extra: Partial<Run> = {}): Promise<Task> {
  const { store } = deps
  let saved = task
  for (const live of ownLast((await store.runs()).filter(x => x.task === task.id && x.state !== 'ended'), [task])) {
    if (live.state === 'starting' && (live.correction || endedBy === 'stopped')) continue // a late start is stopped when its receipt is resolved
    const r = await noteSession(deps, live) // an omp worker's session is only readable while it runs
    const err = r.terminal ? await killTerminal(deps, r.terminal).then(() => '', (e: Error) => e.message) : ''
    await store.saveRun({ ...r, state: 'ended', endedBy, ...(endedBy === 'released' ? { endedAt: Date.now() } : {}), ...extra })
    saved = await store.logTask(saved, 'engine', err ? `could not end the ${r.role} (${err}): close its terminal by hand` : `ended the ${r.role} (${r.program} ${r.model})${why}; its worktree stays`)
  }
  return saved
}

// Once at start: a stored step missing its proofs or rounds gets them empty,
// and done tasks archived while their step waited for the user leave Your turn.
export async function repairDoneTasks(store: Pick<PmLaunchDeps['store'], 'tasks' | 'saveTask'>) {
  for (const task of await store.tasks()) {
    const shaped = stepShapeRepair(task)
    const fixed = doneTurnRepair(shaped ?? task) ?? shaped
    if (fixed) await store.saveTask(fixed)
  }
}

// A task never started, removed from the board; the project's log keeps who and why.
export async function removeTask(deps: Pick<PmLaunchDeps, 'store'>, id: unknown, by: Stopper, why: string, logBy: string) {
  const { store } = deps
  const task = await store.task(id)
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  const refused = removeRefusal(task, await store.runs(), await store.tasks(), by)
  if (refused) throw new HerdrError('refused', refused)
  await store.removeTask(task, logBy, `removed ${task.id} "${task.title}": ${why.trim().slice(0, 300) || 'no reason given'}`)
  return { removed: task.id }
}

export async function resumeTask(deps: PmLaunchDeps, id: unknown, how: Resume, by: Stopper, logBy: string, placed = false): Promise<Task> {
  const { store } = deps
  const { task, plan, project } = await load(deps, id)
  const s = task.step!
  const refused = resumeRefusal(task, how, by, plan[s?.at ?? -1])
  if (refused) throw new HerdrError('refused', refused)
  // Paused for room (park.ts): no longer once it goes on, whichever way.
  const room = task.parked?.room ? task.parked : undefined
  const going = { ...task, stopped: undefined, waiting: undefined, waitKind: undefined, held: undefined, startWait: undefined, machineWait: undefined, ...(room ? { parked: undefined } : {}) }
  if (how === 'archive') {
    const archived = await store.logTask({ ...going, state: 'working', step: archivedStep(task.step ?? initialState()) }, logBy, 'archived; its worktree goes, its branch stays')
    if (!(await store.runs()).some(r => r.task === task.id && r.state === 'starting')) void cleanTask(deps, task.id).catch(() => {})
    return archived
  }
  if (how === 'as-is') {
    const r = onEvent(plan, s, { kind: 'skip' }, Date.now())
    if (r.refused) throw new HerdrError('refused', r.refused)
    const next = r.state.done ? 'done' : `on to ${plan[r.state.at]!.id}`
    return store.logTask({ ...going, state: 'working', step: r.state }, logBy, `${plan[s.at]!.id}: taken as it is, ${next}`)
  }
  if (room) {
    const queued = await startQueuedRevive(deps, task, true)
    if (queued) return queued
  }
  if (!placed && project) {
    const throttle = await throttleFor(deps, project, task)
    if (throttle) {
      const wake = by.who === 'coordinator' && by.wake
      return holdStart(store, task, logBy, throttle.hold, { retry: wake ? undefined : throttle.waitFor, wake, fromWorking: room ? true : undefined })
    }
  }
  // Continue: a new agent for the step, in the same worktree; a worker reads a handover note first.
  const runs = await store.runs(), worker = taskWorker(runs, task)
  const paused = room && !task.stopped ? { ...task, stopped: { by: 'the coordinator', why: `it paused the task to free room on ${room.room}: ${room.need}`, at: room.at } } : undefined
  const atWorker = plan[s.at]?.holder === 'worker' && !!worker
  // A stopped omp worker goes on in its conversation, unless the task's agent or model changed meanwhile (keptSession).
  const omp = atWorker && worker.program === 'omp'
  // A correction's start ends its pause itself, once confirmed (endPause): lost, the task is still paused, with what it waited for.
  const correcting = !!paused && !!dueCorrection(plan, going, runs)
  const kept = worker && !correcting && (paused || omp) ? await keptSession(deps, worker) : {}
  const handover = atWorker ? handoverText(paused ?? task, plan, worker.branch, omp && kept.session ? undefined : worker) : undefined
  const resume = correcting ? { handoff: roomResumeText(room!) } : kept.session ? { resume: { session: kept.session, text: paused ? roomResumeText(room!) : continueText(task, worker!.instructions), program: worker!.program, agent: worker!.agent, model: worker!.model } } : {}
  // Paused, not stopped: still working, its worker started again (the same conversation when it can).
  if (paused) await store.saveTask(correcting ? { ...going, parked: room } : going)
  let started = await startTask(deps, task.id, { handover, by: logBy, ...(paused ? { revive: true as const } : {}), ...resume })
  if (paused) {
    if (started.state !== 'working') started = await store.saveTask({ ...started, parked: room })
    else if (!started.parked) clearRoomWait(task.id, room!.on)
  }
  // It could not start: now a failure of its own, no longer the stop.
  if (started.stopped) started = await store.saveTask({ ...started, stopped: undefined })
  if (correcting && started.state === 'working' && started.parked) return store.logTask(started, logBy, `${plan[s.at]!.id}: still paused until its worker's start is confirmed`)
  return store.logTask(started, logBy, started.state === 'working' ? `${plan[s.at]?.id ?? 'step'}: continued${lostNote(kept.lost)}` : `could not continue: ${started.waiting ?? ''}`)
}
