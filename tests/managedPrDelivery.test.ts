import { describe, expect, it } from 'vitest'
import { decodePrAck, decodePrEvent, prEventId, type PrEvent, type PrRoute, type PrSnapshot } from '../shared/pm/managedPrProtocol.ts'
import {
  applyPrDelivery, canWriteManagedPr, resolvePrMode,
  type PrLease, type PrOwnershipContext, type PrWriteFence,
} from '../shared/pm/managedPrDelivery.ts'

const route: PrRoute = {
  pr: { host: 'git.example', repo: 'acme/shop', number: 7, authScope: 'scope-a' },
  subscriptionId: 'sub-a', taskId: 'SHOP-1', runId: 'run-a', role: 'worker',
}
const snapshot: PrSnapshot = {
  headSha: 'a'.repeat(40), headRevision: 3, state: 'open', checks: 'pending',
  mergeability: 'unknown', feedbackRevision: 5, readinessInvalidationRevision: 1, readyLabelPresent: null,
}
function event(sequence: number, changes: Partial<PrSnapshot> = {}, kind: PrEvent['kind'] = 'snapshot'): PrEvent {
  return {
    version: 1, id: prEventId(route.subscriptionId, sequence), route, sequence, kind,
    snapshot: { ...snapshot, ...changes },
  }
}
function ack(sequence: number) {
  return { version: 1, route, sequence, eventId: `sub-a:${sequence}` }
}
const first = event(1, {}, 'reset')
const second = event(2, {
  checks: 'passing', mergeability: 'mergeable', readyLabelPresent: true,
  feedbackRevision: 6, readinessInvalidationRevision: 2,
})
const otherRoutes: PrRoute[] = [
  { ...route, pr: { ...route.pr, host: 'other.example' } },
  { ...route, pr: { ...route.pr, repo: 'acme/tools' } },
  { ...route, pr: { ...route.pr, number: 8 } },
  { ...route, pr: { ...route.pr, authScope: 'scope-b' } },
  { ...route, subscriptionId: 'sub-b' },
  { ...route, taskId: 'SHOP-2' },
  { ...route, runId: 'run-b' },
  { ...route, role: 'reviewer' },
]

describe('managed PR wire events', () => {
  it('round trips a v1 snapshot and reset through JSON and ACKs their stable IDs', () => {
    for (const sent of [first, second, event(7, { readyLabelPresent: false }, 'reset')]) {
      const received = decodePrEvent(JSON.parse(JSON.stringify(sent)))
      expect(received).toEqual(sent)
      const current = sent.kind === 'reset' ? null : first
      expect(applyPrDelivery(route, current, received!)).toEqual({ status: 'applied', current: sent, ack: ack(sent.sequence) })
    }
  })

  it('requires a nonnegative safe readiness invalidation revision on the wire', () => {
    const { readinessInvalidationRevision, ...legacy } = snapshot
    expect(decodePrEvent({ ...first, snapshot: legacy })).toBeNull()
    for (const value of [null, String(readinessInvalidationRevision), -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(decodePrEvent({ ...first, snapshot: { ...snapshot, readinessInvalidationRevision: value } })).toBeNull()
    }
    const initial = event(1, { readinessInvalidationRevision: 0 }, 'reset')
    expect(decodePrEvent(initial)).toEqual(initial)
  })

  it('rejects malformed envelopes, unbound IDs, incomplete routes and invalid snapshots', () => {
    for (const value of [
      null, [], {}, { ...first, version: 2 }, { ...first, kind: 'delta' }, { ...first, id: 'sub-b:1' },
      { ...first, id: 'sub-a:2' }, event(0), event(1.5), event(Number.MAX_SAFE_INTEGER + 1),
      { ...first, route: null }, { ...first, route: { ...route, role: 'admin' } },
      { ...first, route: { ...route, pr: { ...route.pr, authScope: '' } } },
      { ...first, route: { ...route, pr: { ...route.pr, number: -1 } } },
      { ...first, snapshot: null }, { ...first, snapshot: { ...snapshot, checks: 'green' } },
      { ...first, snapshot: { ...snapshot, readyLabelPresent: 'false' } },
      event(1, { headSha: '' }), event(1, { headRevision: 1.5 }), event(1, { feedbackRevision: -1 }),
    ]) expect(decodePrEvent(value), JSON.stringify(value)).toBeNull()
  })
})

describe('managed PR cursor and replay', () => {
  it.each(otherRoutes)('isolates deliveries and persisted cursors by full route: %o', (other) => {
    const foreign = { ...first, route: other, id: prEventId(other.subscriptionId, 1) }
    expect(applyPrDelivery(route, first, foreign)).toEqual({ status: 'stale-route' })
    expect(applyPrDelivery(route, foreign, second)).toEqual({ status: 'recover' })
  })

  it('re-ACKs the latest persisted snapshot after ACK loss, even on older replays', () => {
    expect(applyPrDelivery(route, first, second)).toEqual({ status: 'applied', current: second, ack: ack(2) })
    const persisted = decodePrEvent(JSON.parse(JSON.stringify(second)))
    for (const replay of [second, first]) {
      const result = applyPrDelivery(route, persisted, replay)
      expect(result).toEqual({ status: 'duplicate', current: second, ack: ack(2) })
      if (result.status !== 'duplicate') throw new Error('Expected a cumulative ACK')
      expect(decodePrAck(JSON.parse(JSON.stringify(result.ack)))).toEqual(ack(2))
    }
    expect(decodePrAck({ ...ack(2), eventId: first.id })).toBeNull()
    expect(decodePrAck({ ...ack(2), eventId: 'sub-b:2' })).toBeNull()
    expect(decodePrAck({ ...ack(2), version: 2 })).toBeNull()
  })

  it('never ACKs conflicting payloads at the same position', () => {
    expect(applyPrDelivery(route, first, event(1, { checks: 'failing' }, 'reset'))).toEqual({ status: 'recover' })
    expect(applyPrDelivery(route, first, event(1, { readinessInvalidationRevision: 2 }, 'reset'))).toEqual({ status: 'recover' })
    expect(applyPrDelivery(route, first, event(1))).toEqual({ status: 'recover' })
  })

  it('requires contiguous snapshots until an authoritative reset bridges the gap', () => {
    expect(applyPrDelivery(route, null, event(1))).toEqual({ status: 'recover' })
    expect(applyPrDelivery(route, null, second)).toEqual({ status: 'recover' })
    expect(applyPrDelivery(route, first, event(4))).toEqual({ status: 'recover' })
    const reset = event(4, {
      headSha: 'b'.repeat(40), headRevision: 4, feedbackRevision: 8, readinessInvalidationRevision: 5,
    }, 'reset')
    expect(applyPrDelivery(route, first, reset)).toEqual({ status: 'applied', current: reset, ack: ack(4) })
    expect(applyPrDelivery(route, reset, second)).toEqual({ status: 'duplicate', current: reset, ack: ack(4) })
    const next = event(5, { ...reset.snapshot, checks: 'none' })
    expect(applyPrDelivery(route, reset, next)).toEqual({ status: 'applied', current: next, ack: ack(5) })
  })

  it('distinguishes passing resets after a missed CI failure from uninterrupted passing checks', () => {
    const passing = { ...second.snapshot, readinessInvalidationRevision: 8 }
    const approved = event(1, passing, 'reset')
    const current = decodePrEvent(approved)
    expect(current).toEqual(approved)
    const missedFailure = event(2, { ...passing, checks: 'failing', readinessInvalidationRevision: 9 })
    for (const readinessInvalidationRevision of [8, 9]) {
      const reset = event(3, { ...passing, readinessInvalidationRevision }, 'reset')
      const received = decodePrEvent(reset)
      expect(received).not.toBeNull()
      const result = applyPrDelivery(route, current, received!)
      expect(result).toEqual({ status: 'applied', current: reset, ack: ack(3) })
      if (result.status !== 'applied') throw new Error('Expected the passing reset to apply')
      const replays = readinessInvalidationRevision === 9 ? [missedFailure, approved] : [approved]
      for (const replay of replays) {
        expect(applyPrDelivery(route, result.current, replay)).toEqual({ status: 'duplicate', current: reset, ack: ack(3) })
      }
    }
  })

  it.each(['snapshot', 'reset'] as const)('rejects stale revisions or a changed SHA without a new revision on %s', (kind) => {
    const sequence = kind === 'reset' ? 7 : 2
    for (const change of [
      { headRevision: 2 }, { feedbackRevision: 4, headRevision: 4 }, { headSha: 'b'.repeat(40) },
      { readinessInvalidationRevision: 0 },
    ]) {
      expect(applyPrDelivery(route, first, event(sequence, change, kind))).toEqual({ status: 'recover' })
    }
  })
})

const lease: PrLease = { route, holderId: 'holder-a', epoch: 2, expiresAt: 2000 }
const capabilities = ['snapshot-readiness-v1', 'ack-replay-v1', 'fenced-writes-v1']
const managed: PrOwnershipContext = { requested: 'managed', route, capabilities, lease, now: 1000 }
const intent: PrWriteFence = {
  eventId: first.id, headSha: snapshot.headSha, headRevision: snapshot.headRevision,
  holderId: lease.holderId, leaseEpoch: lease.epoch,
}

describe('managed PR ownership and write fences', () => {
  it('leaves watcher ownership standalone by default and shadow observation read-only', () => {
    const defaults = { route, capabilities, lease, now: managed.now }
    expect(resolvePrMode(defaults)).toBe('standalone')
    expect(canWriteManagedPr(defaults, first, intent)).toBe(false)
    const shadow = { ...managed, requested: 'shadow' } as const
    expect(resolvePrMode(shadow)).toBe('shadow')
    expect(canWriteManagedPr(shadow, first, intent)).toBe(false)
  })

  it('requires all and only supported capabilities before yielding the watcher', () => {
    const reversed = { ...managed, capabilities: [...capabilities].reverse() }
    expect(resolvePrMode(reversed)).toBe('managed')
    expect(canWriteManagedPr(reversed, first, intent)).toBe(true)
    for (const offered of [
      [], ['snapshot-v1', 'ack-replay-v1', 'fenced-writes-v1'],
      ...capabilities.map(c => capabilities.filter(other => other !== c)), [...capabilities, 'future-v2'],
    ]) {
      const context = { ...managed, capabilities: offered }
      expect(resolvePrMode(context)).toBe('standalone')
      expect(canWriteManagedPr(context, first, intent)).toBe(false)
    }
  })

  it('keeps standalone ownership when the lease matches a route the wire rejects', () => {
    const invalid = { ...route, pr: { ...route.pr, repo: 'Acme/Shop' } }
    const context = { ...managed, route: invalid, lease: { ...lease, route: invalid } }
    const receipt = { ...first, route: invalid }
    expect(decodePrEvent(receipt)).toBeNull()
    expect(decodePrAck({ ...ack(1), route: invalid })).toBeNull()
    expect(applyPrDelivery(invalid, null, first)).toEqual({ status: 'stale-route' })
    expect(resolvePrMode(context)).toBe('standalone')
    expect(canWriteManagedPr(context, receipt, intent)).toBe(false)
  })

  it('falls back without granting managed writes on lease loss, expiry, invalid time or route mismatch', () => {
    for (const change of [
      { lease: null }, { now: lease.expiresAt }, { now: lease.expiresAt + 1 }, { now: NaN },
      { lease: { ...lease, expiresAt: Infinity } }, { lease: { ...lease, epoch: 0 } },
      { lease: { ...lease, epoch: 1.5 } }, { lease: { ...lease, holderId: '' } },
      ...otherRoutes.map(other => ({ lease: { ...lease, route: other } })),
    ]) {
      const context = { ...managed, ...change }
      expect(resolvePrMode(context)).toBe('standalone')
      expect(canWriteManagedPr(context, first, intent)).toBe(false)
    }
  })

  it('requires the applied receipt on the covered open PR, not just a matching SHA', () => {
    expect(canWriteManagedPr(managed, null, intent)).toBe(false)
    for (const state of ['closed', 'merged'] as const) expect(canWriteManagedPr(managed, event(1, { state }), intent)).toBe(false)
    for (const other of otherRoutes) expect(canWriteManagedPr(managed, { ...first, route: other }, intent)).toBe(false)
    expect(canWriteManagedPr(managed, first, { ...intent, headSha: 'b'.repeat(40) })).toBe(false)
    expect(canWriteManagedPr(managed, second, intent)).toBe(false)
    expect(canWriteManagedPr(managed, second, { ...intent, eventId: second.id })).toBe(true)
  })

  it('fences an ABA head after reconnect and does not reauthorize stale work on replay or lease replacement', () => {
    const reset = event(8, { headRevision: 5, readinessInvalidationRevision: 3 }, 'reset')
    const resumed = applyPrDelivery(route, first, reset)
    if (resumed.status !== 'applied') throw new Error('Expected the newer revision at the original SHA to apply')
    const replay = applyPrDelivery(route, resumed.current, first)
    if (replay.status !== 'duplicate') throw new Error('Expected the old receipt to be ignored')
    expect(replay.ack).toEqual(ack(8))
    const stale = { ...intent, eventId: reset.id }
    expect(canWriteManagedPr(managed, replay.current, stale)).toBe(false)
    const fresh = { ...stale, headRevision: 5 }
    expect(canWriteManagedPr(managed, replay.current, fresh)).toBe(true)
    for (const replacement of [{ ...lease, epoch: 3 }, { ...lease, holderId: 'holder-b' }]) {
      const reconnected = { ...managed, lease: replacement }
      expect(canWriteManagedPr(reconnected, replay.current, fresh)).toBe(false)
      expect(canWriteManagedPr(reconnected, replay.current, {
        ...fresh, holderId: replacement.holderId, leaseEpoch: replacement.epoch,
      })).toBe(true)
    }
  })
})
