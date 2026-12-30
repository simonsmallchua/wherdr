import { describe, expect, it } from 'vitest'
import { currentAgentWait, explicitAgentWait } from '../shared/agentWaiting'

const since = 1_800_000_000_000
const maxLease = 24 * 60 * 60_000
const parked = { kind: 'ci', since, expiresAt: since + maxLease, turn: 7 }
const term = (wait: object = parked) => ({ state: 'live', status: { state: 'idle' }, turn: 7, labels: { 'wherdr.wait': JSON.stringify(wait) } })

describe('an explicit external wait', () => {
  it.each(['ci', 'review', 'dependency', 'event'])('accepts a %s lease at its start and expires exactly on time', (kind) => {
    const t = term({ ...parked, kind })
    const wait = explicitAgentWait(t, since)
    expect(wait).toEqual({ kind, since, expiresAt: parked.expiresAt })
    expect(currentAgentWait(wait, since - 1)).toBeUndefined()
    expect(currentAgentWait(wait, parked.expiresAt - 1)).toEqual(wait)
    expect(currentAgentWait(wait, parked.expiresAt)).toBeUndefined()
    expect(explicitAgentWait(t, parked.expiresAt)).toBeUndefined()
  })

  it('fails closed for malformed, future, expired, or mismatched evidence', () => {
    for (const raw of ['', 'ci', '{', '[]', 'null']) {
      expect(explicitAgentWait({ ...term(), labels: { 'wherdr.wait': raw } }, since)).toBeUndefined()
    }
    for (const invalid of [
      { kind: 'idle' }, { since: since + 1 }, { since: -1 }, { since: String(since) }, { since: since - 0.5 },
      { expiresAt: since }, { expiresAt: since + maxLease + 1 }, { expiresAt: Number.MAX_VALUE },
      { turn: undefined }, { turn: '7' }, { turn: 6 }, { turn: 8 },
    ]) expect(explicitAgentWait(term({ ...parked, ...invalid }), since), JSON.stringify(invalid)).toBeUndefined()
    expect(explicitAgentWait({ ...term(), labels: {} }, since)).toBeUndefined()
    expect(explicitAgentWait({ ...term(), turn: undefined }, since)).toBeUndefined()
    expect(explicitAgentWait({ ...term({ ...parked, turn: 0 }), turn: 0 }, since)).toMatchObject({ kind: 'ci' })
  })

  it('masks credentials and omits unsafe optional reasons without dropping the wait', () => {
    expect(explicitAgentWait(term({ ...parked, detail: '  Checks at https://example:secret@host-a/status  ' }), since)?.detail)
      .toBe('Checks at https://…@host-a/status')
    for (const detail of ['', ' ', 'a\nb', 'a\u2028b', 'a\u202eb', '\x1b[1m', 'a'.repeat(161), { text: 'checks' }]) {
      expect(explicitAgentWait(term({ ...parked, detail }), since)).toEqual({ kind: 'ci', since, expiresAt: parked.expiresAt })
    }
  })

  it('requires a live resting agent, even when a PM caller uses a bare status', () => {
    const t = term()
    for (const status of [null, 'working', 'blocked', { state: 'error' }, { state: 'unknown' }]) {
      expect(explicitAgentWait({ ...t, status }, since)).toBeUndefined()
    }
    for (const state of [undefined, 'finished', 'lost']) expect(explicitAgentWait({ ...t, state }, since)).toBeUndefined()
    expect(explicitAgentWait({ ...t, reason: 'stopped_by_restart' }, since)).toBeUndefined()
    expect(explicitAgentWait({ ...t, labels: { ...t.labels, 'wherdr.report': 'blocked:question' } }, since)).toBeUndefined()
    expect(explicitAgentWait({ ...t, status: 'done' }, since)).toMatchObject({ kind: 'ci' })
  })
})
