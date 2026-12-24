// An agent's conversation read back, page by page, to a moment: what the
// conversation page alone would miss of a long turn (pmCoordinatorRest.ts).
import type { ChatItem, ChatResponse } from '../../shared/types'

/** Is its first dated item from before `since`? */
export const startsBefore = (items: ChatItem[], since: number) => {
  const first = items.find(i => !Number.isNaN(Date.parse(i.ts ?? '')))
  return !!first && Date.parse(first.ts!) < since
}

/** Its items from the last one before `since` (or its start) to its end; null: not known, a page cannot be read or leads nowhere. */
export async function chatSince(read: (opts: { before?: number, until: number }) => Promise<ChatResponse>, since: number): Promise<ChatItem[] | null> {
  const pages: ChatItem[][] = []
  for (let before: number | undefined; ;) {
    const r = await read({ until: since, ...(before === undefined ? {} : { before }) })
    if (!r.available || !r.items || r.stale || r.reload) return null
    // Each call's status is its own: a conversation file comes as one page back to `until`, where
    // each result found its call; the pages of the other programs say whether a call still runs.
    pages.unshift(r.items)
    const start = r.start ?? 0
    if (!start || startsBefore(r.items, since)) return pages.flat()
    if (before !== undefined && (r.cursorKind === 'opaque' ? start === before : start >= before)) return null
    before = start
  }
}
