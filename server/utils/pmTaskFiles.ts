// A task's own files (shared/pm/taskFiles.ts) on the machine it ran on. Those of its folder:
// listed for its To review row (api/pm/task-files), read by FilesView's task source
// (api/files/read and download with ?task=). Those its step and its report name: looked for
// in its worktree, then in its folder (POST api/pm/task-files), downloaded (api/files/download
// with ?task=&in=) or opened by the OS (api/pm/task-file-open). Nothing outside the two
// roots: a path as written is relative to a root, or absolute and inside one; never `..`,
// never `~`. Existence is checked on the machine (symlinks resolved, protected files refused:
// files.ts), so only a regular file is ever offered.
import path from 'node:path'
import { insideRoot } from '../../shared/filePaths'
import { taskPaths } from '../../shared/pm/run'
import { MAX_TASK_FILES, TASK_ROOTS, taskFile, type FoundFile, type TaskRoot } from '../../shared/pm/taskFiles'
import { log } from './env'
import { cleanRelative, existsIn, findByName, listFilesUnder, refuseProtected } from './files'
import { HerdrError } from './herdr'
import type { Machine } from './machines'
import { openWithDefaultApp } from './openTerminal'
import { pmDir } from './pmHome'
import { taskFolder } from './pmShotsFolder'
import { pmStore, type PmStore } from './pmStore'
import { tasksDirOn } from './taskFiles'

export interface TaskFilesDeps { store: Pick<PmStore, 'projects' | 'task'>, machine?: (key: string) => Promise<Machine> }
// A file of a task on its machine: the root it is under and its path there.
export interface TaskFilePlace { m: Machine, root: string, rel: string }

const MAX_NAMED_PATHS = 200
const MAX_PATH = 1024

// The task and the machine it ran on, with its folder there.
async function placed(deps: TaskFilesDeps, id: unknown) {
  const task = await deps.store.task(String(id ?? ''))
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  return { id: task.id, ...await taskFolder(deps, task) }
}

export async function taskFiles(id: unknown, deps: TaskFilesDeps = { store: pmStore() }) {
  const { m, root } = await placed(deps, id)
  // The engine's own files, listed by find, are left out after.
  const found = await listFilesUnder(m, root, MAX_TASK_FILES + 4)
  return { files: found.filter(f => taskFile(f)).slice(0, MAX_TASK_FILES) }
}

// The machine, folder and path of one of those files; any other path is refused.
export async function taskFileAt(id: unknown, rel: unknown, deps: TaskFilesDeps = { store: pmStore() }): Promise<TaskFilePlace> {
  const file = taskFile(String(rel ?? ''))
  if (!file) throw new HerdrError('outside', 'Not a file of this task')
  const { m, root } = await placed(deps, id)
  return { m, root, rel: file }
}

// Where each root is on the machine, in the order a named file is looked for in them (the
// task's folder is taskFolder's).
export const taskRoots = (m: Pick<Machine, 'home'>, id: string): Record<TaskRoot, string> => ({
  worktree: taskPaths(m.home.replace(/\/+$/, ''), id, undefined, pmDir()).worktree,
  task: `${tasksDirOn(m)}/${id}`,
})

// The machine of a task and one of its roots on it.
export async function taskSource(id: unknown, inRoot: unknown, deps: TaskFilesDeps = { store: pmStore() }) {
  const root = TASK_ROOTS.find(r => r === inRoot)
  if (!root) throw new HerdrError('bad_root', 'Unknown folder of the task')
  const { id: task, m } = await placed(deps, id)
  return { m, root: taskRoots(m, task)[root], id: task }
}

// Any regular file of one of those roots, as a download or the OS asks for it: the same
// checks as a named file found there (a path `..` or protected is refused).
export async function taskFileIn(id: unknown, inRoot: unknown, rel: unknown, deps: TaskFilesDeps = { store: pmStore() }): Promise<TaskFilePlace> {
  const { m, root } = await taskSource(id, inRoot, deps)
  const p = typeof rel === 'string' ? cleanRelative(rel) : ''
  if (!p) throw new HerdrError('not_file', 'Not a file')
  refuseProtected(m, path.posix.join(root, p))
  return { m, root, rel: p }
}

// The file a `task=` request of api/files/download means: one of the task's folder (FilesView's
// task source) or, with `in=worktree|task`, one of that root (a named file of the To review row).
export const taskFileOf = (q: Record<string, unknown>, deps?: TaskFilesDeps) =>
  q.in === undefined ? taskFileAt(q.task, q.path, deps) : taskFileIn(q.task, q.in, q.path, deps)

// The (root, path under it) a written path may name, in lookup order: a relative path under
// each root, an absolute one under the root it is inside. None for a path outside both, with
// `..` or `~`, or empty.
export function taskCandidates(written: unknown, roots: Record<TaskRoot, string>): FoundFile[] {
  const w = typeof written === 'string' ? written.trim().replace(/\\/g, '/') : ''
  if (!w || w.length > MAX_PATH || w.includes('\0') || w.startsWith('~')) return []
  if (w.split('/').includes('..')) return []
  if (w.startsWith('/')) {
    const abs = path.posix.normalize(w).replace(/\/+$/, '')
    const root = TASK_ROOTS.find(r => abs !== roots[r] && insideRoot(roots[r], abs))
    return root ? [{ root, rel: abs.slice(roots[root].length + 1) }] : []
  }
  try {
    const rel = cleanRelative(w)
    return rel ? TASK_ROOTS.map(root => ({ root, rel })) : []
  } catch { return [] }
}

// POST api/pm/task-files: each path as a step or a report wrote it, with the first root it
// exists in as a regular file (none: not listed).
export async function namedFiles(id: unknown, paths: unknown, deps: TaskFilesDeps = { store: pmStore() }) {
  if (!Array.isArray(paths)) throw new HerdrError('bad_input', 'paths: a list')
  const { id: task, m } = await placed(deps, id)
  const roots = taskRoots(m, task)
  const written = [...new Set(paths.filter((p): p is string => typeof p === 'string'))].slice(0, MAX_NAMED_PATHS)
  const checks = written.flatMap(w => taskCandidates(w, roots).map(c => ({ w, ...c })))
  const there = await existsIn(m, checks.map(c => ({ root: roots[c.root], rel: c.rel })))
  const found = new Map<string, FoundFile>()
  checks.forEach((c, i) => { if (there[i] && !found.has(c.w)) found.set(c.w, { root: c.root, rel: c.rel }) })
  // A bare name (`catalogue.md`) the roots' tops do not have is looked for below them: a worker
  // writes it in a folder of the repository (`library/catalogue.md`), the step names it short.
  const bare = written.filter(w => !found.has(w) && !/[/*?[\]\\]/.test(w) && taskCandidates(w, roots).length)
  for (const root of TASK_ROOTS) {
    const todo = bare.filter(w => !found.has(w))
    if (!todo.length) break
    const rels = await findByName(m, roots[root], todo)
    const hits = todo.flatMap((w, i) => (rels[i] ? [{ w, rel: rels[i]! }] : []))
    const exist = await existsIn(m, hits.map(h => ({ root: roots[root], rel: h.rel })))
    hits.forEach((h, i) => { if (exist[i]) found.set(h.w, { root, rel: h.rel }) })
  }
  return { found: Object.fromEntries(found) }
}

export interface OpenTaskFileDeps extends TaskFilesDeps { open?: (file: string) => Promise<boolean> }

// A file of a task in the default application of this computer, as a double-click: only from
// a browser on it, for a task on it, a regular file found in the task's worktree or folder
// (the same checks as namedFiles). Refused otherwise: the browser then offers the download.
export async function openTaskFile(body: { task?: unknown, root?: unknown, rel?: unknown }, sameMachine: boolean, deps: OpenTaskFileDeps = { store: pmStore() }): Promise<{ ok: true }> {
  if (!sameMachine) throw new HerdrError('not_local', 'This works from a browser on the task’s computer only')
  const { m, root, id } = await taskSource(body.task, body.root, deps)
  if (!m.local) throw new HerdrError('not_local', 'This works for a task on this computer only')
  const rel = typeof body.rel === 'string' ? cleanRelative(body.rel) : ''
  if (!rel || rel.length > MAX_PATH) throw new HerdrError('bad_path', 'Invalid file')
  if (!(await existsIn(m, [{ root, rel }]))[0]) throw new HerdrError('not_found', 'This file does not exist')
  const ok = await (deps.open ?? openWithDefaultApp)(path.posix.join(root, rel))
  log(`open-task-file: ${id}: ${ok ? 'opened' : 'no application'}`)
  if (!ok) throw new HerdrError('open_failed', 'No application found to open this file')
  return { ok: true }
}
