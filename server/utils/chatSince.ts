// An agent's conversation read back, page by page, to a moment: what the
// conversation page alone would miss of a long turn (pmCoordinatorRest.ts).
import type { ChatItem, ChatResponse } from '../../shared/types'

const reaches = (items: ChatItem[], since: number) => {
  const first = items.find(i => !Number.isNaN(Date.parse(i.ts ?? '')))
  return !!first && Date.parse(first.ts!) < since
}

/** Its items from the last one before `since` (or its start) to its end; null: not known, a page cannot be read or leads nowhere. */
export async function chatSince(read: (opts: { before?: number }) => Promise<ChatResponse>, since: number): Promise<ChatItem[] | null> {
  const pages: ChatItem[][] = []
  for (let before: number | undefined; ;) {
    const r = await read(before === undefined ? {} : { before })
    if (!r.available || !r.items || r.stale || r.reload) return null
    // A call on an older page has its result, if any, on a newer one: only the newest page says what still runs.
    pages.unshift(before === undefined ? r.items : r.items.map(i => (i.toolPending ? { ...i, toolPending: false } : i)))
    const start = r.start ?? 0
    if (!start || reaches(r.items, since)) return pages.flat()
    if (before !== undefined && (r.cursorKind === 'opaque' ? start === before : start >= before)) return null
    before = start
  }
}
