// A finished task's folder kept for the work left in it: which may be saved, moved aside and
// deleted a day later, and why not. Pure; server/utils/pmLeftover.ts does it, and restores.
import { cleanupRefusal } from './cleanup'
import type { Run, Task } from './run'

// Where the work of a folder is saved, in the clone it belongs to: named after the
// folder, so an attempt's (WH-9.b) has its own. No push or clone takes it (only --mirror).
export const ARCHIVE = 'refs/wherdr-archive/'
// Its second name, made before the folder is moved: one that is lost or changed loses nothing.
export const ARCHIVE_COPY = 'refs/wherdr-archive-copy/'
export const archiveRef = (worktree: string) => ARCHIVE + worktree.slice(worktree.lastIndexOf('/') + 1)

// How long a folder moved aside stays there before it is deleted, in seconds.
export const LEFTOVER_DAY = 24 * 60 * 60

// New and changed files over this in total: the folder stays.
export const LEFTOVER_MAX_KB = 100 * 1024

// Files that look like a secret by their name, and those that do not hold one: examples,
// and code called id_something. For awk and RegExp alike, on the name in lower case.
export const SECRET = '(^|/)([^/]*[.]env|[.]env(rc|[._-][^/]*)|[.]dev[.]vars[^/]*|[._]netrc|[.](npmrc|pgpass|pypirc|htpasswd|git-credentials)|id_[^/]*|credentials[^/]*|secrets?[.][^/]*|service-account[^/]*|[^/]*[.](pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|tfvars|tfstate))$'
export const NO_SECRET = '[.](example|sample|template|dist)$|(^|/)id_[^/]*[.][cm]?[jt]sx?$'

// Why the folder of `run`, the task's worker there, may not be saved and removed, before
// any git. pr: its linked pull request; undefined: GitHub did not answer.
export function leftoverRefusal(task: Task, tasks: Task[], runs: Run[], run: Run, root: string, pr: 'none' | 'open' | 'ended' | undefined): string | undefined {
  const refused = cleanupRefusal(task, runs, run.worktree, root)
  if (refused) return refused
  const names = [run.branch, task.branch], uses = (o: Task) => !o.step?.done && (names.includes(o.fromBranch ?? '') || names.includes(o.branch ?? ''))
  const other = tasks.find(o => o.id !== task.id && (uses(o)
    || runs.some(r => r.task === o.id && (!o.step?.done || r.state !== 'ended') && (names.includes(r.branch) || r.worktree === run.worktree))))
  if (other) return `${other.id} works on its branch`
  return pr === 'open' ? 'its pull request is open' : pr ? undefined : 'its pull request could not be read'
}
