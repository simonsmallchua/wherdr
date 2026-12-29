// Rename and read / unread of a terminal on herdr-core. Both are labels, shared with the
// other herdr-core clients (herdr-app's contract): `herdr.title` holds the name somebody
// chose, `herdr.seen` the last finished turn somebody looked at (shared/coreInventory.ts).
import { HerdrError } from './herdr'
import { failure, type CoreInputDeps } from './coreInput'
import { TITLE_LABEL, SEEN_LABEL, seenUpdate, type CoreTerminal } from '../../shared/coreInventory'

function target(deps: CoreInputDeps, id: unknown) {
  const p = typeof id === 'string' ? deps.pane(id) : undefined
  if (!p?.coreAddress) throw new HerdrError('bad_pane', 'Pane not found')
  return p
}

// An empty name removes the label: the automatic name comes back.
export async function coreRename(deps: CoreInputDeps, b: { pane_id?: unknown, label?: unknown }) {
  const p = target(deps, b.pane_id)
  const label = String(b.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
  try {
    await deps.call('terminal.label', { terminal: p.coreAddress, labels: { [TITLE_LABEL]: label } }, 8000)
    return { ok: true, label: label || null }
  } catch (e) { failure(e) } finally { deps.refresh() }
}

function displayedTurn(value: unknown) {
  if (!value || typeof value !== 'object' || !('created' in value) || !('turn' in value)) return
  const { created, turn } = value
  if (typeof created === 'number' && Number.isSafeInteger(created) && created > 0 &&
    typeof turn === 'number' && Number.isSafeInteger(turn) && turn > 0) return { created, turn }
}

// Explicit read/unread uses the current turn. An automatic read can credit only
// the finished turn actually shown by the client, even if core advanced since.
export async function coreSeen(deps: CoreInputDeps, b: { pane_id?: unknown, read?: unknown, displayed?: unknown }) {
  const p = target(deps, b.pane_id)
  const read = b.read !== false
  const displayed = displayedTurn(b.displayed)
  if ('displayed' in b && (!read || !displayed)) return { ok: true, changed: false }
  try {
    const t = await deps.call<CoreTerminal>('terminal.get', { terminal: p.coreAddress }, 8000)
    if (displayed && (t.created_ms !== displayed.created || typeof t.turn !== 'number' || !Number.isSafeInteger(t.turn) || t.turn < displayed.turn))
      return { ok: true, changed: false }
    const value = seenUpdate(displayed ? { turn: displayed.turn, labels: t.labels } : t, read)
    if (value !== null) await deps.call('terminal.label', { terminal: p.coreAddress, labels: { [SEEN_LABEL]: value } }, 8000)
    return { ok: true, changed: value !== null }
  } catch (e) { failure(e) } finally { deps.refresh() }
}
