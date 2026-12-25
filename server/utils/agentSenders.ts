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

// A message may arrive a little after its sender ended; most ended runs record
// no end, so a week from their start stands in. A coordinator's terminal is
// recorded a moment after it starts.
const LATE_MS = 3_600_000, UNKNOWN_END_MS = 7 * 86_400_000, EARLY_MS = 60_000
const newest = <T>(list: T[], at: (x: T) => number): T | undefined => list.sort((a, b) => at(b) - at(a))[0]

// Who had `address` then: herdr-core can give it out again, so the last to take
// it before `at`, if still there. Else a coordinator whose start is not known
// (kept before wherdr noted it) or only noted after; two that may be: neither.
interface Held { from?: number, to?: number, run?: Run, c?: CoordinatorRecord }
function holderAt(runs: Run[], coordinators: CoordinatorRecord[], address: string, at: number): Held | undefined {
  const held: Held[] = [
    ...runs.filter(r => r.terminal === address).map(run => ({ run, from: run.startedAt, to: run.state === 'ended' ? run.endedAt ?? run.startedAt + UNKNOWN_END_MS : undefined })),
    ...coordinators.flatMap(c => [
      ...(c.past ?? []).map((p): Partial<PastTerminal> => (typeof p === 'string' ? { terminal: p } : p)),
      { terminal: c.terminal, from: c.since },
    ].filter(h => h.terminal === address).map(({ from, to }: Partial<PastTerminal>) => ({ c, from, to }))),
  ]
  const there = (h: Held) => at <= (h.to ?? Infinity) + LATE_MS
  const last = newest(held.filter(h => h.from !== undefined && h.from <= at), h => h.from!)
  if (last && there(last)) return last
  const unknown = held.filter(h => h.from === undefined && there(h))
  const may = unknown.length ? unknown : held.filter(h => h.c && h.from! > at && h.from! - EARLY_MS <= at)
  return may.every(h => h.c === may[0]!.c) ? may[0] : undefined
}

// Where the reader's conversation ran then: a move to another machine carries it
// along (pmMove.ts), and a bare address in it stays one of the first machine.
function readerAt(runs: Run[], reader: Pick<Pane, 'coreAddress'>, at: number): Pick<Pane, 'coreAddress'> {
  const now = newest(runs.filter(r => r.terminal && r.terminal === reader.coreAddress), r => r.startedAt)
  const then = now && newest(runs.filter(r => r.terminal && r.task === now.task && r.role === now.role && r.startedAt <= at), r => r.startedAt)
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
    const { run, c } = holderAt(runs, coordinators, address, at) ?? {}
    if (run) return { name: shownTaskId(projects, run.task), role: run.role }
    if (c?.project === MAIN) return { name: alfred }
    const project = c && projects.find(p => p.key === c.project)
    if (project) return { name: projectCoordinatorName(project), role: 'coordinator' }
    return { name: address + from.slice(senderAddress(from).length) }
  }
  return items.map(i => (isAgentMessage(i) ? { ...i, sender: nameOf(i.from, i.ts) } : i))
}
