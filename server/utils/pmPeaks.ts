// Measured memory peaks (shared/pm/peaks.ts): each look at a machine
// (pmUsage.ts) raises its running runs' peakMb; a project's estimate per weight
// is learned from its stored runs.
import { learnedEstimates, parsePeaks } from '../../shared/pm/peaks'
import type { Run } from '../../shared/pm/run'
import type { PmStore } from './pmStore'

// out: PEAK_SCRIPT's output from the machine those runs are on.
export async function raisePeaks(store: Pick<PmStore, 'updateRun'>, runs: Run[], out: string) {
  const mb = parsePeaks(out, [...new Set(runs.map(x => x.worktree))])
  for (const run of runs) {
    const peak = mb[run.worktree] ?? 0
    // Saved on the run as stored now, so a state change made meanwhile is kept.
    if (peak > (run.peakMb ?? 0)) await store.updateRun(run.id, r => (peak > (r.peakMb ?? 0) ? { ...r, peakMb: peak } : null))
  }
}

// A project's estimate per weight: learned from its runs' peaks, else the defaults.
export async function projectEstimates(store: PmStore, key: string) {
  const [t, tasks, runs] = await Promise.all([store.workflow(key).catch(() => null), store.tasks(), store.runs()])
  return learnedEstimates(t, tasks.filter(x => x.project === key), runs)
}
