import { createHash } from 'node:crypto'

// The pm folders (coordinators/, worktrees/, tasks/) under each machine's home:
// ~/.wherdr/pm, or WHERDR_PM_DIR (a path relative to the home) for a second
// install on the same machines (install-v3-beside-v2 sets it), so the two never
// share a coordinator's role files or a task's worktree.
export const PM_DIR = '.wherdr/pm'
export const pmDir = (v = process.env.WHERDR_PM_DIR) =>
  v && /^[\w.-]+(\/[\w.-]+)*$/.test(v) && !v.split('/').some(s => s === '.' || s === '..') ? v : PM_DIR

// The longest TMPDIR an agent may get, in bytes. A socket path holds 103 on
// macOS (107 on Linux), and Chromium adds 45 to TMPDIR
// (/org.chromium.Chromium.XXXXXX/SingletonSocket): beyond that it aborts.
export const TMP_MAX = 58
// A task's temp folder (TMP_DIR in its worktree) under a short name: a link in
// ~/.wherdr/t, or, when the home is too long for that, in a folder of its own
// in /tmp. Named after the whole worktree path: two installs never share one.
export function shortTmp(worktree: string, pm = pmDir()) {
  const id = createHash('sha256').update(worktree).digest('hex').slice(0, 12)
  const at = worktree.lastIndexOf(`/${pm}/worktrees/`)
  const link = `${worktree.slice(0, at)}/.wherdr/t/${id}`
  return at > 0 && Buffer.byteLength(link) <= TMP_MAX ? link : `/tmp/wherdr-${id}/t`
}
