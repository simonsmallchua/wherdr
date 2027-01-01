// 30 days of memory and processor use, per coordinator and per task: what the server
// keeps (server/utils/pmUsageHistory.ts) and what GET /api/pm/usage-history answers.

// The chart's periods: how far back, and the time each of its points covers.
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
// The time one saved line covers.
export const USAGE_INTERVAL = 5 * MIN
export const USAGE_RANGES = {
  '24h': { ms: DAY, step: USAGE_INTERVAL },
  '7d': { ms: 7 * DAY, step: 30 * MIN },
  '30d': { ms: 30 * DAY, step: 2 * HOUR },
} as const
export type UsageRange = keyof typeof USAGE_RANGES

// One coordinator (id: its project's key) or task (id: the task's) on one machine over the
// period. cores missing: its processor use was never read. cpuHours: the processor time measured, in hours.
export interface UsageTop {
  id: string
  task?: true
  title?: string // a task's, when it still exists
  machine: string
  mb: number // average while it was read
  mbPeak: number
  cores?: number
  coresPeak?: number
  cpuHours?: number
}
// One point: from `at` to `to`, without a break. Times with no reading have no point at all: a gap,
// never a zero. A step with a break inside has a point on each side of it, so points join only
// when the next starts where this one ends.
export interface UsagePoint { at: number, to: number, mb: number, mbPeak: number, cores?: number, coresPeak?: number }

// GET /api/pm/usage-history?range=24h|7d|30d[&id=ID&machine=NAME]
// top: everything read in the period, in every project, highest memory peak first.
// points: the asked id's on that machine, in time order; empty when it has none.
export interface UsageHistory { from: number, to: number, step: number, top: UsageTop[], points: UsagePoint[] }
