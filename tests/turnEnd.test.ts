import { expect, it } from 'vitest'
import { lineDate } from '../server/utils/lineDate'
import { restOf } from '../server/utils/turnEnd'

const at = (n: number) => new Date(n * 1000).toISOString()
const lines = (...l: object[]) => l.map(x => JSON.stringify(x)).join('\n') + '\n'
const rest = (kind: string, ...l: object[]) => restOf(lines(...l), kind, true, 0)

const claude = {
  user: (content: unknown, n = 1, more = {}) => ({ type: 'user', timestamp: at(n), message: { role: 'user', content }, ...more }),
  said: (text: string, n = 2, stop_reason: string | null = 'end_turn', more = {}) => ({ type: 'assistant', timestamp: at(n), message: { stop_reason, content: [{ type: 'text', text }] }, ...more }),
  end: { type: 'system', subtype: 'turn_duration', timestamp: at(3) },
}
const omp = (role: string, text: string, n: number, more = {}) => ({ type: 'message', timestamp: at(n), message: { role, content: [{ type: 'text', text }], ...more } })
const ompTurn = [omp('user', 'go', 1), omp('assistant', 'Done.', 2, { stopReason: 'stop' })]
const proven = { given: [{ text: 'go', at: 1000, images: 0 }], said: [{ text: 'Done.', at: 2000 }] }

it('is at rest with the program\'s own end of a turn, and after it only what means nothing', () => {
  const { user, said, end } = claude
  expect(rest('claude', user('go'), said('Done.'), { type: 'system', subtype: 'stop_hook_summary', timestamp: at(2) }, end, { type: 'last-prompt' }, { type: 'mode' }, { type: 'cost-state' })).toEqual(proven)
  expect(rest('omp', { type: 'title' }, ...ompTurn, { type: 'model_usage', timestamp: at(3) }, { type: 'custom', customType: 'todo_hud_state', timestamp: at(3) })).toEqual(proven)
})

it('is not with anything else after it, or without it', () => {
  const { user, said, end } = claude, ok = [user('go'), said('Done.'), end], timestamp = at(4)
  for (const more of [
    [user('next', 4)], [user('next', 4), said('On it.', 5, null)], [said('On it.', 5)], [{ type: 'queue-operation', operation: 'enqueue', content: 'next', timestamp }],
    [{ type: 'attachment', attachment: { type: 'queued_command', prompt: 'x' }, timestamp }], [{ type: 'system', subtype: 'api_error', timestamp }], [{ type: 'new-kind', timestamp }], [{}],
  ]) expect(rest('claude', ...ok, ...more), JSON.stringify(more)).toBeNull()
  for (const l of [[], [user('go')], [user('go'), said('Done.')], [user('go'), end], [user('go'), said('', 2), end], [user('go'), said('Half', 2, 'max_tokens'), end], [user('go'), said('x', 2, 'stop_sequence', { isApiErrorMessage: true }), end], [said('Old', 0), user('go'), end]])
    expect(rest('claude', ...l), JSON.stringify(l)).toBeNull()
  for (const more of [[omp('user', 'next', 4)], [{ type: 'custom_message', customType: 'pr-monitor', timestamp }], [{ type: 'custom', customType: 'job_result', timestamp }], [{ type: 'custom', customType: 'tool_execution_start', timestamp }]])
    expect(rest('omp', ...ompTurn, ...more), JSON.stringify(more)).toBeNull()
  for (const m of [{ stopReason: 'aborted' }, { stopReason: 'error' }, { stopReason: 'toolUse' }, { stopReason: 'stop', errorMessage: 'x' }, {}]) expect(rest('omp', ompTurn[0]!, omp('assistant', 'Done.', 2, m))).toBeNull()
  expect(rest('omp', ompTurn[0]!, omp('assistant', ' ', 2, { stopReason: 'stop' }))).toBeNull()
  for (const kind of ['pi', 'codex']) expect(rest(kind, ...ompTurn)).toBeNull()
})

it('knows a date only when it is whole, real and past', () => {
  const now = Date.parse('2026-03-01T12:00:00Z')
  expect(lineDate('2026-02-28T12:00:00.123Z', now)).toBe(Date.parse('2026-02-28T12:00:00.123Z'))
  expect(lineDate('2024-02-29T12:00:00Z', now)).toBe(Date.parse('2024-02-29T12:00:00Z'))
  for (const d of ['0', '1', 0, now, undefined, null, '', 'soon', '2026-02-30T12:00:00Z', '2026-02-29T12:00:00.000Z', '2026-13-01T12:00:00Z', '2026-02-28T24:00:00Z', '2026-02-28', '2026-02-28T12:00:00', '2026-02-28T12:00:00+01:00', '2026-03-02T12:00:00Z'])
    expect(lineDate(d, now), String(d)).toBeNull()
})

it('proves nothing with a record, a state or a date since its start that is not known for certain', () => {
  const { user, said, end } = claude, turn = [user('go'), said('Done.'), end], all = lines(...turn)
  expect(restOf(all, 'claude', true, 0)).toEqual(proven)
  for (const text of [`${all}{"type":"us`, `${all}{"type":"us\n`, `${all}7\n`, all.trimEnd()]) expect(restOf(text, 'claude', true, 0), text).toBeNull()
  for (const n of [0, 1, 2]) {
    for (const timestamp of [undefined, 'soon', '0', '2026-02-30T12:00:00Z', at(Date.now())]) {
      const l = turn.map((r, i) => (i === n ? { ...r, timestamp } : r))
      expect(rest('claude', ...l), JSON.stringify(l)).toBeNull()
    }
  }
  // Anywhere before its end.
  for (const odd of [{ type: 'new-kind', timestamp: at(1) }, { type: 'attachment', attachment: { type: 'new' }, timestamp: at(1) }, { type: 'queue-operation', operation: 'new', timestamp: at(1) }, said('x', 1, 'new'), { type: 'pr-link' }, { type: 'title' }])
    expect(rest('claude', odd, ...turn), JSON.stringify(odd)).toBeNull()
  for (const odd of [omp('assistant', 'x', 1, { stopReason: 'new' }), omp('new', 'x', 1), { type: 'custom', customType: 'new', timestamp: at(1) }, { type: 'mode' }]) expect(rest('omp', odd, ...ompTurn), JSON.stringify(odd)).toBeNull()
})

it('looks at the lines since its start, and takes none that contradicts the others', () => {
  const { user, said, end } = claude, turn = [user('go', 101), said('Done.', 102), { ...end, timestamp: at(103) }], since = 100_000
  const old = [user('old', 1), said('Which one?', 2), end]
  const of = (whole: boolean, ...l: object[]) => restOf(lines(...l), 'claude', whole, since)
  expect(of(false, { type: 'new-kind', timestamp: at(0) }, ...old, ...turn)).toEqual({ given: [{ text: 'go', at: 101_000, images: 0 }], said: [{ text: 'Done.', at: 102_000 }] })
  // Nothing said since: what it asked before still counts.
  expect(of(true, ...old)).toEqual({ given: [], said: [{ text: 'Which one?', at: 2000 }] })
  expect(of(false, ...turn)).toBe('more')
  expect(of(true, user('one', 101), said('x', 5), ...turn)).toBeNull()
})

it('gives every message it was given, and the replies since the user\'s own', () => {
  const { user, said, end } = claude, hc = '<hc from="t7 review">ready</hc>'
  const asked = [user('go'), said('Which one?'), end], texts = (...l: object[]) => { const r = rest('claude', ...l); return r && r !== 'more' ? r.given.map(g => g.text) : r }
  expect(rest('claude', ...asked, user(hc, 4), said('Noted.', 5), { ...end, timestamp: at(6) })).toEqual({ given: [{ text: hc, at: 4000, images: 0 }, ...proven.given], said: [{ text: 'Noted.', at: 5000 }, { text: 'Which one?', at: 2000 }] })
  expect(texts(...asked, user('go', 4), said('Done.', 5), { ...end, timestamp: at(6) })).toEqual(['go', 'go'])
  // What Claude adds itself is no message; one it took while it worked is, and a command.
  expect(rest('claude', ...asked, user('<task-notification>x', 4), said('Seen.', 5), end)).toMatchObject({ given: [{ text: 'go' }], said: [{}, {}] })
  expect(texts(user('go'), { type: 'attachment', timestamp: at(1), attachment: { type: 'queued_command', prompt: 'and this' } }, user([{ type: 'tool_result', content: 'go' }]), said('Done.'), end)).toEqual(['and this', 'go'])
  expect(texts(user('<command-name>/model</command-name>\n  <command-message>model</command-message>\n  <command-args>opus</command-args>'), user('<local-command-stdout>Set</local-command-stdout>'), user('<bash-input>ls</bash-input>'), user('go'), said('Done.'), end)).toEqual(['go', '!ls', '/model opus'])
  expect(rest('claude', user([{ type: 'image' }, { type: 'text', text: '[Image #1] look' }]), said('Done.'), end)).toMatchObject({ given: [{ text: 'look', images: 1 }] })
  expect(texts(user('go'), user('sub', 1, { isSidechain: true }), said('Done.'), end)).toEqual(['go'])
  // Further back than what was read.
  expect(restOf(lines(said('Done.'), end), 'claude', false, 0)).toBe('more')
  expect(restOf(lines(said('Done.'), end), 'claude', true, 0)).toEqual({ given: [], said: proven.said })
})
