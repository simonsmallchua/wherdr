// A stalled task, on each engine pass (pm/blocked.ts): its stall saved on the
// task, the agent nudged once per cause, restarted once if that did not do,
// then handed to the user once (Tasks to handle, a 'stuck' notification).
// The nudge and the restart are the engine's tries (selfFix.ts): the
// coordinator is woken only once both failed. Each step goes to the task's log.
import { notificationCopy } from '../../shared/notificationCopy'
import { SCRIPT } from '../../shared/pm/actions'
import { backToWork, failingTests, nudgeText, stallMoves, stallOccurrence, stallOf, type Stall } from '../../shared/pm/blocked'
import type { PlannedStep } from '../../shared/pm/steps'
import type { Run, Task } from '../../shared/pm/run'
import { taskRun } from '../../shared/pm/attempts'
import type { actionShell } from './pmActions'
import type { PmLaunchDeps } from './pmLaunch'
import type { PmStore } from './pmStore'
import { notificationAllowed } from './notificationRules'
import { pushSend } from './push'
import { reviveWorker } from './pmRelease'
import { noteFix } from '../../shared/pm/selfFix'
import { showIds, shownTaskId } from '../../shared/pm/projectKey'
import { killTerminal, terminalOver } from './pmProcs'

// shown: the task id as the user sees it (CMP-9, not its fixed CP-9).
export type StallNotify = (task: Task, s: Stall, shown: string) => Promise<number>

const pushNotify: StallNotify = async (task, s, shown) => {
  if (!await notificationAllowed('stuck', { workspaces: [] }, undefined, { machine: task.machine ?? '', project: task.project, board: true })) return 0
  const occurrence = stallOccurrence(task, s)
  return pushSend({ ...notificationCopy('stalled', shown, s.reason, task.title), tag: `pm-stall-${task.id}`, url: `/#/board?task=${encodeURIComponent(task.id)}`,
    source: occurrence ? { kind: 'stall', key: task.id, occurrence } : undefined })
}

// The agent the stall waits on: the step's holder (idle), else the worker (red CI).
const agentOf = (task: Task, plan: PlannedStep[], runs: Run[], s: Stall) => {
  const role = s.cause.startsWith('idle:') ? plan[task.step!.at]?.holder : 'worker'
  return role === 'worker' || role === 'reviewer' ? taskRun(runs.filter(r => r.state !== 'ended' && r.terminal), task, role) : undefined
}

export async function noteStall(deps: PmLaunchDeps, task: Task, plan: PlannedStep[], runs: Run[], worktree: string,
  sh: ReturnType<typeof actionShell>, now: number, notify: StallNotify = pushNotify, ciObserved = true): Promise<Task> {
  const { store } = deps
  const s = stallOf(task, plan, now)
  const red = s?.cause.startsWith('red:')
  if (red && !ciObserved) return task
  const agent = s && agentOf(task, plan, runs, s)
  if (!s || (!red && (!agent || agent.startedAt > now))) {
    if (!task.stall) return task
    return store.logTask({ ...task, stall: undefined }, 'engine', `stall over: ${task.stall.reason}`)
  }
  // Its agent has no model and is being ended (watchdog.ts): nothing is sent to it, nor started beside it.
  const moves = { ...stallMoves(task, s, now), ...(agent?.ending ? { nudge: false, restart: false } : {}) }
  const tests = async (st: Stall) => st.cause.startsWith('red:') ? failingTests((await sh(SCRIPT.failedLog, [worktree, st.cause.slice(4)]).catch(() => null))?.out ?? '') : []
  const seen = task.stalls?.[s.cause] ?? { since: s.since }
  // Noted before anything is sent: one nudge and one hand-over per cause, whatever fails.
  const keep = Object.entries({ ...task.stalls, [s.cause]: { ...seen, ...(moves.nudge ? { nudged: now } : {}), ...(moves.restart ? { restarted: now } : {}), ...(moves.handle ? { handled: now } : {}) } }).slice(-10)
  const tried = moves.nudge ? 'a nudge of the agent' : moves.restart ? 'a restart of the agent' : undefined
  const next = { ...task, stall: s, stalls: Object.fromEntries(keep), selfFix: noteFix(task, 'stall', now, tried) }
  if (task.stall?.cause === s.cause && !moves.nudge && !moves.restart && !moves.handle) return task.stall.since === s.since ? task : store.saveTask(next)
  let out = task.stall?.cause === s.cause ? await store.saveTask(next) : await store.logTask(next, 'engine', `stalled: ${s.reason}`)
  if (moves.nudge) {
    const failing = await tests(s)
    const sent = agent && await deps.call('terminal.send', { terminal: agent.terminal, text: showIds(await store.projects(), nudgeText(s, failing)) }, 30000).then(() => true, () => false)
    out = await store.logTask(out, 'engine', sent
      ? `nudged the ${agent.role}${failing.length ? ` with the failing tests: ${failing.join('; ')}` : ''}`
      : 'could not nudge the agent: its terminal is gone')
  }
  if (moves.restart) out = await restart(deps, out, plan, agent, s, () => tests(s))
  if (moves.handle) {
    out = await store.logTask(out, 'engine', `still stalled after 30 min: in Tasks to handle (${s.reason})`)
    const n = await notify(out, s, shownTaskId(await store.projects(), out.id)).catch(() => 0)
    out = await store.logTask(out, 'engine', n ? `notified the user (${n} device${n > 1 ? 's' : ''})` : 'no notification sent (none allowed or no device)')
  }
  return out
}

// Still stalled after its nudge: the agent is ended and started again. A red
// CI's worker starts again in its worktree with the nudge; the holder of an
// idle step is told its step again by the next advance pass (pmAdvance.ts),
// which starts a new one.
async function restart(deps: PmLaunchDeps, task: Task, plan: PlannedStep[], agent: Run | undefined, s: Stall, tests: () => Promise<string[]>): Promise<Task> {
  const { store } = deps
  if (agent) {
    if (agent.terminal) {
      await killTerminal(deps, agent.terminal).catch(() => {})
      // Never two agents in one worktree: its end not confirmed, it is this run's still, and tried again at the next pass.
      if (!(await terminalOver(deps, agent.terminal))) {
        const text = `could not end the ${agent.role} to restart it: tried again until it is confirmed`
        return (await store.updateTask(task.id, t => ({ ...t, stalls: { ...t.stalls, [s.cause]: { ...t.stalls![s.cause]!, restarted: undefined } } }),
          task.log?.some(e => e.text === text && e.at >= s.since) ? undefined : { by: 'engine', text })) ?? task
      }
    }
    await store.saveRun({ ...agent, state: 'ended', endedBy: 'released' })
  }
  const role = agent?.role ?? (s.cause.startsWith('red:') ? 'worker' : plan[task.step!.at]?.holder)
  if (s.cause.startsWith('red:')) {
    const t = await reviveWorker(deps, task.id, 'restarted: stalled after its nudge', nudgeText(s, await tests()), undefined, undefined, undefined, true)
    return t ?? store.logTask((await store.task(task.id))!, 'engine', 'could not restart the worker now: no room, tried again later')
  }
  const { told: _, ...step } = task.step!
  return store.logTask({ ...task, step }, 'engine', `restarted the ${role}: still stalled 10 min after its nudge`)
}

// The task's agent is back to work (pm/blocked.ts backToWork): saved, with a
// line in its log saying who. by: the log's author; who: who sent it back.
export async function noteBack(store: Pick<PmStore, 'logTask'>, task: Task, plan: PlannedStep[], by: string, who: string, now = Date.now()): Promise<Task> {
  const back = backToWork(task, plan, now)
  return back ? store.logTask(back, by, `back to work: ${who}`) : task
}
