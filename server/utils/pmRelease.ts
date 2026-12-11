// Agents of a task that waits for the user, or in the merge queue, are ended once idle for
// the project's releaseIdleMinutes (10 unless set; never: kept), and 30 minutes after the user's last message to one of them, never while its
// conversation is open: pmTalk.ts), every minute from the mechanic's pass, and
// its worker starts again in the same worktree when the task needs it: a
// send-back, a conflict, red CI, or the user opening its conversation
// (wakeReleased). The rules are in shared/pm/release.ts.
import { LABEL, mergeStartWait, type LabelledTerminal, type Run, type Task } from '../../shared/pm/run'
import { CODEX_SESSION_SCRIPT, PUSH_LEFT_SCRIPT, idleSince, releaseDue, roomWanted, waitsForUser, waitsInQueue, wasReleased } from '../../shared/pm/release'
import { DEFAULT_RELEASE_IDLE_MIN, releaseIdleMs, releaseIdleText, releasedWhy } from '../../shared/pm/releaseIdle'
import { roomShort } from '../../shared/pm/placement'
import { isThrottleHold } from '../../shared/pm/throttle'
import { HerdrError } from './herdr'
import { talkOf } from './pmTalk'
import { errorText } from '../../shared/pm/actions'
import { handoverText } from '../../shared/pm/stop'
import { runOn, startTask, type PmLaunchDeps } from './pmLaunch'
import { actionShell } from './pmActions'
import { endAgents, load } from './pmStop'
import { forgetMemory } from './pmMemory'
import { holdStart, placeFor } from './pmPlace'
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
    const worker = mine.filter(r => r.role === 'worker').sort((a, b) => b.startedAt - a.startedAt)[0]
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
async function codexSession(deps: PmLaunchDeps, run: Run): Promise<string | undefined> {
  const mins = String(Math.max(1, Math.ceil((Date.now() - run.startedAt) / 60_000) + 1))
  const r = await Promise.resolve().then(() => actionShell(deps, runOn(deps, run))(CODEX_SESSION_SCRIPT, [run.instructions, mins])).catch(() => ({ code: 1, out: '' }))
  const id = r.code === 0 ? r.out.trim().split('\n').pop()?.trim() : undefined
  return id && /^[0-9a-f-]{36}$/.test(id) ? id : undefined
}

const heldLogged = new Set<string>()
// The released worker again, in its worktree, with a handover note; `now`:
// what it is to do first (red CI, a conflict), when the step itself does not
// say it. Ordinary room: tried again by the caller (undefined, onHold gets why).
// Throttle: persist the request until the engine can start it; parked restarts
// keep their own scheduler. stopped: why its handover says it was stopped. resume: a
// Claude worker's conversation is taken up again, with that first message ('': none).
export async function reviveWorker(deps: PmLaunchDeps, id: string, why: string, now?: string, onHold?: (hold: string) => void, stopped?: string, resume?: string, parked?: true): Promise<Task | undefined> {
  const { store } = deps
  const { task, plan, workflow } = await load(deps, id)
  const worker = (await store.runs()).filter(r => r.task === id && r.role === 'worker').sort((a, b) => b.startedAt - a.startedAt)[0]
  if (!worker) return
  stopped ??= releasedWhy(worker.idleLimit)
  // A restart already queued behind the throttle keeps its request: this one adds to it.
  const asked = { kind: 'revive' as const, why, ...(now ? { message: now } : {}), stopped, ...(resume !== undefined ? { resume } : {}), ...(parked ? { parked } : {}) }
  const queued = task.state === 'todo' && task.startWait?.kind === 'revive' ? mergeStartWait(task.startWait, asked) as typeof asked : asked
  ;({ why, stopped, resume } = queued)
  now = queued.message
  const weight = reviveWeight(weightOf(workflow, task).weight, task.step && plan[task.step.at], task.step?.shots)
  const placed = await placeFor(deps, task, { weight })
  if ('hold' in placed) {
    onHold?.(placed.hold)
    if (isThrottleHold(placed.hold) || (task.state === 'todo' && task.startWait?.kind === 'revive')) {
      return holdStart(store, task, 'engine', placed.hold, { fromWorking: true, startWait: queued })
    }
    if (!heldLogged.has(id)) await store.logTask(task, 'engine', `the worker starts again once there is room (${why}): ${placed.hold}`)
    return void heldLogged.add(id)
  }
  heldLogged.delete(id)
  forgetMemory(worker.machine)
  const handover = handoverText({ ...task, stopped: { by: 'the engine', why: stopped, at: Date.now() } }, plan, worker.branch)
    + (now ? `\nWhat to do now:\n\n${now}\n` : '')
  const session = resume === undefined ? undefined : worker.session ?? (worker.program === 'codex' ? await codexSession(deps, worker) : undefined)
  const started = await startTask(deps, id, { handover, revive: true, ...(session ? { resume: { session, ...(resume ? { text: resume } : {}), ...(worker.program === 'codex' ? { program: 'codex' } : {}) } } : {}) })
  if (started.state !== 'working') return store.logTask(started, 'engine', `could not start the worker again (${why}): ${started.waiting ?? ''}`)
  // The handover gives the step's text: not sent again.
  const step = started.step && { ...started.step, told: started.step.since }
  if (step?.agent && task.startWait?.kind === 'revive') step.agent = { ...step.agent, waits: undefined, revived: Date.now() }
  return store.logTask({ ...started, step }, 'engine', `started the worker again in its worktree: ${why}`)
}

// The user opens the conversation of a worker the engine released: started
// again in its worktree, its conversation taken up again with no message (no
// model turn until the user writes): Claude's pinned id, Codex's found in its
// sessions; omp (no conversation id) and a Codex one not found: a new one reads
// the handover. Refused with why when it cannot.
export async function wakeReleased(deps: PmLaunchDeps, id: string): Promise<Task> {
  const worker = (await deps.store.runs()).filter(r => r.task === id && r.role === 'worker').sort((a, b) => b.startedAt - a.startedAt)[0]
  if (!wasReleased(worker)) throw new HerdrError('refused', 'Its worker was not released')
  let hold = ''
  const t = await reviveWorker(deps, id, 'the user opened its conversation', undefined, (h) => { hold = h }, undefined, '')
  if (t?.state === 'todo' && t.startWait?.kind === 'revive') return t
  if (t?.state !== 'working') throw new HerdrError('refused', hold ? `Not enough room to start it again now: ${roomShort(hold) ?? hold}` : `It could not start again: ${t?.waiting ?? 'try again later'}`)
  return t
}

// A start of a task whose released worker's restart is queued behind the
// throttle is that restart, with the request queued for it (its message,
// handover); undefined: the task has no such restart queued.
export async function startQueuedRevive(deps: PmLaunchDeps, task: Task): Promise<Task | undefined> {
  const w = task.state === 'todo' ? task.startWait : undefined
  if (w?.kind !== 'revive') return
  return await reviveWorker(deps, task.id, w.why, w.message, undefined, w.stopped, w.resume) ?? await deps.store.task(task.id) ?? task
}
