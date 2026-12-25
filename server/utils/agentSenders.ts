import os from 'node:os'
import { isAgentMessage, senderAddress } from '../../shared/agentMessage'
import { MAIN } from '../../shared/pm/coordinator'
import { projectCoordinatorName } from '../../shared/pm/project'
import { shownTaskId } from '../../shared/pm/projectKey'
import type { Run } from '../../shared/pm/run'
import type { ChatItem, MessageSender, Pane } from '../../shared/types'
import { machineOfAddress } from './coreTranscripts'
import { alfredView } from './pmCoordinator'
import type { PmStore } from './pmStore'

const bare = (host: string) => host.toLowerCase().split('.')[0]!

// herdr-core can give an address out again. A message may arrive a little after
// its sender ended; most ended runs record no end, so a week from their start stands in.
const LATE_MS = 3_600_000, UNKNOWN_END_MS = 7 * 86_400_000
const ranAt = (r: Run, at: number) => r.startedAt <= at && (r.state !== 'ended' || at <= (r.endedAt !== undefined ? r.endedAt + LATE_MS : r.startedAt + UNKNOWN_END_MS))

// `from` as wherdr writes addresses: a bare one is on the reader's own machine,
// and another machine names the wherdr host by its host name.
export function addressFrom(from: string, reader: Pick<Pane, 'coreAddress'>, host = os.hostname()): string {
  const address = senderAddress(from), at = address.indexOf('/')
  if (at >= 0) return bare(address.slice(0, at)) === bare(host) ? address.slice(at + 1) : address
  const machine = machineOfAddress(reader.coreAddress)
  return machine ? `${machine}/${address}` : address
}

// The conversation with the sender of each agent message named: the task and
// role its terminal ran (also once finished), the coordinator it is or was,
// else its address and herdr-core's own name for it.
export async function nameSenders(items: ChatItem[], reader: Pick<Pane, 'coreAddress'>, store: PmStore, host?: string): Promise<ChatItem[]> {
  if (!items.some(isAgentMessage)) return items
  const [on, projects, runs, coordinators] = await Promise.all([store.enabled(), store.projects(), store.runs(), store.coordinators()])
  const alfred = coordinators.some(c => c.project === MAIN) ? (await alfredView({ store })).name : ''
  const nameOf = (from: string, ts: string | null): MessageSender => {
    const address = addressFrom(from, reader, host), at = ts ? Date.parse(ts) : Date.now()
    const run = on ? runs.filter(r => r.terminal === address && ranAt(r, at)).sort((a, b) => b.startedAt - a.startedAt)[0] : undefined
    if (run) return { name: shownTaskId(projects, run.task), role: run.role }
    const c = coordinators.find(x => x.terminal === address) ?? coordinators.find(x => x.past?.includes(address))
    if (c?.project === MAIN) return { name: alfred }
    const project = c && on ? projects.find(p => p.key === c.project) : undefined
    if (project) return { name: projectCoordinatorName(project), role: 'coordinator' }
    return { name: address + from.slice(senderAddress(from).length) }
  }
  return items.map(i => (isAgentMessage(i) ? { ...i, sender: nameOf(i.from!, i.ts) } : i))
}
