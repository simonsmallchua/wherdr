import { expect, it, vi } from 'vitest'
import { createCoreAlerts } from '../server/utils/coreAlerts'
import type { CoreTerminal } from '../shared/coreInventory'

it('attaches core occurrence markers and allows another question after a real same-turn state edge', async () => {
  vi.useFakeTimers()
  try {
    const address = 'host-a/t1', send = vi.fn()
    const before: CoreTerminal = { address, cwd: '/demo', state: 'live', status: { state: 'working' }, turn: 4, status_ms: 100, created_ms: 10 }
    let current = { ...before, status: { state: 'blocked', msg: 'Generic OSC status' }, status_ms: 200 }
    const a = createCoreAlerts({ settleMs: 10, current: () => current, send })
    a.onEvent({ type: 'status', terminal: address }, before, current)
    await vi.advanceTimersByTimeAsync(10)
    expect(send).toHaveBeenCalledExactlyOnceWith(address, 'needs-you', 0, { kind: 'question', key: address, turn: 4, stamp: 200, created: 10 })

    const working = { ...before, status_ms: 300 }
    a.onEvent({ type: 'status', terminal: address }, current, working)
    current = { ...current, status_ms: 400 }
    a.onEvent({ type: 'status', terminal: address }, working, current)
    await vi.advanceTimersByTimeAsync(10)
    expect(send).toHaveBeenNthCalledWith(2, address, 'needs-you', expect.any(Number), { kind: 'question', key: address, turn: 4, stamp: 400, created: 10 })
  } finally { vi.useRealTimers() }
})

it('pairs the finish with its live turn event, not a newer terminal from a snapshot', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(150)
    const address = 't1', send = vi.fn()
    const idle: CoreTerminal = { address, cwd: '/demo', state: 'live', status: { state: 'idle' }, turn: 4, status_ms: 100, created_ms: 10 }
    const working = { ...idle, status: { state: 'working' }, status_ms: 150 }
    const done = { ...idle, status: { state: 'done' }, status_ms: 200 }
    let current = working
    const a = createCoreAlerts({ settleMs: 10, current: () => current, send })
    a.onEvent({ type: 'status', terminal: address }, idle, working)
    current = done
    a.onEvent({ type: 'status', terminal: address }, working, done)
    current = { ...done, turn: 5, status_ms: 201 }
    a.onEvent({ type: 'turn', terminal: address }, done, current)
    await vi.advanceTimersByTimeAsync(10)
    expect(send).toHaveBeenCalledExactlyOnceWith(address, 'finished', 150, { kind: 'finished', key: address, turn: 5, stamp: 201, created: 10 })

    const nextWorking = { ...working, turn: 5, status_ms: 300 }
    const nextDone = { ...done, turn: 5, status_ms: 350 }
    a.onEvent({ type: 'status', terminal: address }, current, nextWorking)
    a.onEvent({ type: 'status', terminal: address }, nextWorking, nextDone)
    current = { ...nextDone, turn: 6, status_ms: 400, created_ms: 375 }
    await vi.advanceTimersByTimeAsync(10)
    expect(send).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})

it('delivers a confirmed successor in the same blocked turn once, without treating unconfirmed screens as replacements', async () => {
  vi.useFakeTimers()
  try {
    const address = 'host-a/t1', send = vi.fn()
    const before: CoreTerminal = { address, cwd: '/demo', state: 'live', status: { state: 'working' }, turn: 4, status_ms: 100, created_ms: 10 }
    const current = { ...before, status: { state: 'blocked', msg: 'Generic OSC status' }, status_ms: 200 }
    let screen: string | undefined = 'prompt-a'
    const a = createCoreAlerts({ settleMs: 10, current: () => current, prompt: async () => screen, send })
    a.onEvent({ type: 'status', terminal: address }, before, current)
    await vi.advanceTimersByTimeAsync(10)
    expect(send.mock.calls[0]?.[3]).toEqual({ kind: 'question', key: address, turn: 4, stamp: 200, created: 10, prompt: 'prompt-a' })

    for (const unconfirmed of [undefined, 'prompt-a']) {
      screen = unconfirmed
      await a.observePrompt(current, 'prompt-b')
      expect(send).toHaveBeenCalledTimes(1)
    }

    screen = 'prompt-b'
    await a.observePrompt(current, 'prompt-b')
    await a.observePrompt(current, 'prompt-b')
    screen = 'prompt-a'
    await a.observePrompt(current, 'prompt-a')
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]?.[3]).toEqual({ kind: 'question', key: address, turn: 4, stamp: 200, created: 10, prompt: 'prompt-b' })
  } finally { vi.useRealTimers() }
})

it('does not deliver a successor when the generation changes before screen confirmation', async () => {
  const address = 't1', send = vi.fn()
  let current: CoreTerminal = { address, cwd: '/demo', state: 'live', status: { state: 'blocked' }, turn: 4, status_ms: 200, created_ms: 10 }
  let screen = Promise.withResolvers<string>()
  const a = createCoreAlerts({ settleMs: 10, current: () => current, prompt: () => screen.promise, send })
  const baseline = a.observePrompt(current, 'prompt-a')
  screen.resolve('prompt-a')
  await baseline
  screen = Promise.withResolvers<string>()
  const replacement = a.observePrompt(current, 'prompt-b')
  current = { ...current, created_ms: 20 }
  screen.resolve('prompt-b')
  await replacement
  expect(send).not.toHaveBeenCalled()
})

it('does not infer a successor from the first native screen after a generic blocked alert', async () => {
  vi.useFakeTimers()
  try {
    const address = 't1', send = vi.fn()
    const before: CoreTerminal = { address, cwd: '/demo', state: 'live', status: { state: 'working' }, turn: 4, status_ms: 100, created_ms: 10 }
    const current = { ...before, status: { state: 'blocked' }, status_ms: 200 }
    let screen: string | undefined
    const a = createCoreAlerts({ settleMs: 10, current: () => current, prompt: async () => screen, send })
    a.onEvent({ type: 'status', terminal: address }, before, current)
    await vi.advanceTimersByTimeAsync(10)
    screen = 'first-confirmed-prompt'
    await a.observePrompt(current, screen)
    expect(send).toHaveBeenCalledExactlyOnceWith(address, 'needs-you', 0, { kind: 'question', key: address, turn: 4, stamp: 200, created: 10 })
  } finally { vi.useRealTimers() }
})

it('associates a finished detail with the witnessed work interval only after its turn advances', () => {
  const address = 't1'
  const initial: CoreTerminal = { address, cwd: '/demo', state: 'live', status: { state: 'idle' }, turn: 2, status_ms: 100, created_ms: 10 }
  let current = initial
  const a = createCoreAlerts({ settleMs: 10, current: () => current, send: vi.fn() })
  const enter = (type: string, next: CoreTerminal) => {
    const before = current
    current = next
    a.onEvent({ type, terminal: address }, before, next)
  }
  expect(a.finishedWindow(current)).toBeUndefined()
  enter('status', { ...current, status: { state: 'working' }, status_ms: 200 })
  enter('status', { ...current, status: { state: 'blocked' }, status_ms: 300 })
  enter('status', { ...current, status: { state: 'working' }, status_ms: 400 })
  enter('status', { ...current, status: { state: 'done' }, status_ms: 500 })
  expect(a.finishedWindow(current)).toBeUndefined()
  enter('turn', { ...current, turn: 3, status_ms: 505 })
  const shown = { created: 10, turn: 3, startedAt: 200, finishedAt: 500 }
  expect(a.finishedWindow(current)).toEqual(shown)
  enter('status', { ...current, status: { state: 'working' }, status_ms: 550 })
  expect(a.finishedWindow(current)).toEqual(shown)
  enter('status', { ...current, status: { state: 'done' }, status_ms: 570 })
  enter('turn', { ...current, turn: 4, status_ms: 575 })
  expect(a.finishedWindow(current)).toEqual({ created: 10, turn: 4, startedAt: 550, finishedAt: 570 })
  a.stop()
  expect(a.finishedWindow(current)).toBeUndefined()

  enter('status', { ...current, status: { state: 'working' }, status_ms: 600 })
  enter('turn', { ...current, turn: 5, status_ms: 700 })
  enter('status', { ...current, status: { state: 'done' }, status_ms: 800 })
  expect(a.finishedWindow(current)).toBeUndefined()
  a.stop()
})

it('preserves only compatible completed windows across a missed-event snapshot', () => {
  const address = 't1'
  let current: CoreTerminal = { address, cwd: '/demo', state: 'live', status: { state: 'working' }, turn: 1, status_ms: 200, created_ms: 10 }
  const a = createCoreAlerts({ settleMs: 10, current: () => current, send: vi.fn() })
  const enter = (type: string, next: Partial<CoreTerminal>) => {
    const before = current
    current = { ...before, ...next }
    a.onEvent({ type, terminal: address }, before, current)
  }
  enter('status', { status: { state: 'done' }, status_ms: 500 })
  enter('turn', { turn: 2, status_ms: 505 })
  enter('status', { status: { state: 'working' }, status_ms: 600 })
  current = { ...current, status_ms: 590 }
  a.resync(() => current)
  expect(a.finishedWindow(current)).toEqual({ created: 10, turn: 2, startedAt: 200, finishedAt: 500 })
  expect(a.finishedOccurrence(current, 505)).toBe(true)
  expect(a.finishedOccurrence(current, 600)).toBe(false)

  const seenTurn = current
  enter('turn', { turn: 3, status_ms: 700 })
  expect(a.finishedWindow(current)).toBeUndefined()
  // An earlier turn reported again must not revive its invalidated evidence.
  a.resync(() => seenTurn)
  expect(a.finishedWindow(seenTurn)).toBeUndefined()

  current = { ...seenTurn, status_ms: 800 }
  enter('status', { status: { state: 'done' }, status_ms: 900 })
  enter('turn', { turn: 3, status_ms: 905 })
  const completed = current
  a.resync(() => ({ ...completed, created_ms: 20 }))
  expect(a.finishedWindow(completed)).toBeUndefined()
  a.stop()
})

it('can witness the end of work already in progress in the opening snapshot', () => {
  const address = 't1'
  const before: CoreTerminal = { address, cwd: '/demo', state: 'live', status: { state: 'working' }, turn: 2, status_ms: 200, created_ms: 10 }
  let current = { ...before, status: { state: 'done' }, status_ms: 500 }
  const a = createCoreAlerts({ settleMs: 10, current: () => current, send: vi.fn() })
  a.onEvent({ type: 'status', terminal: address }, before, current)
  const ready = current
  current = { ...current, turn: 3, status_ms: 505 }
  a.onEvent({ type: 'turn', terminal: address }, ready, current)
  expect(a.finishedWindow(current)).toEqual({ created: 10, turn: 3, startedAt: 200, finishedAt: 500 })
  a.stop()
})

// Core raises the turn just after it reports the question, and stamps it again.
const asking = () => {
  const address = 'host-a/t1', send = vi.fn()
  let current: CoreTerminal
  const a = createCoreAlerts({ settleMs: 10, current: () => current, send })
  const enter = (type: string, next: Partial<CoreTerminal>) => {
    const before = current
    current = { ...before, ...next }
    a.onEvent({ type, terminal: address }, before, current)
  }
  const start = (turn: number) => {
    current = { address, cwd: '/demo', state: 'live', status: { state: 'idle' }, turn, status_ms: 50, created_ms: 10 }
    enter('status', { status: { state: 'working' }, status_ms: 100 })
  }
  const question = (turn: number, stamp: number) => ({ kind: 'question', key: address, turn, stamp, created: 10 })
  return { address, send, enter, start, question }
}

it.each([0, 305])('alerts once for a question whose turn rises from %i as it is asked', async (turn) => {
  vi.useFakeTimers()
  try {
    const { address, send, enter, start, question } = asking()
    start(turn)
    enter('status', { status: { state: 'blocked' }, status_ms: 200 })
    enter('turn', { turn: turn + 1, status_ms: 201 })
    await vi.advanceTimersByTimeAsync(100)
    expect(send).toHaveBeenCalledExactlyOnceWith(address, 'needs-you', expect.any(Number), question(turn + 1, 201))
  } finally { vi.useRealTimers() }
})

it('sends nothing for a question answered before the settle, whether or not its turn rose', async () => {
  vi.useFakeTimers()
  try {
    for (const rises of [true, false]) {
      const { send, enter, start } = asking()
      start(4)
      enter('status', { status: { state: 'blocked' }, status_ms: 200 })
      if (rises) enter('turn', { turn: 5, status_ms: 201 })
      enter('status', { status: { state: 'working' }, status_ms: 205 })
      await vi.advanceTimersByTimeAsync(100)
      expect(send).not.toHaveBeenCalled()
    }
  } finally { vi.useRealTimers() }
})

it('alerts only for the newer question when the first one is replaced before the settle', async () => {
  vi.useFakeTimers()
  try {
    const { address, send, enter, start, question } = asking()
    start(4)
    enter('status', { status: { state: 'blocked' }, status_ms: 200 })
    enter('turn', { turn: 5, status_ms: 201 })
    await vi.advanceTimersByTimeAsync(5)
    enter('status', { status: { state: 'working' }, status_ms: 210 })
    enter('status', { status: { state: 'blocked' }, status_ms: 220 })
    enter('turn', { turn: 6, status_ms: 221 })
    await vi.advanceTimersByTimeAsync(100)
    expect(send).toHaveBeenCalledExactlyOnceWith(address, 'needs-you', expect.any(Number), question(6, 221))
  } finally { vi.useRealTimers() }
})
