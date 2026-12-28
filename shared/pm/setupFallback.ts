// Only these labels reach the board and project overview, never Setup output.
// Not the task's doing, its lockfile being the one it started with: old-base (an older
// commit of the base), start-lockfile (another commit). setup-lockfile: the command
// changed it. stale: the clone's folders are older than its lockfile.
export type SetupFallbackReason = 'branch-lockfile' | 'old-base' | 'start-lockfile' | 'setup-lockfile' | 'lockfile' | 'missing' | 'stale' | 'unshareable' | 'space' | 'time' | 'copy'
export type SetupOutcome = SetupFallbackReason | 'shared'
export interface SetupInstallWarning {
  machine: string
  count: number
  reason: Exclude<SetupFallbackReason, 'branch-lockfile'>
}
