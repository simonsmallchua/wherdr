// Only these labels reach the board and project overview, never Setup output.
// old-base: the task starts from an older commit of the base, with another lockfile.
export type SetupFallbackReason = 'branch-lockfile' | 'old-base' | 'lockfile' | 'missing' | 'copy'
export type SetupOutcome = SetupFallbackReason | 'shared'
export interface SetupInstallWarning {
  machine: string
  count: number
  reason: Exclude<SetupFallbackReason, 'branch-lockfile'>
}
