import { expect, it } from 'vitest'
import { observePrWait } from '../shared/pm/agentWaiting'
import type { PrInfo } from '../shared/pm/actions'
import { IDLE_WAIT_MS, RED_CI_WAIT_MS, stallOf } from '../shared/pm/blocked'
import { QUEUE_CI_WAIT } from '../shared/pm/mergeQueue'
import type { Run, Task } from '../shared/pm/run'
import { SENTINEL_MS, sentinelDue } from '../shared/pm/sentinel'
import type { PlannedStep, StepState } from '../shared/pm/steps'
import { taskAgents } from '../shared/pm/taskAgents'
import { agentNeeded } from '../shared/pm/watchdog'

const now = 4_000_000, start = now - 2 * SENTINEL_MS
const plan: PlannedStep[] = [
  { id: 'pr', ends: 'action', action: { kind: 'github.pr', base: 'main' }, text: '' },
  { id: 'work', holder: 'worker', ends: 'report', text: '' },
  { id: 'review', holder: 'reviewer', ends: 'verdict', text: '' },
  { id: 'merge', ends: 'action', action: { kind: 'github.merge' }, text: '' },
]
const step = (at = 1, more: Partial<StepState> = {}): StepState => ({ at, started: true, since: start, told: start, rounds: {}, proofs: {}, ...more })
const worker: Run = { id: 'worker', task: 'CO-1', role: 'worker', program: 'claude', model: 'test', machine: '', worktree: '/work', branch: 'test', instructions: '/instructions', terminal: 'worker-address', state: 'running', startedAt: start, attempt: 1 }
const reviewer: Run = { ...worker, id: 'reviewer', role: 'reviewer', terminal: 'review-address' }
const task: Task = { id: worker.task, project: 'CO', title: 'Fix', description: '', type: 'test', state: 'working', run: worker.id, createdAt: start, step: step(), idle: start }
const pending: PrInfo = { url: 'https://github.com/acme/example/pull/7', baseRefName: 'main', headRefOid: 'abc', statusCheckRollup: [{ name: 'ci', status: 'IN_PROGRESS' }] }
const reviewed: PrInfo = { ...pending, statusCheckRollup: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }], reviewDecision: 'REVIEW_REQUIRED' }
const agents = (t: Task, at = now, runs = [worker, reviewer], all: Task[] = []) => taskAgents([t, ...all], runs, () => plan, String, at)

it('projects pending CI, then a new reason and timer, only on its current live terminal', () => {
  const waiting = { ...task, prWait: observePrWait(task, worker, pending, 'abc', now) }
  const rows = agents(waiting)
  expect(rows['worker-address']!.externalWait).toMatchObject({ kind: 'ci', since: now })
  expect(rows['worker-address']!.needsYou).toBeUndefined()
  expect(rows['CO-1#worker']!.externalWait).toBeUndefined()
  expect(rows['review-address']!.externalWait).toBeUndefined()
  const refreshed = { ...waiting, prWait: observePrWait(waiting, worker, pending, 'abc', now + 1_000) }
  expect(agents(refreshed, now + 1_000)['worker-address']!.externalWait).toMatchObject({ kind: 'ci', since: now })
  const review = { ...refreshed, prWait: observePrWait(refreshed, worker, reviewed, 'abc', now + 2_000) }
  expect(agents(review, now + 2_000)['worker-address']!.externalWait).toMatchObject({ kind: 'review', since: now + 2_000 })
  expect(agents(waiting, now, [{ ...worker, state: 'ended' }])['worker-address']).toBeUndefined()
  const replacement = { ...worker, id: 'next', terminal: 'new-address', startedAt: now }
  expect(agents({ ...waiting, run: replacement.id }, now, [worker, replacement])['worker-address']!.externalWait).toBeUndefined()
  expect(agents({ ...waiting, run: replacement.id }, now, [worker, replacement])['new-address']!.externalWait).toBeUndefined()
})

it('shows only real intervention, and does not send an idle stall during pending CI', () => {
  const waiting = { ...task, prWait: observePrWait(task, worker, pending, 'abc', now) }
  expect(stallOf(waiting, plan, now)).toBeUndefined()
  const asking = { ...waiting, state: 'waiting' as const, waitKind: 'permission' as const, waiting: 'Approve?' }
  expect(agents(asking)['worker-address']).toMatchObject({ needsYou: true })
  expect(agents(asking)['worker-address']!.externalWait).toBeUndefined()
  expect(agents(asking)['review-address']!.needsYou).toBeUndefined()
  const expired = waiting.prWait!.expiresAt
  expect(agents(waiting, expired)['worker-address']!.externalWait).toBeUndefined()
  expect(stallOf(waiting, plan, expired)).toMatchObject({ cause: `idle:1:${start}` })
  expect(stallOf(waiting, plan, start + IDLE_WAIT_MS)).toBeDefined() // future observations do not suppress a real stall
  expect(stallOf({ ...waiting, step: step(1, { since: start + 1, told: start + 1 }) }, plan, now)).toBeDefined()
  const red = { ...waiting, ci: { head: 'abc', red: true }, mech: { 'red:abc': now - RED_CI_WAIT_MS } }
  expect(agents(red)['worker-address']!.externalWait).toBeUndefined()
  expect(stallOf(red, plan, now)).toMatchObject({ cause: 'red:abc' })
  const timeout = { ...waiting, step: step(1, { yourTurn: { reason: 'timeout', badge: 'Check work: over 1h' } }) }
  expect(agents(timeout)['worker-address']).toMatchObject({ needsYou: true })
  expect(agents(timeout)['worker-address']!.externalWait).toBeUndefined()
})

it('does not turn missing checks, actionable results, or another PR or head into waiting', () => {
  const notWaits: PrInfo[] = [
    { ...pending, statusCheckRollup: undefined, mergeStateStatus: 'BLOCKED' },
    { ...pending, statusCheckRollup: [{ status: 'UNKNOWN' }] },
    { ...reviewed, reviewDecision: 'CHANGES_REQUESTED' },
    { ...pending, reviewDecision: 'CHANGES_REQUESTED' },
    { ...pending, statusCheckRollup: [...pending.statusCheckRollup!, { status: 'COMPLETED', conclusion: 'FAILURE' }] },
    { ...pending, merged: true },
    { ...pending, headRefOid: 'def' },
  ]
  for (const pr of notWaits) expect(observePrWait(task, worker, pr, 'abc', now)).toBeUndefined()
  const linked = { ...task, links: [{ label: 'PR', url: pending.url }] }
  expect(observePrWait(linked, worker, { ...pending, url: 'https://github.com/acme/example/pull/8' }, 'abc', now)).toBeUndefined()
  const old = { ...task, prWait: observePrWait(task, worker, pending, 'abc', now) }
  const newerHead = { ...pending, headRefOid: 'def' }
  expect(observePrWait(old, worker, newerHead, 'def', now + 100)?.since).toBe(now + 100)
  expect(observePrWait(old, worker, { ...pending, url: `${pending.url}1` }, 'abc', now + 100)?.since).toBe(now + 100)
})

it('resumes sentinel recovery after the PR evidence expires despite old queue and CI flags', () => {
  const merging = { ...task, step: step(3), queue: 1, queueOut: QUEUE_CI_WAIT, ci: { head: 'abc', red: false, running: true as const } }
  const waiting = { ...merging, prWait: observePrWait(merging, worker, pending, 'abc', now) }
  expect(sentinelDue(waiting, plan, now)).toBeUndefined()
  expect(sentinelDue(waiting, plan, waiting.prWait!.expiresAt)).toMatch(/^3:merge:/)
  expect(sentinelDue(merging, plan, now)).toMatch(/^3:merge:/)
})

it('only the worker waits on a confirmed reviewer or unresolved dependency', () => {
  const queued = { ...task, step: step(2, { told: undefined }), reviewWait: 'account' }
  expect(agents(queued)['worker-address']!.externalWait).toMatchObject({ kind: 'review', detail: 'reviewer queue' })
  expect(agentNeeded(queued, plan)).toBeUndefined()
  expect(agentNeeded({ ...queued, step: step() }, plan)).toBe('worker')
  const activeReview = { ...queued, step: step(2), run: reviewer.id, reviewWait: undefined, liveReview: { run: reviewer.id, observedAt: now } }
  expect(agents(activeReview)['worker-address']!.externalWait).toMatchObject({ kind: 'review', detail: 'task reviewer' })
  expect(agents(activeReview)['review-address']!.externalWait).toBeUndefined()
  expect(agents(activeReview, now + 1e6)['worker-address']!.externalWait).toBeUndefined()
  expect(agents(activeReview, now, [worker, { ...reviewer, state: 'ended' }])['worker-address']!.externalWait).toBeUndefined()
  const parked = { ...task, after: 'CO-2', parked: { on: 'CO-2', need: 'API', at: now - 1, before: [] } }
  const dependency = { ...task, id: 'CO-2' }
  expect(agents(parked, now, [worker], [dependency])['worker-address']!.externalWait).toMatchObject({ kind: 'dependency', since: now - 1, detail: 'CO-2' })
  expect(agents(parked, now, [worker], [{ ...dependency, step: step(0, { done: true }) }])['worker-address']!.externalWait).toBeUndefined()
})
