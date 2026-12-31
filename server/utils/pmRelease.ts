// Agents of a task that waits for the user, or in the merge queue, are ended once idle for
// the project's releaseIdleMinutes (10 unless set; never: kept), and 30 minutes after the user's last message to one of them, never while its
// conversation is open: pmTalk.ts), every minute from the mechanic's pass, and
// its worker starts again in the same worktree when the task needs it: a
// send-back, a conflict, red CI, or the user opening its conversation
// (wakeReleased). The rules are in shared/pm/release.ts.
import { taskWorker } from '../../shared/pm/attempts'
import { LABEL, mergeStartWait, type LabelledTerminal, type Run, type StartWait, type Task } from '../../shared/pm/run'
import { CODEX_SESSION_SCRIPT, PUSH_LEFT_SCRIPT, idleSince, releaseDue, roomWanted, tracksDelivery, waitsForUser, waitsInQueue, wasReleased } from '../../shared/pm/release'
import { DEFAULT_RELEASE_IDLE_MIN, releaseIdleMs, releaseIdleText, releasedWhy } from '../../shared/pm/releaseIdle'
import { isRoomHold, roomShort } from '../../shared/pm/placement'
import { roomResumeText, type Parked } from '../../shared/pm/park'
import { isThrottleHold } from '../../shared/pm/throttle'
import { HerdrError } from './herdr'
import { talkOf } from './pmTalk'
import { errorText } from '../../shared/pm/actions'
import { handoverText, revivedText } from '../../shared/pm/stop'
import { movingNow, movingText } from '../../shared/pm/move'
import { dueCorrection, exactWorkerSession, runOn, startTask, type PmLaunchDeps } from './pmLaunch'
import { actionShell } from './pmActions'
import { endAgents, load } from './pmStop'
import { forgetMemory } from './pmMemory'
import { keptSession, lostNote } from './pmSession'
import { holdStart, paceOf, placeFor } from './pmPlace'
import { clearRoomWait } from './pmPark'
import { reviveWeight, weightOf } from '../../shared/pm/weight'

type StatusTerminal = LabelledTerminal & { status?: string | { state?: string } | null }
const busyNow = (t?: StatusTerminal) => {
  const s = typeof t?.status === 'string' ? t.status : t?.status?.state
  return !t || (t.state !== 'finished' && (s === 'working' || s === 'blocked'))
}

// Task id → since when its agents are idle while it waits for the user. In
// memory: a restart starts the idle time again.
const idle = new Map<string, number>()
const unpushedLogged = new Set<string>()

// The task branch's commits not on origin yet, pushed before its agents go:
// pushed, nothing to push, or why not.
async function pushLeft(deps: PmLaunchDeps, run: Run): Promise<{ error?: string, pushed?: true }> {
  const r = await Promise.resolve().then(() => actionShell(deps, runOn(deps, run))(PUSH_LEFT_SCRIPT, [run.worktree, run.branch])).catch((e: Error) => ({ code: 1, out: e.message }))
  const last = (s: string) => s.trim().split('\n').pop()?.trim().slice(0, 300) ?? ''
  return r.code === 0 ? (last(r.out) === 'pushed' ? { pushed: true } : {}) : { error: last(errorText(r)) || 'git push failed' }
}

export async function releaseIdle(deps: PmLaunchDeps, now = Date.now()) {
  const { store } = deps
  const { terminals } = await deps.call<{ terminals: StatusTerminal[] }>('terminal.list', { all: true, labels: { [LABEL.install]: await store.install() } }, 8000)
  const runs = (await store.runs()).filter(r => r.state !== 'ended')
  const released: string[] = []
  const tasks = await store.tasks()
  // Read each pass: a changed setting takes effect at once.
  const limits = new Map((await store.projects()).map(p => [p.key, p.releaseIdleMinutes]))
  for (let task of tasks) {
    const limit = limits.get(task.project)
    const mine = runs.filter(r => r.task === task.id)
    // A run still starting has no terminal yet: busy.
    const busy = mine.some(r => !r.terminal || busyNow(terminals.find(x => x.address === r.terminal)))
    const since = mine.length ? idleSince(idle.get(task.id), task, busy, now) : undefined
    if (since === undefined) { idle.delete(task.id); continue }
    idle.set(task.id, since)
    const due = releaseDue(since, now, talkOf(mine.map(r => r.terminal), now), mine.some(r => roomWanted(tasks, r.machine)), releaseIdleMs(limit))
    if (!due) continue
    // A pending plan sign-off keeps the reporting worker, even when room is short.
    const worker = taskWorker(mine, task)
    if (worker && task.step?.yourTurn?.reason === 'user' &&
      terminals.some(t => t.address === worker.terminal && t.state !== 'finished')) {
      const { task: fresh, plan } = await load(deps, task.id)
      const { at, since: entered } = task.step
      const step = plan[at], previous = plan[at - 1], next = plan[at + 1]
      const planApproval = fresh.state === 'working' && fresh.step?.yourTurn?.reason === 'user' &&
        step?.id === 'read' && step.userLabel === 'Approve plan' && step.ends === 'user' && !step.action &&
        (!step.holder || step.holder === 'none') && previous?.holder === 'worker' && previous.ends === 'report' &&
        next?.id === 'done' && !next.ends && at + 2 === plan.length
      if (!waitsForUser(fresh) || fresh.step?.at !== at || fresh.step?.since !== entered || planApproval) {
        idle.delete(task.id)
        continue
      }
    }
    // Committed work is never left unpushed: pushed first, or its agents stay (tried again once idle for the limit again).
    const push = worker ? await pushLeft(deps, worker) : {}
    if (push.error) {
      idle.set(task.id, now)
      if (!unpushedLogged.has(task.id)) await store.logTask(task, 'engine', `kept its agents: could not push the branch's unpushed commits (${push.error})`)
      unpushedLogged.add(task.id)
      continue
    }
    unpushedLogged.delete(task.id)
    idle.delete(task.id)
    if (push.pushed) task = await store.logTask(task, 'engine', 'pushed the branch\'s unpushed commits before releasing its agents')
    const cut = due === 'cut' ? ', the 30 minutes kept after your last message cut short: a task waiting to start needs the memory' : ''
    const t = await store.logTask(task, 'engine', `released its agents: idle for ${releaseIdleText(limit)} while the task waits ${waitsInQueue(task) && !waitsForUser(task) ? 'in the merge queue' : 'for you'}${cut}; they start again when it needs them, or when you open the worker's conversation`)
    await endAgents(deps, t, 'released', ' to free memory', { idleLimit: limit ?? DEFAULT_RELEASE_IDLE_MIN })
    released.push(task.id)
  }
  return released
}

// A Codex worker's conversation id, never pinned at launch: found in its
// machine's Codex sessions (CODEX_SESSION_SCRIPT); undefined when not found.
// A worker whose first message names its run: by that mark only, never the task's newest one.
export async function codexSession(deps: PmLaunchDeps, run: Run): Promise<string | undefined> {
  if (run.codexPrompt) return Promise.resolve().then(() => exactWorkerSession(deps, run)).catch(() => undefined)
  const mins = String(Math.max(1, Math.ceil((Date.now() - run.startedAt) / 60_000) + 1))
  const r = await Promise.resolve().then(() => actionShell(deps, runOn(deps, run))(CODEX_SESSION_SCRIPT, [run.instructions, mins])).catch(() => ({ code: 1, out: '' }))
  const id = r.code === 0 ? r.out.trim().split('\n').pop()?.trim() : undefined
  return id && /^[0-9a-f-]{36}$/.test(id) ? id : undefined
}

const heldLogged = new Set<string>()
const queuedRevive = (t: Task) => t.state === 'todo' && t.startWait?.kind === 'revive' ? t.startWait : undefined
type ReviveRequest = Omit<Extract<StartWait, { kind: 'revive' }>, 'kind' | 'stopped' | 'parked'> & { stopped?: string, parked?: Parked }

// The released worker again, in its worktree, with a handover note; message:
// what it is to do first (red CI, a conflict), when the step itself does not
// say it. Ordinary room: retried by the caller (undefined, onHold gets why);
// throttle: the engine keeps the request queued until it can start it. A parked
// restart keeps its scheduler. stopped: why its handover says it was stopped.
// resume: the worker's conversation is taken up again (Claude, omp, Codex when
// found), with that first message ('': none). Not given: an omp worker's still is,
// told to read its handover (revivedText), unless it stalled (pmStall.ts: a new agent).
// automatic: nobody asked for it now, so a correction's stronger model waits for its account's pace too.
export function reviveWorker(deps: PmLaunchDeps, id: string, why: string, message?: string, onHold?: (hold: string) => void, stopped?: string, resume?: string, automatic = false) {
  return revive(deps, id, { why, message, stopped, resume, ...(automatic ? { automatic } : {}) }, onHold)
}

// The park scheduler supplies the pause it decided to end, and (for a
// dependency) what became available. This is context, not another queued message.
export function reviveParkedWorker(deps: PmLaunchDeps, task: Task, why: string, stopped: string, resume?: string) {
  return revive(deps, task.id, { why, stopped, resume, parked: task.parked, automatic: true })
}

async function revive(deps: PmLaunchDeps, id: string, ask?: ReviveRequest, onHold?: (hold: string) => void, forceRoom = false, retry = false): Promise<Task | undefined> {
  const { store } = deps
  const { task, plan, workflow, project } = await load(deps, id)
  const queued = queuedRevive(task)
  if (!ask && !queued) return
  const move = movingNow(task)
  if (move) return void onHold?.(movingText(move))
  const parked = task.parked, automatic = ask ? ask.automatic : queued?.automatic
  if (ask?.parked && (parked?.at !== ask.parked.at || parked.on !== ask.parked.on || task.stopped || task.step?.done)) return task
  // Nobody asked for it now: never over a stop.
  if (automatic && task.stopped) return
  const runs = await store.runs()
  const worker = taskWorker(runs, task)
  if (!worker) return
  // A stalled worker is ended without endedAt, a released one with it (endAgents).
  const stalled = worker.endedBy === 'released' && !worker.endedAt
  const first = ask && (ask.resume ?? (worker.program === 'omp' && !ask.parked && !stalled ? revivedText(ask.why, worker.instructions) : undefined))
  const request = ask && { kind: 'revive' as const, why: ask.why, stopped: ask.stopped ?? releasedWhy(worker.idleLimit),
    ...(ask.message ? { message: ask.message } : {}), ...(first !== undefined ? { resume: first } : {}), ...(ask.parked ? { parked: true as const } : {}), ...(ask.automatic ? { automatic: true as const } : {}) }
  // Only the dependency scheduler knows when the wait is over.
  if (parked && !parked.room && !ask?.parked) {
    const hold = `Waits for ${parked.on}: ${parked.need}`
    onHold?.(hold)
    return holdStart(store, task, 'engine', hold, { fromWorking: true, startWait: request })
  }
  const weight = reviveWeight(weightOf(workflow, task).weight, task.step && plan[task.step.at], task.step?.shots)
  const paced = (ask ? ask.automatic : retry && queued?.automatic) && project && dueCorrection(plan, task, runs)
  const placed = await placeFor(deps, task, { weight, ...(paced ? { waits: (await paceOf(store, project!, task)).waits } : {}) })
  if ('hold' in placed && !(forceRoom && parked?.room && isRoomHold(placed.hold))) {
    onHold?.(placed.hold)
    if (isThrottleHold(placed.hold) || queued) {
      // holdStart merges the raw request into the current task in its write.
      return holdStart(store, task, 'engine', placed.hold, { fromWorking: true, startWait: request })
    }
    if (!heldLogged.has(id)) await store.logTask(task, 'engine', `the worker starts again once there is room (${ask!.why}): ${placed.hold}`)
    return void heldLogged.add(id)
  }
  const current = await store.task(id)
  if (!current || current.run !== task.run || current.stopped?.at !== task.stopped?.at || current.parked?.at !== parked?.at || current.parked?.on !== parked?.on) return
  const saved = queuedRevive(current)
  const next = mergeStartWait(saved, request)
  if (next?.kind !== 'revive') return
  const { why, message, stopped } = next
  const resume = parked?.room ? roomResumeText(parked) : next.resume
  heldLogged.delete(id)
  forgetMemory(worker.machine)
  const work = message ? `\n\nWhat to do now:\n\n${message}` : ''
  const parkNote = parked && resume && message !== resume ? `\n\n${resume}` : ''
  const handover = handoverText({ ...current, stopped: { by: 'the engine', why: stopped, at: Date.now() } }, plan, worker.branch) + parkNote + work
  // A resumed conversation takes only this first message, not the handover file: the work goes with it ('': only that).
  const prompt = resume === undefined ? undefined : (resume + work).trimStart()
  // A correction round: the launcher finds its exact conversation and hands the round over itself (startCorrection),
  // not through the instructions file. Only what is asked now goes with it ('': the user opens it, nothing said).
  const correcting = dueCorrection(plan, current, runs)
  const note = resume === revivedText(why, worker.instructions) ? work.trimStart() : prompt ?? work.trimStart()
  const { session = undefined, lost = undefined } = prompt === undefined || correcting ? {} : worker.program === 'codex' ? { session: worker.session ?? await codexSession(deps, worker) } : await keptSession(deps, worker)
  const still = (t: Task) => !t.stopped && !t.step?.done && t.run === current.run && t.step?.since === current.step?.since && t.parked?.at === parked?.at
  const start = { ...(message ? { asked: message } : {}), ...(automatic ? { current: still } : {}) }
  const started = await startTask(deps, id, correcting ? { ...start, revive: true, handoff: note || (resume === '' ? true : undefined) }
    : { ...start, handover, revive: true, ...(session ? { resume: { session, ...(prompt ? { text: prompt } : {}), program: worker.program, agent: worker.agent, model: worker.model } } : {}) })
  // Its turn changed meanwhile: the task goes on, but no worker started here.
  // Its start is not confirmed: a pause it ends stays until it is (endPause).
  if (correcting && started.state === 'working' && (started.run === current.run || started.parked)) return
  // Stopped, or its turn changed, before the start claimed it.
  if (automatic && (started.stopped || (started.state === 'working' && started.run === current.run))) return
  if (started.state !== 'working') return store.logTask(started, 'engine', `could not start the worker again (${why}): ${started.waiting ?? ''}`)
  // The handover gives the step's text: not sent again. A review still to be asked, once this work is in, stays so.
  const due = started.step && plan[started.step.at], unasked = due?.holder === 'reviewer' && tracksDelivery(plan, due)
  const step = started.step && { ...started.step, ...(unasked ? {} : { told: started.step.since }) }
  if (step?.agent && saved) step.agent = { ...step.agent, waits: undefined, revived: Date.now() }
  const unpark = parked && started.parked?.at === parked.at && started.parked.on === parked.on
  const active = await store.logTask({ ...started, step, ...(unpark ? { parked: undefined } : {}) }, 'engine', `started the worker again in its worktree: ${why}${lostNote(lost)}`)
  if (parked?.room && (unpark || correcting)) clearRoomWait(id, parked.on)
  return active
}

// The user opens the conversation of a worker the engine released: started
// again in its worktree, its conversation taken up again with no message (no
// model turn until the user writes): Claude's pinned id, omp's recorded session,
// Codex's found in its sessions; none known: a new one reads the handover.
// Told only when its worktree could not be made whole (warned, pmLaunch.ts).
// Refused with why when it cannot.
export async function wakeReleased(deps: PmLaunchDeps, id: string): Promise<Task> {
  const task = await deps.store.task(id)
  if (!task || !wasReleased(taskWorker(await deps.store.runs(), task))) throw new HerdrError('refused', 'Its worker was not released')
  let hold = ''
  const t = await reviveWorker(deps, id, 'the user opened its conversation', undefined, (h) => { hold = h }, undefined, '')
  if (t?.state === 'todo' && t.startWait?.kind === 'revive') return t
  if (t?.state !== 'working') throw new HerdrError('refused', hold ? `Not enough room to start it again now: ${roomShort(hold) ?? hold}` : `It could not start again: ${t?.waiting ?? 'try again later'}`)
  return t
}

// A retry consumes the saved request; it adds nothing to the queue. Resume now
// can override ordinary room for a room-parked task, but not the throttle.
// automatic: the engine retries it, so a request nobody made still waits for the pace.
export async function startQueuedRevive(deps: PmLaunchDeps, task: Task, forceRoom = false, automatic = false): Promise<Task | undefined> {
  if (!queuedRevive(task)) return
  return await revive(deps, task.id, undefined, undefined, forceRoom, automatic) ?? await deps.store.task(task.id) ?? task
}
