import { currentAgentWait, type AgentWaiting } from '../agentWaiting'
import { GREEN, type Check, type PrInfo } from './actions'
import { recovering } from './incident'
import { needsHumanOpen } from './needsHuman'
import { parkWaits } from './park'
import { prLink, prUrl, type Run, type Task } from './run'
import type { PlannedStep } from './steps'

const MINUTE = 60_000
const LIVE_WAIT_MS = 3 * MINUTE
// CI is read every tick; quiet PRs back off to 10 minutes plus jitter.
const PR_REVIEW_WAIT_MS = 15 * MINUTE
const PENDING_CHECK = ['QUEUED', 'IN_PROGRESS', 'PENDING', 'REQUESTED', 'WAITING']
const PENDING_STATUS = ['PENDING', 'EXPECTED']

export interface PrWaitEvidence extends AgentWaiting {
  pr: string
  head: string
  workerRun: string
  activeRun?: string
  step: number
  stepSince?: number
  observedAt: number
}

export interface LiveReviewEvidence { run: string, observedAt: number }

const pending = (c: Check) => PENDING_CHECK.includes(c.status ?? '') || PENDING_STATUS.includes(c.state ?? '')
const failed = (c: Check) => (!!c.conclusion && !GREEN.includes(c.conclusion)) || c.state === 'ERROR' || c.state === 'FAILURE'

// Only the tracked open PR at the worktree's exact head. A missing check,
// generic BLOCKED merge status, or changes requested is not pending evidence.
export function observePrWait(task: Task, worker: Run, pr: PrInfo | undefined, head: string | undefined, observedAt: number): PrWaitEvidence | undefined {
  const s = task.step, link = prLink(task), url = pr?.url && (prUrl(pr.url) ?? pr.url)
  if (!s?.started || !url || !head || !pr || pr.merged || pr.headRefOid !== head || (link && url !== link)
    || (s.since !== undefined && s.since > observedAt) || worker.startedAt > observedAt
    || pr.reviewDecision === 'CHANGES_REQUESTED' || ['DIRTY', 'BEHIND'].includes(pr.mergeStateStatus ?? '')) return
  const checks = pr.statusCheckRollup ?? []
  if (checks.some(failed)) return
  const kind = checks.some(pending) ? 'ci' : pr.reviewDecision === 'REVIEW_REQUIRED' ? 'review' : undefined
  if (!kind) return
  const prev = task.prWait
  const same = prev?.pr === url && prev.head === head && prev.workerRun === worker.id && prev.activeRun === task.run
    && prev.kind === kind && prev.step === s.at && prev.stepSince === s.since && prev.observedAt <= observedAt && !!currentAgentWait(prev, observedAt)
  if (same && prev.observedAt === observedAt) return prev
  return { kind, since: same ? prev.since : observedAt, expiresAt: observedAt + (kind === 'ci' ? LIVE_WAIT_MS : PR_REVIEW_WAIT_MS),
    pr: url, head, workerRun: worker.id, activeRun: task.run, step: s.at, stepSince: s.since, observedAt }
}

const inProgress = (task: Task) => !!task.step?.started && !task.step.done && !task.stopped && !task.closed && !task.archived

export function taskIntervention(task: Task): boolean {
  if (!inProgress(task)) return false
  const s = task.step!
  if (needsHumanOpen(task)) return true
  if (task.state === 'waiting') {
    if (task.waitKind === 'question' || task.waitKind === 'permission') return true
    return !recovering(task) && task.waitKind !== 'auth' && !task.parked
  }
  if (s.yourTurn?.reason === 'timeout' || s.yourTurn?.reason === 'rounds') return true
  return !!s.yourTurn && !s.agent && !s.caughtUp && !s.mergeWait
}

// A stale observation cannot follow a new step, a different agent or PR, or a
// repair handed to the worker. PR checks concurrent with an internal review
// are not what the reviewer is waiting for.
export function currentPrWait(task: Task, plan: PlannedStep[], now: number, worker?: Run): AgentWaiting | undefined {
  const w = task.prWait, s = task.step, step = s && plan[s.at]
  if (!w || !step || !s || !inProgress(task) || task.state !== 'working' || taskIntervention(task) || task.parked
    || s.agent || s.catchUp || s.fix || s.backFrom || s.at !== w.step || s.since !== w.stepSince
    || (s.since !== undefined && s.since > w.observedAt) || task.run !== w.activeRun
    || (worker && (worker.id !== w.workerRun || worker.startedAt > w.observedAt))
    || (task.ci && (task.ci.head !== w.head || task.ci.red)) || w.observedAt > now || !currentAgentWait(w, now)) return
  if (step.action?.kind !== 'github.merge'
    && (step.holder !== 'worker' || step.ends !== 'report' || s.acting || s.told !== s.since || task.run !== w.workerRun)) return
  const link = prLink(task)
  if (link && w.pr !== link) return
  return { kind: w.kind, since: w.since, expiresAt: w.expiresAt }
}

// The account queue is live state, not a reviewer that was already instructed
// or a leftover queue marker from another step.
export const inReviewerQueue = (task: Task, plan: PlannedStep[]) => !!task.reviewWait && !!task.step?.started
  && plan[task.step.at]?.holder === 'reviewer' && (task.step.since === undefined || task.step.told !== task.step.since)

export function projectedWait(task: Task, plan: PlannedStep[], worker: Run, reviewer: Run | undefined,
  tasks: ReadonlyMap<string, Task>, show: (id: string) => string, now: number): AgentWaiting | undefined {
  if (!inProgress(task) || task.state !== 'working' || taskIntervention(task) || worker.role !== 'worker'
    || worker.state !== 'running' || !worker.terminal || worker.startedAt > now) return
  const s = task.step!, step = plan[s.at]
  if (!step || s.agent || s.catchUp) return
  const bounded = (kind: AgentWaiting['kind'], since: number, detail: string, expiresAt = now + LIVE_WAIT_MS) =>
    currentAgentWait({ kind, since, expiresAt, detail }, now)
  if (task.parked) {
    if (task.parked.room) return
    const ids = parkWaits(task)
    if (!ids.length || ids.some(id => { const dep = tasks.get(id); return dep && !dep.step?.done && !dep.step?.abandoned && !dep.closed }))
      return bounded('dependency', task.parked.at, show(task.parked.on))
    return
  }
  if (s.mergeWait && s.watch && task.mergeAfter) {
    const ids = task.mergeAfter.split(',').map(id => id.trim()).filter(id => {
      const dep = tasks.get(id)
      return dep && (!dep.step?.done || dep.step.abandoned)
    })
    if (ids.length) return bounded('dependency', s.watch.from, ids.map(show).join(', '))
  }
  if (step.action?.kind === 'github.merge' && (task.queue ?? 0) > 1 && !task.queueOut) {
    const since = task.log?.findLast(e => e.by === 'engine' && e.at >= (s.since ?? 0) && e.text.startsWith('in the merge queue'))?.at ?? s.since
    if (since !== undefined) return bounded('dependency', since, 'its turn to merge')
  }
  if (step.holder === 'reviewer') {
    if (inReviewerQueue(task, plan)) {
      const since = task.log?.findLast(e => e.by === 'engine' && e.at >= (s.since ?? 0) && e.text.startsWith('review: waits,'))?.at ?? s.since
      return since === undefined ? undefined : bounded('review', since, 'reviewer queue')
    }
    const live = task.liveReview
    if (reviewer?.state === 'running' && reviewer.terminal && task.run === reviewer.id && live?.run === reviewer.id
      && live.observedAt <= now && live.observedAt >= Math.max(reviewer.startedAt, s.since ?? 0))
      return bounded('review', Math.max(reviewer.startedAt, s.since ?? 0), 'task reviewer', live.observedAt + LIVE_WAIT_MS)
    return
  }
  return currentPrWait(task, plan, now, worker)
}
