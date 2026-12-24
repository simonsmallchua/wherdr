import { expect, it } from 'vitest'
import { chatSince } from '../server/utils/chatSince'
import { leftOpen } from '../server/utils/pmCoordinatorRest'
import { codexHistoryItems } from '../server/utils/codexDaemon'
import type { ChatItem } from '../shared/types'

const row = (s: number, over: Partial<ChatItem> = {}): ChatItem => ({ role: 'tool', text: 'x', ts: new Date(s * 1000).toISOString(), toolPending: false, ...over })

it('reads back page by page to a moment, or says it does not know', async () => {
  // Older pages by their cursor (undefined: the newest).
  const pages: Record<string, { items: ChatItem[], start: number }> = {
    undefined: { items: [row(30), row(31, { toolPending: true })], start: 200 },
    200: { items: [row(21, { role: 'assistant', text: 'Shall I?' }), row(22, { toolPending: true })], start: 100 },
    100: { items: [row(9), row(12)], start: 50 },
  }
  const asked: (number | undefined)[] = []
  const read = async ({ before }: { before?: number }) => {
    asked.push(before)
    const p = pages[String(before)]
    return p ? { available: true, ...p } : { available: false }
  }
  const all = await chatSince(read, 10_000)
  expect(all!.map(i => Date.parse(i.ts!) / 1000)).toEqual([9, 12, 21, 22, 30, 31])
  expect(asked).toEqual([undefined, 200, 100])
  // Each page says what it knows of its calls.
  expect(all!.map(i => i.toolPending)).toEqual([false, false, false, true, false, true])
  // A page that cannot be read, or that leads nowhere.
  expect(await chatSince(read, 5000)).toBeNull()
  pages[100] = { items: [row(12)], start: 100 }
  expect(await chatSince(read, 5000)).toBeNull()
  // The conversation's start is far enough.
  pages[100] = { items: [row(12)], start: 0 }
  expect(await chatSince(read, 5000)).toHaveLength(5)
})

it('keeps a call that still runs on an older page of Codex\'s history', async () => {
  const entries = Array.from({ length: 101 }, (_, i) => ({ startedAtMs: (20 + i) * 1000, item: { id: `c${i}`, type: 'commandExecution', source: 'agent', command: 'ls', status: i ? 'completed' : 'inProgress' } }))
  const items = codexHistoryItems(entries as never)
  const read = async ({ before }: { before?: number }) => (before === undefined
    ? { available: true, cursorKind: 'opaque' as const, items: items.slice(1), start: 7 }
    : { available: true, cursorKind: 'opaque' as const, items: items.slice(0, 1), start: 0 })
  const all = await chatSince(read, 10_000)
  expect(all!.map(i => i.toolPending).indexOf(true)).toBe(0)
  expect(leftOpen(all!, 10_000)).toBe(true)
})
