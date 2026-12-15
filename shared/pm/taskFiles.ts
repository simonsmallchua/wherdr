// The files of a task's folder that the To review row lists and FilesView reads
// (WHR-697): what the worker left to look at (its report, mockups, other docs).
// Never the engine's own files, nor shots/ (the screenshots' viewer shows them),
// nor anything hidden; read-only, relative to the folder, no "..".
export const MAX_TASK_FILES = 30
const ENGINE = new Set(['instructions.md', 'report.before.md', 'verdict.json', 'files.txt'])

// `rel` when it is one of those files, else null.
export function taskFile(rel: string): string | null {
  if (!rel || rel.length > 512 || /[\0\\]/.test(rel)) return null
  const parts = rel.split('/')
  if (parts.some(p => !p || p.startsWith('.'))) return null
  // In lower case: a case-insensitive disk (macOS) opens INSTRUCTIONS.md as instructions.md.
  if (parts[0]?.toLowerCase() === 'shots' || (parts.length === 1 && ENGINE.has(rel.toLowerCase()))) return null
  return rel
}

export const taskFilesUrl = (task: string) => `/api/pm/task-files?task=${encodeURIComponent(task)}`

// The files a step or a report names (a bare `catalogue.md`) are not listed: each is looked for
// on the task's machine, in its worktree, then in its own folder (server/utils/pmTaskFiles.ts).
export const TASK_ROOTS = ['worktree', 'task'] as const
export type TaskRoot = (typeof TASK_ROOTS)[number]
// Where one was found: its root and its path under it.
export interface FoundFile { root: TaskRoot, rel: string }
// Its download, `in=` naming the root (server/utils/fileDownload.ts).
export const foundFileUrl = (task: string, at: FoundFile) => `/api/files/download?task=${encodeURIComponent(task)}&in=${at.root}&path=${encodeURIComponent(at.rel)}`
