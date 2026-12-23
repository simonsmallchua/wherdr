// "Show" on the Coordinators header (CoordinatorsSection.vue): which
// coordinators, and which members of a workspace, each option keeps.
import type { CoordinatorView, WorkCounts } from './coordinator'

// Widest to narrowest. all: every one; active: the running ones, and those of working;
// working: at work now, or with a task at work or waiting for the user now.
export type CoordinatorShow = 'all' | 'active' | 'working'

// What the client sees live. running: the coordinator has its terminal (not stopped, not "not started");
// status: its pane's state, none while its machine is offline; atWork: the projects whose task agents
// work or wait (the server's counts are read every 30 s).
export interface LiveActivity { running: boolean, status?: string, atWork: ReadonlySet<string> }

const taskNow = (key: string, w: WorkCounts | undefined, atWork: ReadonlySet<string>) => atWork.has(key) || !!w && (!!w.working || !!w.waiting.length)

// A workspace's member has no coordinator of its own: its tasks, or its workspace's coordinator running.
export const memberShown = (show: CoordinatorShow, m: { key: string } & WorkCounts, live: Pick<LiveActivity, 'running' | 'atWork'>) =>
  show === 'all' || (show === 'active' && live.running) || taskNow(m.key, m, live.atWork)

// A workspace's counts hold its members'; a member's agent that just started is not in them yet.
export const coordinatorShown = (show: CoordinatorShow, c: CoordinatorView, live: LiveActivity) =>
  show === 'all' || (show === 'active' && live.running) || live.status === 'working'
  || taskNow(c.project, c.workspace ?? c.work, live.atWork) || !!c.workspace?.members.some(m => live.atWork.has(m.key))
