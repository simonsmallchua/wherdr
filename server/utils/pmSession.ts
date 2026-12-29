// A worker's conversation, kept on its run (Run.session) to be taken up again.
// Claude's id is pinned at launch, then read from what Claude itself keeps of the
// conversation it is in (/clear and /resume change it; programResume.ts). omp's is its
// session file, read once omp has written it from what omp records for its terminal
// (transcripts.ts, ompSession). Both every minute, and right before the agent is ended. The
// folder's newest file is only a guess (its reviewer works in the same folder), so it is never kept.
import path from 'node:path'
import { CLAUDE_SESSION_SCRIPT } from '../../shared/pm/programResume'
import { correctionRound, sameAgent, sameCorrection, taskPlan, workerPlan, type Run } from '../../shared/pm/run'
import type { CoreAdminDeps } from './coreCreate'
import { AGENT_CHANGED, exec, runOn, type PmLaunchDeps } from './pmLaunch'
import { namedAgents } from './settings'

// Is that session file in omp's folder for this worktree (`-<path under home>`, or `--<path>--`)?
export function inSessionFolder(file: string, worktree: string) {
  const folder = path.posix.basename(path.posix.dirname(file)), flat = worktree.replace(/\/+$/, '').replace(/[/\\:]/g, '-')
  return path.posix.isAbsolute(file) && file.endsWith('.jsonl') && (folder === `-${flat}--` || (folder.length > 1 && !folder.startsWith('--') && flat.endsWith(folder)))
}

// The conversation a running Claude worker says it is in; undefined: it does not say.
async function claudeSession(deps: Pick<CoreAdminDeps, 'call' | 'machines'>, run: Run): Promise<string | undefined> {
  try {
    const { pid } = await deps.call<{ pid?: number }>('terminal.get', { terminal: run.terminal }, 3000)
    if (!pid) return
    const r = await exec(deps, runOn(deps, run), CLAUDE_SESSION_SCRIPT, [String(pid)], undefined, 10)
    const id = r.code === 0 ? (JSON.parse(r.out) as { sessionId?: unknown }).sessionId : undefined
    return typeof id === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? id : undefined
  } catch { return undefined }
}

// The run with the session its worker is in now; as it was when that is not known for certain.
// alive: its terminal was just seen to run, whatever the run says (a stop whose kill failed).
// One an omp worker left for a session that cannot be kept (not on disk, another folder's) is forgotten: never the wrong one.
export async function noteSession(deps: Pick<PmLaunchDeps, 'store'> & Partial<Pick<CoreAdminDeps, 'panes' | 'ompSession' | 'call' | 'machines'>>, run: Run, alive = false): Promise<Run> {
  if (run.role !== 'worker' || (run.state === 'ended' && !alive) || !run.terminal) return run
  // On the run as it is at the write: it may have ended during the read.
  const over = (r: Run) => (alive ? !!r.terminal && r.terminal !== run.terminal : r.state === 'ended' || r.terminal !== run.terminal)
  const { call, machines } = deps
  if (run.program === 'claude' && call && machines) {
    const session = await claudeSession({ call, machines }, run)
    if (session === undefined ? !run.sessionSure : run.sessionSure && session === run.session) return run
    return await deps.store.updateRun(run.id, r => (over(r) ? null : { ...r, terminal: run.terminal, session: session ?? r.session, sessionSure: session ? true : undefined })) ?? run
  }
  if (run.program !== 'omp') return run
  const pane = deps.ompSession && deps.panes?.().find(p => p.coreAddress === run.terminal)
  const found = pane ? await deps.ompSession!(pane).catch(() => null) : null
  if (!found) return run
  const session = found.file && inSessionFolder(found.file, run.worktree) ? found.file : undefined
  if (session === run.session) return run
  const saved = await deps.store.updateRun(run.id, r => (over(r) ? null : { ...r, terminal: run.terminal, session }))
  return saved ?? run
}

export async function noteSessions(deps: PmLaunchDeps) {
  await Promise.all((await deps.store.runs()).map(r => noteSession(deps, r)))
}

// Why a Claude worker's recorded conversation may be an older one than it was last in; undefined: it is that one.
export const sessionDoubt = (w: Run) =>
  w.program === 'claude' && !(w.sessionSure && (w.state !== 'ended' || w.endedBy === 'stopped' || w.endedBy === 'released'))
    ? 'which conversation it was in is not known for certain' : undefined

// What a start needs to take an ended worker's conversation up again; for omp, why
// it cannot (`lost`): another agent or model starts now (checked again at the launch, pmLaunch.ts),
// none recorded, or its file gone from its machine.
export async function keptSession(deps: PmLaunchDeps, worker: Run): Promise<{ session?: string, lost?: string }> {
  if (worker.program !== 'omp') return { session: worker.session }
  const { task, p, t } = await deps.store.taskWorkflow(worker.task)
  // A correction worker's own round: it goes on with its correction model, not the configured one.
  const round = worker.correction && task?.step && t ? correctionRound(taskPlan(t, task, p), { ...task.step, yourTurn: undefined }) : undefined
  const next = task && t && !(round && sameCorrection(worker.correction, round)) ? workerPlan(t, task, await namedAgents()) : undefined
  if (next && 'program' in next && !sameAgent(next, worker)) return { lost: AGENT_CHANGED }
  if (!worker.session) return { lost: 'no omp session of it is known' }
  const seen = await Promise.resolve().then(() => exec(deps, runOn(deps, worker), '[ -s "$1" ] || exit 3', [worker.session!])).catch(() => null)
  // Not read (its machine is slow to answer): tried, a failed start falls back by itself.
  return seen?.code === 3 ? { lost: 'its omp session file is gone' } : { session: worker.session }
}

// Added to the log line of the start that could not take it up.
export const lostNote = (lost: string | undefined) => (lost ? `; its conversation could not be taken up again (${lost}): a new agent reads a handover note` : '')
