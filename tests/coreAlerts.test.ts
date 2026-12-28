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
