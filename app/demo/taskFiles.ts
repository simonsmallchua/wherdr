// The files of the demo's task WEB-10, made up in English: what its To review block asks the
// demo server for (POST /api/pm/task-files). Two documents in the task's worktree; nothing is
// read from any disk, and their links lead nowhere in a page without a server.
import type { FoundFile } from '../../shared/pm/taskFiles'

// task → the paths under its worktree.
const FILES: Record<string, string[]> = { 'WEB-10': ['catalogue.md', 'plan.md'] }

// Each path the app asks about (as written) that is one of the task's files, and where it is.
export function taskFiles(task: unknown, paths: unknown): Record<string, FoundFile> {
  const files = typeof task === 'string' && Object.hasOwn(FILES, task) ? FILES[task]! : []
  const found: Record<string, FoundFile> = {}
  if (!Array.isArray(paths)) return found
  for (const written of paths) {
    const rel = typeof written === 'string' ? written.replace(/^(?:\.\/)+/, '') : ''
    if (files.includes(rel)) found[written] = { root: 'worktree', rel }
  }
  return found
}
