import { currentAgentWait, paneCanWait, type AgentWaiting } from '../../shared/agentWaiting'
import type { TaskAgent } from '../../shared/pm/taskAgents'
import { urgency } from '../../shared/spaces'
import type { Pane } from '../../shared/types'
import type { CountGroup } from './projectTabs'

export type HomePaneState = Exclude<CountGroup, 'waiting'> | AgentWaiting

// Home's display state is separate from the terminal's status: a parked agent
// can still be idle or unread in Herdr. Only current, structured evidence counts.
export function homePaneState(pane: Pane, agent: Pick<TaskAgent, 'externalWait' | 'needsYou'> | undefined, now: number, offline: boolean): HomePaneState {
  if (pane.status === 'blocked' || (!offline && (agent?.needsYou || pane.prompt || pane.pendingPrompt || pane.wait || pane.error
    || pane.screen?.kind === 'trust' || pane.screen?.kind === 'login' || pane.restart?.phase === 'failed'))) return 'blocked'
  if (pane.status === 'working') return 'working'
  if (!offline && paneCanWait(pane)) {
    return currentAgentWait(pane.externalWait, now) ?? currentAgentWait(agent?.externalWait, now) ?? 'ready'
  }
  return 'ready'
}

export const homeGroup = (state: HomePaneState): CountGroup => (typeof state === 'string' ? state : 'waiting')
const URGENCY: Record<CountGroup, number> = { blocked: 0, working: 1, waiting: 2, ready: 3 }

// Reachable members lead disconnected ones. Within each group, prefer
// active roles over reviewers in reserve, then keep Ready's unread-first order.
export function homeUrgency(pane: Pane, group: CountGroup, offline: boolean, reserve?: boolean): number {
  const groupRank = URGENCY[group] + (offline ? 4 : 0)
  return 2 * groupRank + (reserve ? 1 : 0) + (group === 'ready' ? urgency(pane) / 10 : 0)
}

interface MachineLike { key: string, baseKey?: string, status: 'online' | 'connecting' | 'offline' }

// Machines of State mode, filtered by the machine bar (its keys are base keys,
// so a named session follows its machine) and in the bar's selected order.
// Online machines feed the merged groups and the machine row at the top;
// offline or reconnecting ones only get the compact line at the bottom.
export function stateMachines<M extends MachineLike>(list: readonly M[], selected: readonly string[] | null) {
  const base = (m: M) => m.baseKey ?? m.key
  const shown = list.filter(m => selected === null || selected.includes(base(m)))
  if (selected) shown.sort((a, b) => selected.indexOf(base(a)) - selected.indexOf(base(b)))
  return { online: shown.filter(m => m.status === 'online'), away: shown.filter(m => m.status !== 'online') }
}

export type HomeGroupBy = 'status' | 'project'

// The rows of each project, in the given order; projects it does not list follow, rows of none come last.
export function byProject<R>(rows: readonly R[], projectOf: (r: R) => string | undefined, order: readonly string[]): { project: string | undefined, rows: R[] }[] {
  const groups = new Map<string | undefined, R[]>()
  for (const r of rows) {
    const p = projectOf(r), list = groups.get(p)
    if (list) list.push(r); else groups.set(p, [r])
  }
  const at = (p: string | undefined) => { const i = p === undefined ? Infinity : order.indexOf(p); return i < 0 ? order.length : i }
  return [...groups].map(([project, rows]) => ({ project, rows })).sort((a, b) => (at(a.project) === at(b.project) ? 0 : at(a.project) - at(b.project)))
}
