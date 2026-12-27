// Inert wire contract. The producer supplies full authoritative snapshots, never webhook payloads.
export const MANAGED_PR_VERSION = 1 as const

export interface PrIdentity {
  host: string
  repo: string
  number: number
  authScope: string // Opaque account/installation reference, never a credential.
}

export interface PrRoute {
  pr: PrIdentity
  subscriptionId: string // Globally unique; never reused after any binding changes.
  taskId: string
  runId: string
  role: 'worker' | 'reviewer'
}

export interface PrSnapshot {
  headSha: string
  headRevision: number // Advances even when a later push restores a previous SHA.
  state: 'open' | 'closed' | 'merged'
  checks: 'unknown' | 'pending' | 'passing' | 'failing' | 'none'
  mergeability: 'unknown' | 'mergeable' | 'conflicting'
  feedbackRevision: number
  readinessInvalidationRevision: number // Producer advances even for transient readiness loss between snapshots.
  readyLabelPresent: boolean | null
}

export interface PrEvent {
  version: typeof MANAGED_PR_VERSION
  id: string
  route: PrRoute
  sequence: number
  kind: 'snapshot' | 'reset'
  snapshot: PrSnapshot
}

export interface PrAck {
  version: typeof MANAGED_PR_VERSION
  route: PrRoute
  eventId: string
  sequence: number
}

export function prEventId(subscriptionId: string, sequence: number): string {
  return `${subscriptionId}:${sequence}`
}

export function samePrRoute(a: PrRoute, b: PrRoute): boolean {
  return a.subscriptionId === b.subscriptionId && a.taskId === b.taskId && a.runId === b.runId && a.role === b.role
    && a.pr.host === b.pr.host && a.pr.repo === b.pr.repo && a.pr.number === b.pr.number && a.pr.authScope === b.pr.authScope
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function positive(value: unknown): value is number {
  return nonnegative(value) && value > 0
}

function opaqueId(value: unknown): value is string {
  return typeof value === 'string' && /^[!-~]{1,256}$/.test(value) && !/^(?:gh[pousr]_|github_pat_)/.test(value)
}

function dnsHost(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 253 && !/^[0-9.]+$/.test(value)
    && value.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
}

function repository(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}\/[a-z0-9._-]{1,100}$/.test(value)
    && !value.endsWith('/.') && !value.endsWith('/..')
}

export function isPrRoute(value: unknown): value is PrRoute {
  if (!record(value) || !record(value.pr)) return false
  const { subscriptionId, taskId, runId, role } = value
  const { host, repo, number, authScope } = value.pr
  return dnsHost(host) && repository(repo) && positive(number) && opaqueId(authScope)
    && opaqueId(subscriptionId) && !subscriptionId.includes(':') && opaqueId(taskId) && opaqueId(runId)
    && (role === 'worker' || role === 'reviewer')
}

function decodeRoute(value: unknown): PrRoute | null {
  if (!isPrRoute(value)) return null
  const { subscriptionId, taskId, runId, role } = value
  const { host, repo, number, authScope } = value.pr
  return { pr: { host, repo, number, authScope }, subscriptionId, taskId, runId, role }
}

function decodeSnapshot(value: unknown): PrSnapshot | null {
  if (!record(value)) return null
  const { headSha, headRevision, state, checks, mergeability, feedbackRevision, readinessInvalidationRevision, readyLabelPresent } = value
  if (typeof headSha !== 'string' || !/^[0-9a-f]{40}$/.test(headSha) || !positive(headRevision)) return null
  if (state !== 'open' && state !== 'closed' && state !== 'merged') return null
  if (checks !== 'unknown' && checks !== 'pending' && checks !== 'passing' && checks !== 'failing' && checks !== 'none') return null
  if (mergeability !== 'unknown' && mergeability !== 'mergeable' && mergeability !== 'conflicting') return null
  if (!nonnegative(feedbackRevision) || !nonnegative(readinessInvalidationRevision)) return null
  if (readyLabelPresent !== null && typeof readyLabelPresent !== 'boolean') return null
  return { headSha, headRevision, state, checks, mergeability, feedbackRevision, readinessInvalidationRevision, readyLabelPresent }
}

// Project only known fields at every level so extensions cannot carry arbitrary data downstream.
export function decodePrEvent(value: unknown): PrEvent | null {
  if (!record(value)) return null
  const { version, id, sequence, kind } = value
  if (version !== MANAGED_PR_VERSION || !positive(sequence) || (kind !== 'snapshot' && kind !== 'reset')) return null
  const route = decodeRoute(value.route)
  if (!route || typeof id !== 'string' || id !== prEventId(route.subscriptionId, sequence)) return null
  const snapshot = decodeSnapshot(value.snapshot)
  return snapshot && { version, id, route, sequence, kind, snapshot }
}

// Wire validity only. The producer must authenticate the peer and bound the ACK by issued events.
export function decodePrAck(value: unknown): PrAck | null {
  if (!record(value)) return null
  const { version, eventId, sequence } = value
  if (version !== MANAGED_PR_VERSION || !positive(sequence)) return null
  const route = decodeRoute(value.route)
  if (!route || typeof eventId !== 'string' || eventId !== prEventId(route.subscriptionId, sequence)) return null
  return { version, route, eventId, sequence }
}
