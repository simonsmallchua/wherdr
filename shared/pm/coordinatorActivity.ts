// "Show active" on the Coordinators header (CoordinatorsSection.vue): which
// coordinators, and which members of a workspace, had something happen recently.
import type { CoordinatorView, WorkCounts } from './coordinator'

export const ACTIVE_MS = 24 * 3_600_000
const recent = (at: number | undefined, now: number) => !!at && now - at < ACTIVE_MS

// A project's tasks: one at work, waiting for the user, or whose step or turn changed in the last 24 h.
export const workActive = (w: WorkCounts | undefined, now: number) =>
  !!w && (!!w.working || !!w.waiting.length || recent(w.changedAt, now))

// What the client sees live: the coordinator's pane state (none while stopped, not started or
// offline), a failed start said on its row, and the projects whose task agents work or wait
// (the server's counts are read every 30 s).
export interface LiveActivity { status?: string, startFailed?: boolean, atWork: ReadonlySet<string> }

// A workspace's member has no coordinator: its tasks alone count.
export const memberActive = (m: { key: string } & WorkCounts, live: Pick<LiveActivity, 'atWork'>, now: number) =>
  live.atWork.has(m.key) || workActive(m, now)

// An open terminal alone is not activity: it stays open for weeks.
export const coordinatorRecent = (c: CoordinatorView, live: LiveActivity, now: number) =>
  live.status === 'working' || live.status === 'blocked'
  || !!live.startFailed || !!c.undelivered || !!c.proposal || !!c.automationProposals?.some(p => !p.outcome)
  || recent(c.messageAt, now)
  || live.atWork.has(c.project) || workActive(c.workspace ?? c.work, now)
  || !!c.workspace?.members.some(m => memberActive(m, live, now))
