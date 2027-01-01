// A waiting message only tells what the app knows (WHR-471): held in Claude's
// own queue until it takes it, otherwise "sent" once acknowledged,
// never "read by the agent".
import { describe, expect, it } from 'vitest'
import { inputShown, pendingLabel, pendingQueue } from '../app/utils/pendingQueue'
import type { ClaudeScreen } from '../shared/types'
import { fieldHolds } from '../shared/queuedMatch'

const ONE = 'first queued note, please answer with ONE'
const TWO = 'second queued note, please answer with TWO'
const mine = [
  { id: 'a', text: ONE, at: 1000, settledAt: 1100 },
  { id: 'b', text: TWO, at: 2000, settledAt: 2100 },
]
const queue = [{ text: ONE, ts: '2026-01-01T00:00:01Z' }, { text: TWO, ts: '2026-01-01T00:00:02Z' }]
// A screen that misreads the last queued message as the one sent.
const misread: ClaudeScreen = { shell: null, sent: TWO, queued: [] }

describe('waiting message: in the agent\'s queue or taken', () => {
  it('in Claude\'s transcript queue: held there, never "sent", whatever the screen says', () => {
    const list = pendingQueue({ mine, claude: queue, items: [], screen: misread })
    expect(list.map(q => [q.id, q.phase, q.inAgentQueue])).toEqual([['a', 'queued', true], ['b', 'queued', true]])
    expect(list.map(q => pendingLabel(q, 'working', 'claude'))).toEqual([
      { kind: 'agent-queue', agent: 'claude' }, { kind: 'agent-queue', agent: 'claude' }])
  })

  it('taken (gone from the queue, not in the transcript yet): sent, never "read"', () => {
    const list = pendingQueue({ mine, claude: [], items: [], screen: misread })
    expect(list.map(q => q.phase)).toEqual(['sent', 'sent'])
    expect(pendingLabel(list[1]!, 'working', 'claude')).toEqual({ kind: 'sent' })
  })

  it('send answered while the agent works, not in its queue nor the transcript: sent, even with no screen', () => {
    const [q] = pendingQueue({ mine: [mine[0]!], claude: [], items: [], screen: null })
    expect(pendingLabel(q!, 'working', 'claude')).toEqual({ kind: 'sent' })
  })

  it('send answered, agent idle, not in the transcript yet: sent', () => {
    const list = pendingQueue({ mine, claude: [], items: [], screen: null, idle: true })
    expect(list.map(q => pendingLabel(q, 'sending', 'claude'))).toEqual([{ kind: 'sent' }, { kind: 'sent' }])
  })

  it('in the transcript as a user turn: no longer waiting', () => {
    const items = [{ role: 'user' as const, text: ONE, ts: '2026-01-01T00:00:03Z' }, { role: 'user' as const, text: TWO, ts: '2026-01-01T00:00:03Z' }]
    expect(pendingQueue({ mine, claude: [], items, screen: null })).toEqual([])
  })

  it('a photo message in the transcript is sent, whatever form its photo took; even with a copy in Claude\'s field', () => {
    const core = '/home/user/.local/state/herdr-core/default/files/t1/2026-11-15T15-00-18-537Z-deeecd.jpg'
    const msg = { id: 'p', text: `margin missing\n${core}`, at: Date.parse('2026-01-01T00:00:00Z'), settledAt: 1 }
    const said = (text: string, images = 0) => [{ role: 'user' as const, text, images, ts: '2026-01-01T00:00:05Z' }]
    for (const items of [said('margin missing', 1), said(`margin missing\n${core}`), said(`margin missing\n~/.local/state/herdr-core/default/files/t1/${core.split('/').pop()}`)]) {
      expect(pendingQueue({ mine: [msg], claude: [], items, screen: null, idle: true, input: '[Image #3] margin missing' })).toEqual([])
    }
    expect(pendingQueue({ mine: [msg], claude: [], items: said('another message'), screen: null, idle: true })).toHaveLength(1)
  })

  it('Claude\'s own entries (typed on the computer) are in its queue too', () => {
    const [q] = pendingQueue({ mine: [], claude: [queue[0]!], items: [], screen: null })
    expect(q).toMatchObject({ id: expect.stringMatching(/^cc-/), phase: 'queued', inAgentQueue: true })
  })

  it('not delivered yet, or agent idle: not in its queue', () => {
    const sending = pendingQueue({ mine: [{ id: 'c', text: ONE, at: 1000, state: 'sending' as const }], claude: queue, items: [], screen: null })
    expect(sending[0]).toMatchObject({ phase: 'queued', state: 'sending' })
    expect(sending[0]!.inAgentQueue).toBeUndefined()
    // Idle: Claude has emptied its queue; the message typed at once is being read.
    const idle = pendingQueue({ mine, claude: queue, items: [], screen: null, idle: true })
    expect(idle.map(q => [q.phase, q.inAgentQueue])).toEqual([['sent', undefined], ['sent', undefined]])
  })
})

describe('label of a waiting message', () => {
  const held = { phase: 'queued' as const, state: null, inAgentQueue: true }
  const plain = { phase: 'queued' as const, state: null }
  it.each([
    // Answered while the agent works, not in its queue nor the transcript yet: unconfirmed.
    [plain, 'working', { kind: 'sending' }],
    [{ ...plain, state: 'held' as const }, 'working', { kind: 'queued' }],
    [plain, 'sending', { kind: 'sending' }],
    [{ ...plain, state: 'sending' as const }, 'working', { kind: 'sending' }],
    [held, 'working', { kind: 'agent-queue', agent: 'claude' }],
    [held, 'question', { kind: 'question' }],
    [held, 'stopped', { kind: 'stopped' }],
    [{ phase: 'sent' as const, state: null }, 'working', { kind: 'sent' }],
    [{ phase: 'sent' as const, state: null, inAgentQueue: true }, 'working', { kind: 'agent-queue', agent: 'claude' }],
  ] as const)('%o while %s', (q, waitFor, label) => {
    expect(pendingLabel(q, waitFor, 'claude')).toEqual(label)
  })
})

describe('message left in Claude\'s input field', () => {
  const PHOTO = '/home/user/.cache/herdr-web/uploads/a.jpg'
  const MSG = `${PHOTO}\nwhat is wrong here?`
  // Claude Code shows the photo line as "[Image #N]".
  const FIELD = '[Image #120] what is wrong here?'
  const sent = { id: 'w-a', text: MSG, at: 1000, settledAt: 1100 }

  it('waiting there: one bubble, never "read", even once the agent is idle', () => {
    const list = pendingQueue({ mine: [sent], claude: [], items: [], screen: null, idle: true, input: FIELD })
    expect(list.map(q => [q.phase, q.inInput])).toEqual([['queued', true]])
    // The server still presses Enter on it: sending; done and still there: not sent.
    expect(pendingLabel(list[0]!, 'sending', 'claude', true)).toEqual({ kind: 'sending' })
    expect(pendingLabel(list[0]!, 'sending', 'claude', false)).toEqual({ kind: 'input' })
    // The field's own "Not sent" bubble is not shown a second time.
    expect(inputShown(list, FIELD)).toBe(true)
  })

  it('its photos left out when matching: two photos, one "[Image #N]" in the field, still one bubble', () => {
    const two = { ...sent, text: `${PHOTO}\n${PHOTO.replace('a.jpg', 'b.jpg')}\nwhat is wrong here?` }
    const field = '[Image #952]what is   wrong here?'
    const list = pendingQueue({ mine: [two], claude: [], items: [], screen: null, input: field })
    expect(list.map(q => [q.phase, q.inInput])).toEqual([['queued', true]])
    expect(inputShown(list, field)).toBe(true)
    // Photos alone are still told apart by their tags.
    expect(fieldHolds('what is wrong here?', PHOTO, true, true)).toBe(false)
    // Other text left in the field: its own "Not sent" bubble, with Send now.
    expect(inputShown(list, 'something else')).toBe(false)
  })

  it('a photo Claude left in its field as a path, not "[Image #N]": still one bubble', () => {
    const core = '/home/user/.local/state/herdr-core/default/files/t1/2026-11-15T15-00-18-537Z-deeecd.jpg'
    const msg = { ...sent, text: `what changed?\n${core}` }
    for (const field of [`what changed? ${core}`, 'what changed? ~/.local/state/herdr-core/default/files/t1/2026-11-15T15-00-18-537Z-deeecd.jpg', `${PHOTO} what is wrong here?`]) {
      const one = field.startsWith(PHOTO) ? sent : msg
      const list = pendingQueue({ mine: [one], claude: [], items: [], screen: null, idle: true, input: field })
      expect(list.map(q => [q.phase, q.inInput])).toEqual([['queued', true]])
      expect(inputShown(list, field)).toBe(true)
    }
    // Another photo's path with other text: not ours.
    expect(fieldHolds(`something else ${PHOTO}`, MSG, true, true)).toBe(false)
  })

  it('a long multi-line message Claude shows as "[Pasted text #N +K lines]": waiting there too', () => {
    const long = `${PHOTO}\n${Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')}`
    const field = '[Image #3] [Pasted text #1 +29 lines]'
    const list = pendingQueue({ mine: [{ ...sent, text: long }], claude: [], items: [], screen: null, idle: true, input: field })
    expect(list.map(q => [q.phase, q.inInput])).toEqual([['queued', true]])
    expect(inputShown(list, field)).toBe(true)
    // Text only: the field is the stand-in alone.
    expect(fieldHolds('[Pasted text #1 +29 lines]', long.split('\n').slice(1).join('\n'), true)).toBe(true)
    // A one-line message is never a paste stand-in.
    expect(fieldHolds('[Pasted text #1 +29 lines]', 'one line')).toBe(false)
  })

  it('refused by the server (not_submitted) but still in the field: one bubble, the field\'s Send now / Clear', () => {
    const list = pendingQueue({ mine: [{ id: 'w-a', text: MSG, at: 1000, state: 'failed', local: true }], claude: [], items: [], screen: null, input: FIELD })
    expect(list.map(q => [q.state, q.inInput])).toEqual([['failed', true]])
    expect(inputShown(list, FIELD)).toBe(true)
  })

  it('delivered: the field is empty, read by the agent', () => {
    const list = pendingQueue({ mine: [sent], claude: [], items: [], screen: null, idle: true, input: null })
    expect(list.map(q => [q.phase, q.inInput])).toEqual([['sent', undefined]])
  })

  it('a second message while the first waits there: refused, not merged; the field bubble stays for the rest', () => {
    // The server refuses to type it into the busy field (see coreSend): "Not sent" here.
    const second = { id: 'w-b', text: 'and this?', at: 2000, state: 'failed' as const, local: true }
    const list = pendingQueue({ mine: [sent, second], claude: [], items: [], screen: null, idle: true, input: FIELD })
    expect(list.map(q => [q.id, q.phase, q.inInput, q.state])).toEqual([['w-a', 'queued', true, null], ['w-b', 'queued', undefined, 'failed']])
    // Someone else's text glued after ours in the field: the field keeps its own bubble.
    expect(inputShown(list, `${FIELD} and more`)).toBe(false)
  })

  it('still being sent (the server waits to submit it): no "Not sent" bubble of the field yet', () => {
    const list = pendingQueue({ mine: [{ ...sent, state: 'sending' as const }], claude: [], items: [], screen: null, idle: true, input: FIELD })
    expect(pendingLabel(list[0]!, 'sending', 'claude')).toEqual({ kind: 'sending' })
    expect(inputShown(list, FIELD)).toBe(true)
  })
})
