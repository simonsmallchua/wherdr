// The project sheet's tabs (shared/pm/places.ts), and the one a URL asks for (`?tab=`): General by default.
import { PROJECT_TABS, type ProjectTab } from '../../shared/pm/places'
import { BAR_ALL, type MachineGroup } from './machineBar'

export { PROJECT_TABS, PROJECT_TAB_LABEL, type ProjectTab } from '../../shared/pm/places'
export const projectTab = (q: unknown): ProjectTab => (PROJECT_TABS as readonly unknown[]).includes(q) ? q as ProjectTab : 'general'

// Which home tab (machine bar) shows a project and its tasks to handle.
// A project has tab machines: those of the group it is pinned to,
// every machine (null) when pinned to all tabs, or by default (no pin, or the
// group was deleted) its allowed machines but those paused for it, unless one
// of its tasks still runs there. A tab shows it when they meet.
// project: its allowed machines, paused ones and paused ones still at work
// (CoordinatorView); override: its entry in the projectTabs setting
// (readProjectTabs), undefined = automatic.
export function projectTabMachines(project: { machines: readonly string[], paused?: readonly string[], busy?: readonly string[] }, override: string | undefined, groups: readonly MachineGroup[]): string[] | null {
  if (override === BAR_ALL) return null
  const group = override ? groups.find(g => g.id === override) : undefined
  return group ? [...group.machines] : project.machines.filter(m => !project.paused?.includes(m) || !!project.busy?.includes(m))
}

// selection: the tab's machines (barMachineSelection), null = the All tab.
export const projectOnTab = (tabMachines: readonly string[] | null, selection: readonly string[] | null) =>
  !selection || !tabMachines || tabMachines.some(m => selection.includes(m))

// A pane belongs to its base machine, and All can show rows without a live pane.
export const machineOnTab = (base: string | undefined, selection: readonly string[] | null): boolean =>
  selection === null || (base !== undefined && selection.includes(base))

// Counters and badges count the agent rows and only live coordinators. A
// coordinator waiting for the user (a proposal to answer) counts in Your turn.
export type CountGroup = 'blocked' | 'working' | 'waiting' | 'ready'
export interface TabCounted { group: CountGroup }
export function tabCounts(rows: readonly (TabCounted & { base: string })[], coordinators: readonly (TabCounted & { base: string | undefined })[], selection: readonly string[] | null) {
  const counts: Record<CountGroup, number> = { blocked: 0, working: 0, waiting: 0, ready: 0 }
  for (const { base, group } of rows) if (machineOnTab(base, selection)) counts[group]++
  for (const { base, group } of coordinators) if (base !== undefined && machineOnTab(base, selection)) counts[group]++
  return counts
}
export const countsTotal = (c: Record<CountGroup, number>) => c.blocked + c.working + c.waiting + c.ready

// Whether a home tab holds a project (selection as projectOnTab's): a project
// whose tab machines are not known yet (undefined: not loaded) shows. The rule
// of the sidebar (projectOnBar), the board's Follow machine tab and Settings › Projects.
export const tabHolds = (tabMachines: readonly string[] | null | undefined, selection: readonly string[] | null) =>
  tabMachines === undefined || projectOnTab(tabMachines, selection)
// Settings › Projects' search: by name, key (shown, fixed or former) or path, any case.
export function projectsMatching<P extends { key: string, name: string, path: string, label?: string, aliases?: readonly string[] }>(projects: readonly P[], query: string): P[] {
  const q = query.trim().toLowerCase()
  return q ? projects.filter(p => [p.name, p.key, p.label ?? '', ...(p.aliases ?? []), p.path].some(s => s.toLowerCase().includes(q))) : [...projects]
}
