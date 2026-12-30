import { lostToRestart } from './coreInventory'
import { maskCreds } from './paneTitle'
import { waitOf } from './pm/run'
import type { Pane } from './types'

export interface AgentWaiting {
  kind: 'ci' | 'review' | 'dependency' | 'event'
  since: number
  expiresAt: number
  detail?: string
}

const WAIT_LABEL = 'wherdr.wait'
const MAX_LEASE_MS = 24 * 60 * 60_000
const MAX_LABEL_LENGTH = 4096
const MAX_DETAIL_LENGTH = 160
const nonnegativeInteger = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

export const currentAgentWait = (wait: AgentWaiting | undefined, now: number): AgentWaiting | undefined =>
  wait && wait.since <= now && now < wait.expiresAt ? wait : undefined

export function paneCanWait(pane: Pane): boolean {
  return (pane.status === 'idle' || pane.status === 'done')
    && !(pane.prompt || pane.pendingPrompt || pane.wait || pane.error || pane.usageLimit
      || pane.stopped || pane.leaving || pane.lostToRestart || pane.restart || pane.installing || pane.sending
      || pane.screen?.kind === 'trust' || pane.screen?.kind === 'login')
}

interface WaitTerminal {
  labels?: Record<string, string>
  state?: string | null
  reason?: string | null
  status?: string | { state?: string } | null
  turn?: number
}

export function terminalCanWait(term: WaitTerminal | null | undefined): term is WaitTerminal {
  if (term?.state !== 'live' || lostToRestart(term) || waitOf(term)) return false
  const status = typeof term.status === 'string' ? term.status : term.status?.state
  return status === 'idle' || status === 'done'
}

// A producer parks for one completed turn: write its current turn when idle or the
// next turn when working, and clear the label when the external event concludes.
// "done" is a conversational status; a finished or lost terminal isn't parked.
export function explicitAgentWait(term: WaitTerminal | null | undefined, now: number): AgentWaiting | undefined {
  const raw = term?.labels?.[WAIT_LABEL]
  if (typeof raw !== 'string' || !raw || raw.length > MAX_LABEL_LENGTH || !terminalCanWait(term) || !nonnegativeInteger(term.turn)) return
  let data: unknown
  try { data = JSON.parse(raw) } catch { return }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return
  const { kind, since, expiresAt, turn, detail } = data as Record<string, unknown>
  if (kind !== 'ci' && kind !== 'review' && kind !== 'dependency' && kind !== 'event') return
  if (turn !== term.turn || !nonnegativeInteger(since) || !nonnegativeInteger(expiresAt)
    || since > now || expiresAt <= now || expiresAt - since > MAX_LEASE_MS) return
  // Keep the signal if its optional user-facing reason isn't safe to show.
  const reason = typeof detail === 'string' && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(detail) ? detail.trim() : ''
  return { kind, since, expiresAt, ...(reason && reason.length <= MAX_DETAIL_LENGTH ? { detail: maskCreds(reason) } : {}) }
}
