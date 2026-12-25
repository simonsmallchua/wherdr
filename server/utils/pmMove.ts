// Moves a started task to another machine its project allows ("Move to…",
// shared/pm/move.ts says when and how). Everything is checked while its agent
// runs; then, in the background: its agents end, its work is committed and
// pushed, its worktree made on the target, its conversation copied there
// (pmCarry.ts; else a handover note), its worker started there. A step
// that fails brings the task back to the source, in its own conversation. The
// source's agent never starts while one may run on the target, nor the reverse.
import { CoreError } from './core'
import { HerdrError } from './herdr'
import { PATH_SETUP, homeOf, kindsOf, machineOn } from './coreCreate'
import { WRITE_SCRIPT, exec, runOn, startTask, type PmLaunchDeps } from './pmLaunch'
import { codexSession } from './pmRelease'
import { carryConversation, conversationOf } from './pmCarry'
import { ensureReady } from './pmReady'
import { forgetMemory, machineCapacity } from './pmMemory'
import { Holds } from './pmHold'
import { keptSession, lostNote, noteSession } from './pmSession'
import { killTerminal } from './pmProcs'
import { load } from './pmStop'
import { namedAgents } from './settings'
import { pmDir, shortTmp } from './pmHome'
import { taskGuards } from '../../shared/pm/actions'
import { afterIds, runFiles } from '../../shared/pm/advance'
import { countMove, wakeMoveRefusal, type Autopilot } from '../../shared/pm/autopilot'
import { DROP_CONVERSATION_SCRIPT, conversationFile, type Folders } from '../../shared/pm/carry'
import { agentsMissing } from '../../shared/pm/namedAgents'
import { MOVE_CHECK_SCRIPT, MOVE_COMMIT_SCRIPT, MOVE_DIFF_SCRIPT, MOVE_PUSH_SCRIPT, MOVE_UNDO_SCRIPT, MOVE_UNMAKE_SCRIPT, MOVE_WORKTREE_SCRIPT, leftText, moveFailedText, moveRefusal, movedNote, movedText, movingNow, movingText, parseCommit, type Move } from '../../shared/pm/move'
import { cloneOn, taskMachine } from '../../shared/pm/project'
import { TMP_DIR, taskAgents, taskPaths, waitOf, workerPlan, type Run, type Task } from '../../shared/pm/run'
import { handoverText, stoppedText } from '../../shared/pm/stop'
import { throttleHit, throttleOf } from '../../shared/pm/throttle'
import { isPublic, scanDiff } from '../../shared/pm/visibility'

const LONG = 600 // s: the repository's hooks, a large push, a first checkout
const moving = new Holds('move of', 60 * 60_000)

const latestWorker = async (deps: PmLaunchDeps, id: string) =>
  (await deps.store.runs()).filter(r => r.task === id && r.role === 'worker').sort((a, b) => b.startedAt - a.startedAt)[0]
const refuse = (why: string) => new HerdrError('refused', why)
const saidBy = (r: { out: string, code: number | null }) => r.out.split('\n').pop()?.trim().slice(0, 400) || (r.code === null ? 'no answer in time' : `exit ${r.code}`)

// A step's script on a machine: its output, or a throw with why it stopped.
async function run(deps: PmLaunchDeps, on: string | undefined, script: string, args: string[], timeout?: number) {
  const r = await exec(deps, on, `${PATH_SETUP}\n${script}`, args, undefined, timeout)
  if (r.code !== 0) throw new Error(saidBy(r))
  return r.out
}

// Certain that the terminal's program ended; no answer is no proof.
const ended = (deps: PmLaunchDeps, terminal: string) =>
  deps.call<{ state?: string }>('terminal.get', { terminal }, 5000)
    .then(t => t?.state === 'finished', e => e instanceof CoreError && e.kind === 'not_found')

// Who asks: the user in the sheet, else a coordinator (as the log names it), why, and in a wake its autopilot.
export interface MoveAsk { by: string, why?: string, wake?: { autopilot?: Autopilot } }

// Answers once the checks passed and the task is marked moving; done: the rest.
export async function moveTask(deps: PmLaunchDeps, id: unknown, to: string, { by, why, wake }: MoveAsk = { by: 'user' }): Promise<{ task: Task, move: Move, done: Promise<void> }> {
  const { store } = deps
  const first = await store.task(id)
  if (!first) throw new HerdrError('not_found', 'Unknown task')
  const release = moving.take(first.id, 'its move')
  if (!release) throw new HerdrError('busy', `${first.id} is already moving`)
  try {
    const { task, plan, workflow: t, project: p } = await load(deps, first.id)
    if (!p || !t) throw refuse('The project has no workflow')
    const last = await latestWorker(deps, task.id)
    const worker = last && await noteSession(deps, last)
    const refused = moveRefusal(task, plan[task.step?.at ?? -1], worker, !!worker?.terminal && worker.state !== 'ended')
    if (refused || !worker) throw refuse(refused ?? 'It never started')
    if (wake) {
      // Asked of its terminal too: the task says it waits only at the engine's next pass.
      const asks = task.stopped ? undefined : waitOf(await deps.call<Parameters<typeof waitOf>[0]>('terminal.get', { terminal: worker.terminal }, 5000))
      const no = wakeMoveRefusal(task, wake.autopilot, !!asks)
      if (no) throw refuse(no)
    }
    if (worker.machine === to) throw refuse(`${task.id} is already there`)
    const allowed = taskMachine({}, p, to)
    if ('refused' in allowed) throw refuse(allowed.refused)
    const label = (key: string) => deps.machines().find(m => m.key === key)?.label ?? key
    // The target, then the source: nothing is touched yet.
    const { on } = machineOn(deps, to)
    const named = await namedAgents(), next = workerPlan(t, task, named)
    if ('reason' in next) throw refuse(next.reason)
    if (!(await kindsOf(deps, on)).includes(next.program)) throw refuse(`${next.program} is not installed on ${label(to)}`)
    const lacking = agentsMissing(taskAgents(t, task, named), named, to)
    if (lacking) throw refuse(`${label(to)}: ${lacking}`)
    const clone = cloneOn(p, to, await homeOf(deps, on))
    if (!clone) throw refuse(`wherdr knows no clone of the project on ${label(to)}`)
    const hit = throttleHit(await machineCapacity(deps, to), throttleOf(p))
    if (hit) throw refuse(`${label(to)} has no room now: ${hit.text}`)
    await ensureReady(deps, p, t, task, to, clone, true)
    const guarded = [...new Set(['main', 'master', p.base, task.base, ...taskGuards(t, task.type).protected.map(g => g.value)])].filter((b): b is string => !!b)
    await run(deps, runOn(deps, worker), MOVE_CHECK_SCRIPT, [worker.worktree, worker.branch, ...guarded])
      .catch((e: Error) => { throw refuse(`${task.id} cannot move: ${e.message}`) })
    const talk = await conversationOf(deps, worker, next.program).catch((e: Error) => { throw refuse(`${task.id} cannot move: ${e.message}`) })

    const at = Date.now()
    const move: Move = { to, toLabel: label(to), from: worker.machine, fromLabel: label(worker.machine), by, ...(why ? { why } : {}), at, run: worker.id, ...('lost' in talk ? { fresh: talk.lost } : {}), ...(task.stopped ? { was: task.stopped } : {}) }
    // On the task as it is now: the checks took a while.
    const marked = await store.updateTask(task.id, now =>
      now.run !== task.run || now.step?.since !== task.step?.since || now.stopped?.at !== task.stopped?.at || moveRefusal(now, plan[now.step?.at ?? -1], worker, true) ? null
        // Parked: the engine's passes leave it alone meanwhile.
        : { ...now, move, held: undefined, ...(wake ? { moves: countMove(now) } : {}), ...(now.stopped ? {} : { parked: { on: move.toLabel, need: movingText(move), at, before: afterIds(now) } }) },
    { by, text: `asked to move it from ${move.fromLabel} to ${move.toLabel}${why ? `: ${why}` : ''}` })
    if (!marked?.move || marked.move.at !== at) throw refuse(`${task.id} changed while ${move.toLabel} was checked: try again`)
    const done = carry(deps, marked, move, worker, clone)
      .catch((e: Error) => console.warn(`[pm] move of ${task.id}: ${e.message}`)).finally(release)
    return { task: marked, move, done }
  } catch (e) { release(); throw e }
}

async function carry(deps: PmLaunchDeps, task: Task, move: Move, worker: Run, clone: string) {
  const { store } = deps, source = runOn(deps, worker)
  let step = 'stopping its agent'
  const note = (more: Partial<Move>) => { Object.assign(move, more); return store.updateTask(task.id, t => ({ ...t, move: { ...move } })) }
  try {
    await endSource(deps, task)
    step = 'committing its work'
    const work = parseCommit(await run(deps, source, MOVE_COMMIT_SCRIPT, [worker.worktree, worker.branch, `WIP: ${task.id} moves to another machine`, TMP_DIR], LONG))
    await note({ ...(work.wip ? { wip: work.wip } : {}), ...(work.left.length ? { left: work.left.slice(0, 200) } : {}) })
    if (!/^[0-9a-f]{40,}$/.test(work.head)) throw new Error('its last commit could not be read')
    const p = (await store.projects()).find(x => x.key === task.project)
    if (work.wip && p && isPublic(p)) {
      const leaks = scanDiff(await run(deps, source, MOVE_DIFF_SCRIPT, [worker.worktree, work.wip]))
      if (leaks.length) throw new Error(`the repository is public and its uncommitted work has what looks private: ${leaks.map(l => `${l.what} in ${l.file}`).join('; ')}`)
    }
    step = 'pushing its branch'
    await run(deps, source, MOVE_PUSH_SCRIPT, [worker.worktree, worker.branch], LONG)
    step = `making its worktree on ${move.toLabel}`
    const { on } = machineOn(deps, move.to)
    const home = await homeOf(deps, on), paths = taskPaths(home, task.id, worker.branch, pmDir())
    // Recorded first: a worktree made by a call whose answer is lost is this move's too (removed only when clean).
    if ((await exec(deps, on, '[ -e "$1" ]', [paths.worktree])).code === 1) await note({ made: { repo: clone, worktree: paths.worktree, head: work.head } })
    await run(deps, on, MOVE_WORKTREE_SCRIPT, [clone, paths.worktree, worker.branch, work.head, work.start, work.taken], LONG)
    step = 'copying its report'
    const was = runFiles(worker.instructions), now = runFiles(paths.instructions)
    for (const k of ['note', 'before', 'files'] as const) {
      const r = await exec(deps, source, '[ -e "$1" ] || exit 4; cat "$1"', [was[k]])
      if (r.code === 4) continue
      if (r.code !== 0 || (await exec(deps, on, WRITE_SCRIPT, [now[k]], `${r.out}\n`)).code !== 0) throw new Error(`${was[k].split('/').pop()} could not be copied`)
    }
    if (!move.fresh) {
      step = 'carrying its conversation'
      // Its run as its agent left it: it may have changed conversation since the checks.
      const last = (await store.runs()).find(r => r.id === worker.id) ?? worker
      const talk = await conversationOf(deps, last, last.program)
      if ('lost' in talk) throw new Error(talk.lost)
      const file = conversationFile(last.program, home, paths.worktree, last.session!)
      await note({ talk: { file, session: last.program === 'omp' ? file : last.session! } })
      const folders: Folders = [[worker.worktree, paths.worktree], [`${await homeOf(deps, source)}/${pmDir()}`, `${home}/${pmDir()}`]]
      await carryConversation(deps, source, on, talk.files, file, folders)
    }
    step = `starting its agent on ${move.toLabel}`
    const { plan } = await load(deps, task.id)
    const handover = `${handoverText({ ...task, stopped: { by: move.by === 'user' ? 'the user' : move.by, why: `it moves from ${move.fromLabel} to ${move.toLabel}${move.why ? ` (${move.why})` : ''}`, at: move.at } }, plan, worker.branch, move.talk ? undefined : worker)}\n${movedNote(move, worker.worktree, paths.worktree)}`
    await store.updateTask(task.id, t => ({ ...t, machine: move.to, branch: worker.branch }))
    const started = await startTask(deps, task.id, { handover, revive: true, moving: true, by: move.by, ...(move.talk ? { resume: { session: move.talk.session, text: movedText(move, worker.worktree, paths.worktree), program: worker.program, agent: worker.agent, model: worker.model } } : {}) }).catch((e: Error) => e)
    if (!arrived(await latestWorker(deps, task.id), move)) throw started instanceof Error ? started : new Error(started.waiting ?? 'its agent did not start')
    await finish(deps, task.id, move)
  } catch (e) { await back(deps, task.id, move, `${step}: ${(e as Error).message}`) }
}

// Its worker runs on the target, or may (a start not confirmed yet, a terminal lost since).
const arrived = (r: Run | undefined, m: Move) => !!r && r.machine === m.to && r.startedAt >= m.at && (r.state !== 'ended' || r.endedBy === 'lost')

// Its agents, ended for certain. Their runs end first: no pass takes them for dead ones.
async function endSource(deps: PmLaunchDeps, task: Task) {
  const { store } = deps
  for (const live of (await store.runs()).filter(r => r.task === task.id && r.state !== 'ended')) {
    const r = await noteSession(deps, live)
    if (!r.terminal) throw new Error(`the ${r.role} is still starting`)
    await store.saveRun({ ...r, state: 'ended', endedBy: 'stopped' })
    const err = await killTerminal(deps, r.terminal).then(() => '', (e: Error) => e.message)
    if (!(await ended(deps, r.terminal))) {
      await store.saveRun(r)
      throw new Error(`the ${r.role} could not be ended${err ? ` (${err})` : ''}`)
    }
  }
}

async function finish(deps: PmLaunchDeps, id: string, m: Move) {
  forgetMemory(m.to)
  const left = leftText(m.left)
  // omp or Claude may have refused it there: its second start is a new conversation.
  const same = !!m.talk && (await latestWorker(deps, id))?.session === m.talk.session
  await deps.store.updateTask(id, t => ({
    ...t, move: undefined, parked: t.parked?.at === m.at ? undefined : t.parked,
    ...(t.step ? { step: { ...t.step, told: t.step.since } } : {}), // the handover gave the step's text
  }), { by: m.by, text: `moved it from ${m.fromLabel} to ${m.toLabel}${m.why ? ` (${m.why})` : ''}: ${m.wip ? `its uncommitted work is in the commit ${m.wip.slice(0, 10)} (WIP)` : 'nothing was uncommitted'}; ${same ? 'it goes on there in its conversation' : `its conversation stays on ${m.fromLabel}${m.fresh ? ` (${m.fresh})` : ''}, a new agent read a handover note`}${left ? `; ${left}` : ''}` })
}

// The task goes on at the source: its agent still there, or its conversation taken up again
// (stopped: stopped as before). why: the step that failed, and its reason.
async function back(deps: PmLaunchDeps, id: string, m: Move, why: string) {
  const { store } = deps, failed = why.trim().slice(0, 600)
  const source = (await store.runs()).find(r => r.id === m.run)
  if (!source) return
  const off = <T>(p: Promise<T>) => p.catch(() => undefined)
  // Nothing of the target counts any more: its failed runs name the source again, for later starts.
  for (const r of (await store.runs()).filter(r => r.task === id && r.role === 'worker' && r.machine === m.to && r.startedAt >= m.at))
    await store.saveRun({ ...source, id: r.id, startedAt: r.startedAt, terminal: undefined, state: 'ended', endedBy: 'stopped' })
  const undone = m.wip ? await off(exec(deps, runOn(deps, source), `${PATH_SETUP}\n${MOVE_UNDO_SCRIPT}`, [source.worktree, m.wip, source.branch])) : undefined
  const kept = !!m.wip && undone?.out !== 'undone'
  let rest = ''
  if (m.talk) await off(Promise.resolve().then(() => exec(deps, machineOn(deps, m.to).on, DROP_CONVERSATION_SCRIPT, [m.talk!.file])))
  if (m.made) {
    const made = m.made
    const r = await off(Promise.resolve().then(() => exec(deps, machineOn(deps, m.to).on, MOVE_UNMAKE_SCRIPT, [made.repo, made.worktree, source.branch, made.head, shortTmp(made.worktree)], undefined, LONG)))
    if (r?.code !== 0) rest = `; its worktree on ${m.toLabel} stays (${made.worktree})`
  }
  const text = `could not move to ${m.toLabel}, at ${failed}${kept ? `; its uncommitted work is now the commit ${m.wip!.slice(0, 10)} (WIP)` : ''}${rest}`
  const over = (t: Task): Task => ({ ...t, move: { ...m, made: undefined, talk: undefined, failed }, parked: t.parked?.at === m.at ? undefined : t.parked })
  const home = (t: Task): Task => ({ ...t, machine: m.from, run: source.id, branch: source.branch, waiting: undefined, waitKind: undefined, recovery: undefined, held: undefined })
  if (m.was) {
    const was = m.was
    return void await store.updateTask(id, t => ({ ...over(home(t)), state: 'waiting', stopped: was, waiting: stoppedText(was) }), { by: 'engine', text: `${text}; it stays stopped on ${m.fromLabel}` })
  }
  // Its agent was never ended for certain: it goes on, no second one.
  if (source.terminal && (source.state !== 'ended' || !(await ended(deps, source.terminal)))) {
    if (source.state === 'ended') await store.saveRun({ ...source, state: 'running', endedBy: undefined })
    return void await store.updateTask(id, t => ({ ...over(home(t)), state: 'working' }), { by: 'engine', text: `${text}; its agent goes on, on ${m.fromLabel}` })
  }
  await store.updateTask(id, t => ({ ...home(t), state: 'working', stopped: undefined }))
  const { task, plan } = await load(deps, id)
  const say = moveFailedText({ ...m, failed }, kept)
  const { session = undefined, lost = undefined } = source.program === 'codex' ? { session: source.session ?? await codexSession(deps, source) } : await keptSession(deps, source).catch(() => ({ session: source.session }))
  const handover = handoverText({ ...task, stopped: { by: 'the engine', why: say, at: Date.now() } }, plan, source.branch, session ? undefined : source)
  const started = await startTask(deps, id, { handover, revive: true, moving: true, ...(session ? { resume: { session, text: say, program: source.program, agent: source.agent, model: source.model } } : {}) })
    .catch((e: Error) => store.updateTask(id, t => ({ ...t, state: 'waiting', waiting: e.message })))
  await store.updateTask(id, over, { by: 'engine', text: `${text}; ${started?.state === 'working' ? `it goes on on ${m.fromLabel}${session ? ', in its conversation' : ''}${lostNote(lost)}` : `and it could not start again on ${m.fromLabel}: ${started?.waiting ?? 'unknown'}`}` })
}

// Moves cut by a restart, once runs are reconciled: an agent there ends it well, else the task goes back.
export async function recoverMoves(deps: PmLaunchDeps) {
  for (const task of await deps.store.tasks()) {
    const m = movingNow(task), release = m && moving.take(task.id, 'its move')
    if (!m || !release) continue
    try {
      if (arrived(await latestWorker(deps, task.id), m)) await finish(deps, task.id, m)
      else await back(deps, task.id, m, 'wherdr restarted during the move')
    } catch (e) { console.warn(`[pm] move of ${task.id} not settled: ${(e as Error).message}`) } finally { release() }
  }
}
