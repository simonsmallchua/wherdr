import { expect, it } from 'vitest'
import { chatSince } from '../server/utils/chatSince'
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
  // The result of a call on an older page is on a newer one.
  expect(all!.map(i => i.toolPending)).toEqual([false, false, false, false, false, true])
  // A page that cannot be read, or that leads nowhere.
  expect(await chatSince(read, 5000)).toBeNull()
  pages[100] = { items: [row(12)], start: 100 }
  expect(await chatSince(read, 5000)).toBeNull()
  // The conversation's start is far enough.
  pages[100] = { items: [row(12)], start: 0 }
  expect(await chatSince(read, 5000)).toHaveLength(5)
})
