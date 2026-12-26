import { expect, it } from 'vitest'
import { turnOver } from '../server/utils/turnEnd'

it('takes a turn for over only when its program says it ended with a reply', () => {
  const lines = (...l: object[]) => l.map(x => JSON.stringify(x)).join('\n') + '\n'
  const ev = (type: string, more = {}) => ({ type: 'event_msg', payload: { type, ...more } })
  const reply = { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'On it.' }] } }
  const user = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'go' }] } }
  const ok = ev('task_complete', { last_agent_message: 'Done.' }), codex = (...l: object[]) => turnOver(lines(ev('task_started'), user, reply, ...l), 'codex')
  expect(codex(ok, ev('token_count'))).toBe(true)
  for (const end of [
    [], [ev('turn_aborted', { reason: 'replaced' })], [ev('task_complete', { last_agent_message: 'On it.', error: { message: 'x' } })],
    [ev('task_complete', { last_agent_message: null })], [ok, ev('task_started')], [ok, ev('error', { message: 'x' })],
  ]) expect(codex(...end), JSON.stringify(end)).toBe(false)
  const claude = (...l: object[]) => turnOver(lines({ type: 'user', message: { content: 'go' } }, ...l), 'claude'), said = (stop_reason: string | null, more = {}) => ({ type: 'assistant', message: { stop_reason }, ...more })
  expect(claude(said('end_turn'), { type: 'system', subtype: 'turn_duration' }, { type: 'user', message: { content: '<command-name>/model</command-name>' } }, said('tool_use', { isSidechain: true }))).toBe(true)
  for (const end of [[], [said(null)], [said('tool_use')], [said('max_tokens')], [said('stop_sequence', { isApiErrorMessage: true })], [said('end_turn'), { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }]]) expect(claude(...end), JSON.stringify(end)).toBe(false)
  const omp = (...stops: object[]) => turnOver(lines({ type: 'message', message: { role: 'user' } }, ...stops.map(m => ({ type: 'message', message: { role: 'assistant', ...m } }))), 'omp')
  expect(omp({ stopReason: 'stop' })).toBe(true)
  for (const m of [{ stopReason: 'aborted' }, { stopReason: 'error' }, { stopReason: 'toolUse' }, { stopReason: 'stop', errorMessage: 'x' }]) expect(omp(m)).toBe(false)
  expect(turnOver(`${lines(ok)}{"type":"event_`, 'codex')).toBeNull()
  expect(turnOver(lines(reply), 'codex')).toBeNull()
})
