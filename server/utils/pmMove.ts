// Moves a started task to another machine its project allows ("Move to…",
// shared/pm/move.ts says when and how). Everything is checked while its agent
// runs; then, in the background: its agents end, its work is committed and
// pushed, its worktree made on the target, its conversation copied there
// (pmCarry.ts; else a handover note), its worker started there. A step
// that fails brings the task back to the source, in its own conversation. No agent
// starts on one machine before those on the other are known to have ended; while
// that cannot be told (a machine out of reach, an answer lost), the task stays
// moving, and recoverMoves settles it from what is really there.
import { setTimeout as sleep } from 'node:timers/promises'
import { CoreError } from './core'
import { HerdrError } from './herdr'
import { PATH_SETUP, homeOf, kindsOf, launchFailure, machineOn, noTemporary } from './coreCreate'
import { WRITE_SCRIPT, exec, outOfReach, runOn, startTask, unconfirmed, type PmLaunchDeps } from './pmLaunch'
import type { CoreList } from './pmIncidents'
import { codexSession } from './pmRelease'
import { carryConversation, conversationOf, readWhole } from './pmCarry'
import { ensureReady } from './pmReady'
import { forgetMemory, machineCapacity } from './pmMemory'
import { Holds } from './pmHold'
import { keptSession, lostNote, noteSession, sessionDoubt } from './pmSession'
import { killTerminal } from './pmProcs'
import { load } from './pmStop'
import { namedAgents } from './settings'
import { pmDir, shortTmp } from './pmHome'
import { taskGuards } from '../../shared/pm/actions'
import { afterIds, runFiles } from '../../shared/pm/advance'
import { countMove, wakeMoveRefusal, type Autopilot } from '../../shared/pm/autopilot'
import { lostToRestart } from '../../shared/coreInventory'
import { DROP_CONVERSATION_SCRIPT, conversationFile, parseFiles, type Folders } from '../../shared/pm/carry'
import { agentsMissing } from '../../shared/pm/namedAgents'
import { BESIDE, MOVE_CHECK_SCRIPT, MOVE_COMMIT_SCRIPT, MOVE_OUTGOING_SCRIPT, MOVE_PUSH_SCRIPT, MOVE_UNDO_SCRIPT, MOVE_UNMAKE_SCRIPT, MOVE_WORKTREE_SCRIPT, leftLines, leftText, moveFailedText, moveRefusal, movedNote, movedText, movingNow, movingText, parseCommit, type Move } from '../../shared/pm/move'
import { isNeedsHuman, parseNeedsHuman } from '../../shared/pm/needsHuman'
import { keptHolds, type KeptTerminal } from '../../shared/pm/programResume'
import { cloneOn, taskMachine } from '../../shared/pm/project'
import { taskWorker } from '../../shared/pm/attempts'
import { LABEL, STARTING_MS, TMP_DIR, correctionRound, taskAgents, taskPaths, waitOf, workerPlan, type Run, type Task } from '../../shared/pm/run'
import { handoverText, stoppedText } from '../../shared/pm/stop'
import { throttleHit, throttleOf } from '../../shared/pm/throttle'
import { isPublic, maskLeaks, scanDiff } from '../../shared/pm/visibility'

const LONG = 600 // s: the repository's hooks, a large push, a first checkout
const RETRY_MS = 1000
const BACK_STARTS = 5 // at the source, one per pass: an agent that stops at once each time is the user's to look at
const moving = new Holds('move of', 3 * 60 * 60_000)
const wipText = (id: string) => `WIP: ${id} moves to another machine`

const refuse = (why: string) => new HerdrError('refused', why)
const saidBy = (r: { out: string, code: number | null }) => r.out.split('\n').pop()?.trim().slice(0, 400) || (r.code === null ? 'no answer in time' : `exit ${r.code}`)

// A step's script on a machine: its output, or a throw with why it stopped.
async function run(deps: PmLaunchDeps, on: string | undefined, script: string, args: string[], timeout?: number) {
  const r = await exec(deps, on, `${PATH_SETUP}\n${script}`, args, undefined, timeout)
  if (r.code !== 0) throw new Error(saidBy(r))
  return r.out
}

// A run's agent as it really is, whatever the run says: its terminal, or (a start never
// confirmed) the one with its label. 'unknown': no proof either way. shell: that terminal
// lives, but holds no agent (herdr-core kept it over a restart).
interface Seen { life: 'live' | 'ended' | 'unknown', terminal?: string, shell?: boolean }
async function agentOf(deps: PmLaunchDeps, r: Run): Promise<Seen> {
  for (let i = 0; ; i++) {
    const found = await lookAt(deps, r).catch((): Seen => ({ life: 'unknown' }))
    if (found.life !== 'unknown' || i === 2) return found
    await sleep(RETRY_MS)
  }
}
type Terminal = KeptTerminal & Parameters<typeof waitOf>[0]
async function lookAt(deps: PmLaunchDeps, r: Run): Promise<Seen> {
  if (r.gone) return { life: 'ended' }
  const { m } = machineOn(deps, r.machine) // throws while it is out of reach: its terminals are then not known
  const get = (terminal: string) => deps.call<Terminal>('terminal.get', { terminal }, 5000).catch((e) => { if (e instanceof CoreError && e.kind === 'not_found') return; throw e })
  let { terminal } = r, t = terminal ? await get(terminal) : undefined
  if (!t) {
    const list = await deps.call<CoreList>('terminal.list', { all: true, labels: { [LABEL.install]: await deps.store.install(), [LABEL.run]: r.id } }, 8000)
    terminal = list.terminals.find(x => x.labels?.[LABEL.run] === r.id)?.address
    t = terminal ? await get(terminal) : undefined
    if (!t) {
      // Its absence proves something only in a list its machine is in, and once a start still on its way would have shown.
      const whole = m.local || list.machines?.some(x => x.name === m.label && x.state === 'connected')
      return { life: !whole || (!r.terminal && Date.now() - r.startedAt < STARTING_MS) ? 'unknown' : 'ended' }
    }
  }
  if (!t.state) return { life: 'unknown' }
  // Another run's: the address was given again since.
  if (t.state === 'finished' || t.labels?.[LABEL.run] !== r.id) return { life: 'ended' }
  return { life: 'live', terminal, shell: (lostToRestart(t) || !!t.foreground?.argv?.length) && keptHolds(r, t) !== 'agent' }
}

// Its agent, killed when there (keep: unless its last answer says so). Only 'ended' is a proof; err: what the kill answered.
async function endRun(deps: PmLaunchDeps, r: Run, keep?: (t: Terminal) => string | undefined): Promise<{ life: Seen['life'], err?: string }> {
  const { life, terminal } = await agentOf(deps, r)
  if (life === 'ended' || !terminal) return { life }
  const err = await killTerminal(deps, terminal, keep).then(() => undefined, (e: Error) => e.message)
  return { life: (await agentOf(deps, r)).life, err }
}

// Is a worker a start left behind at work now? run: it is, on its terminal; waits: not known yet;
// neither: it is not (failed: it stopped at once). watched: startTask itself saw it start.
interface AtWork { run?: Run, waits?: string, failed?: string }
async function atWork(deps: PmLaunchDeps, m: Move, r: Run, where: string, watched: boolean): Promise<AtWork> {
  let seen = await agentOf(deps, r), failed: string | undefined
  if (seen.life === 'live' && !seen.shell && !watched) {
    const f = await launchFailure(deps, seen.terminal!, deps.launchWatchMs ?? 5000, r.program === 'agy')
    if (f) failed = `${r.program} stopped right after starting (exit code ${f.code})`
    seen = await agentOf(deps, { ...r, terminal: seen.terminal })
  }
  if (seen.life === 'unknown') return { waits: `whether its agent runs on ${where} is not known yet` }
  if (seen.life === 'ended') return { failed }
  // Its agent may still take the shell's place: a second look, at the next pass, decides.
  const waits = `its terminal on ${where} holds only a shell`
  if (seen.shell) return m.waits === waits ? { failed: waits } : { waits }
  return { run: { ...r, terminal: seen.terminal, state: 'running', endedBy: undefined } }
}

// A worker that waits for the user, as its terminal says it now: the task says so only at the engine's next pass.
function asksUser(t: Terminal) {
  const said = t.labels?.[LABEL.report]
  return !!waitOf(t) || (isNeedsHuman(said) && parseNeedsHuman(said!) !== 'clear')
}

// Who asks: the user in the sheet, else a coordinator (as the log names it), why, and in a wake its
// autopilot. talk: they were told that the conversation goes across; refused when it cannot.
export interface MoveAsk { by: string, why?: string, talk?: boolean, wake?: { autopilot?: Autopilot } }

// Answers once the checks passed and the task is marked moving; done: the rest.
export async function moveTask(deps: PmLaunchDeps, id: unknown, to: string, { by, why, talk: told, wake }: MoveAsk = { by: 'user' }): Promise<{ task: Task, move: Move, done: Promise<void> }> {
  const { store } = deps
  const first = await store.task(id)
  if (!first) throw new HerdrError('not_found', 'Unknown task')
  const release = moving.take(first.id, 'its move')
  if (!release) throw new HerdrError('busy', `${first.id} is already moving`)
  try {
    const { task, plan, workflow: t, project: p } = await load(deps, first.id)
    if (!p || !t) throw refuse('The project has no workflow')
    const last = taskWorker(await store.runs(), task)
    // Stopped, its agent may have survived the kill, and changed conversation since.
    const alive = !!last?.terminal && last.state === 'ended' && (await agentOf(deps, last)).life === 'live'
    const worker = last && await noteSession(deps, last, alive)
    const refused = moveRefusal(task, plan[task.step?.at ?? -1], worker, !!worker?.terminal && worker.state !== 'ended')
    if (refused || !worker) throw refuse(refused ?? 'It never started')
    // Its worker is tied to that round's model and conversation, on this machine.
    const correcting = correctionRound(plan, task.step)
    if (correcting) throw refuse(`${task.id} is at correction round ${correcting.round} with its correction model: move it once its worker has reported`)
    const asks = async () => !!wake && !task.stopped && asksUser(await deps.call<Terminal>('terminal.get', { terminal: worker.terminal }, 5000))
    const no = wake && wakeMoveRefusal(task, wake.autopilot, await asks())
    if (no) throw refuse(no)
    if (worker.machine === to) throw refuse(`${task.id} is already there`)
    const allowed = taskMachine({}, p, to)
    if ('refused' in allowed) throw refuse(allowed.refused)
    const label = (key: string) => deps.machines().find(m => m.key === key)?.label ?? key
    // The target, then the source: nothing is touched yet.
    noTemporary(deps, [to])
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
    for (const r of (await store.runs()).filter(r => r.task === task.id && !r.terminal && [worker.machine, to].includes(r.machine)))
      if ((await agentOf(deps, r)).life === 'unknown') throw refuse(`whether a ${r.role} of ${task.id} started on ${label(r.machine)} is not known yet: try again in a minute`)
    await ensureReady(deps, p, t, task, to, clone, true)
    const guarded = [...new Set(['main', 'master', p.base, task.base, ...taskGuards(t, task.type).protected.map(g => g.value)])].filter((b): b is string => !!b)
    await run(deps, runOn(deps, worker), MOVE_CHECK_SCRIPT, [worker.worktree, worker.branch, ...guarded])
      .catch((e: Error) => { throw refuse(`${task.id} cannot move: ${e.message}`) })
    // As it is now: the checks took a while.
    const talk = await conversationOf(deps, await noteSession(deps, worker, alive), next.program).catch((e: Error) => { throw refuse(`${task.id} cannot move: ${e.message}`) })
    if ('lost' in talk && wake) throw refuse(`${task.id} would start over there without its conversation (${talk.lost}): only the user decides that`)
    if ('lost' in talk && told) throw new HerdrError('conversation_stays', `Its conversation cannot go across: ${talk.lost}`)

    const asking = await asks() // again
    let changed: string | undefined
    const at = Date.now()
    const move: Move = { to, toLabel: label(to), from: worker.machine, fromLabel: label(worker.machine), by, ...(why ? { why } : {}), at, run: worker.id, ...('lost' in talk ? { fresh: talk.lost } : {}), ...(task.stopped ? { was: task.stopped } : {}) }
    // On the task as it is now.
    const marked = await store.updateTask(task.id, (now) => {
      changed = wake && wakeMoveRefusal(now, wake.autopilot, asking)
      return changed || now.run !== task.run || now.step?.since !== task.step?.since || now.stopped?.at !== task.stopped?.at || moveRefusal(now, plan[now.step?.at ?? -1], worker, true) ? null
        // Parked: the engine's passes leave it alone meanwhile.
        : { ...now, move, held: undefined, ...(wake ? { moves: countMove(now) } : {}), ...(now.stopped ? {} : { parked: { on: move.toLabel, need: movingText(move), at, before: afterIds(now) } }) }
    }, { by, text: `asked to move it from ${move.fromLabel} to ${move.toLabel}${why ? `: ${why}` : ''}` })
    if (!marked?.move || marked.move.at !== at) throw refuse(changed || `${task.id} changed while ${move.toLabel} was checked: try again`)
    const done = carry(deps, marked, move, worker, clone, !!wake)
      .catch((e: Error) => console.warn(`[pm] move of ${task.id}: ${e.message}`)).finally(release)
    return { task: marked, move, done }
  } catch (e) { release(); throw e }
}

async function carry(deps: PmLaunchDeps, task: Task, move: Move, worker: Run, clone: string, wake: boolean) {
  const { store } = deps
  let step = 'stopping its agent', started: Task | Error
  const note = (more: Partial<Move>) => { Object.assign(move, more); return store.updateTask(task.id, t => ({ ...t, move: { ...move } })) }
  try {
    await endSource(deps, task, move, wake && !task.stopped)
    step = 'committing its work'
    const source = runOn(deps, worker)
    await note({ base: await run(deps, source, 'git -C "$1" rev-parse -q --verify "refs/heads/$2"', [worker.worktree, worker.branch]) })
    const work = parseCommit(await run(deps, source, MOVE_COMMIT_SCRIPT, [worker.worktree, worker.branch, wipText(task.id), TMP_DIR], LONG))
    await note({ ...(work.wip ? { wip: work.wip } : {}), ...(work.left.length ? { left: work.left } : {}) })
    if (!/^[0-9a-f]{40,}$/.test(work.head)) throw new Error('its last commit could not be read')
    const p = (await store.projects()).find(x => x.key === task.project)
    if (p && isPublic(p)) await checkOutgoing(deps, source, worker.worktree, work.head)
    step = 'pushing its branch'
    await run(deps, source, MOVE_PUSH_SCRIPT, [worker.worktree, worker.branch, work.head], LONG)
    step = `making its worktree on ${move.toLabel}`
    const on = runOn(deps, { machine: move.to })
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
      const file = conversationFile(last.program, home, paths.worktree, talk.session)
      await note({ talk: { file, session: last.program === 'omp' ? file : talk.session }, stays: talk.stays })
      const folders: Folders = [[worker.worktree, paths.worktree], [`${await homeOf(deps, source)}/${pmDir()}`, `${home}/${pmDir()}`]]
      const images = await carryConversation(deps, source, on, talk.files, file, folders)
      if (images.length) await note({ stays: [...talk.stays, ...images] })
    }
    step = `starting its agent on ${move.toLabel}`
    const { plan } = await load(deps, task.id)
    const handover = `${handoverText({ ...task, stopped: { by: move.by === 'user' ? 'the user' : move.by, why: `it moves from ${move.fromLabel} to ${move.toLabel}${move.why ? ` (${move.why})` : ''}`, at: move.at } }, plan, worker.branch, move.talk ? undefined : worker)}\n${movedNote(move, worker.worktree, paths.worktree)}`
    await store.updateTask(task.id, t => ({ ...t, machine: move.to, branch: worker.branch }))
    started = await startTask(deps, task.id, { handover, revive: true, moving: true, by: move.by, ...(move.talk ? { resume: { session: move.talk.session, text: movedText(move, worker.worktree, paths.worktree), program: worker.program, agent: worker.agent, model: worker.model, only: true } } : {}) }).catch((e: Error) => e)
  } catch (e) { return back(deps, task.id, move, `${step}: ${(e as Error).message}`) }
  await settle(deps, task.id, move, `${step}: ${started instanceof Error ? started.message : started.waiting ?? 'its agent did not start'}`, !(started instanceof Error))
}

// A public project: nothing that looks private in any commit the push would publish.
async function checkOutgoing(deps: PmLaunchDeps, on: string | undefined, worktree: string, head: string) {
  const file = parseFiles(await run(deps, on, MOVE_OUTGOING_SCRIPT, [worktree, head], LONG))[0]
  if (!file) throw new Error('the commits to push could not be checked for leaks')
  try {
    const leaks = scanDiff(await readWhole(deps, on, file))
    if (leaks.length) throw new Error(`the repository is public and the commits to push have what looks private: ${leaks.map(l => `${l.what} in ${maskLeaks(l.file)}`).join('; ')}`)
  } finally { await exec(deps, on, 'rm -f "$1"', [file.path]).catch(() => {}) }
}

// Ends the move from what is really on the target: its worker there (finished), none (back
// to the source; why: the step that failed), or not known yet: left moving, for recoverMoves.
async function settle(deps: PmLaunchDeps, id: string, m: Move, why?: string, watched = false) {
  if (m.back) return back(deps, id, m, m.back)
  const runs = await startedThere(deps, id, m)
  let waits: string | undefined, failed: string | undefined
  for (const r of runs) {
    const there = await atWork(deps, m, r, m.toLabel, watched && !!r.terminal)
    waits ??= there.waits
    failed ??= there.failed
    if (!there.run) continue
    for (let i = 0; ; i++) {
      try { return await finish(deps, id, m, there.run) }
      catch (e) { if (i === 2) throw e }
      await sleep(RETRY_MS)
    }
  }
  if (waits) return waitFor(deps, id, m, waits)
  await back(deps, id, m, failed ? `starting its agent on ${m.toLabel}: ${failed}` : why ?? (runs.length ? `starting its agent on ${m.toLabel}: it did not start` : 'wherdr restarted during the move'))
}

// The workers this move started on the target, the newest first.
const startedThere = async (deps: PmLaunchDeps, id: string, m: Move) =>
  (await deps.store.runs()).filter(r => r.task === id && r.role === 'worker' && r.machine === m.to && r.startedAt >= m.at).sort((a, b) => b.startedAt - a.startedAt)

// The move cannot end yet: said once, tried again by recoverMoves.
async function waitFor(deps: PmLaunchDeps, id: string, m: Move, waits: string) {
  if (m.waits === waits) return
  m.waits = waits
  await deps.store.updateTask(id, t => ({ ...t, move: { ...m }, ...(t.parked?.at === m.at ? { parked: { ...t.parked, need: movingText(m) } } : {}) }),
    { by: 'engine', text: `${m.back ? `could not move to ${m.toLabel}, at ${m.back}; it goes back to ${m.fromLabel}` : `its move to ${m.toLabel} ends`} once wherdr can tell: ${waits}` })
}

// Its agents, ended for certain, those already recorded so included (a stop whose kill failed).
// Their runs end first: no pass takes them for dead ones. The worker before any other, looked at
// one last time: its conversation must still go across, and (wake) it must not wait for the user,
// as its terminal says right before the kill.
async function endSource(deps: PmLaunchDeps, task: Task, m: Move, wake: boolean) {
  const { store } = deps
  const runs = (await store.runs()).filter(r => r.task === task.id && (r.state !== 'ended' || r.machine === m.from || r.machine === m.to))
  for (const kept of runs.sort((a, b) => Number(b.id === m.run) - Number(a.id === m.run))) {
    const { life: before, terminal } = await agentOf(deps, kept)
    if (before === 'unknown') throw new Error(`whether the ${kept.role} still runs is not known`)
    const r = before === 'live' ? await noteSession(deps, { ...kept, terminal }, true) : kept
    if (r.id === m.run && !m.fresh) {
      const talk = await conversationOf(deps, r, r.program)
      if ('lost' in talk) throw new Error(talk.lost)
    }
    if (r.state !== 'ended') await store.saveRun({ ...r, state: 'ended', endedBy: 'stopped', ...(r.role === 'worker' && r.id !== m.run ? { spare: true as const } : {}) })
    if (before === 'ended') continue
    const { life, err } = await endRun(deps, r, r.id === m.run && wake ? t => (asksUser(t) ? 'its agent waits for the user' : undefined) : undefined)
    if (life === 'ended') continue
    if (life === 'live') await store.saveRun(r)
    throw new Error(`the ${r.role} could not be ended${err ? ` (${err})` : ''}`)
  }
}

async function finish(deps: PmLaunchDeps, id: string, m: Move, worker: Run) {
  await deps.store.saveRun(worker)
  forgetMemory(m.to)
  const left = [leftText(m.left), leftText(m.stays, BESIDE)].filter(Boolean).join('; ')
  const all = [...leftLines(m.left), ...leftLines(m.stays, BESIDE)].map(text => ({ at: Date.now(), by: m.by, text }))
  await deps.store.updateTask(id, t => ({
    ...t, state: 'working', waiting: undefined, waitKind: undefined, stopped: undefined, machine: m.to, run: worker.id,
    move: undefined, parked: t.parked?.at === m.at ? undefined : t.parked, log: [...(t.log ?? []), ...all],
    ...(t.step ? { step: { ...t.step, told: t.step.since } } : {}), // the handover gave the step's text
  }), { by: m.by, text: `moved it from ${m.fromLabel} to ${m.toLabel}${m.why ? ` (${m.why})` : ''}: ${m.wip ? `its uncommitted work is in the commit ${m.wip.slice(0, 10)} (WIP)` : 'nothing was uncommitted'}; ${m.talk ? 'it goes on there in its conversation' : `its conversation stays on ${m.fromLabel}${m.fresh ? ` (${m.fresh})` : ''}, a new agent read a handover note`}${left ? `; ${left}` : ''}` })
}

// The task goes on at the source: its agent still there, or its conversation taken up again
// (stopped: stopped as before). why: the step that failed, and its reason; kept first, so that
// a way back that must wait (a machine out of reach) goes on where it was, wherdr restarted or not.
async function back(deps: PmLaunchDeps, id: string, m: Move, why: string) {
  const { store } = deps
  m.back ??= why.trim().slice(0, 600)
  const failed = m.back
  await store.updateTask(id, t => ({ ...t, move: { ...m } }))
  const source = (await store.runs()).find(r => r.id === m.run)
  if (!source) return
  // First, no agent on the target: only then may the source's start.
  for (const r of await startedThere(deps, id, m)) {
    if ((await endRun(deps, r)).life !== 'ended') return waitFor(deps, id, m, `its agent on ${m.toLabel} may still run`)
    // Nothing of the target counts any more: its failed runs name the source again, for later starts.
    await store.saveRun({ ...source, id: r.id, startedAt: r.startedAt, terminal: undefined, state: 'ended', endedBy: 'stopped', gone: true })
  }
  let on: string | undefined
  try { on = runOn(deps, source) } catch (e) { return waitFor(deps, id, m, (e as Error).message) }
  // Its agent at the source: the one that was never ended, or the one an interrupted way back started.
  let there: Run | undefined
  // Whatever its run says since: a restart takes one whose machine was out of reach for lost.
  for (const r of (await store.runs()).filter(r => r.task === id && r.role === 'worker' && r.machine === m.from && (r.id === source.id || r.startedAt >= m.at))) {
    const now = await atWork(deps, m, r, m.fromLabel, r.id === source.id)
    if (now.waits) return waitFor(deps, id, m, now.waits)
    if (now.run) there = now.run
    else if ((await endRun(deps, r)).life !== 'ended') return waitFor(deps, id, m, `its terminal on ${m.fromLabel} could not be ended`)
  }
  let kept = !!m.wip
  if (!there) {
    const undone = await exec(deps, on, `${PATH_SETUP}\n${MOVE_UNDO_SCRIPT}`, [source.worktree, m.wip ?? '', source.branch, wipText(id), m.base ?? '']).catch(() => undefined)
    if (!undone || undone.timedOut) return waitFor(deps, id, m, `${m.fromLabel} does not answer`)
    if (undone.out === 'undone') {
      kept = false
      m.wip = undefined
      await store.updateTask(id, t => ({ ...t, move: { ...m } }))
    }
  }
  const off = <T>(ask: () => Promise<T>) => Promise.resolve().then(ask).catch(() => undefined)
  let rest = ''
  if (m.talk) await off(() => exec(deps, machineOn(deps, m.to).on, DROP_CONVERSATION_SCRIPT, [m.talk!.file]))
  if (m.made) {
    const made = m.made
    const r = await off(() => exec(deps, machineOn(deps, m.to).on, MOVE_UNMAKE_SCRIPT, [made.repo, made.worktree, source.branch, made.head, shortTmp(made.worktree)], undefined, LONG))
    if (r?.code !== 0) rest = `; its worktree on ${m.toLabel} stays (${made.worktree})`
  }
  const text = `could not move to ${m.toLabel}, at ${failed}${kept ? `; its uncommitted work is now the commit ${m.wip!.slice(0, 10)} (WIP)` : ''}${rest}`
  const over = (t: Task): Task => ({ ...t, move: { ...m, base: undefined, made: undefined, left: undefined, stays: undefined, talk: undefined, back: undefined, waits: undefined, failed }, parked: t.parked?.at === m.at ? undefined : t.parked })
  const home = (t: Task): Task => ({ ...t, machine: m.from, run: there?.id ?? source.id, branch: source.branch, waiting: undefined, waitKind: undefined, recovery: undefined, held: undefined })
  if (m.was) {
    const was = m.was
    return void await store.updateTask(id, t => ({ ...over(home(t)), state: 'waiting', stopped: was, waiting: stoppedText(was) }), { by: 'engine', text: `${text}; it stays stopped on ${m.fromLabel}${there ? ', but its agent still runs there: close its terminal by hand' : ''}` })
  }
  if (there) {
    await store.saveRun(there)
    return void await store.updateTask(id, t => ({ ...over(home(t)), state: 'working', stopped: undefined }), { by: 'engine', text: `${text}; its agent goes on, on ${m.fromLabel}` })
  }
  await store.updateTask(id, t => ({ ...home(t), state: 'working', stopped: undefined }))
  const { task, plan } = await load(deps, id)
  const say = moveFailedText({ ...m, failed }, kept)
  const doubt = sessionDoubt(source)
  const { session = undefined, lost = undefined } = doubt ? { lost: doubt } : source.program === 'codex' ? { session: source.session ?? await codexSession(deps, source) } : await keptSession(deps, source).catch(() => ({ session: source.session }))
  const handover = handoverText({ ...task, stopped: { by: 'the engine', why: say, at: Date.now() } }, plan, source.branch, session ? undefined : source)
  const started = await startTask(deps, id, { handover, revive: true, moving: true, ...(session ? { resume: { session, text: say, program: source.program, agent: source.agent, model: source.model } } : {}) })
    .catch((e: Error) => e)
  const last = taskWorker(await store.runs(), (await store.task(id))!), begun = !(started instanceof Error) && started.state === 'working'
  // Over only once its agent is seen at work: one that ended at once (exit code 0 too), or a shell in its place, is not.
  const now: AtWork = !begun ? {} : last?.terminal ? await atWork(deps, m, last, m.fromLabel, true) : { waits: `whether its agent runs on ${m.fromLabel} is not known yet` }
  const ended = begun && !now.run && !now.waits
  const tried = ended ? (await store.runs()).filter(r => r.task === id && r.role === 'worker' && r.machine === m.from && r.startedAt >= m.at && !r.gone).length : 0
  const waits = begun
    ? now.waits ?? (ended && tried < BACK_STARTS && `its agent on ${m.fromLabel} stopped right after starting, it is started again`)
    : (unconfirmed(started) || outOfReach(started) || (await off(() => exec(deps, runOn(deps, source), 'exit 0', [])))?.code !== 0) && `${m.fromLabel} does not answer`
  if (waits) {
    await store.updateTask(id, t => ({ ...home(t), state: 'working', stopped: undefined }))
    return waitFor(deps, id, m, waits)
  }
  const refused = started instanceof Error ? started.message : ended ? `its agent stopped right after starting, ${tried} times` : begun ? undefined : started.waiting ?? 'unknown'
  // Refused there too, its second start was a new conversation.
  const same = !!session && last?.session === session
  await store.updateTask(id, t => ({ ...over(t), ...(started instanceof Error || ended ? { state: 'waiting' as const, waiting: refused } : {}) }), { by: 'engine', text: `${text}; ${refused === undefined ? `it goes on on ${m.fromLabel}${same ? ', in its conversation' : ''}${lostNote(lost)}` : `and it could not start again on ${m.fromLabel}: ${refused}`}` })
}

// Moves no one carries on: cut by a restart, or waiting for a machine or an answer (server/plugins/pm.ts, every 30 s).
export async function recoverMoves(deps: PmLaunchDeps) {
  for (const { id } of (await deps.store.tasks()).filter(movingNow)) {
    const release = moving.take(id, 'its move')
    if (!release) continue
    try {
      const task = await deps.store.task(id), m = task && movingNow(task) // it may have ended since the list
      if (m) await settle(deps, id, m)
    } catch (e) { console.warn(`[pm] move of ${id} not settled: ${(e as Error).message}`) } finally { release() }
  }
}
