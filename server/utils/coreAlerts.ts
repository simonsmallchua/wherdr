import type { CoreEvent } from '../../shared/coreEvents'
import type { CoreTerminal } from '../../shared/coreInventory'
import type { TraySource } from '../../shared/pushTray'

// Alerts settle after a live core edge. Within one blocked occurrence, two
// matching screen reads can also confirm a different native prompt.
export type CoreAlertKind = 'needs-you' | 'finished'
export interface CoreAlertDeps {
  settleMs: number
  current: (address: string) => CoreTerminal | undefined
  prompt?: (terminal: CoreTerminal) => Promise<string | undefined>
  // since: when the work that ended began (0: before wherdr saw it).
  send: (address: string, kind: CoreAlertKind, since: number, source: TraySource | undefined) => void
}
const stateOf = (t?: CoreTerminal) => t?.status?.state
const blocked = (t?: CoreTerminal) => stateOf(t) === 'blocked' || stateOf(t) === 'error'
const finished = (t?: CoreTerminal) => stateOf(t) === 'idle' || stateOf(t) === 'done'
const root = (t?: CoreTerminal): t is CoreTerminal => !!t && t.state === 'live' && !t.parent
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
const turnOf = (t: CoreTerminal) => t.turn === 0 || positive(t.turn) ? t.turn : undefined

function sourceOf(kind: CoreAlertKind, t: CoreTerminal): TraySource | undefined {
  const stamp = t.status_ms
  if (!positive(stamp)) return
  const turn = turnOf(t)
  if (kind === 'finished' && !turn) return
  const created = t.created_ms
  return { kind: kind === 'needs-you' ? 'question' : 'finished', key: t.address, stamp,
    ...(turn === undefined ? {} : { turn }), ...(positive(created) ? { created } : {}) }
}

interface BlockedScreen {
  created: number
  turn: number
  stamp: number
  prompt?: string
  checking?: string
  known: Set<string>
}
interface TurnInterval { created: number; priorTurn: number; startedAt: number; finishedAt?: number }
interface FinishedWindow { created: number; turn: number; startedAt: number; finishedAt: number }
interface Completion { window: FinishedWindow; stamp: number }
const sameCompletion = ({ created, turn }: FinishedWindow, t?: CoreTerminal) =>
  root(t) && created === t.created_ms && turn === t.turn
const sameScreen = (run: Pick<BlockedScreen, 'created' | 'turn' | 'stamp'>, t: CoreTerminal) =>
  run.created === t.created_ms && run.turn === t.turn && run.stamp === t.status_ms

export function createCoreAlerts(deps: CoreAlertDeps) {
  const timers = new Map<string, { timer: ReturnType<typeof setTimeout>, occurrence: CoreTerminal, awaitingTurn: boolean }>()
  const began = new Map<string, number>() // address → when it went to work
  const sent = new Set<string>()
  const screens = new Map<string, BlockedScreen>()
  const turns = new Map<string, TurnInterval>()
  const completed = new Map<string, Completion>()

  function cancel(address: string) {
    clearTimeout(timers.get(address)?.timer)
    timers.delete(address)
  }
  function forget(address: string) {
    cancel(address)
    began.delete(address)
    screens.delete(address)
    turns.delete(address)
    completed.delete(address)
  }
  function trackScreen(t: CoreTerminal) {
    const { address, created_ms: created, status_ms: stamp } = t
    const turn = turnOf(t)
    if (!positive(created) || !positive(stamp) || turn === undefined) return
    let run = screens.get(address)
    if (!run || !sameScreen(run, t)) screens.set(address, run = { created, stamp, turn, known: new Set() })
    return run
  }

  function trackTurn(t: CoreTerminal, before?: CoreTerminal) {
    const created = t.created_ms, at = t.status_ms, turn = turnOf(t)
    const { address } = t
    if (!positive(created) || !positive(at) || turn === undefined) { turns.delete(address); return }
    let work = turns.get(address)
    if (!work && before && before.created_ms === created && stateOf(before) === 'working' &&
      turnOf(before) === turn && positive(before.status_ms)) {
      // The session snapshot can already be inside this work interval.
      turns.set(address, work = { created, priorTurn: turn, startedAt: before.status_ms })
    }
    if (stateOf(t) === 'working' && stateOf(before) !== 'working') {
      // Answering an in-turn question resumes the same work, not a new turn.
      if (!work || work.priorTurn !== turn || !blocked(before)) turns.set(address, { created, priorTurn: turn, startedAt: at })
    } else if (work && finished(t)) {
      if (turn > work.priorTurn + 1 || turn < work.priorTurn) { turns.delete(address); return }
      // The ready edge must precede its completion count. Keep this completed
      // window when the next work starts, until the terminal's turn advances.
      if (!finished(before) && turn === work.priorTurn && at > work.startedAt) work.finishedAt = at
      if (turn === work.priorTurn + 1 && work.finishedAt !== undefined) {
        completed.set(address, { stamp: at, window: { created, turn, startedAt: work.startedAt, finishedAt: work.finishedAt } })
        turns.delete(address)
      }
    } else if (!blocked(t) && stateOf(t) !== 'working') turns.delete(address)
  }

  function pause() {
    for (const { timer } of timers.values()) clearTimeout(timer)
    timers.clear()
    began.clear()
    screens.clear()
    turns.clear()
  }

  return {
    onEvent(event: CoreEvent, before: CoreTerminal | undefined, after: CoreTerminal | undefined) {
      const address = event.terminal ?? after?.address ?? before?.address
      if (!address) return
      if (!root(after) || (before && before.created_ms !== after.created_ms) ||
        event.type === 'created' || event.type === 'restarted') {
        forget(address)
        return
      }
      const previous = completed.get(address)
      if (previous && !sameCompletion(previous.window, after)) completed.delete(address)
      if (event.type === 'status' || event.type === 'turn') trackTurn(after, before)

      const pending = timers.get(address)
      if (event.type === 'turn') {
        // Core can raise the turn just after the status that ends or blocks it.
        if (pending?.awaitingTurn && before && stateOf(before) === stateOf(after) && before.turn === pending.occurrence.turn &&
          before.created_ms === pending.occurrence.created_ms && before.status_ms === pending.occurrence.status_ms &&
          after.turn === (before.turn ?? 0) + 1) {
          pending.occurrence = after
          pending.awaitingTurn = false
        }
        return
      }
      if (event.type !== 'status' || stateOf(before) === stateOf(after)) return
      const kind: CoreAlertKind | null = blocked(after) && !blocked(before) ? 'needs-you'
        : finished(after) && stateOf(before) === 'working' ? 'finished' : null
      // Back to work before the settle: the same work goes on for held finishes.
      if (stateOf(after) === 'working' && !(pending && finished(before))) began.set(address, Date.now())
      const since = began.get(address) ?? 0
      cancel(address)
      if (!blocked(after) || !blocked(before)) screens.delete(address)
      if (!kind) return
      const timer = setTimeout(async () => {
        if (timers.get(address) !== alert) return
        const { occurrence } = alert
        const latest = deps.current(address)
        if (!root(latest) || latest.created_ms !== occurrence.created_ms || latest.turn !== occurrence.turn ||
          !(kind === 'needs-you' ? blocked(latest) && latest.status_ms === occurrence.status_ms : finished(latest))) {
          cancel(address)
          return
        }
        const source = sourceOf(kind, occurrence)
        const key = `${address}:${occurrence.created_ms ?? 0}:${occurrence.turn ?? 0}:${kind}:${kind === 'needs-you' ? occurrence.status_ms ?? 0 : 0}`
        if (sent.has(key)) { cancel(address); return }
        const run = kind === 'needs-you' ? trackScreen(latest) : undefined
        const prompt = kind === 'needs-you' && deps.prompt ? await deps.prompt(latest) : undefined
        if (timers.get(address) !== alert) return
        timers.delete(address)
        const current = deps.current(address)
        if (!root(current) || current.created_ms !== occurrence.created_ms || current.turn !== occurrence.turn ||
          !(kind === 'needs-you' ? blocked(current) && current.status_ms === occurrence.status_ms : finished(current))) return
        if (sent.size > 2000) sent.clear()
        sent.add(key)
        if (run && prompt) { run.known.add(prompt); run.prompt = prompt }
        deps.send(address, kind, since, source?.kind === 'question' && run && prompt ? { ...source, prompt } : source)
      }, deps.settleMs)
      const alert = { timer, occurrence: after, awaitingTurn: true }
      timer.unref?.()
      timers.set(address, alert)
    },
    async observePrompt(t: CoreTerminal, candidate: string) {
      const current = deps.current(t.address)
      if (!deps.prompt || timers.has(t.address) || !root(current) || !blocked(current) ||
        t.created_ms !== current.created_ms || t.turn !== current.turn || t.status_ms !== current.status_ms) return
      const run = trackScreen(current)
      if (!run || run.prompt === candidate || run.checking) return
      run.checking = candidate
      let prompt: string | undefined
      try { prompt = await deps.prompt(current) } finally { delete run.checking }
      const live = deps.current(t.address)
      if (prompt !== candidate || screens.get(t.address) !== run || timers.has(t.address) ||
        !root(live) || !blocked(live) || !sameScreen(run, live)) return
      const successor = run.prompt !== undefined && !run.known.has(candidate)
      run.prompt = candidate
      run.known.add(candidate)
      if (successor) deps.send(t.address, 'needs-you', began.get(t.address) ?? 0,
        { kind: 'question', key: t.address, turn: run.turn, created: run.created, stamp: run.stamp, prompt })
      return successor
    },
    questionCurrent(source: Pick<BlockedScreen, 'prompt'> & { key: string; created?: number; turn?: number; stamp?: number }) {
      const t = deps.current(source.key)
      if (!root(t) || !blocked(t) || t.status_ms !== source.stamp ||
        (source.turn !== undefined && t.turn !== source.turn) || (source.created !== undefined && t.created_ms !== source.created)) return false
      if (!source.prompt) return true
      const run = screens.get(source.key)
      return !!run && sameScreen(run, t) && run.prompt === source.prompt
    },
    finishedWindow(t: CoreTerminal) {
      const completion = completed.get(t.address)
      if (completion && sameCompletion(completion.window, t)) return completion.window
    },
    finishedOccurrence(t: CoreTerminal, stamp: number) {
      const completion = completed.get(t.address)
      return completion?.stamp === stamp && sameCompletion(completion.window, t)
    },
    pause,
    resync(current: CoreAlertDeps['current']) {
      // A snapshot cannot finish an interval across missed events. A completed
      // interval is independent of the latest status as long as its turn holds.
      pause()
      for (const [address, { window }] of completed) {
        if (!sameCompletion(window, current(address))) completed.delete(address)
      }
    },
    stop() {
      pause()
      completed.clear()
    },
  }
}
