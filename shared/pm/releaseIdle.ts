// A project's idle limit for releasing its tasks' agents (release.ts): kept
// free of imports, project.ts reads it.
export const DEFAULT_RELEASE_IDLE_MIN = 10
export const MAX_RELEASE_IDLE_MIN = 7 * 24 * 60
// A project's idle limit (Project.releaseIdleMinutes): whole minutes, or 'never'. Unset: the default.
export type ReleaseIdle = number | 'never'
export const isReleaseIdle = (v: unknown): v is ReleaseIdle => v === 'never' || (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_RELEASE_IDLE_MIN)
// The limit in milliseconds; Infinity: never. An unusable stored value counts as unset.
export const releaseIdleMs = (v: unknown): number => v === 'never' ? Infinity : (isReleaseIdle(v) ? v as number : DEFAULT_RELEASE_IDLE_MIN) * 60_000
export const minutesText = (n: number) => `${n} minute${n === 1 ? '' : 's'}`
// "10 minutes" or "never", as the coordinator and the log say it.
export const releaseIdleText = (v: unknown) => v === 'never' ? 'never' : minutesText(isReleaseIdle(v) ? v as number : DEFAULT_RELEASE_IDLE_MIN)

// Why a released worker's handover says it was stopped.
export const releasedWhy = (v?: unknown) => `the task waited (for the user or in the merge queue) and its agents were idle${v === 'never' ? '' : ` for ${releaseIdleText(v)}`}, so they were ended to free memory`
