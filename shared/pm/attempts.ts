// The one answer to "which of a task's runs": no file picks the newest worker by itself.
import type { Run, Task } from './run'

type RunFacts = Pick<Run, 'id' | 'task' | 'role' | 'state' | 'startedAt'>
type Tracked = Pick<Task, 'id' | 'run'>

// The run the task records while it has not ended, as duplicateAgents (run.ts) keeps
// it; else its newest. An ended one never wins over a later start: a refused restart
// leaves it recorded. role: of that role only. Filter `runs` first to ask among some
// of them (those with a terminal, those on a machine).
export function taskRun<R extends RunFacts>(runs: readonly R[], task: Tracked, role?: Run['role']): R | undefined {
  let newest: R | undefined
  for (const r of runs) {
    if (r.task !== task.id || (role && r.role !== role)) continue
    if (r.id === task.run && r.state !== 'ended') return r
    if (!newest || r.startedAt > newest.startedAt) newest = r
  }
  return newest
}

export const taskWorker = <R extends RunFacts>(runs: readonly R[], task: Tracked) => taskRun(runs, task, 'worker')
