// What the user did with a card in an agent's conversation (Apply, Cancel, a
// failed apply), told to that agent as a short message so it goes on by itself:
// typed into its terminal when it runs, else kept: for its next start's first message, or
// until it answers again (tellKeptNotes).
import { programRuns, type CoreTerminal } from '../../shared/coreInventory'
import { cardNote } from '../../shared/uiActions'
import type { CoreAdminDeps } from './coreCreate'
import { mayHaveReached } from './coreHeld'
import { isStarting, noteTurn } from './pmCoordinator'
import type { CoordinatorRecord, PmStore } from './pmStore'
import { typingInto } from './terminalTurns'

export const CARD_NOTES_KEPT = 20

export async function tellCardOutcome(deps: Pick<CoreAdminDeps, 'call'> & { store: PmStore }, key: string, outcome: string) {
  const c = await deps.store.coordinator(key)
  if (!c) return
  const text = cardNote(outcome)
  const live = !!c.terminal && await deps.call<CoreTerminal>('terminal.get', { terminal: c.terminal }, 3000).then(programRuns, () => false)
  // One that may have arrived is not said again.
  if (live && await deps.call('terminal.send', { terminal: c.terminal, text }, 30000).then(() => true, mayHaveReached)) {
    // Its turn now follows the user's click: it may propose the next card, never
    // act on the user's yes (a Cancel is no yes; Apply already made the change).
    // Not saved: the outcome was told all the same.
    await noteTurn(deps.store, key, 'card', text).catch(() => {})
    return
  }
  await deps.store.updateCoordinator(key, f => f && { ...f, cardNotes: [...(f.cardNotes ?? []), outcome].slice(-CARD_NOTES_KEPT) })
}

// Every tick: what was kept because herdr-core did not answer, or refused it, is told to an agent that runs, once it is at rest.
export async function tellKeptNotes(deps: Pick<CoreAdminDeps, 'call'> & { store: PmStore }) {
  for (const c of await deps.store.coordinators()) {
    const { project: key, terminal, cardNotes } = c
    if (!cardNotes?.length || !terminal || c.undelivered?.queued || isStarting(key) || typingInto(terminal)) continue
    const t = await deps.call<CoreTerminal>('terminal.get', { terminal }, 3000).catch(() => null)
    const status = typeof t?.status === 'string' ? t.status : t?.status?.state
    if (!programRuns(t) || (status !== 'idle' && status !== 'done')) continue
    const text = cardNote(`on your cards: ${cardNotes.join('; ')}`)
    // One that may have arrived is not said a third time.
    if (!(await deps.call('terminal.send', { terminal, text }, 30000).then(() => true, mayHaveReached))) continue
    await deps.store.updateCoordinator(key, (f) => {
      if (!f) return null
      const { cardNotes: now, ...rest } = f, left = now?.filter(x => !cardNotes.includes(x))
      return { ...rest, ...(left?.length ? { cardNotes: left } : {}) }
    })
    await noteTurn(deps.store, key, 'card', text).catch(() => {})
  }
}

// The next start's first message: what the user did with its cards since
// (startCoordinator drops them once it runs).
export const cardNotesMessage = (c?: Pick<CoordinatorRecord, 'cardNotes'> | null) =>
  c?.cardNotes?.length ? [cardNote(`since your last conversation, on your cards: ${c.cardNotes.join('; ')}`)] : []
