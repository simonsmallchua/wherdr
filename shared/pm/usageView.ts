// What the memory (and processor) use of a coordinator and its tasks looks like to the
// interface: a total on its row, and the list behind it (GET /api/pm/usage?project=).
import type { SettingsMap } from '../settings'

// On its row. mb missing: nothing readable now, shown as a dash, unless only offline
// machines hold it. offline: machines left out of the total, by name.
// cores: average processor cores over the last 5 minutes, unrounded; missing
// until two looks, and as mb when a machine is not read.
export interface UsageTotal { mb?: number, cores?: number, offline?: string[] }

// One agent, or what a task left running (no role). No task: the coordinator itself.
// mb missing: a dash, its machine could not be read for a while; offline: its machine
// cannot be reached, seen: when it was last read.
export interface UsageLine {
  task?: string
  title?: string
  role?: 'worker' | 'reviewer'
  machine: string
  mb?: number
  cores?: number // as UsageTotal's
  offline?: true
  seen?: number
}
// apart: started from one of these agents but running on its own elsewhere, outside the total.
export interface UsageDetail { total?: UsageTotal, lines: UsageLine[], apart: { name: string, machine: string, mb: number }[] }

// Settings › Appearance › Home screen: on unless turned off.
export const usageShown = (s: Pick<SettingsMap, 'coordinatorUsage'>) => s.coordinatorUsage !== '0'

// Days of it kept for the chart (shared/pm/usageHistory.ts), a choice beside it: none unless chosen.
export const USAGE_HISTORY_DAYS = [7, 14, 30] as const
export const USAGE_HISTORY_MAX_DAYS = 30
export const readHistoryDays = (raw: string | null | undefined): number => USAGE_HISTORY_DAYS.find(d => String(d) === raw) ?? 0
export const usageHistoryDays = (s: Pick<SettingsMap, 'coordinatorUsage' | 'usageHistoryDays'>) => (usageShown(s) ? readHistoryDays(s.usageHistoryDays) : 0)
