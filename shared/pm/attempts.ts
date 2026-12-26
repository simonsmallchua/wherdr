// The one answer to "which of a task's runs": no file picks the newest worker by itself.
import type { Run, Task } from './run'

type RunFacts = Pick<Run, 'id' | 'task' | 'role' | 'state' | 'startedAt' | 'spare'>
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
export function runEnded<R extends RunFacts>(runs: readonly R[], task: Tracked, r: R): R[] {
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
