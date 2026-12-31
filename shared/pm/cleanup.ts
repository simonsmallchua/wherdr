// Removing a finished task's worktree. Merged and done: its worktree and its
// local branch go. Archived: its worktree goes, its branch stays. Pure: which
// worktree may go and why not; server/utils/pmCleanup.ts runs git.
import type { Run, Task } from './run'
import type { PlannedStep } from './steps'
import type { Project } from './project'
import { ARCHIVE_DAYS } from './archive'
import { movingNow } from './move'

export type Cleanup = 'worktree+branch' | 'worktree'

// What a task's end allows: nothing while it is not done. Its branch stays when
// nothing landed it (archived, or marked done where it stood).
export const cleanupOf = (task: Task): Cleanup | undefined =>
  !task.step?.done ? undefined : task.step.abandoned || task.step.markedDone ? 'worktree' : 'worktree+branch'

// Marked done while its agent asked, a task keeps its `waiting` state: nothing waits any more.
export const closedForRebuildableCleanup = (task: Task) =>
  !!task.step?.done && !task.stopped && !task.parked && !movingNow(task)

// The done mark is the finish, not a later archive or a line added by cleanup itself. Alone, it says
// nothing: a task done before marks existed gets one from whatever writes it next.
export function rebuildableDue(task: Task, policy: Project['rebuildableCleanup'], now: number): number | undefined {
  if (!policy?.days || !Number.isFinite(policy.since) || !ARCHIVE_DAYS.some(d => d === policy.days)
    || !closedForRebuildableCleanup(task) || task.cleanup?.done) return
  const since = task.step?.since
  if (since === undefined || !Number.isFinite(since)) return
  const [before, mark] = [task.marks?.at(-2), task.marks?.at(-1)]
  if (before && !before.done && mark?.done && Number.isFinite(mark.at) && mark.at >= since && mark.at >= policy.since && now - mark.at >= policy.days * 86_400_000) return mark.at
}

// The steps that merge a task's PR, and whether one of them proved it merged.
export const MERGE_KINDS = ['github.merge', 'bitbucket.merge', 'git.verify-merged']
export const mergedByStep = (plan: PlannedStep[], s: Task['step']) =>
  !!s?.done && !s.markedDone && plan.some(p => p.action && MERGE_KINDS.includes(p.action.kind) && Object.keys(s.proofs?.[p.id] ?? {}).length > 0)
// The commit a merge step proved merged (the PR's head it merged), when done: the
// probe counts what is in it as merged. A commit added after it still counts.
export const mergedCommit = (plan: PlannedStep[], s: Task['step']) =>
  s?.done ? plan.filter(p => p.action && MERGE_KINDS.includes(p.action.kind)).map(p => s.proofs?.[p.id]?.commit).findLast(c => !!c && /^[0-9a-f]{7,64}$/.test(c)) : undefined

// dir is root itself or deeper, with no '..' or '.' segment to climb out.
export function underRoot(dir: string, root: string) {
  const r = root.replace(/\/+$/, '')
  if (!r.startsWith('/') || !dir.startsWith(`${r}/`)) return false
  return dir.slice(r.length + 1).split('/').every(s => s !== '' && s !== '.' && s !== '..')
}

// Why the task's worktree may not be looked at, before any git: a task not
// done, an agent still running on it, a folder outside the pm worktrees.
export function cleanupRefusal(task: Task, runs: Run[], dir: string, root: string): string | undefined {
  if (!cleanupOf(task)) return `${task.id} is not done or archived`
  if (runs.some(r => r.task === task.id && r.state !== 'ended')) return 'an agent still runs on it'
  if (!underRoot(dir, root)) return 'its worktree is not under the pm worktrees folder'
  if (dir !== `${root.replace(/\/+$/, '')}/${task.id}`) return 'the folder is not named for this task'
}

// What the probe found in the worktree. listed: git knows it as a worktree of
// the project. dirty: changed or untracked files. unique: commits on its HEAD
// or branch that no remote branch, no other local branch and not the commit
// its merge step proved merged has (a squash merge leaves them on no branch).
export interface Facts { exists: boolean, listed: boolean, dirty: number, unique: number }

// Why the worktree stays, or undefined: it may go, or is already gone (removed by hand:
// the commits left on its branch keep that one, there is nothing else to keep).
export function factsRefusal(f: Facts): string | undefined {
  if (f.exists && !f.listed) return 'the folder is not a worktree of the project'
  if (f.exists && f.dirty) return `${f.dirty} uncommitted change${f.dirty > 1 ? 's' : ''}`
  if (f.exists && f.unique) return `${f.unique} commit${f.unique > 1 ? 's' : ''} neither pushed nor merged`
}

// The probe's output: one line, `exists listed dirty unique` as 0/1 and counts.
export function parseFacts(out: string): Facts | undefined {
  const n = out.trim().split('\n').pop()?.trim().split(/\s+/).map(Number) ?? []
  if (n.length !== 4 || n.some(x => !Number.isInteger(x) || x < 0)) return undefined
  return { exists: n[0] === 1, listed: n[1] === 1, dirty: n[2]!, unique: n[3]! }
}
