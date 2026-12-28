import type { CoreEvent } from '../../shared/coreEvents'
import type { CoreTerminal } from '../../shared/coreInventory'
import type { TraySource } from '../../shared/pushTray'

// Push alerts from herdr-core events, with herdr-app's rules: nothing for a sub-agent
// (a terminal with a parent), nothing before the first snapshot (the session only
// reports events after it, and a reconnect snapshot reports none), nothing while
// someone views that agent (the sender checks), at most one alert per
// finished turn or blocked occurrence, and only if the state holds after a short settle.
export type CoreAlertKind = 'needs-you' | 'finished'
export interface CoreAlertDeps {
  settleMs: number
  current: (address: string) => CoreTerminal | undefined
  // since: when the work that ended began (0: before wherdr saw it).
  send: (address: string, kind: CoreAlertKind, since: number, source: TraySource | undefined) => void
}
const stateOf = (t?: CoreTerminal) => t?.status?.state

function sourceOf(kind: CoreAlertKind, t: CoreTerminal): TraySource | undefined {
  const stamp = t.status_ms
  if (typeof stamp !== 'number' || !Number.isFinite(stamp) || stamp <= 0) return
  const turn = typeof t.turn === 'number' && Number.isSafeInteger(t.turn) && t.turn >= 0 ? t.turn : undefined
  if (kind === 'finished' && !turn) return
  const created = t.created_ms
  return { kind: kind === 'needs-you' ? 'question' : 'finished', key: t.address, stamp,
    ...(turn === undefined ? {} : { turn }), ...(created && Number.isFinite(created) ? { created } : {}) }
}

export function createCoreAlerts(deps: CoreAlertDeps) {
  const timers = new Map<string, { timer: ReturnType<typeof setTimeout>, occurrence: CoreTerminal, awaitingTurn: boolean }>()
  const began = new Map<string, number>() // address → when it went to work
  const sent = new Set<string>()
  const holds = (kind: CoreAlertKind, t?: CoreTerminal) => kind === 'needs-you'
    ? stateOf(t) === 'blocked' || stateOf(t) === 'error'
    : stateOf(t) === 'idle' || stateOf(t) === 'done'
  return {
    onEvent(event: CoreEvent, before: CoreTerminal | undefined, after: CoreTerminal | undefined) {
      const address = event.terminal ?? after?.address
      if (!address) return
      const pending = timers.get(address)
      if (event.type === 'turn') {
        // Core can report the completed turn just after its idle/done status.
        if (pending?.awaitingTurn && before && after && before.turn === pending.occurrence.turn &&
          before.created_ms === pending.occurrence.created_ms && before.status_ms === pending.occurrence.status_ms &&
          after.turn === (before.turn ?? 0) + 1) {
          pending.occurrence = after
          pending.awaitingTurn = false
        }
        return
      }
      if (!after || event.type === 'created' || event.type === 'restarted') {
        clearTimeout(pending?.timer)
        timers.delete(address)
        began.delete(address)
        return
      }
      if (event.type !== 'status' || after.parent) return
      const was = stateOf(before)
      const now = stateOf(after)
      const kind: CoreAlertKind | null = (now === 'blocked' || now === 'error') && was !== 'blocked' && was !== 'error' ? 'needs-you'
        : (now === 'idle' || now === 'done') && was === 'working' ? 'finished' : null
      // Back to work before the settle: the same work goes on.
      if (now === 'working' && was !== 'working' && !(timers.has(address) && (was === 'idle' || was === 'done'))) began.set(address, Date.now())
      const since = began.get(address) ?? 0
      clearTimeout(pending?.timer)
      timers.delete(address)
      if (!kind) return
      const timer = setTimeout(() => {
        timers.delete(address)
        const latest = deps.current(address)
        const { occurrence } = alert
        if (!latest || latest.parent || !holds(kind, latest) || latest.created_ms !== occurrence.created_ms ||
          latest.turn !== occurrence.turn || (kind === 'needs-you' && latest.status_ms !== occurrence.status_ms)) return
        const key = `${address}:${occurrence.created_ms ?? 0}:${occurrence.turn ?? 0}:${kind}:${kind === 'needs-you' ? occurrence.status_ms ?? 0 : 0}`
        if (sent.has(key)) return
        if (sent.size > 2000) sent.clear()
        sent.add(key)
        deps.send(address, kind, since, sourceOf(kind, occurrence))
      }, deps.settleMs)
      const alert = { timer, occurrence: after, awaitingTurn: kind === 'finished' }
      timer.unref?.()
      timers.set(address, alert)
    },
    stop() { for (const { timer } of timers.values()) clearTimeout(timer); timers.clear(); began.clear() },
  }
}
