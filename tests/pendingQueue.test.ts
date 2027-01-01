// Waiting messages show in sending order, whatever their source (WHR-545).
import { describe, expect, it } from 'vitest'
import { pendingQueue } from '../app/utils/pendingQueue'

describe('waiting messages: sending order', () => {
  it('a choice reply only in Claude\'s queue, then a typed message still in wherdr\'s records: the reply on top', () => {
    const reply = '↳ 00:50 Which one do I start?\nThe 7 major bugs'
    const typed = 'and then the minor ones'
    // The reply's wherdr record was pruned once Claude got it: only Claude's queue lists it.
    const mine = [{ id: 'w-2', text: typed, at: Date.parse('2026-01-01T00:01:00Z'), settledAt: Date.parse('2026-01-01T00:01:01Z') }]
    const claude = [{ text: reply, ts: '2026-01-01T00:00:30Z' }, { text: typed, ts: '2026-01-01T00:01:01Z' }]
    const list = pendingQueue({ mine, claude, items: [], screen: null })
    expect(list.map(q => q.raw)).toEqual([reply, typed])
    expect(list.map(q => q.mine)).toEqual([false, true])
  })
})

describe('wherdr\'s own notes in Claude\'s queue (WHR-550)', () => {
  it('a card note and a wake: listed with their kind and text, held in the agent\'s queue', () => {
    const claude = [
      { text: 'From the card: Applied: Autopilot (off → on)', ts: '2026-01-01T00:00:30Z' },
      { text: 'Autopilot: WHR-1, wake w-9\nreasons', ts: '2026-01-01T00:00:40Z' },
    ]
    const list = pendingQueue({ mine: [], claude, items: [], screen: null })
    expect(list.map(q => q.note)).toEqual([{ kind: 'card', text: 'Applied: Autopilot (off → on)' }, { kind: 'autopilot', text: 'WHR-1, wake w-9' }])
    expect(list.every(q => q.inAgentQueue && q.phase === 'queued')).toBe(true)
  })
})

// WHR-801: an earlier message that contains a record's text never hides a
// record the server did not take: refused, held, or a short answer an earlier message starts with.
describe('a record not delivered stays shown', () => {
  const at = Date.parse('2026-01-01T00:00:05Z')
  const items = (text: string) => [{ role: 'user' as const, text, ts: '2026-01-01T00:00:00Z' }]
  const ids = (q: Parameters<typeof pendingQueue>[0]['mine'][number], earlier: string) =>
    pendingQueue({ mine: [q], claude: [], items: items(earlier), screen: null }).map(x => x.id)

  it('refused, held, or a short answer: shown; sent and in the conversation: hidden', () => {
    expect(ids({ id: 'w-1', text: 'the list', at, state: 'failed', local: true }, 'refresh the list')).toEqual(['w-1'])
    expect(ids({ id: 'w-2', text: 'the list', at, state: 'held' }, 'refresh the list')).toEqual(['w-2'])
    expect(ids({ id: 'w-3', text: 'yes', at, state: 'failed', local: true }, 'yes, ship it')).toEqual(['w-3'])
    // The same short answer sent twice, the second refused: shown; only an answer lost on the way may have landed.
    expect(ids({ id: 'w-5', text: 'yes', at, state: 'failed', local: true }, 'yes')).toEqual(['w-5'])
    expect(ids({ id: 'w-6', text: 'yes', at, state: 'failed', local: true, lost: true }, 'yes')).toEqual([])
    expect(ids({ id: 'w-4', text: 'the list', at, state: 'sending' }, 'the list, refreshed')).toEqual(['w-4'])
    expect(ids({ id: 'w-7', text: 'yes', at, state: 'sending' }, 'yes')).toEqual(['w-7'])
  })
})
