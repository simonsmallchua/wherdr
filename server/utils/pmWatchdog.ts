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
import { AGENTLESS_WHY, NO_MODEL, NO_MODEL_MS, NO_MODEL_WHY, agentlessText, agentNeeded, noModelComposer, unsentLaunch, reviewRestartRefusal, reviewRestarted, watchAgent, watchFailed, type AgentWatch } from '../../shared/pm/watchdog'
import { isPaused, type Project } from '../../shared/pm/project'
import { showIds } from '../../shared/pm/projectKey'
import { reviveWorker } from './pmRelease'
import { HerdrError } from './herdr'
import { killTerminal, terminalOver } from './pmProcs'
import { lostToRestart } from '../../shared/coreInventory'
import { recovering } from '../../shared/pm/incident'
import { endPause, mayStillRun, mustStop, neverStarted, settleStopped, type PmLaunchDeps } from './pmLaunch'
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
    // Never a second reviewer beside one that may still run.
    if (run.terminal && !(await terminalOver(deps, run.terminal))) throw new HerdrError('refused', 'Could not confirm that the reviewer ended: try again')
    await store.saveRun({ ...run, state: 'ended', endedBy: 'stopped' })
  }
  const restarted = reviewRestarted((await store.task(id))!, plan, Date.now())
  const worker = taskWorker(runs, task)
  const throttle = await throttleFor(deps, p, worker ? { ...restarted, machine: worker.machine } : restarted)
  // As it is now: stopped meanwhile, it stays so.
  const saved = await store.updateTask(id, x => (reviewRestartRefusal(x, plan) ? null : reviewRestarted(x, plan, Date.now())), { by, text })
  if (!saved) throw new HerdrError('refused', 'The review is no longer under way')
  return throttle ? holdStart(store, saved, by, throttle.hold, { fromWorking: true, startWait: { kind: 'reviewer' } }) : saved
}

// Why its machine takes no agent now: offline, or paused for the project.
function machineWait(deps: PmLaunchDeps, p: Project, machine: string) {
  const m = deps.machines().find(x => x.key === machine)
  if (!m || (!m.local && m.status !== 'online')) return MACHINE_OFFLINE
  return isPaused(p, machine) ? MACHINE_PAUSED : undefined
}

type AgentTerminal = LabelledTerminal & { foreground?: { argv?: string[] } | null }
const statusOf = (t: LabelledTerminal) => typeof t.status === 'string' ? t.status : t.status?.state
// At work, asking something, or past its first turn (omp counts a first message no model took as one): it has a model.
const inUse = (t: LabelledTerminal) => !!waitOf(t) || statusOf(t) === 'working' || (t.turn ?? 0) > 1

// An omp agent idle on its first message because it has no model: ended, and
// started again once with what it was told. The one before it had none either, or it
// cannot start now: the task waits for the user with why, its coordinator woken.
async function noModels(deps: PmLaunchDeps, tasks: Task[], runs: Run[], terminals: LabelledTerminal[], wake: (task: Task, why: string) => Promise<string[]>, now: number) {
  const { store } = deps, projects = await store.projects(), restarted: string[] = []
  // The user's, once: only the write that hands it over wakes the coordinator.
  const handOver = async (id: string, mark: NonNullable<Task['noModel']>, why: string, holds: (t: Task) => boolean) => {
    const text = `${mark.said}: ${why}`
    const waits = await store.updateTask(id, t => (holds(t) ? { ...t, state: 'waiting', waiting: text, waitKind: undefined, held: undefined, noModel: { ...mark, told: true } } : null), { by: 'engine', text })
    if (!waits) return
    const woken = await wake(waits, showIds(projects, `${id} (${waits.title}): ${text}. What its ${mark.role} was last told was not read.`))
    if (woken.length) await store.updateTask(id, t => t, { by: 'engine', text: `woke ${woken.join(' and ')}: ${NO_MODEL}` })
  }
  // The agent of that role started after this one.
  const since = (all: Run[], task: Task, dead: Run) => taskRun(all.filter(r => r.startedAt > dead.startedAt), task, dead.role)
  for (const run of runs) {
    // Ended meanwhile (its task stopped), its kill still not confirmed: no start waits for it once it is.
    if (run.ending && run.state === 'ended' && run.terminal && await terminalOver(deps, run.terminal)) await store.updateRun(run.id, r => ({ ...r, ending: undefined }))
    if (run.program !== 'omp' || run.state !== 'running' || now - run.startedAt < NO_MODEL_MS) continue
    const task = tasks.find(t => t.id === run.task), term = terminals.find(x => x.address === run.terminal)
    // Said once in the task's log: nothing else shows why no agent starts in its place.
    const unsure = async () => {
      const text = `${NO_MODEL} (omp ${run.model}): could not confirm that this ${run.role} ended, so no other starts until then. Close its terminal, or stop the task`
      if (task && !task.log?.some(e => e.text === text && e.at >= run.startedAt)) await store.updateTask(task.id, t => t, { by: 'engine', text })
    }
    // Its kill was sent, its end not confirmed: gone on with once it is. Still there: judged again as it is now.
    const killed = !!run.ending && (!term || term.state === 'finished')
    if (killed && !(await terminalOver(deps, run.terminal!))) { await unsure(); continue }
    const goesOn = () => store.updateRun(run.id, r => (r.ending ? { ...r, ending: undefined } : null))
    if (term && term.state !== 'finished' && inUse(term)) { if (run.ending) await goesOn(); continue }
    const over = () => store.updateRun(run.id, r => ({ ...r, ...(r.state === 'ended' ? {} : { state: 'ended', endedBy: 'exit' }), ending: undefined, noModel: true }))
    if (!task || task.state !== 'working' || task.stopped || task.parked || task.step?.done) { if (killed) await over(); continue }
    let composer: string | undefined
    if (!killed) {
      if (!term || term.state === 'finished' || lostToRestart(term)) continue
      composer = noModelComposer((await deps.call<{ text?: string }>('terminal.read', { terminal: run.terminal, lines: 40 }, 3000).catch(() => null))?.text ?? '')
      if (!composer) continue
    }
    // As it is now: stopped meanwhile, or its review over, no agent is missing.
    const { task: fresh, p, t } = await store.taskWorkflow(run.task)
    if (!fresh || !p || !t) continue
    const plan = taskPlan(t, fresh, p)
    const holds = (x: Task) => x.state === 'working' && !x.stopped && !x.parked && !x.step?.done && x.run === fresh.run && !(run.role === 'reviewer' && reviewRestartRefusal(x, plan))
    if (!holds(fresh)) { if (killed) await over(); continue }
    if (composer) {
      // Put to use since, a draft and not the message it was started with, or a conversation of its own already
      // (omp writes its file with the first answer): it has a model, and lives on.
      const hasModel = (x: AgentTerminal) => inUse(x) || !unsentLaunch(composer!, x.foreground?.argv?.at(-1) ?? `Read ${run.instructions} and follow it.`)
        || (!!run.session && !x.foreground?.argv?.some(a => a.startsWith('--resume')))
      const seen = await deps.call<AgentTerminal>('terminal.get', { terminal: run.terminal }, 5000).catch(() => null)
      if (!seen) continue
      if (hasModel(seen)) { if (run.ending) await goesOn(); continue }
      // Kept with the run: until its end is confirmed, nothing else nudges it, ends it or starts another beside it.
      await store.updateRun(run.id, r => (r.state === 'running' && !r.ending ? { ...r, ending: true } : null))
      let used = false
      await killTerminal<AgentTerminal>(deps, run.terminal!, (x) => { used = hasModel(x); return used ? 'it has a model' : undefined }).catch(() => {})
      if (used) { await goesOn(); continue }
      if (!(await terminalOver(deps, run.terminal!))) { await unsure(); continue }
    }
    const before = taskRun(runs.filter(r => r.state === 'ended' && r.startedAt < run.startedAt), task, run.role)
    await over()
    const latest = await store.runs()
    const owns = (x: Task) => holds(x) && !since(latest, x, run)
    const mark = { role: run.role, run: run.id, at: fresh.step?.at, said: `${NO_MODEL} (omp ${run.model})` }
    let hold = before?.noModel ? undefined : machineWait(deps, p, run.machine)
    if (!before?.noModel && !hold) {
      // Its idle time was the ended agent's: the new one is not stalled yet.
      if (!(await store.updateTask(task.id, x => (owns(x) ? { ...x, idle: undefined, noModel: mark } : null), { by: 'engine', text: `${mark.said}: its ${run.role} starts again once` }))) continue
      const again = await (run.role === 'reviewer' ? restartReview(deps, task.id, 'engine', 'its reviewer had no model: started again')
        : reviveWorker(deps, task.id, 'no model answered', run.asked, (h) => { hold = h }, NO_MODEL_WHY, undefined, true)).catch((e: Error) => { if (!(e instanceof HerdrError && e.code === 'busy')) hold = e.message })
      if (again || !hold) { restarted.push(task.id); continue }
    }
    await handOver(task.id, mark, hold ? `it could not start again: ${hold}` : 'check omp\'s model settings and login on its machine, then start the task again', owns)
  }
  // The one start again, refused (a reviewer's by the advance pass): the user's, with both reasons. Queued (to do), it is still to come.
  const after = await store.runs()
  for (const { id, noModel: mark } of await store.tasks()) {
    if (!mark || mark.told) continue
    const open = (t: Task) => !!t.noModel && !t.noModel.told && !t.stopped && !t.step?.done && t.step?.at === mark.at
    const refused = (t: Task) => open(t) && t.state === 'waiting' && !recovering(t) && t.waitKind !== 'question' && t.waitKind !== 'permission'
    const task = await store.task(id), dead = after.find(r => r.id === mark.run)
    if (!task) continue
    const last = dead && since(after, task, dead)
    if (refused(task) && last?.state !== 'running') await handOver(id, mark, `it could not start again: ${task.waiting?.split('\n')[0]}`, refused)
    else if (!open(task) || last?.state === 'running') await store.updateTask(id, t => (t.noModel && !t.noModel.told ? { ...t, noModel: undefined } : null))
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
    const over = mustStop(await store.task(f.run.task), f.run)
    if (f.state === 'running' && over) {
      await settleStopped(deps, f.run, f.terminal)
      continue
    }
    // Lost only when its machine answers: its terminal may still run there.
    if (f.state === 'lost' && (f.run.correction || over) && mayStillRun(deps, f.run, machines)) continue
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
    const there = !!run && run.state !== 'ended' && (!run.terminal || !!run.ending || terminals.some(x => x.address === run.terminal && x.state !== 'finished'))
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
