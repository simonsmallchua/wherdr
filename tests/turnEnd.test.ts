import { expect, it } from 'vitest'
import { restOf } from '../server/utils/turnEnd'

const at = (n: number) => new Date(n * 1000).toISOString()
const lines = (...l: object[]) => l.map(x => JSON.stringify(x)).join('\n') + '\n'
const rest = (kind: string, ...l: object[]) => restOf(lines(...l), kind, true)

const claude = {
  user: (content: unknown, n = 1, more = {}) => ({ type: 'user', timestamp: at(n), message: { role: 'user', content }, ...more }),
  said: (text: string, n = 2, stop_reason: string | null = 'end_turn', more = {}) => ({ type: 'assistant', timestamp: at(n), message: { stop_reason, content: [{ type: 'text', text }] }, ...more }),
  end: { type: 'system', subtype: 'turn_duration', timestamp: at(3) },
}
const codex = {
  event: (type: string, more = {}, n = 3) => ({ type: 'event_msg', timestamp: at(n), payload: { type, ...more } }),
  message: (role: string, text: string, n = 1) => ({ type: 'response_item', timestamp: at(n), payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } }),
}
const done = codex.event('task_complete', { turn_id: 'a', last_agent_message: 'Done.' })
const turn = [codex.event('task_started', { turn_id: 'a' }, 0), codex.message('user', '<environment_context>\n'), codex.message('user', 'go'), codex.message('assistant', 'Done.', 2)]
const omp = (role: string, text: string, n: number, more = {}) => ({ type: 'message', timestamp: at(n), message: { role, content: [{ type: 'text', text }], ...more } })
const ompTurn = [omp('user', 'go', 1), omp('assistant', 'Done.', 2, { stopReason: 'stop' })]
const proven = { last: { text: 'go', at: 1000, images: 0 }, said: [{ text: 'Done.', at: 2000 }] }

it('is at rest with the program\'s own end of a turn, and after it only what means nothing', () => {
  const { user, said, end } = claude
  expect(rest('claude', user('go'), said('Done.'), { type: 'system', subtype: 'stop_hook_summary' }, end, { type: 'last-prompt' }, { type: 'mode' }, { type: 'cost-state' })).toEqual(proven)
  expect(rest('codex', ...turn, done)).toEqual(proven)
  expect(rest('omp', ...ompTurn, { type: 'model_usage' }, { type: 'custom', customType: 'todo_hud_state' })).toEqual(proven)
})

it('is not with anything else after it, or without it', () => {
  const { user, said, end } = claude, ok = [user('go'), said('Done.'), end]
  for (const more of [
    [user('next', 4)], [user('next', 4), said('On it.', 5, null)], [said('On it.', 5)], [{ type: 'queue-operation', operation: 'enqueue', content: 'next' }],
    [{ type: 'attachment', attachment: { type: 'queued_command', prompt: 'x' } }], [{ type: 'system', subtype: 'api_error' }], [{ type: 'new-kind' }], [{}],
  ]) expect(rest('claude', ...ok, ...more), JSON.stringify(more)).toBeNull()
  for (const l of [[], [user('go')], [user('go'), said('Done.')], [user('go'), end], [user('go'), said('', 2), end], [user('go'), said('Half', 2, 'max_tokens'), end], [user('go'), said('x', 2, 'stop_sequence', { isApiErrorMessage: true }), end], [said('Old', 0), user('go'), end]])
    expect(rest('claude', ...l), JSON.stringify(l)).toBeNull()
  // A finished turn, then a new message and what it says so far, with no mark at all.
  for (const more of [
    [codex.message('user', 'next', 4), codex.message('assistant', 'I will look.', 5)], [codex.event('task_started', { turn_id: 'b' }, 4)], [codex.event('token_count', {}, 4)],
    [codex.event('error', { message: 'x' }, 4)], [{ type: 'turn_context' }],
  ]) expect(rest('codex', ...turn, done, ...more), JSON.stringify(more)).toBeNull()
  for (const end of [
    codex.event('turn_aborted', { turn_id: 'a' }), codex.event('task_complete', { turn_id: 'a', last_agent_message: null }), codex.event('task_complete', { last_agent_message: 'x' }),
    codex.event('task_complete', { turn_id: 'a', last_agent_message: 'Done.', error: { message: 'x' } }),
  ]) expect(rest('codex', ...turn, end), JSON.stringify(end)).toBeNull()
  expect(rest('codex', ...turn, codex.event('task_started', { turn_id: 'b' }), done)).toBeNull()
  for (const more of [[omp('user', 'next', 4)], [{ type: 'custom_message', customType: 'pr-monitor', timestamp: at(4) }], [{ type: 'custom', customType: 'job_result' }], [{ type: 'custom', customType: 'tool_execution_start' }]])
    expect(rest('omp', ...ompTurn, ...more), JSON.stringify(more)).toBeNull()
  for (const m of [{ stopReason: 'aborted' }, { stopReason: 'error' }, { stopReason: 'toolUse' }, { stopReason: 'stop', errorMessage: 'x' }, {}]) expect(rest('omp', ompTurn[0]!, omp('assistant', 'Done.', 2, m))).toBeNull()
  expect(rest('omp', ompTurn[0]!, omp('assistant', ' ', 2, { stopReason: 'stop' }))).toBeNull()
  expect(rest('pi', ...ompTurn)).toBeNull()
})

it('proves nothing with a record or a date that cannot be read', () => {
  const { user, said, end } = claude, all = lines(user('go'), said('Done.'), end)
  expect(restOf(all, 'claude', true)).toEqual(proven)
  expect(restOf(`${all}{"type":"us`, 'claude', true)).toBeNull()
  expect(restOf(`${all}{"type":"us\n`, 'claude', true)).toBeNull()
  expect(restOf(all.trimEnd(), 'claude', true)).toBeNull()
  for (const n of [0, 1, 2]) {
    for (const timestamp of [undefined, 'soon']) {
      const l = [user('go'), said('Done.'), end].map((r, i) => (i === n ? { ...r, timestamp } : r))
      expect(rest('claude', ...l), JSON.stringify(l)).toBeNull()
    }
  }
})

it('gives the last message it was given, and the replies since the user\'s own', () => {
  const { user, said, end } = claude, hc = '<hc from="t7 review">ready</hc>'
  const asked = [user('go'), said('Which one?'), end]
  expect(rest('claude', ...asked, user(hc, 4), said('Noted.', 5), { ...end, timestamp: at(6) })).toEqual({ last: { text: hc, at: 4000, images: 0 }, said: [{ text: 'Noted.', at: 5000 }, { text: 'Which one?', at: 2000 }] })
  // What Claude adds itself is no message; one it took while it worked is.
  expect(rest('claude', ...asked, user('<task-notification>x', 4), said('Seen.', 5), end)).toMatchObject({ last: { text: 'go' }, said: [{}, {}] })
  expect(rest('claude', user('go'), { type: 'attachment', timestamp: at(1), attachment: { type: 'queued_command', prompt: 'and this' } }, user([{ type: 'tool_result', content: 'go' }]), said('Done.'), end)).toMatchObject({ last: { text: 'and this' } })
  expect(rest('claude', user([{ type: 'image' }, { type: 'text', text: '[Image #1] look' }]), said('Done.'), end)).toMatchObject({ last: { text: 'look', images: 1 } })
  expect(rest('claude', user('go'), user('sub', 1, { isSidechain: true }), said('Done.'), end)).toMatchObject({ last: { text: 'go' } })
  // Further back than what was read.
  expect(restOf(lines(said('Done.'), end), 'claude', false)).toBe('more')
  expect(restOf(lines(said('Done.'), end), 'claude', true)).toEqual({ last: null, said: proven.said })
})
