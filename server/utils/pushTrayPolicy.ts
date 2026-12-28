import { REVIEW_PATHS } from '../../shared/appLinks'
import { coreActivity, seenTurn, type CoreTerminal } from '../../shared/coreInventory'
import type { Decision } from '../../shared/pm/decisions'
import { pendingNeedsHuman } from './pmNeedsHuman'
import type { Task } from '../../shared/pm/run'
import type { Wake } from '../../shared/pm/wakes'
import type { LegacyTrayItem, TraySource, TrayStatus } from '../../shared/pushTray'
import { decisionSummary, trayDecisions } from './pmDecisions'
import { stallOccurrence } from './pmStall'
import { pmStore } from './pmStore'
import { getTrayPrompt, getTrayTerminal } from './state'

interface TrayAuthority {
  core: (address: string) => CoreTerminal | undefined
  prompt: (terminal: CoreTerminal, screenTrust?: boolean) => Promise<string | null | undefined>
  decisions: () => Promise<Decision[]>
  task: (id: string) => Promise<Task | null>
  wakes: () => Promise<Wake[]>
}
const authority: TrayAuthority = {
  core: getTrayTerminal,
  prompt: getTrayPrompt,
  decisions: () => pmStore().trayRead(trayDecisions),
  task: id => pmStore().trayRead(store => store.task(id)),
  wakes: () => pmStore().trayRead(store => store.wakes()),
}
const unknown: TrayStatus = { state: 'unknown' }
const active: TrayStatus = { state: 'active' }
const resolved: TrayStatus = { state: 'resolved' }
const legacyReviewUrls = new Set(REVIEW_PATHS.map(p => `/#${p}`))

async function paneStatus(source: Extract<TraySource, { kind: 'question' | 'finished' }>, t: CoreTerminal | undefined, prompt: TrayAuthority['prompt']): Promise<TrayStatus> {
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
    return turn && seen !== null ? (seen >= turn ? resolved : active) : unknown
  }
  const status = coreActivity(t)
  if (status === 'unknown') return unknown
  const advanced = turn !== undefined && (t.turn ?? 0) > turn
  if (created !== undefined && advanced) return resolved
  if (!currentStamp || !comparableStamp) return unknown
  if (status !== 'blocked' && status !== 'error') return advanced || currentStamp > stamp ? resolved : unknown
  if (advanced) return resolved
  // A new native prompt can replace the old one without changing core's state.
  // A generic status message or unrecognized/empty screen cannot prove this.
  if (source.prompt) {
    const current = await prompt(t)
    return !current ? unknown : current === source.prompt ? active : resolved
  }
  return currentStamp === stamp ? active : unknown
}

// The transport authenticates tracked sources and their device scope first.
// Create one resolver per request: a tray full of matching items shares reads.
export function createTrayResolver(deps: TrayAuthority = authority) {
  let summary: Promise<TrayStatus> | undefined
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
  return async (source: TraySource | LegacyTrayItem): Promise<TrayStatus> => {
    try {
      if ('tag' in source) {
        // Private legacy notifications had a redacted home URL. The exact
        // grouped tag identifies the summary, but pane tags never said its kind.
        if (source.tag !== 'pm-decisions') return unknown
        if (source.url === '/') {
          const status = await decisionStatus()
          return status.state === 'summary' ? { ...status, private: true } : status
        }
        return legacyReviewUrls.has(source.url) ? await decisionStatus() : unknown
      }
      switch (source.kind) {
        case 'decisions': return await decisionStatus()
        case 'question': case 'finished': return await paneStatus(source, deps.core(source.key), prompt)
        case 'wake': {
          const all = await (wakes ??= deps.wakes())
          const wake = all.find(w => w.id === source.occurrence && w.coordinator === source.key)
          if (!wake) return unknown
          if (wake.ackedAt !== undefined || all.some(w => w.coordinator === source.key && w.createdAt > wake.createdAt &&
            (w.ackedAt !== undefined || w.ended === 'unanswered'))) return resolved
          return wake.ended === 'unanswered' ? active : unknown
        }
        case 'stall': case 'plan': case 'needs-human': {
          let pending = tasks.get(source.key)
          if (!pending) { pending = deps.task(source.key); tasks.set(source.key, pending) }
          const task = await pending
          if (!task || task.id !== source.key) return unknown
          if (source.kind === 'stall') return task.stall && stallOccurrence(task, task.stall) === source.occurrence ? active : resolved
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
