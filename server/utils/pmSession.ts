// A worker's conversation, kept on its run (Run.session) to be taken up again.
// Claude's id is pinned at launch. omp's is its session file, read once omp has
// written it from what omp records for its terminal (transcripts.ts, locate): every
// minute, and right before its agent is ended. The folder's newest file is
// only a guess (its reviewer works in the same folder), so it is never kept.
import path from 'node:path'
import type { Run } from '../../shared/pm/run'
import type { CoreAdminDeps } from './coreCreate'
import { exec, runOn, type PmLaunchDeps } from './pmLaunch'

// omp takes the terminal's record over a moment after it starts: a resumed one
// is not read again before, it may still name the terminal's previous omp.
const SETTLE_MS = 30_000

// Is that session file in omp's folder for this worktree (`-<path under home>`, or `--<path>--`)?
export function inSessionFolder(file: string, worktree: string) {
  const folder = path.posix.basename(path.posix.dirname(file)), flat = worktree.replace(/\/+$/, '').replace(/[/\\:]/g, '-')
  return path.posix.isAbsolute(file) && file.endsWith('.jsonl') && (folder === `-${flat}--` || (folder.length > 1 && !folder.startsWith('--') && flat.endsWith(folder)))
}

// The run with the session its omp worker is in now; as it was when that is not known for certain.
export async function noteSession(deps: Pick<PmLaunchDeps, 'store'> & Partial<Pick<CoreAdminDeps, 'panes' | 'conversation'>>, run: Run, now = Date.now()): Promise<Run> {
  if (run.program !== 'omp' || run.role !== 'worker' || run.state === 'ended' || !run.terminal) return run
  if (run.session && now - run.startedAt < SETTLE_MS) return run
  const pane = deps.conversation && deps.panes?.().find(p => p.coreAddress === run.terminal)
  const found = pane ? await deps.conversation!(pane).catch(() => null) : null
  if (!found || found.guessed || found.file === run.session || !inSessionFolder(found.file, run.worktree)) return run
  // The run as it is now: it may have ended during the read.
  const current = (await deps.store.runs()).find(r => r.id === run.id)
  if (!current || current.state === 'ended') return run
  const saved = { ...current, session: found.file }
  await deps.store.saveRun(saved)
  return saved
}

export async function noteSessions(deps: PmLaunchDeps, now = Date.now()) {
  await Promise.all((await deps.store.runs()).map(r => noteSession(deps, r, now)))
}

// What a start needs to take an ended worker's conversation up again; for omp, why
// it cannot (`lost`): never recorded, or its file gone from its machine.
export async function keptSession(deps: PmLaunchDeps, worker: Run): Promise<{ session?: string, lost?: string }> {
  if (worker.program !== 'omp') return { session: worker.session }
  if (!worker.session) return { lost: 'its omp session was never recorded' }
  const seen = await Promise.resolve().then(() => exec(deps, runOn(deps, worker), '[ -s "$1" ] || exit 3', [worker.session!])).catch(() => null)
  // Not read (its machine is slow to answer): tried, a failed start falls back by itself.
  return seen?.code === 3 ? { lost: 'its omp session file is gone' } : { session: worker.session }
}

// Added to the log line of the start that could not take it up.
export const lostNote = (lost: string | undefined) => (lost ? `; its conversation could not be taken up again (${lost}): a new agent reads a handover note` : '')
