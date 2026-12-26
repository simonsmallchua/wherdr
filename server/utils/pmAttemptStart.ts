// Several attempts at one task, side by side (shared/pm/attempts.ts): started from one
// commit read once, each placed and held for room on its own, each ended with its report.
// The task itself goes no further: choosing an attempt is what moves it on.
import { dirname } from 'node:path'
import { ATTEMPTS, attemptTask, attemptsText, openAttempts, racing, type Attempt, type AttemptKey } from '../../shared/pm/attempts'
import { byBoardOrder } from '../../shared/pm/boardOrder'
import { fileConflict } from '../../shared/pm/files'
import { isNoChange, parseNoChange } from '../../shared/pm/noChange'
import { parseBlockedOn } from '../../shared/pm/park'
import { allowedMachines, cloneOn } from '../../shared/pm/project'
import { startBase, workerPlan, type Run, type Task } from '../../shared/pm/run'
import { initialState, onEvent } from '../../shared/pm/steps'
import { notStarted, type Stopper } from '../../shared/pm/stop'
import type { Prefs } from '../../shared/pm/workflow'
import { CoreError } from './core'
import { homeOf } from './coreCreate'
import { HerdrError } from './herdr'
import { placeAttempt, startCommit } from './pmAttempts'
import { mergingOf, oneStart, runOn, startTask, type PmLaunchDeps, type StartOpts } from './pmLaunch'
import { forgetMemory } from './pmMemory'
import { placeFor } from './pmPlace'
import { killTerminal } from './pmProcs'
import { noteSession } from './pmSession'
import { endAgents, load } from './pmStop'
import { namedAgents } from './settings'

function no(why: string): never { throw new HerdrError('refused', why) }

const change = (t: Task, key: AttemptKey, to: Partial<Attempt>): Task =>
  ({ ...t, attempts: { ...t.attempts!, list: t.attempts!.list.map(a => (a.key === key ? { ...a, why: undefined, ...to } : a)) } })
const note = ({ store }: Pick<PmLaunchDeps, 'store'>, id: string, key: AttemptKey, to: Partial<Attempt>, text?: string) =>
  store.updateTask(id, t => (racing(t) ? change(t, key, to) : null), text ? { by: 'engine', text: `attempt ${key.toUpperCase()}: ${text}` } : undefined)

// prefs: each attempt's agent and model, in order (none: the task's own for all).
export async function startAttempts(deps: PmLaunchDeps, id: string, who: Stopper, by: string, count: number, prefs?: Prefs[]): Promise<Task> {
  const { store } = deps
  if (who.who === 'coordinator' && who.wake) no('Attempts start only in a turn of the user, never in a wake')
  await oneStart(id, 'worker', async () => {
    const { task, plan, workflow: t, project: p } = await load(deps, id), max = t?.taskTypes[task.type]?.attempts
    if (!t || !p || !max) no(`Task type "${task.type}" does not allow attempts: its workflow sets no "attempts"`)
    if (!Number.isInteger(count) || count < 2 || count > max) no(`Task type "${task.type}" takes 2 to ${max} attempts`)
    if (task.kind === 'feature' || task.state !== 'todo' || task.attempts || !notStarted(task, await store.runs())) no(`${id} is not a task still to start: attempts are asked for at its first start`)
    if (task.fromBranch) no(`${id} continues the branch ${task.fromBranch}: attempts start from one commit of the base`)
    const first = onEvent(plan, initialState(), { kind: 'start' }, Date.now()).state, step = plan[first.at]
    if (step?.holder !== 'worker' || step.ends !== 'report') no(`Task type "${task.type}" does not begin with a worker's step that ends with its report`)
    const same = fileConflict(task, await store.tasks(), await mergingOf(store))
    if (same) no(`${id} waits for ${same.task}: same files (${same.files.join(', ')})`)
    const named = await namedAgents(), agents: string[] = []
    const list = ATTEMPTS.slice(0, count).map((key, i): Attempt => {
      // Its own agent never runs with the model the task names for another one.
      const own = prefs ? { ...task.prefs, model: undefined, ...prefs[i] } : task.prefs, w = workerPlan(t, { ...task, prefs: own }, named)
      if ('reason' in w) no(`Attempt ${key.toUpperCase()}: ${w.reason}`)
      agents.push(`${key.toUpperCase()} ${w.agent ?? w.program} ${w.model}`)
      return { key, state: 'held', ...(own ? { prefs: own } : {}) }
    })
    const base = startBase(t, task, p).base ?? '', why: string[] = []
    let from = ''
    for (const machine of allowedMachines(p)) {
      const r = await (async () => {
        const on = runOn(deps, { machine }), home = await homeOf(deps, on), repo = home && cloneOn(p, machine, home)
        return repo ? startCommit(deps, on, repo, t.taskTypes[task.type]!.start ?? base) : { why: 'no clone of the project there' }
      })().catch((e: Error) => ({ why: e.message }))
      if ('commit' in r) { from = r.commit; break }
      why.push(r.why)
    }
    if (!from) no(why.join('; '))
    const saved = await store.updateTask(id, x => (x.state === 'todo' && !x.run && !x.attempts && !x.step?.started
      ? { ...x, state: 'working', waiting: undefined, waitKind: undefined, held: undefined, sameFiles: undefined, machineWait: undefined, startWait: undefined, base, step: { ...first, told: first.since }, attempts: { from, at: Date.now(), by, list } }
      : null), { by, text: `started ${count} attempts from ${from.slice(0, 7)}: ${agents.join(', ')}` })
    if (!saved) throw new HerdrError('busy', `${id} changed meanwhile: try again`)
  })
  await pass(deps, id)
  return (await store.task(id))!
}

// One attempt as the only worker of the task, for the ordinary start: what that start
// writes on the task goes to the attempt.
function attemptDeps(deps: PmLaunchDeps, key: AttemptKey): PmLaunchDeps {
  const { store } = deps
  const view = (t: Task) => (racing(t) ? attemptTask(t, key) : t)
  const keep = async (t: Task, text?: string) => view(await store.updateTask(t.id, x => (racing(x)
    ? change({ ...x, wsFiles: t.wsFiles, shotToken: t.shotToken }, key, { machine: t.machine, run: t.run, branch: t.branch, state: t.state === 'working' ? 'working' : t.state === 'waiting' ? 'failed' : 'held', why: t.waiting })
    : null), text ? { by: 'engine', text: `attempt ${key.toUpperCase()}: ${text}` } : undefined) ?? t)
  return { ...deps, store: {
    ...store, saveTask: t => keep(t), logTask: (t, _by, text) => keep(t, text),
    task: async (id) => { const t = await store.task(id); return t && view(t) },
  } }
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
    const r = a.state === 'working' ? runs.find(x => x.id === a.run) : undefined
    if (!r || !await over(deps, r)) continue
    const ready = r.endedBy === 'released' // endAttempt was cut short
    if (r.state !== 'ended') {
      if (r.terminal) await killTerminal(deps, r.terminal).catch(() => {})
      await store.saveRun({ ...r, state: 'ended', endedBy: 'lost' })
    }
    await note(deps, id, a.key, ready ? { state: 'ready' } : { state: 'failed', why: 'its agent ended without a report' }, ready ? 'ready' : 'failed: its agent ended without a report')
  }
  for (const { key } of task.attempts!.list) {
    const now = await store.task(id), a = now?.attempts?.list.find(x => x.key === key)
    if (!now || !racing(now) || now.stopped) return
    if (a?.state !== 'held') continue
    const d = attemptDeps(deps, key), placed = await placeFor(d, attemptTask(now, key))
    // Too big for any machine, a task runs anyway; an attempt then waits for the one at work.
    const alone = 'anyway' in placed && !!placed.anyway && now.attempts!.list.some(x => x.state === 'working')
    let hold = 'hold' in placed ? placed.hold : alone ? 'Waits for another attempt to end: no machine has room for two' : ''
    if ('machine' in placed && !alone) {
      forgetMemory(placed.machine) // the next one is placed with this one counted
      await startTask(d, id, { on: placed.machine, anyway: true, attempt: opts(deps, now, key) }).catch((e: Error) => { hold = e.message })
      forgetMemory(placed.machine)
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

const opts = (deps: PmLaunchDeps, task: Task, key: AttemptKey): NonNullable<StartOpts['attempt']> => ({
  key,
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
  const r = await noteSession(deps, run) // readable only while it runs
  await killTerminal(deps, r.terminal!)
  const blocked = parseBlockedOn(said), ready = !said.startsWith('blocked:')
  await deps.store.saveRun({ ...r, state: 'ended', endedBy: ready ? 'released' : 'stopped', endedAt: Date.now() })
  const why = ready ? isNoChange(said) ? `nothing to change: ${parseNoChange(said) ?? 'no reason given'}` : undefined : `blocked on ${blocked ? `${blocked.on}: ${blocked.need}` : 'something it does not name'}`
  await note(deps, run.task, run.variant!, { state: ready ? 'ready' : 'failed', why }, [ready ? 'ready' : 'failed', why].filter(Boolean).join(', '))
}

// Every tick: attempts whose agent is gone, those that waited for room, and the end of the last one.
export async function attemptsTick(deps: PmLaunchDeps) {
  for (const { id } of (await deps.store.tasks()).filter(racing).sort(byBoardOrder)) await pass(deps, id).catch(() => {}) // tried again at the next tick
}
