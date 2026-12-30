import type { Card } from '#shared/pm/board'
import type { Pane } from '#shared/types'
import type { TrayView } from '#shared/pushTray'

// A task's question asked in a finished reply: its decision, and the message to find.
export interface AskedReply { view: Extract<TrayView, { kind: 'decision' }>, text: string }

// The board and the pane are read apart, and an agent can ask again: only the
// turn the engine noted is credited. Anything unknown leaves the alert.
export function askedReplyOf(card: Card | null | undefined, pane: Pane | undefined): AskedReply | undefined {
  const key = card?.decisionViews?.agent, asks = card?.asks, turn = pane?.coreFinished?.turn
  if (!key || !asks?.on || !asks.full || pane?.coreAddress !== asks.on.terminal || pane.status === 'working' || pane.status === 'blocked') return
  if (turn === asks.on.turn && turn === pane.coreTurn) return { view: { kind: 'decision', key }, text: asks.full }
}
