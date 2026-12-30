// The engine's watchdog, every minute after the other passes: a working task
// whose current step's holder has had no running agent for AGENTLESS_MS is
// started again (the worker in its worktree with a handover, an omp one in its
// conversation; the reviewer by the next advance pass). Its machine offline or paused, no room, or the start
// refused: the status line says why; at the second failure the coordinator is
// woken once. The rules are in shared/pm/watchdog.ts.
import { LABEL, correctionRound, staleStarts, taskPlan, type Task } from '../../shared/pm/run'
import { taskRun, taskWorker } from '../../shared/pm/attempts'
import { MACHINE_OFFLINE, MACHINE_PAUSED } from '../../shared/pm/release'
import { isReadHold } from '../../shared/pm/sentinel'
import { AGENTLESS_WHY, agentlessText, agentNeeded, reviewRestartRefusal, reviewRestarted, watchAgent, watchFailed, type AgentWatch } from '../../shared/pm/watchdog'
import { isPaused, type Project } from '../../shared/pm/project'
import { showIds } from '../../shared/pm/projectKey'
import { reviveWorker } from './pmRelease'
import { HerdrError } from './herdr'
import { killTerminal } from './pmProcs'
import { correctionMustStop, endPause, neverStarted, runOn, settleStoppedCorrection, type PmLaunchDeps } from './pmLaunch'
import type { CoreList } from './pmIncidents'
import { holdStart, throttleFor } from './pmPlace'

// Task id → its missing agent's watch. In memory: a restart starts the minutes again.
const watches = new Map<string, AgentWatch>()

// The review started again (the user's Restart the review, a coordinator's
// tell --fix, the watchdog): its reviewer ends, killed if still there, and the
// next advance pass starts a new one on the branch's current head.
export async function restartReview(deps: PmLaunchDeps, id: string, by: string, text: string): Promise<Task> {
  const { store } = deps
  const { task, p, t } = await store.taskWorkflow(id)
  if (!task || !p || !t) throw new HerdrError('not_found', 'Unknown task')
  const plan = taskPlan(t, task, p)
  const why = reviewRestartRefusal(task, plan)
  if (why) throw new HerdrError('refused', why)
  const runs = await store.runs(), run = taskRun(runs, task, 'reviewer')
  if (run && run.state !== 'ended') {
    if (run.terminal) await killTerminal(deps, run.terminal).catch(() => {})
    await store.saveRun({ ...run, state: 'ended', endedBy: 'stopped' })
  }
  const restarted = reviewRestarted((await store.task(id))!, plan, Date.now())
  const worker = taskWorker(runs, task)
  const throttle = await throttleFor(deps, p, worker ? { ...restarted, machine: worker.machine } : restarted)
  const saved = await store.logTask(restarted, by, text)
  return throttle ? holdStart(store, saved, by, throttle.hold, { fromWorking: true, startWait: { kind: 'reviewer' } }) : saved
}

// Why its machine takes no agent now: offline, or paused for the project.
function machineWait(deps: PmLaunchDeps, p: Project, machine: string) {
  const m = deps.machines().find(x => x.key === machine)
  if (!m || (!m.local && m.status !== 'online')) return MACHINE_OFFLINE
  return isPaused(p, machine) ? MACHINE_PAUSED : undefined
}

// wake: the task's coordinators woken with why; returns who was (pmWakes's wakeCoordinators).
export async function watchAgents(deps: PmLaunchDeps, wake: (task: Task, why: string) => Promise<string[]>, now = Date.now()) {
  const { store } = deps
  const install = await store.install()
  const { terminals, machines } = await deps.call<CoreList>('terminal.list', { all: true, labels: { [LABEL.install]: install } }, 8000)
  // A start never confirmed: its terminal adopted by its labels, else the run ends (lost).
  for (const f of staleStarts(await store.runs(), terminals, install, now)) {
    if (f.run.correction && f.state === 'running' && correctionMustStop(await store.task(f.run.task), f.run)) {
      await settleStoppedCorrection(deps, f.run, f.terminal)
      continue
    }
    // Lost only when its machine answers: its terminal may still run there.
    if (f.run.correction && f.state === 'lost') {
      let on: string | undefined
      try { on = runOn(deps, f.run) } catch { continue }
      if (on && machines && !machines.some(m => m.name === on && m.state === 'connected')) continue
    }
    await store.saveRun(f.state === 'running' ? { ...f.run, terminal: f.terminal, state: 'running' } : { ...f.run, state: 'ended', endedBy: f.state, ...(neverStarted(f, terminals) ? { spare: true } : {}) })
    if (f.state === 'running') await endPause(store, f.run)
  }
  const runs = await store.runs(), restarted: string[] = []
  const { projects, workflows, tasks } = await store.readWorkflowSnapshot(async (read) => {
    const projects = await read.projects()
    const [templates, tasks] = await Promise.all([Promise.all(projects.map(async p => [p.key, await read.workflow(p.key).catch(() => null)] as const)), read.tasks()])
    return { projects, workflows: new Map(templates), tasks }
  })
  for (const task of tasks) {
    const p = projects.find(x => x.key === task.project), t = workflows.get(task.project)
    const plan = p && t ? taskPlan(t, task, p) : undefined
    const role = plan && agentNeeded(task, plan)
    const run = role && taskRun(runs, task, role)
    // A run still starting has no terminal yet: there (for STARTING_MS, staleStarts above).
    const there = !!run && run.state !== 'ended' && (!run.terminal || terminals.some(x => x.address === run.terminal && x.state !== 'finished'))
    const worker = taskWorker(runs, task)
    const { watch, due } = watchAgent(watches.get(task.id), !!role && !there && !!worker, now)
    if (!watch) {
      watches.delete(task.id)
      // Its agent is back (or not needed): the watchdog's status goes.
      // A hold the mechanic set (it cannot follow the task) is the mechanic's to clear; a correction's wait
      // for room, whose worker of the round before still runs, the launcher's (startCorrection).
      const correcting = !!plan && task.handoffWait !== undefined && task.handoffWait === correctionRound(plan, task.step)?.since && task.step!.told !== task.step!.since
      if (task.held && task.state === 'working' && !task.reviewWait && !correcting && !isReadHold(task.held))
        await store.updateTask(task.id, x => (x.state === 'working' && x.held === task.held && !x.reviewWait ? { ...x, held: undefined } : null))
      continue
    }
    watches.set(task.id, watch)
    if (!due) continue
    const fail = async (why: string, counts = true) => {
      const r = counts ? watchFailed(watch, now) : { watch: { ...watch, since: now }, wake: false }
      watches.set(task.id, r.watch)
      const fresh = (await store.task(task.id))!
      const woke = r.wake ? await wake(fresh, showIds(projects, `${task.id} (${task.title}): its ${role} is not running and could not be started again twice: ${why}. \`wherdr pm resume ${task.id}\` starts it once that is fixed.`)) : []
      const said = woke.length ? ` Woke ${woke.join(' and ')}.` : ''
      if (fresh.state === 'working' && (fresh.held !== why || said)) await store.logTask({ ...fresh, held: why }, 'engine', `its ${role} is not running: ${why}.${said}`)
    }
    const machineWhy = machineWait(deps, p!, (run || worker)!.machine)
    if (machineWhy) { await fail(machineWhy); continue }
    if (role === 'reviewer') {
      await restartReview(deps, task.id, 'engine', 'its reviewer was not running: started again')
      watches.set(task.id, { ...watch, since: now })
      restarted.push(task.id)
      continue
    }
    if (run && run.state !== 'ended') await store.saveRun({ ...run, state: 'ended', endedBy: 'exit' })
    let hold: string | undefined
    const started = await reviveWorker(deps, task.id, 'its agent was not running', undefined, (h) => { hold = h }, AGENTLESS_WHY, worker!.program === 'omp' ? agentlessText(worker!.instructions) : undefined, true)
      .then(x => x ?? null, (e: Error) => (e instanceof HerdrError && e.code === 'busy' ? undefined : e))
    // Started another way meanwhile: looked at again on the next pass.
    if (started === undefined) continue
    // No room on its machine: a wait, not a failure.
    if (hold) { await fail(hold, false); continue }
    if (started instanceof Error) { await fail(started.message); continue }
    if (started?.state === 'working') { watches.set(task.id, { ...watch, since: now }); restarted.push(task.id); continue }
    // Refused: the task waits with why (its status), the user's or the coordinator's.
    await fail(started?.waiting?.split('\n')[0] || 'the start was refused')
  }
  return restarted
}
