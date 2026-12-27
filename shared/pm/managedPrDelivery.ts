import {
  MANAGED_PR_VERSION, isPrRoute, samePrRoute,
  type PrAck, type PrEvent, type PrRoute, type PrSnapshot,
} from './managedPrProtocol.ts'

export type PrDeliveryResult =
  | { status: 'applied', current: PrEvent, ack: PrAck }
  | { status: 'duplicate', current: PrEvent, ack: PrAck }
  | { status: 'stale-route' | 'recover' }

function sameSnapshot(a: PrSnapshot, b: PrSnapshot): boolean {
  return a.headSha === b.headSha && a.headRevision === b.headRevision
    && a.state === b.state && a.checks === b.checks && a.mergeability === b.mergeability
    && a.feedbackRevision === b.feedbackRevision && a.readyLabelPresent === b.readyLabelPresent
    && a.readinessInvalidationRevision === b.readinessInvalidationRevision
}

function cumulativeAck({ route, id, sequence }: PrEvent): PrAck {
  return { version: MANAGED_PR_VERSION, route, eventId: id, sequence }
}

// Decode before delivery. Persist the full accepted event and cursor together before
// sending the ACK; on replay, acknowledge the checkpoint, not the older delivery.
export function applyPrDelivery(route: PrRoute, current: PrEvent | null, event: PrEvent): PrDeliveryResult {
  if (!samePrRoute(route, event.route)) return { status: 'stale-route' }
  if (current) {
    if (!samePrRoute(route, current.route)) return { status: 'recover' }
    if (event.sequence <= current.sequence) {
      if (event.sequence === current.sequence
        && (event.kind !== current.kind || !sameSnapshot(event.snapshot, current.snapshot))) {
        return { status: 'recover' }
      }
      return { status: 'duplicate', current, ack: cumulativeAck(current) }
    }

    // A reset can bridge a sequence gap, but cannot roll back any revision.
    // A higher head revision can revisit the same SHA after an intervening push.
    const next = event.snapshot
    const previous = current.snapshot
    if (next.feedbackRevision < previous.feedbackRevision || next.headRevision < previous.headRevision
      || next.readinessInvalidationRevision < previous.readinessInvalidationRevision
      || (next.headRevision === previous.headRevision && next.headSha !== previous.headSha)) {
      return { status: 'recover' }
    }
  }
  if (event.kind === 'snapshot' && (!current || event.sequence !== current.sequence + 1)) return { status: 'recover' }
  return { status: 'applied', current: event, ack: cumulativeAck(event) }
}

export const PR_MANAGED_CAPABILITIES = ['snapshot-readiness-v1', 'ack-replay-v1', 'fenced-writes-v1'] as const
export type PrMode = 'standalone' | 'shadow' | 'managed'

export interface PrLease {
  route: PrRoute
  holderId: string
  epoch: number
  expiresAt: number
}

export interface PrOwnershipContext {
  requested?: PrMode
  route: PrRoute
  capabilities: readonly string[]
  lease: PrLease | null
  now: number
}

export interface PrWriteFence {
  eventId: string
  headSha: string
  headRevision: number
  holderId: string
  leaseEpoch: number
}

// Only managed mode can replace the watcher. Fallback does not grant write ownership.
export function resolvePrMode({ requested, route, capabilities, lease, now }: PrOwnershipContext): PrMode {
  if (requested === 'shadow') return 'shadow'
  if (requested !== 'managed' || !lease || !isPrRoute(route) || !isPrRoute(lease.route)
    || !samePrRoute(route, lease.route)) return 'standalone'
  if (!Array.isArray(capabilities) || capabilities.length !== PR_MANAGED_CAPABILITIES.length
    || !PR_MANAGED_CAPABILITIES.every(capability => capabilities.includes(capability))) return 'standalone'
  if (typeof lease.holderId !== 'string' || !lease.holderId.trim()
    || !Number.isSafeInteger(lease.epoch) || lease.epoch <= 0
    || !Number.isSafeInteger(now) || !Number.isSafeInteger(lease.expiresAt) || now >= lease.expiresAt) return 'standalone'
  return 'managed'
}

// Preflight only. The coordinator still fences the lease and authoritative head
// and deduplicates effects durably at the point of write.
export function canWriteManagedPr(context: PrOwnershipContext, current: PrEvent | null, intent: PrWriteFence): boolean {
  const { lease } = context
  if (!current || !lease || resolvePrMode(context) !== 'managed') return false
  return samePrRoute(context.route, current.route) && current.snapshot.state === 'open'
    && intent.eventId === current.id && intent.headSha === current.snapshot.headSha
    && intent.headRevision === current.snapshot.headRevision
    && intent.holderId === lease.holderId && intent.leaseEpoch === lease.epoch
}
