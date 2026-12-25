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

export const taskWorker = <R extends RunFacts>(runs: readonly R[], task: Tracked) => taskRun(runs, task, 'worker')
