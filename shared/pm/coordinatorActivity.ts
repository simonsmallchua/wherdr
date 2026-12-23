// "Show active" on the Coordinators header (CoordinatorsSection.vue): which
// coordinators, and which members of a workspace, had something happen recently.
import type { CoordinatorView, WorkCounts } from './coordinator'

export const ACTIVE_MS = 24 * 3_600_000
const recent = (at: number | undefined, now: number) => !!at && now - at < ACTIVE_MS
// A parked task runs no agent: it is not at work.
const atWorkNow = (w?: WorkCounts) => !!w && (w.working > (w.parked ?? 0) || !!w.waiting.length)

// What the client sees live. running: the coordinator has its terminal (not stopped, not "not started");
// status: its pane's state, none while its machine is offline; atWork: the projects whose task agents
// work or wait (the server's counts are read every 30 s).
export interface LiveActivity { running: boolean, status?: string, atWork: ReadonlySet<string> }

// A workspace's member has no coordinator of its own: its tasks, with its workspace's coordinator running or not.
export const memberActive = (m: { key: string } & WorkCounts, live: Pick<LiveActivity, 'running' | 'atWork'>, now: number) =>
  live.atWork.has(m.key) || atWorkNow(m) || (live.running && recent(m.changedAt, now))

// A task at work or waiting for the user now always counts (a workspace's counts hold its members').
// Else a stopped or not started coordinator is not active, however recent its last message. A running one is
// when it works, waits for the user, or had a message or a task change in the last 24 h: an open terminal
// alone is not activity, it stays open for weeks.
export function coordinatorRecent(c: CoordinatorView, live: LiveActivity, now: number): boolean {
  const work = c.workspace ?? c.work
  if (live.atWork.has(c.project) || c.workspace?.members.some(m => live.atWork.has(m.key)) || atWorkNow(work)) return true
  if (!live.running) return false
  return live.status === 'working' || live.status === 'blocked'
    || !!c.undelivered || !!c.proposal || !!c.automationProposals?.some(p => !p.outcome)
    || recent(c.messageAt, now) || recent(work?.changedAt, now)
}
