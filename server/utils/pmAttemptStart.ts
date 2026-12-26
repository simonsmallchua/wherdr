// Several attempts at one task, side by side (shared/pm/attempts.ts): started from one
// commit read once, each placed and held for room on its own, each ended with its report.
// The task itself goes no further: choosing an attempt is what moves it on.
import { dirname } from 'node:path'
import { ATTEMPTS, attemptAtWork, attemptTask, attemptsText, openAttempts, racing, type Attempt, type AttemptKey } from '../../shared/pm/attempts'
import { coordinatorStartRefusal } from '../../shared/pm/autopilot'
import { byBoardOrder } from '../../shared/pm/boardOrder'
import { fileConflict } from '../../shared/pm/files'
import { isNoChange, parseNoChange } from '../../shared/pm/noChange'
import { parseBlockedOn } from '../../shared/pm/park'
import { DONE_CMD } from '../../shared/pm/advance'
import { allowedMachines, cloneOn, type Project } from '../../shared/pm/project'
import { showIds } from '../../shared/pm/projectKey'
import { LABEL, startBase, taskPlan, workerPlan, type LabelledTerminal, type Run, type Task } from '../../shared/pm/run'
import { initialState, onEvent } from '../../shared/pm/steps'
import { notStarted, type Stopper } from '../../shared/pm/stop'
import { isPublic, leakText } from '../../shared/pm/visibility'
import type { Prefs, Template } from '../../shared/pm/workflow'
import { CoreError } from './core'
import { homeOf } from './coreCreate'
import { HerdrError } from './herdr'
import { placeAttempt, startCommit } from './pmAttempts'
import { filesNow, mergingOf, oneStart, runOn, startTask, type PmLaunchDeps, type StartOpts } from './pmLaunch'
import { atWork, forgetMemory, placesTaken, startingOn, workerStarting } from './pmMemory'
import { placeFor } from './pmPlace'
import { killTerminal } from './pmProcs'
import { noteSession } from './pmSession'
import { endAgents } from './pmStop'
import { branchLeaks } from './pmVisibility'
import { namedAgents } from './settings'

function no(why: string): never { throw new HerdrError('refused', why) }

const change = (t: Task, key: AttemptKey, to: Partial<Attempt>): Task =>
  ({ ...t, attempts: { ...t.attempts!, list: t.attempts!.list.map(a => (a.key === key ? { ...a, why: undefined, ...to } : a)) } })
const note = ({ store }: Pick<PmLaunchDeps, 'store'>, id: string, key: AttemptKey, to: Partial<Attempt>, text?: string) =>
  store.updateTask(id, t => (attemptAtWork(t, key) ? change(t, key, to) : null), text ? { by: 'engine', text: `attempt ${key.toUpperCase()}: ${text}` } : undefined)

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
// writes on the task goes to the attempt. Once it ended, or its task was stopped or archived,
// nothing is written and the start is over; an agent it had started ends.
function attemptDeps(deps: PmLaunchDeps, key: AttemptKey): PmLaunchDeps {
  const { store } = deps
  const view = (t: Task) => (racing(t) ? attemptTask(t, key) : t)
  const keep = async (t: Task, text?: string) => view(await store.updateTask(t.id, x => (attemptAtWork(x, key)
    ? change({ ...x, wsFiles: t.wsFiles, shotToken: t.shotToken }, key, { machine: t.machine, run: t.run, branch: t.branch, state: t.state === 'working' ? 'working' : t.state === 'waiting' ? 'failed' : 'held', why: t.waiting })
    : null), text ? { by: 'engine', text: `attempt ${key.toUpperCase()}: ${text}` } : undefined) ?? ended(t.id, key))
  return { ...deps, store: {
    ...store, saveTask: t => keep(t), logTask: (t, _by, text) => keep(t, text),
    // Written first, then looked at: a stop either sees this run and ends it, or is seen here.
    saveRun: async (r) => {
      await store.saveRun(r)
      if (r.state === 'ended' || attemptAtWork(await store.task(r.task), key)) return
      await endRun(deps, r)
      ended(r.task, key)
    },
    task: async (id) => { const t = await store.task(id); return t && view(t) },
  } }
}

const ended = (id: string, key: AttemptKey): never => no(`Attempt ${key.toUpperCase()} of ${id} has ended: it does not start`)
// A run nothing waits for; its terminal not ended (its machine out of reach), it stays for the next tick.
async function endRun(deps: PmLaunchDeps, r: Run) {
  if (r.terminal) await killTerminal(deps, r.terminal).catch(async (e) => { if (!await over(deps, r)) throw e })
  await deps.store.updateRun(r.id, x => (x.state === 'ended' ? null : { ...x, state: 'ended', endedBy: x.endedBy ?? 'stopped' }))
}

// Its agent is over: only when herdr-core says so, never for a machine out of reach.
async function over(deps: PmLaunchDeps, r: Run) {
  if (r.state === 'ended') return true
  if (!r.terminal || (r.machine && !deps.machines().some(m => m.key === r.machine && (m.local || m.status === 'online')))) return false
  const st = await deps.call<{ state?: string }>('terminal.get', { terminal: r.terminal }, 3000)
    .catch(e => (e instanceof CoreError && e.kind === 'not_found' ? { state: 'finished' } : null))
  return st?.state === 'finished'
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
    // Ended, its agent still there: endAttempt was cut short.
    if (a.state === 'ready' || a.state === 'failed') {
      for (const r of runs.filter(x => x.variant === a.key && x.state !== 'ended')) await endRun(deps, r).catch(() => {})
      continue
    }
    const r = a.state === 'working' ? runs.find(x => x.id === a.run) : undefined
    if (!r || !await over(deps, r)) continue
    if (r.state !== 'ended') {
      if (r.terminal) await killTerminal(deps, r.terminal).catch(() => {})
      await store.saveRun({ ...r, state: 'ended', endedBy: 'lost' })
    }
    await note(deps, id, a.key, { state: 'failed', why: 'its agent ended without a report' }, 'failed: its agent ended without a report')
  }
  for (const { key } of task.attempts!.list) {
    const now = await store.task(id), a = now?.attempts?.list.find(x => x.key === key)
    if (!now || !racing(now) || now.stopped) return
    if (a?.state !== 'held') continue
    const d = attemptDeps(deps, key)
    let { hold, on, started } = await inPlaceTurn(() => place(d, now, a))
    if (on !== undefined) {
      try { await startTask(d, id, { on, anyway: true, attempt: opts(deps, now, key) }) } catch (e) { hold = (e as Error).message } finally { started!() }
      forgetMemory(on)
      // Over before it was recorded as at work: what it left ends too.
      if (!attemptAtWork(await store.task(id), key)) {
        for (const r of (await store.runs()).filter(x => x.task === id && x.variant === key && x.state !== 'ended')) await endRun(deps, r).catch(() => {})
      }
    }
    if (hold && hold !== a.why) await note(deps, id, key, { why: hold }, a.why ? undefined : `waits: ${hold}`)
  }
  const last = (await store.task(id))!
  if (!racing(last) || last.stopped) return
  const open = openAttempts(last)
  if (open.length) {
    const held = open.filter(a => a.state === 'held' && a.why).map(a => `Attempt ${a.key.toUpperCase()}: ${a.why}`).join('; ') || undefined
    if (held !== last.held) await store.updateTask(id, t => (racing(t) ? { ...t, held } : null))
  } else if (last.state === 'working') {
    const waiting = `Its attempts are over: ${attemptsText(last)}. This wherdr cannot choose one yet: their branches stay; stop the task, then archive it`
    await store.updateTask(id, t => (racing(t) && !t.stopped && !openAttempts(t).length ? { ...t, state: 'waiting', waiting, waitKind: undefined, held: undefined } : null), { by: 'engine', text: waiting })
  }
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

const opts = (deps: PmLaunchDeps, task: Task, key: AttemptKey): NonNullable<StartOpts['attempt']> => ({
  key,
  atWork: async () => !!attemptAtWork(await deps.store.task(task.id), key),
  place: async (on, repo, paths) => {
    const r = await placeAttempt(deps, on, repo, paths, task.attempts!.from)
    return 'env' in r ? { env: { ...r.env, WHERDR_ATTEMPT: key } } : r
  },
  text: instructions => [`## Attempt ${key.toUpperCase()} of ${task.attempts!.list.length}`, '',
    'Other agents make their own attempt at this same task now, each in its own folder; the user keeps one. Work alone, and change nothing outside this worktree: '
    + 'no push, no pull request, no deployment, no change to a shared service or its data, whatever the task or its step says.',
    ...(key === 'a' ? [] : [`Where a text names the task's folder \`tasks/${task.id}\`, yours is \`${dirname(instructions)}\`.`]), ''],
})

// An attempt's agent reported: it ends, its work stays. The task's step does not move.
export async function endAttempt(deps: PmLaunchDeps, run: Run, said: string) {
  const { store } = deps, key = run.variant!, blocked = parseBlockedOn(said), ready = !said.startsWith('blocked:')
  const { task, p } = await store.taskWorkflow(run.task)
  // A public repository with no leak check of its own: scanned first, where this attempt works, as any worker's report.
  if (ready && attemptAtWork(task, key) && p && isPublic(p)) {
    const leaks = await branchLeaks(deps, runOn(deps, run), run, task!.attempts!.from)
    if (leaks.length) {
      await deps.call('terminal.send', { terminal: run.terminal, text: showIds([p], `${leakText(leaks)}\n\nWhen done: ${DONE_CMD}`) }, 30000)
      return void await note(deps, run.task, key, {}, `leak scan, ${leaks.length} finding(s)`)
    }
  }
  const r = await noteSession(deps, run) // readable only while it runs
  const why = ready ? isNoChange(said) ? `nothing to change: ${parseNoChange(said) ?? 'no reason given'}` : undefined : `blocked on ${blocked ? `${blocked.on}: ${blocked.need}` : 'something it does not name'}`
  // Said before its agent ends: a start still watching it does not take that end for a failure.
  await note(deps, run.task, key, { state: ready ? 'ready' : 'failed', why }, [ready ? 'ready' : 'failed', why].filter(Boolean).join(', '))
  await killTerminal(deps, r.terminal!)
  await store.saveRun({ ...r, state: 'ended', endedBy: ready ? 'released' : 'stopped', endedAt: Date.now() })
}

// Agents of attempts that ended before herdr-core said where they run (its answer to the launch was lost): found by
// their run's label, at whichever tick they show up, also after a restart of wherdr or once their machine is back.
export async function endLateAttempts(deps: PmLaunchDeps, terminals: LabelledTerminal[]) {
  const runs = await deps.store.runs()
  for (const x of terminals.filter(t => t.state !== 'finished')) {
    const run = runs.find(r => r.id === x.labels?.[LABEL.run])
    if (run?.variant && run.state === 'ended') await killTerminal(deps, x.address).then(() => { x.state = 'finished' }, () => {})
  }
}

// Every tick: attempts whose agent is gone, those that waited for room, and the end of the last one.
export async function attemptsTick(deps: PmLaunchDeps) {
  for (const { id } of (await deps.store.tasks()).filter(racing).sort(byBoardOrder)) await pass(deps, id).catch(() => {}) // tried again at the next tick
}
