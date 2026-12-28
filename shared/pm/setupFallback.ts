// Only these labels reach the board and project overview, never Setup output.
export type SetupFallbackReason = 'branch-lockfile' | 'lockfile' | 'missing' | 'copy'
export type SetupOutcome = SetupFallbackReason | 'shared'
export interface SetupInstallWarning {
  machine: string
  count: number
  reason: Exclude<SetupFallbackReason, 'branch-lockfile'>
}
