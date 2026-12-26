import { expect, it } from 'vitest'
import { KEEP, keeperSetup } from '../shared/sleepKeeper'
import { notOver, wakeArgv } from '../server/utils/agentSleep'
import { ownInput } from '../server/utils/unqueue'
import type { ChatItem } from '../shared/types'

it('is over only with a reply that asks nothing, since the user\'s last message', () => {
  const user = { role: 'user', text: 'go' }, said = (text: string, more = {}) => ({ role: 'assistant', text, ...more }), done = said('Done.')
  const over = (...items: object[]) => notOver([said('Which one do you want?'), ...items] as ChatItem[])
  const card = said('CO-1 is ready.\n```WHERDR\nchoices "Merge" | "Wait"\n```', { ts: new Date(2000).toISOString() })
  expect(over(user, done)).toBeUndefined()
  expect(over(user, { role: 'tool', text: 'x', error: true }, done, { role: 'cmd', text: '/model' }, { role: 'system', text: 'Compacted' })).toBeUndefined()
  for (const turn of [[card, done], [said('Shall I merge it?'), done]]) expect(over(user, ...turn)).toContain('asks you')
  expect(over(user, { role: 'tool', text: 'x', toolPending: true }, done)).toContain('tool')
  for (const end of [
    [], [{ role: 'thinking', text: 'Hm' }], [done, { role: 'tool', text: 'x' }], [done, { role: 'system', text: 'Interrupted' }],
    [done, { role: 'notice', name: 'error', text: 'overloaded', error: true }], [said('API Error: 529')], [said('Half', { error: true })],
  ]) expect(over(user, ...end), JSON.stringify(end)).toContain('did not end')
  const by = { id: 'e', task: 'CO-1', shown: 'CO-1', what: 'step' as const }
  expect(notOver([user, card, done] as ChatItem[], [{ ...by, at: 3000 }])).toBeUndefined()
  expect(notOver([user, card, done] as ChatItem[], [{ ...by, at: 1000 }])).toContain('asks you')
})

it('takes a conversation up again with the options of its launch line, not its message nor its old conversation', () => {
  const line = (words: string) => `${keeperSetup('s1')}; exec ${KEEP} ${words}`
  expect(wakeArgv(line(`'claude' '--model' 'o'\\''p' '--add-dir' '/a b' -c '--dangerously-skip-permissions' '--' '-c me'`), 'claude', 'S')).toEqual(['claude', '--model', 'o\'p', '--add-dir', '/a b', '--dangerously-skip-permissions', '--resume', 'S'])
  expect(wakeArgv(`x; ${KEEP} codex -c check=false 'resume' '--last'; code=$?`, 'codex', 'S')).toEqual(['codex', '-c', 'check=false', 'resume', 'S'])
  expect(wakeArgv(line(`omp '--resume=/old' '--model' 'm' 'hello'`), 'omp', '/s.jsonl')).toEqual(['omp', '--model', 'm', '--resume=/s.jsonl'])
  expect(wakeArgv('claude -c', 'claude', 'S')).toBeUndefined()
})

it('tells typed text from a suggestion in the fields of Codex and omp', () => {
  const omp = (text: string, col: number) => `\x1b[38;2;1;2;3m╭ status\x1b[0m\r\n\x1b[38;2;9;9;9m╰─ ${text}\x1b[0m\r\n\x1b[7;${col}H`
  expect(ownInput(omp('\x1b[38;2;1;2;3mWhat next?', 4), 'omp')).toBe('')
  expect(ownInput(omp('', 4), 'omp')).toBe('')
  expect(ownInput(omp('\x1b[38;2;5;5;5mhalf', 8), 'omp')).toBe('half')
  expect(ownInput(omp('\x1b[38;2;5;5;5mhalf', 4), 'omp')).toBe('half')
  // Its later rows count too, not what an extension shows under it.
  expect(ownInput('╭ s\n╰─ \n   later', 'omp')).toBe('later')
  expect(ownInput('╭ s\n╰─ half\n   later', 'omp')).toBe('half\nlater')
  expect(ownInput('╭ s\n╰─ \nlangfuse ✓', 'omp')).toBe('')
  const foot = '\n\n  gpt-5 · /w'
  expect(ownInput(`\x1b[1m›\x1b[0m \x1b[2mAsk Codex\x1b[0m${foot}`, 'codex')).toBe('')
  expect(ownInput(`\x1b[1m›\x1b[0m half${foot}`, 'codex')).toBe('half')
  expect(ownInput(`\x1b[1m›\x1b[0m\n\n  later${foot}`, 'codex')).toBe('later')
  expect(ownInput('\x1b[1m›\x1b[0m \x1b[2mAsk Codex\x1b[0m', 'codex')).toBeNull()
  expect(ownInput('menu', 'codex')).toBeNull()
})
