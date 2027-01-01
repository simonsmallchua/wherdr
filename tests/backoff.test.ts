import { afterEach, describe, expect, it, vi } from 'vitest'
import { backoff } from '../app/utils/backoff'

// Reconnect delays double up to a cap, scaled by a random 0.5–1.5 so devices
// cut by the same restart do not all knock at once.
describe('backoff', () => {
  afterEach(() => vi.restoreAllMocks())

  it('doubles up to the cap, then spreads it by ±50 %', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    expect([0, 1, 2, 3, 4, 5].map(n => backoff(500, 8000, n))).toEqual([500, 1000, 2000, 4000, 8000, 8000])
    vi.spyOn(Math, 'random').mockReturnValue(0)
    expect(backoff(400, 6000, 1)).toBe(400)
    vi.spyOn(Math, 'random').mockReturnValue(0.99)
    expect(backoff(400, 6000, 9)).toBeCloseTo(8940)
  })
})
