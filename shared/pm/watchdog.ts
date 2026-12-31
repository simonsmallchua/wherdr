// A task under way whose current step's holder has no running agent (released,
// ended on its own, lost in a restart): once that lasts AGENTLESS_MS, the
// engine starts it again (server/utils/pmWatchdog.ts). A try that fails is
// said on the status line; at the second, the coordinator is woken once. An agent
// that runs but had no model to answer its first message counts as a failed start. Pure.
import type { Task } from './run'
import { durationMs, type PlannedStep } from './steps'
import { waitsForUser, waitsInQueue } from './release'
import { backToWork } from './blocked'
import { inReviewerQueue } from './agentWaiting'

export const AGENTLESS_MS = 3 * 60_000

// Why a worker the watchdog starts again was stopped (its handover note).
export const AGENTLESS_WHY = 'its agent was no longer running while the task was under way, so the engine started a new one'
// The first message instead, when its conversation is taken up again (an omp worker's).
export const agentlessText = (instructions: string) =>
  `Your agent was no longer running while your task was under way, so the engine started it again. Check git status and continue where you left off; your instructions are in ${instructions}.`

// An agent this long after its start is looked at once: did a model take its first message?
export const NO_MODEL_MS = 3 * 60_000
export const NO_MODEL = 'Agent started but no model answered'
// Why a worker started again for it was stopped (its handover note).
export const NO_MODEL_WHY = 'it started without a usable model, so nothing it was told was read'
// omp without a usable model (no such role, or no login for it) shows its error just above
// its status line, and a message still unsent in the composer, the last one on the screen:
// that message (a continuation line is indented). Not enough alone, a reply may quote the
// error above a draft: the model field of its status line, just above the composer, must say it
// has none (only icons stand before that field: a folder or a branch of that name is not it);
// without a login that line names one, but no turn is counted below the error.
export function noModelComposer(screen: string): string | undefined {
  const [, error, between, text] = /^\s*Error: No (model selected|API key found for \S+)\.[^\n]*\n((?:[^\n]*\n){1,14}?)\s*╰─ (?=\S)(?![^]*╰─)([^]*)/m.exec(screen) ?? []
  if (!text || (error === 'model selected' ? !/^(?:\s*[^\sA-Za-z0-9](?=\s))*\s*no-model(?!\S)/u.test(between!.trimEnd().split('\n').at(-1)!) : /\bthis turn\b/.test(between!))) return
  return /^[^\n]*(?:\n(?:[^\S\n]{2,}\S[^\n]*|[^\S\n]*(?=\n|$)))*/.exec(text)![0].trimEnd()
}
// Is that the message its agent was started with? A long one shows only its last lines.
export function unsentLaunch(composer: string, message: string) {
  const bare = (s: string) => s.replace(/\s+/g, ''), seen = bare(composer), all = bare(message)
  return !!seen && (seen === all || (composer.split('\n').length > 3 && all.endsWith(seen)))
}

// The role whose agent the task needs now: working, its step under way and held
// by an agent, nothing asked of the user, no engine action or handed work
// (handedWatch's), not waiting in the merge queue. Undefined: none.
export function agentNeeded(task: Task, plan: PlannedStep[]): 'worker' | 'reviewer' | undefined {
  const s = task.step
  if (task.state !== 'working' || task.stopped || task.parked || !s?.started || s.done || s.acting || s.agent || s.yourTurn) return
  // A review waiting in its account's queue: no agent is missing.
  if (waitsForUser(task) || waitsInQueue(task) || inReviewerQueue(task, plan)) return
  const holder = plan[s.at]?.holder
  return holder === 'worker' || holder === 'reviewer' ? holder : undefined
}

// Since when the agent is missing, the failed tries, the coordinator woken.
export interface AgentWatch { since: number, fails: number, woke?: true }

// This pass: the watch carried on (undefined: nothing is missing) and whether a try is due.
export function watchAgent(prev: AgentWatch | undefined, missing: boolean, now: number): { watch?: AgentWatch, due: boolean } {
  if (!missing) return { due: false }
  const watch = prev ?? { since: now, fails: 0 }
  return { watch, due: now - watch.since >= AGENTLESS_MS }
}

// A try failed: counted, the next one AGENTLESS_MS later; wake: the second
// failure, the coordinator is woken (once, never again for this watch).
export function watchFailed(w: AgentWatch, now: number): { watch: AgentWatch, wake: boolean } {
  const fails = w.fails + 1, wake = fails >= 2 && !w.woke
  return { watch: { since: now, fails, ...(w.woke || wake ? { woke: true as const } : {}) }, wake }
}

// Why the review cannot start again now; undefined: it can (its step is the
// reviewer's, under way, the task working, no engine action running).
export function reviewRestartRefusal(task: Task, plan: PlannedStep[]): string | undefined {
  const s = task.step
  if (task.stopped) return 'The task was stopped: start it again instead'
  if (!s?.started || s.done || plan[s.at]?.holder !== 'reviewer') return 'The task is not at its review step'
  // Waiting on a failure (its reviewer exited right after starting): the restart is the way out.
  const failed = task.state === 'waiting' && !task.waitKind
  if ((task.state !== 'working' && !failed) || s.acting) return 'The task is busy with something else now'
}

// The review started again: its timeout in Your turn or its failure goes, the
// step's time limit starts again from now, and its holder is told again, so
// the next advance pass starts a new reviewer on the branch's current head
// (its old run ended by the caller).
export function reviewRestarted(task: Task, plan: PlannedStep[], now: number): Task {
  const back = backToWork(task, plan, now) ?? task
  const { told: _, ...step } = back.step!
  const timeout = plan[step.at]?.timeout
  const failed = back.state === 'waiting' && !back.waitKind
  return {
    ...back, held: undefined, handoffWait: undefined,
    ...(failed ? { state: 'working' as const, waiting: undefined } : {}),
    step: { ...step, ...(step.yourTurn?.reason === 'timeout' ? { yourTurn: undefined } : {}), ...(timeout ? { deadline: now + durationMs(timeout) } : {}) },
  }
}
