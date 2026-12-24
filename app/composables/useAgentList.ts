// The agents the user offers (Settings › Agents), for every picker: the
// programs installed on the reachable machines, in the user's order, minus
// those unchecked. The first is the default everywhere.
import { isAlfredProgram } from '#shared/pm/alfred'
import { MAIN, canRunCoordinator, defaultProjectProgram, type CoordinatorAgent, type CoordinatorProgram, type CoordinatorView } from '#shared/pm/coordinator'
import { offersAgents } from '#shared/agentList'
import { offeredAgents, orderAgents } from '~/utils/agentChoices'

// The reachable machines and what each has installed.
export const agentMachines = computed(() => {
  const configured = appConfig.value.machines
  return configured?.filter((m) => { const info = machineInfo(m.key); return offersAgents(m, info ? info.status === 'online' : !!m.online) })
    || [{ key: '', label: hostLabel.value || t('This machine'), kinds: appConfig.value.kinds }]
})
// Every installed program, in the user's order (Settings lists them all).
export const installedAgents = computed(() => orderAgents(agentMachines.value.flatMap(m => m.kinds || []), agentOrder.value))
// The offered programs among `installed` (one machine's), or among all of them.
export const offerAgents = (installed: readonly string[] = installedAgents.value) => offeredAgents(installed, hiddenAgents.value, agentOrder.value)
// Outside Restart with…, Antigravity is shown only as an existing project default.
export function offerCoordinators(installed?: readonly string[], project: string = MAIN, configured?: CoordinatorProgram): CoordinatorProgram[] {
  const choices = offerAgents(installed).filter((p): p is CoordinatorProgram => p !== 'agy' && canRunCoordinator(p, project))
  if (configured === 'agy' && project !== MAIN) choices.push(configured)
  return choices
}

export function offerCoordinatorRestarts(c: Pick<CoordinatorView, 'machines' | 'project'>) {
  const homeKey = c.machines?.[0] ?? ''
  const agyOnHome = agentMachines.value.find(m => m.key === homeKey)?.kinds.includes('agy')
  return offerAgents().filter((p): p is CoordinatorProgram => (p !== 'agy' || agyOnHome === true) && canRunCoordinator(p, c.project))
}

// The agent a project coordinator picker starts on among its `choices`: a Claude
// or Codex before omp, which is only ever picked on purpose.
export const defaultProjectChoice = (choices: readonly string[]) => defaultProjectProgram(choices) ?? ''

// The offered agents installed on wherdr's own machine, where Alfred runs.
export const alfredPrograms = computed(() => offerAgents(appConfig.value.machines?.find(m => m.local)?.kinds ?? appConfig.value.kinds).filter(isAlfredProgram))

// A coordinator's agent: the default the user set for it while still offered,
// else their first agent that can coordinate, a Claude or Codex before omp
// (a project coordinator on omp is the user's explicit choice, never the default).
// Alfred and an explicitly configured Antigravity project keep that choice
// even when unavailable: starting either must not silently switch programs.
export function coordinatorAgent(c: Pick<CoordinatorView, 'agent' | 'project'>): CoordinatorAgent | undefined {
  if (c.agent && (c.project === MAIN || c.agent.program === 'agy')) return c.agent
  const offered = offerCoordinators(undefined, c.project)
  if (c.agent && offered.includes(c.agent.program)) return c.agent
  const program = c.project === MAIN ? offered[0] : defaultProjectProgram(offered)
  return program ? { program } : c.agent
}
