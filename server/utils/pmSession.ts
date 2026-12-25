// A worker's conversation, kept on its run (Run.session) to be taken up again.
// Claude's id is pinned at launch. omp's is its session file, read once omp has
// written it from what omp records for its terminal (transcripts.ts, ompSession): every
// minute, and right before its agent is ended. The folder's newest file is
// only a guess (its reviewer works in the same folder), so it is never kept.
import path from 'node:path'
import { workerPlan, type Run } from '../../shared/pm/run'
import type { CoreAdminDeps } from './coreCreate'
import { exec, runOn, type PmLaunchDeps } from './pmLaunch'
import { namedAgents } from './settings'

// Is that session file in omp's folder for this worktree (`-<path under home>`, or `--<path>--`)?
export function inSessionFolder(file: string, worktree: string) {
  const folder = path.posix.basename(path.posix.dirname(file)), flat = worktree.replace(/\/+$/, '').replace(/[/\\:]/g, '-')
  return path.posix.isAbsolute(file) && file.endsWith('.jsonl') && (folder === `-${flat}--` || (folder.length > 1 && !folder.startsWith('--') && flat.endsWith(folder)))
}

// The run with the session its omp worker is in now; as it was when that is not known for certain.
// One it left for a session that cannot be kept (not on disk, another folder's) is forgotten: never the wrong one.
export async function noteSession(deps: Pick<PmLaunchDeps, 'store'> & Partial<Pick<CoreAdminDeps, 'panes' | 'ompSession'>>, run: Run): Promise<Run> {
  if (run.program !== 'omp' || run.role !== 'worker' || run.state === 'ended' || !run.terminal) return run
  const pane = deps.ompSession && deps.panes?.().find(p => p.coreAddress === run.terminal)
  const found = pane ? await deps.ompSession!(pane).catch(() => null) : null
  if (!found) return run
  const session = found.file && inSessionFolder(found.file, run.worktree) ? found.file : undefined
  if (session === run.session) return run
  // On the run as it is at the write: it may have ended during the read.
  const saved = await deps.store.updateRun(run.id, r => (r.state === 'ended' || r.terminal !== run.terminal ? null : { ...r, session }))
  return saved ?? run
}

export async function noteSessions(deps: PmLaunchDeps) {
  await Promise.all((await deps.store.runs()).map(r => noteSession(deps, r)))
}

// What a start needs to take an ended worker's conversation up again; for omp, why
// it cannot (`lost`): another agent or model starts now, none recorded, or its file gone from its machine.
export async function keptSession(deps: PmLaunchDeps, worker: Run): Promise<{ session?: string, lost?: string }> {
  if (worker.program !== 'omp') return { session: worker.session }
  const { task, t } = await deps.store.taskWorkflow(worker.task)
  const next = task && t ? workerPlan(t, task, await namedAgents()) : undefined
  if (next && 'program' in next && (next.program !== worker.program || next.agent !== worker.agent || next.model !== worker.model))
    return { lost: 'the task\'s agent or model was changed' }
  if (!worker.session) return { lost: 'no omp session of it is known' }
  const seen = await Promise.resolve().then(() => exec(deps, runOn(deps, worker), '[ -s "$1" ] || exit 3', [worker.session!])).catch(() => null)
  // Not read (its machine is slow to answer): tried, a failed start falls back by itself.
  return seen?.code === 3 ? { lost: 'its omp session file is gone' } : { session: worker.session }
}

// Added to the log line of the start that could not take it up.
export const lostNote = (lost: string | undefined) => (lost ? `; its conversation could not be taken up again (${lost}): a new agent reads a handover note` : '')
