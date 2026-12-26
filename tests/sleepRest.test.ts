import { expect, it } from 'vitest'
import { KEEP, keeperSetup } from '../shared/sleepKeeper'
import { asks, confirms, launchMessage, wakeArgv } from '../server/utils/agentSleep'

it('asks when a reply since the user\'s own last message does, unless they answered elsewhere', () => {
  const said = (text: string) => ({ text, at: 2000 }), card = said('CO-1 is ready.\n```WHERDR\nchoices "Merge" | "Wait"\n```')
  expect(asks([said('Done.')])).toBe(false)
  for (const r of [card, said('Shall I merge it?')]) expect(asks([said('Done.'), r])).toBe(true)
  const by = { id: 'e', task: 'CO-1', shown: 'CO-1', what: 'step' as const }
  expect(asks([card], [{ ...by, at: 3000 }])).toBe(false)
  expect(asks([card], [{ ...by, at: 1000 }])).toBe(true)
})

it('takes a message for received only when the conversation has that one, since it was given', () => {
  const last = (text: string, at = 2000, images = 0) => ({ text, at, images }), photo = '/h/.cache/herdr-web/uploads/a.png'
  expect(confirms(last('two\nlines  here'), { text: 'two\r\nlines here ', at: 2000 })).toBe(true)
  for (const [l, g] of [[null, 'go'], [last('go', 1999), 'go'], [last('other'), 'go'], [last('go on'), 'go'], [last(''), 'go'], [last('see'), `see\n${photo}`]] as const) expect(confirms(l, { text: g, at: 2000 })).toBe(false)
  expect(confirms(last('see', 2000, 1), { text: `see\n${photo}`, at: 2000 })).toBe(true)
})

it('knows the message of a launch line, or that it does not', () => {
  const line = (words: string) => `${keeperSetup('s1')}; exec ${KEEP} ${words}`
  expect(launchMessage(line(`'claude' '--model' 'o' '--' 'it'\\''s "it" $x'`), 'claude')).toBe('it\'s "it" $x')
  expect(launchMessage(line(`'claude' '-c'`), 'claude')).toBe('')
  expect(launchMessage(line(`omp '--resume=/old' '--model' 'm' 'hello'`), 'omp')).toBe('hello')
  expect(launchMessage(line(`omp '--model' 'm'`), 'omp')).toBe('')
  expect(launchMessage(`x; ${KEEP} codex -c check=false 'resume' '--last'; code=$?`, 'codex')).toBe('')
  for (const l of [`'claude' '--' "$(cat x)"`, `'claude' '--'`, `'claude' "$@"`]) expect(launchMessage(line(l), 'claude'), l).toBeUndefined()
  expect(launchMessage('claude x', 'claude')).toBeUndefined()
})

it('takes a conversation up again with the options of its launch line, not its message nor its old conversation', () => {
  const line = (words: string) => `${keeperSetup('s1')}; exec ${KEEP} ${words}`
  expect(wakeArgv(line(`'claude' '--model' 'o'\\''p' '--add-dir' '/a b' -c '--dangerously-skip-permissions' '--' '-c me'`), 'claude', 'S')).toEqual(['claude', '--model', 'o\'p', '--add-dir', '/a b', '--dangerously-skip-permissions', '--resume', 'S'])
  expect(wakeArgv(`x; ${KEEP} codex -c check=false 'resume' '--last'; code=$?`, 'codex', 'S')).toEqual(['codex', '-c', 'check=false', 'resume', 'S'])
  expect(wakeArgv(line(`omp '--resume=/old' '--model' 'm' 'hello'`), 'omp', '/s.jsonl')).toEqual(['omp', '--model', 'm', '--resume=/s.jsonl'])
  expect(wakeArgv('claude -c', 'claude', 'S')).toBeUndefined()
})
