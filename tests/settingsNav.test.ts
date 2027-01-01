import { describe, expect, it } from 'vitest'
import { settingsBack } from '../app/utils/settingsNav'

describe('Back from Settings on a computer', () => {
  it('goes back to the original view (agent, tab, home)', () => {
    expect(settingsBack('/a/w1:p1')).toBe('history')
    expect(settingsBack('/t/w1:t2?pane=w1:p3')).toBe('history')
    expect(settingsBack('/')).toBe('history')
  })
  it('goes home without a known original view', () => {
    expect(settingsBack(undefined)).toBe('home')
    expect(settingsBack(null)).toBe('home')
    expect(settingsBack('/settings')).toBe('home')
    expect(settingsBack('https://elsewhere.example/')).toBe('home')
  })
})
