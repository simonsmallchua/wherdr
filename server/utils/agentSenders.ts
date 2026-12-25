import os from 'node:os'
import { isAgentMessage, senderAddress } from '../../shared/agentMessage'
import { MAIN } from '../../shared/pm/coordinator'
import { projectCoordinatorName } from '../../shared/pm/project'
import { shownTaskId } from '../../shared/pm/projectKey'
import type { Run } from '../../shared/pm/run'
import type { ChatItem, MessageSender, Pane } from '../../shared/types'
import { machineOfAddress } from './coreTranscripts'
import { alfredView } from './pmCoordinator'
import type { CoordinatorRecord, PastTerminal, PmStore } from './pmStore'

const bare = (host: string) => host.toLowerCase().split('.')[0]!

// herdr-core can give an address out again. A message may arrive a little after
// its sender ended; most ended runs record no end, so a week from their start stands in.
const LATE_MS = 3_600_000, UNKNOWN_END_MS = 7 * 86_400_000
const ranAt = (r: Run, at: number) => r.startedAt <= at && (r.state !== 'ended' || at <= (r.endedAt !== undefined ? r.endedAt + LATE_MS : r.startedAt + UNKNOWN_END_MS))
const newest = (runs: Run[]): Run | undefined => runs.sort((a, b) => b.startedAt - a.startedAt)[0]

// A coordinator's terminal is recorded a moment after it starts.
const EARLY_MS = 60_000
// The coordinator that held `address` then. Two may have, their times unknown
// (kept before wherdr noted them): neither is named.
function coordinatorAt(coordinators: CoordinatorRecord[], address: string, at: number): CoordinatorRecord | undefined {
  const held = coordinators.flatMap((c) => {
    const past = (c.past ?? []).map((p): Partial<PastTerminal> => (typeof p === 'string' ? { terminal: p } : p))
    return [...past, { terminal: c.terminal, from: c.since }]
      .filter(h => h.terminal === address && (h.from ?? 0) - EARLY_MS <= at && at <= (h.to ?? Infinity) + LATE_MS)
      .map(h => ({ c, from: h.from }))
  })
  const known = held.filter(h => h.from !== undefined).sort((a, b) => b.from! - a.from!)[0]
  return known?.c ?? (held.every(h => h.c.project === held[0]!.c.project) ? held[0]?.c : undefined)
}

// Where the reader's conversation ran then: a move to another machine carries it
// along (pmMove.ts), and a bare address in it stays one of the first machine.
function readerAt(runs: Run[], reader: Pick<Pane, 'coreAddress'>, at: number): Pick<Pane, 'coreAddress'> {
  const now = newest(runs.filter(r => r.terminal && r.terminal === reader.coreAddress))
  const then = now && newest(runs.filter(r => r.terminal && r.task === now.task && r.role === now.role && r.startedAt <= at))
  return then ? { coreAddress: then.terminal } : reader
}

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
// else its address and herdr-core's own name for it. Read on every open
// conversation: it saves nothing (storedProjects).
export async function nameSenders(items: ChatItem[], reader: Pick<Pane, 'coreAddress'>, store: PmStore, host?: string): Promise<ChatItem[]> {
  if (!items.some(isAgentMessage)) return items
  const on = await store.enabled()
  const [projects, runs, coordinators] = await Promise.all([on ? store.storedProjects() : [], on ? store.runs() : [], store.coordinators()])
  const alfred = coordinators.some(c => c.project === MAIN) ? (await alfredView({ store })).name : ''
  const nameOf = (from: string, ts: string | null): MessageSender => {
    const at = ts ? Date.parse(ts) : Date.now(), address = addressFrom(from, readerAt(runs, reader, at), host)
    const run = newest(runs.filter(r => r.terminal === address && ranAt(r, at)))
    if (run) return { name: shownTaskId(projects, run.task), role: run.role }
    const c = coordinatorAt(coordinators, address, at)
    if (c?.project === MAIN) return { name: alfred }
    const project = c && projects.find(p => p.key === c.project)
    if (project) return { name: projectCoordinatorName(project), role: 'coordinator' }
    return { name: address + from.slice(senderAddress(from).length) }
  }
  return items.map(i => (isAgentMessage(i) ? { ...i, sender: nameOf(i.from, i.ts) } : i))
}
