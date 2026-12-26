import type { CoreEvent } from '../../shared/coreEvents'
import type { CoreTerminal } from '../../shared/coreInventory'

// Push alerts from herdr-core events, with herdr-app's rules: nothing for a sub-agent
// (a terminal with a parent), nothing before the first snapshot (the session only
// reports events after it, and a reconnect snapshot reports none), nothing while
// someone views that agent (the sender checks), at most one alert per
// (terminal, turn, kind), and only if the state still holds after a short settle.
export type CoreAlertKind = 'needs-you' | 'finished'
export interface CoreAlertDeps {
  settleMs: number
  current: (address: string) => CoreTerminal | undefined
  // since: when the work that ended began (0: before wherdr saw it).
  send: (address: string, kind: CoreAlertKind, since: number) => void
}
const stateOf = (t?: CoreTerminal) => t?.status?.state

export function createCoreAlerts(deps: CoreAlertDeps) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const began = new Map<string, number>() // address → when it went to work
  const sent = new Set<string>()
  const holds = (kind: CoreAlertKind, t?: CoreTerminal) => kind === 'needs-you'
    ? stateOf(t) === 'blocked' || stateOf(t) === 'error'
    : stateOf(t) === 'idle' || stateOf(t) === 'done'
  return {
    onEvent(event: CoreEvent, before: CoreTerminal | undefined, after: CoreTerminal | undefined) {
      if (event.type !== 'status' || !after || after.parent) return
      const address = after.address
      const was = stateOf(before)
      const now = stateOf(after)
      const kind: CoreAlertKind | null = (now === 'blocked' || now === 'error') && was !== 'blocked' && was !== 'error' ? 'needs-you'
        : (now === 'idle' || now === 'done') && was === 'working' ? 'finished' : null
      // Back to work before the settle: the same work goes on.
      if (now === 'working' && was !== 'working' && !(timers.has(address) && (was === 'idle' || was === 'done'))) began.set(address, Date.now())
      const since = began.get(address) ?? 0
      clearTimeout(timers.get(address))
      timers.delete(address)
      if (!kind) return
      const timer = setTimeout(() => {
        timers.delete(address)
        const latest = deps.current(address)
        if (!latest || latest.parent || !holds(kind, latest)) return
        const key = `${address}:${latest.turn ?? 0}:${kind}`
        if (sent.has(key)) return
        if (sent.size > 2000) sent.clear()
        sent.add(key)
        deps.send(address, kind, since)
      }, deps.settleMs)
      timer.unref?.()
      timers.set(address, timer)
    },
    stop() { for (const t of timers.values()) clearTimeout(t); timers.clear(); began.clear() },
  }
}
