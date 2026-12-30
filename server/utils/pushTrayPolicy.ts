import { coreActivity, seenTurn, type CoreTerminal } from '../../shared/coreInventory'
import type { Decision } from '../../shared/pm/decisions'
import { pendingNeedsHuman } from './pmNeedsHuman'
import type { Task } from '../../shared/pm/run'
import { outstandingWake, type Wake } from '../../shared/pm/wakes'
import { activeStallOccurrence } from '../../shared/pm/blocked'
import type { TraySource, TrayStatus } from '../../shared/pushTray'
import { decisionSummary, trayDecisionOccurrences, trayDecisions } from './pmDecisions'
import { pmStore } from './pmStore'
import { getTrayPrompt, getTrayTerminal, hasTrayFinishedOccurrence } from './state'

interface TrayAuthority {
  core: (address: string) => CoreTerminal | undefined
  prompt: (terminal: CoreTerminal, screenTrust?: boolean) => Promise<string | null | undefined>
  finishedOccurrence: (terminal: CoreTerminal, stamp: number) => boolean
  decisions: () => Promise<Decision[]>
  decisionOccurrences: () => Promise<Set<string>>
  task: (id: string) => Promise<Task | null>
  wakes: () => Promise<Wake[]>
}
const authority: TrayAuthority = {
  core: getTrayTerminal,
  prompt: getTrayPrompt,
  finishedOccurrence: hasTrayFinishedOccurrence,
  decisions: () => pmStore().trayRead(trayDecisions),
  decisionOccurrences: () => pmStore().trayRead(trayDecisionOccurrences),
  task: id => pmStore().trayRead(store => store.task(id)),
  wakes: () => pmStore().trayRead(store => store.wakes()),
}
const unknown: TrayStatus = { state: 'unknown' }
const active: TrayStatus = { state: 'active' }
const resolved: TrayStatus = { state: 'resolved' }

async function paneStatus(source: Extract<TraySource, { kind: 'question' | 'finished' }>, t: CoreTerminal | undefined,
  prompt: TrayAuthority['prompt'], finishedOccurrence: TrayAuthority['finishedOccurrence']): Promise<TrayStatus> {
  if (!t || t.address !== source.key || t.parent || t.state !== 'live') return unknown
  const { created, stamp, turn } = source
  const currentStamp = t.status_ms
  if ((created !== undefined && t.created_ms !== created) ||
    (turn !== undefined && (t.turn === undefined || t.turn < turn))) return unknown
  // A standalone screen trust alert has no core status stamp. Its prompt is
  // authoritative only on the exact generation, and absence is not evidence.
  if (stamp === undefined) {
    if (source.kind !== 'question' || created === undefined || turn === undefined || !source.prompt) return unknown
    if ((t.turn ?? 0) > turn) return resolved
    const current = await prompt(t, true)
    return current === undefined ? unknown : current === source.prompt ? active : resolved
  }
  if (!stamp) return unknown
  const comparableStamp = Boolean(currentStamp && currentStamp >= stamp)
  // The live event can use receive time while the next snapshot uses native
  // status time. An exact generation and turn still make its seen label safe.
  if (source.kind === 'finished') {
    if (created === undefined && !comparableStamp) return unknown
    const seen = seenTurn(t)
    if (!turn) return unknown
    if (seen !== null) return seen >= turn ? resolved : active
    // A witnessed completion is still eligible for a device's exact receipt.
    // It is not globally resolved just because its transcript was displayed.
    return created !== undefined && t.turn === turn && finishedOccurrence(t, stamp) ? active : unknown
  }
  const status = coreActivity(t)
  if (status === 'unknown') return unknown
  const advanced = turn !== undefined && (t.turn ?? 0) > turn
  if (created !== undefined && advanced) return resolved
  if (!currentStamp || !comparableStamp) return unknown
  if (status !== 'blocked' && status !== 'error') return advanced || currentStamp > stamp ? resolved : unknown
  if (advanced) return resolved
  // Compare screens only inside the same blocked occurrence. The same text in
  // a later occurrence is a new question, not evidence about the earlier one.
  if (currentStamp !== stamp) return unknown
  if (!source.prompt) return active
  const current = await prompt(t)
  return !current ? unknown : current === source.prompt ? active : resolved
}

// The transport authenticates tracked sources and their device scope first.
// Create one resolver per request: a tray full of matching items shares reads.
export function createTrayResolver(deps: TrayAuthority = authority) {
  let summary: Promise<TrayStatus> | undefined
  let decisionOccurrences: Promise<Set<string>> | undefined
  let wakes: Promise<Wake[]> | undefined
  const tasks = new Map<string, Promise<Task | null>>()
  const prompts = new WeakMap<CoreTerminal, Promise<string | null | undefined>>()
  let trustPrompts: typeof prompts | undefined
  const prompt = (t: CoreTerminal, screenTrust = false) => {
    const cache = screenTrust ? (trustPrompts ??= new WeakMap()) : prompts
    let pending = cache.get(t)
    if (!pending) { pending = deps.prompt(t, screenTrust); cache.set(t, pending) }
    return pending
  }
  const decisionStatus = () => summary ??= deps.decisions().then(items => ({ state: 'summary', ...decisionSummary(items) }))
  return async (source: TraySource): Promise<TrayStatus> => {
    try {
      switch (source.kind) {
        case 'decisions': return await decisionStatus()
        case 'decision': return (await (decisionOccurrences ??= deps.decisionOccurrences())).has(source.key) ? active : resolved
        case 'question': case 'finished': return await paneStatus(source, deps.core(source.key), prompt, deps.finishedOccurrence)
        case 'wake': {
          const all = await (wakes ??= deps.wakes())
          const wake = all.find(w => w.id === source.occurrence && w.coordinator === source.key)
          if (!wake) return unknown
          if (wake.ackedAt !== undefined) return resolved
          if (wake.ended !== 'unanswered') return unknown
          return outstandingWake(all, source.key) === wake ? active : resolved
        }
        case 'stall': case 'plan': case 'needs-human': {
          let pending = tasks.get(source.key)
          if (!pending) { pending = deps.task(source.key); tasks.set(source.key, pending) }
          const task = await pending
          if (!task || task.id !== source.key) return unknown
          if (source.kind === 'stall') return activeStallOccurrence(task) === source.occurrence ? active : resolved
          if (source.kind === 'needs-human') {
            const ask = pendingNeedsHuman(task)
            return ask && String(ask.at) === source.occurrence ? active : resolved
          }
          const plan = task.planTick, at = Number(source.occurrence)
          if (!plan || !Number.isFinite(at) || plan.at < at) return unknown
          return plan.at === at && (plan.skipped !== undefined || plan.ticked?.length === 0) ? active : resolved
        }
      }
    } catch {
      return unknown
    }
  }
}
