// The one answer to "which of a task's runs": no file picks the newest worker by itself.
// And where an attempt at a task works, when several run side by side.
import type { Cause } from './incident'
import type { NeedsHuman } from './needsHuman'
import type { Run, Task } from './run'
import type { Prefs } from './workflow'

type RunFacts = Pick<Run, 'id' | 'task' | 'role' | 'state' | 'startedAt' | 'spare' | 'variant'>
type Tracked = Pick<Task, 'id' | 'run'>

// First one that has not ended: the run the task records, as duplicateAgents (run.ts)
// keeps it, else another (the record moves on to the reviewer while the worker stays).
// All ended: the newest, but a spare one last. The recorded one does not win then: a
// refused restart leaves the run before it recorded.
const rank = (r: RunFacts, task: Tracked) => r.state !== 'ended' ? (r.id === task.run ? 3 : 2) : r.spare ? 0 : 1

// role: of that role only. Filter `runs` first to ask among some of them (those with
// a terminal, those on a machine).
export function taskRun<R extends RunFacts>(runs: readonly R[], task: Tracked, role?: Run['role']): R | undefined {
  let best: R | undefined, top = -1
  for (const r of runs) {
    if (r.task !== task.id || (role && r.role !== role)) continue
    const n = rank(r, task)
    if (n > top || (n === top && r.startedAt > best!.startedAt)) { best = r; top = n }
  }
  return best
}

// `r`, one of the task's `runs` that had not ended, now has: the runs to write. The one
// that had the task when the last of its role ended is taken up again, whatever ended
// the others and when: they are spare. Ending several at once, that one goes last (ownLast).
// Among the runs of its own attempt: another attempt's is never spare for it.
export function runEnded<R extends RunFacts>(all: readonly R[], task: Tracked, r: R): R[] {
  const runs = all.filter(x => x.variant === r.variant)
  if (taskRun(runs, task, r.role)?.id !== r.id) return [{ ...r, spare: true }]
  return [r, ...runs.filter(x => x.task === task.id && x.role === r.role && x.state === 'ended' && !x.spare && x.startedAt > r.startedAt).map(x => ({ ...x, spare: true as const }))]
}

// Runs of these tasks, those that have the task (one per role) at the end.
export function ownLast<R extends RunFacts>(runs: readonly R[], tasks: readonly Tracked[]): R[] {
  const by = new Map(tasks.map(t => [t.id, t]))
  const own = (r: R) => { const t = by.get(r.task); return Number(!!t && taskRun(runs, t, r.role) === r) }
  return runs.map(r => ({ r, own: own(r) })).sort((a, b) => a.own - b.own).map(x => x.r)
}

export const taskWorker = <R extends RunFacts>(runs: readonly R[], task: Tracked) => taskRun(runs, task, 'worker')

// An attempt's letter. A works in the task's own folder, on its own branch, so a started
// task can get more attempts without moving anything; the others beside it: WHR-9.b.
export const ATTEMPTS = ['a', 'b', 'c', 'd'] as const
export type AttemptKey = (typeof ATTEMPTS)[number]
export const attemptName = (name: string, key: AttemptKey = 'a') => key === 'a' ? name : `${name}.${key}`

// What its agent asks the user. text: after "Attempt B "; full: a question's whole message.
export interface AttemptAsk { kind: 'question' | 'permission', at: number, text: string, full?: string, promptHash?: string }
// Why one that had an agent is held: its agent is gone (cause; id: its incident), it waits for another
// task (on), a coordinator paused it to free its machine, or the user starts it again after `said`.
export type AttemptRest = { why: 'gone', cause: Cause, id?: string, at: number } | { why: 'blocked', on: string, need: string, at: number }
  | { why: 'paused', need: string, room: string, at: number } | { why: 'again', said: string, at: number }
// One of the attempts of a task: held until it may start (a machine has room, what it rests on is over);
// asks: at work, its agent waits for the user; ready once it reported; failed when it ended otherwise.
// Its own machine, run and branch are here: the task has none of them until an attempt is chosen.
export interface Attempt {
  key: AttemptKey, state: 'held' | 'working' | 'asks' | 'ready' | 'failed', prefs?: Prefs, machine?: string, run?: string, branch?: string, why?: string
  asks?: AttemptAsk
  questionAck?: { run: string, at: number, promptHash?: string } // only while that agent's question label remains
  needsHuman?: NeedsHuman
  replied?: { at: number } // the user's direct reply to its agent, not answered yet
  rest?: AttemptRest
  away?: true // at work on a machine out of reach
  tried?: true // its agent crashed or left without a report once: tried once more, never twice
  back?: { cause: Cause, id?: string, at: number } // its last start after its agent was gone
  output?: string // failed: the last lines its agent printed
}
// from: the one commit they all start from. by: who started them.
export interface Attempts { from: string, at: number, by: string, list: Attempt[] }

// Its attempts have the task: what follows a task's one worker leaves it alone.
export const racing = (t: Pick<Task, 'attempts' | 'step'>) => !!t.attempts && !t.step?.done
export const openAttempts = (t: Pick<Task, 'attempts'>) => t.attempts?.list.filter(a => a.state !== 'ready' && a.state !== 'failed') ?? []
export const attemptsText = (t: Pick<Task, 'attempts'>) => (t.attempts?.list ?? []).map(a => `${a.key.toUpperCase()} ${a.asks?.text ?? a.state}${a.why ? ` (${a.why})` : ''}`).join(', ')
// Those whose agent waits for the user, the first to ask first.
export const askingAttempts = (t: Pick<Task, 'attempts'>) => (t.attempts?.list ?? []).filter(a => a.asks).sort((a, b) => a.asks!.at - b.asks!.at)

// The attempt a message is for, by its letter; else why not (text): never a guess.
export function attemptNamed(t: Pick<Task, 'id' | 'attempts'>, key: unknown): Attempt | string {
  if (!t.attempts) return `${t.id} has no attempts: leave the attempt out`
  if (key === undefined || key === '') return `${t.id} has ${t.attempts.list.length} attempts: say which one (--attempt ${t.attempts.list.map(a => a.key).join('|')}). ${attemptsText(t)}`
  return t.attempts.list.find(a => a.key === key) ?? `${t.id} has no attempt "${String(key).slice(0, 20)}": ${attemptsText(t)}`
}

// The task with that attempt changed. What belongs to a state goes with it.
export function withAttempt(t: Task, key: AttemptKey, to: Partial<Attempt>): Task {
  const next = (a: Attempt): Attempt => {
    const n = { ...a, ...(to.state ? { why: undefined } : {}), ...to }, runs = n.state === 'working' || n.state === 'asks'
    return { ...n, ...(n.state === 'asks' ? {} : { asks: undefined }), ...(n.state === 'held' ? {} : { rest: undefined }), ...(n.state === 'failed' ? {} : { output: undefined }), ...(runs ? {} : { away: undefined, needsHuman: undefined, replied: undefined }) }
  }
  return { ...t, attempts: { ...t.attempts!, list: t.attempts!.list.map(a => (a.key === key ? next(a) : a)) } }
}

// What the task itself says while its attempts have it: only ever this, made at each write (pmStore.ts). The first one
// that asks, by name, though the others go on; all over: the user's turn; else at work, with what each one waits for.
export function summed(t: Task): Task {
  if (!racing(t) || t.stopped) return t
  const first = askingAttempts(t)[0], ask = first?.asks, open = openAttempts(t)
  const needsHuman = t.attempts!.list.flatMap(a => a.needsHuman ?? []).sort((a, b) => a.at - b.at)[0]
  const held = open.flatMap(a => (a.why ? [`Attempt ${a.key.toUpperCase()}: ${a.why}`] : [])).join('; ') || undefined
  const base = { ...t, needsHuman, held: undefined, waiting: undefined, waitKind: undefined, waitAt: undefined, question: undefined, answered: undefined }
  if (ask) return { ...base, state: 'waiting', waiting: `Attempt ${first!.key.toUpperCase()} ${ask.text}`, waitKind: ask.kind, waitAt: ask.at, question: ask.full }
  if (open.length) return { ...base, state: 'working', held }
  return { ...base, state: 'waiting', waiting: `Its attempts are over: ${attemptsText(t)}. This wherdr cannot choose one yet: their branches stay; start a failed one again, or stop the task, then archive it` }
}
// Archived too, none was chosen: an agent started then would be an ordinary worker, its pushes not refused.
export const racingRefusal = (t: Pick<Task, 'id' | 'attempts' | 'step'>) =>
  racing(t) ? `${t.id} runs ${t.attempts!.list.length} attempts, and this wherdr cannot choose one yet: stop it, then archive it`
    : t.attempts ? `${t.id} ended with none of its ${t.attempts.list.length} attempts chosen: no agent starts on it again` : undefined
// The attempt while it may still start or work: never one that ended, or whose task was stopped or archived.
export const attemptAtWork = (t: Task | null | undefined, key: AttemptKey) =>
  t && racing(t) && !t.stopped ? openAttempts(t).find(a => a.key === key) : undefined
// Only the current speaking agent: a held attempt still records its old run, but accepts none of its events.
export const attemptOfRun = (t: Task | null | undefined, r: Pick<Run, 'id' | 'task' | 'variant'>) => {
  const a = t?.id === r.task && r.variant && attemptAtWork(t, r.variant)
  return a && a.run === r.id && (a.state === 'working' || a.state === 'asks') ? a : undefined
}
// The run of each attempt: the one it records, and any that still runs.
export const attemptRuns = <R extends RunFacts>(runs: readonly R[], t: Pick<Task, 'id' | 'attempts'>) =>
  runs.filter(r => r.task === t.id && r.variant && (r.state !== 'ended' || !!t.attempts?.list.some(a => a.run === r.id)))

// The task as if that attempt were its only worker, not started or at work: what places and starts it.
export function attemptTask(task: Task, key: AttemptKey): Task {
  const { attempts, step: _step, held: _held, sameFiles: _same, startOn: _on, ...rest } = task
  const a = attempts!.list.find(x => x.key === key)!
  return { ...rest, state: a.state === 'working' || a.state === 'asks' ? 'working' : 'todo', prefs: a.prefs, machine: a.machine, run: a.run, branch: a.branch }
}

// The task and the attempt a folder of the pm folders (worktrees/, tasks/) is named after.
export function folderTask(folder: string): { task: string, key: AttemptKey } {
  const m = /^(.+-\d+)\.([b-d])$/.exec(folder)
  return m ? { task: m[1]!, key: m[2] as AttemptKey } : { task: folder, key: 'a' }
}
// The folder a run works in, by its worktree: a reviewer's is the attempt's it reads.
export function runFolder(r: Pick<Run, 'task' | 'worktree'>) {
  const name = r.worktree.slice(r.worktree.lastIndexOf('/') + 1)
  return folderTask(name).task === r.task ? name : r.task
}
