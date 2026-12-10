// A project's start throttle (Project.throttlePercent): no task of the project
// starts on a machine whose memory use, or load per core, is at or above this
// percentage; it waits in To do and starts once the machine is under it.
// Unset: off (the room rule alone, as before). Type-only imports: project.ts reads it.
import type { MachineCapacity } from './capacity'

export const DEFAULT_THROTTLE_PERCENT = 90
export const MIN_THROTTLE_PERCENT = 50
export const MAX_THROTTLE_PERCENT = 99
export const THROTTLE_ERROR = `a whole number from ${MIN_THROTTLE_PERCENT} to ${MAX_THROTTLE_PERCENT}, or null to turn it off`

export const isThrottlePercent = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= MIN_THROTTLE_PERCENT && v <= MAX_THROTTLE_PERCENT
// The cap in force; undefined: off. An unusable stored value counts as off.
export const throttleOf = (p: { throttlePercent?: unknown }) => (isThrottlePercent(p.throttlePercent) ? p.throttlePercent : undefined)
// "off" or "90 %", as autopilot show and the log say it.
export const throttleText = (v: unknown) => (isThrottlePercent(v) ? `${v} %` : 'off')

// The two figures the throttle compares, from the machine reading the machine
// report shows (capacity.ts): memory use = (total − available) / total, where
// available is what the report calls free (Linux MemAvailable, capped by the
// cgroup in a container; macOS its own estimate); load per core = the 1-minute
// load / cores (a container: its CPU limit). null load: cores unknown.
export function throttleReading(m: MachineCapacity): { memory: number, load: number | null } {
  const memory = m.total > 0 ? Math.max(0, (m.total - m.available) * 100 / m.total) : 0
  return { memory, load: m.cores > 0 ? m.load1 * 100 / m.cores : null }
}

export interface ThrottleHit { what: 'memory' | 'load', value: number, cap: number, text: string }
// Why the throttle holds a start on a machine with reading `m`, or undefined:
// off, the reading unknown (nothing to measure: no hold), or under the cap.
// Memory is checked first. text: "memory 92 % used (14.7 of 16.0 GB), cap 90 %".
export function throttleHit(m: MachineCapacity | null, cap: number | undefined): ThrottleHit | undefined {
  if (cap === undefined || !m) return
  const r = throttleReading(m)
  const gb = (mb: number) => (mb / 1024).toFixed(1)
  if (r.memory >= cap) return { what: 'memory', value: r.memory, cap, text: `memory ${Math.floor(r.memory)} % used (${gb(m.total - m.available)} of ${gb(m.total)} GB), cap ${cap} %` }
  // Compare the load to the decimal threshold directly (e.g. 0.57 * 100 is just below 57).
  if (r.load !== null && m.load1 >= m.cores * cap / 100) return { what: 'load', value: Math.max(cap, r.load), cap, text: `load ${Math.max(cap, Math.floor(r.load))} % per core (${m.load1.toFixed(1)} on ${m.cores} cores), cap ${cap} %` }
}

// The hold a throttled start carries (Task.held), per machine "<label>: <hit text>".
export const THROTTLE_HOLD = 'Waits for room (throttle)'
export const throttleHold = (hits: { label: string, hit: ThrottleHit }[]) =>
  `${THROTTLE_HOLD}: ${hits.map(h => `${h.label}: ${h.hit.text}`).join('; ')}`
export const isThrottleHold = (hold: string | undefined) => !!hold?.startsWith(`${THROTTLE_HOLD}: `)
