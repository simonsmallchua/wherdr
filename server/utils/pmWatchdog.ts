// The engine's watchdog, every minute after the other passes: a working task
// whose current step's holder has had no running agent for AGENTLESS_MS is
// started again (the worker in its worktree with a handover, an omp one in its
// conversation; the reviewer by the next advance pass). Its machine offline or paused, no room, or the start
// refused: the status line says why; at the second failure the coordinator is
// woken once. One that runs without a model (noModels) is started again once, then
// the task is the user's and the coordinator is woken. The rules are in shared/pm/watchdog.ts.
import { LABEL, correctionRound, staleStarts, taskPlan, waitOf, type LabelledTerminal, type Run, type Task } from '../../shared/pm/run'
import { taskRun, taskWorker } from '../../shared/pm/attempts'
import { MACHINE_OFFLINE, MACHINE_PAUSED } from '../../shared/pm/release'
import { isReadHold } from '../../shared/pm/sentinel'
import { AGENTLESS_WHY, NO_MODEL, NO_MODEL_MS, NO_MODEL_WHY, agentlessText, agentNeeded, noModelScreen, reviewRestartRefusal, reviewRestarted, watchAgent, watchFailed, type AgentWatch } from '../../shared/pm/watchdog'
import { isPaused, type Project } from '../../shared/pm/project'
import { showIds } from '../../shared/pm/projectKey'
import { reviveWorker } from './pmRelease'
import { HerdrError } from './herdr'
import { killTerminal } from './pmProcs'
import { lostToRestart } from '../../shared/coreInventory'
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

// Runs whose first message a model took: never looked at again.
const answered = new Set<string>()

// An omp agent idle on its first message because it has no model: ended, and
// started again once with what it was told. The one before it had none either, or it
// cannot start now: the task waits for the user with why, its coordinator woken.
async function noModels(deps: PmLaunchDeps, tasks: Task[], runs: Run[], terminals: LabelledTerminal[], wake: (task: Task, why: string) => Promise<string[]>, now: number) {
  const { store } = deps, projects = await store.projects(), restarted: string[] = []
  for (const run of runs) {
    if (run.program !== 'omp' || run.state !== 'running' || answered.has(run.id) || now - run.startedAt < NO_MODEL_MS) continue
    const task = tasks.find(t => t.id === run.task), term = terminals.find(x => x.address === run.terminal)
    if (!task || task.state !== 'working' || task.stopped || task.parked || task.step?.done || !term || term.state === 'finished' || lostToRestart(term) || waitOf(term)) continue
    const status = typeof term.status === 'string' ? term.status : term.status?.state
    if (status === 'working') { answered.add(run.id); continue }
    const screen = (await deps.call<{ text?: string }>('terminal.read', { terminal: run.terminal, lines: 40 }, 3000).catch(() => null))?.text
    if (!screen) continue
    if (!noModelScreen(screen)) { answered.add(run.id); continue }
    // As it is now: stopped meanwhile, or its review over, no agent is missing.
    const { task: fresh, p, t } = await store.taskWorkflow(run.task)
    if (!fresh || !p || !t || fresh.state !== 'working' || fresh.stopped || (run.role === 'reviewer' && reviewRestartRefusal(fresh, taskPlan(t, fresh, p)))) continue
    const said = `${NO_MODEL} (omp ${run.model})`
    const before = taskRun(runs.filter(r => r.state === 'ended' && r.startedAt < run.startedAt), task, run.role)
    await killTerminal(deps, run.terminal!).catch(() => {})
    await store.updateRun(run.id, r => ({ ...r, state: 'ended', endedBy: 'exit', noModel: true }))
    let hold = before?.noModel ? undefined : machineWait(deps, p, run.machine)
    if (!before?.noModel && !hold) {
      // Its idle time was the ended agent's: the new one is not stalled yet.
      await store.updateTask(task.id, t => ({ ...t, idle: undefined }), { by: 'engine', text: `${said}: its ${run.role} starts again once` })
      const again = await (run.role === 'reviewer' ? restartReview(deps, task.id, 'engine', 'its reviewer had no model: started again')
        : reviveWorker(deps, task.id, 'no model answered', run.asked, (h) => { hold = h }, NO_MODEL_WHY, undefined, true)).catch((e: Error) => { if (!(e instanceof HerdrError && e.code === 'busy')) hold = e.message })
      if (again || !hold) { restarted.push(task.id); continue }
    }
    const why = `${said}: ${hold ? `it could not start again: ${hold}` : 'check omp\'s model settings and login on its machine, then start the task again'}`
    const waits = await store.updateTask(task.id, t => (t.state === 'working' && !t.stopped && t.run === fresh.run ? { ...t, state: 'waiting', waiting: why, waitKind: undefined } : null), { by: 'engine', text: why })
    if (waits?.waiting !== why) continue
    const woken = await wake(waits, showIds(projects, `${task.id} (${task.title}): ${why}. What its ${run.role} was last told was not read.`))
    if (woken.length) await store.updateTask(task.id, t => t, { by: 'engine', text: `woke ${woken.join(' and ')}: ${NO_MODEL}` })
  }
  return restarted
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
  const restarted = await noModels(deps, await store.tasks(), await store.runs(), terminals, wake, now)
  const runs = await store.runs()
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
