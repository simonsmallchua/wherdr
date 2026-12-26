import { expect, it } from 'vitest'
import { KEEP, keeperSetup } from '../shared/sleepKeeper'
import { allTaken, asks, launchMessage, wakeArgv } from '../server/utils/agentSleep'

it('asks when a reply since the user\'s own last message does, unless they answered elsewhere', () => {
  const said = (text: string) => ({ text, at: 2000 }), card = said('CO-1 is ready.\n```WHERDR\nchoices "Merge" | "Wait"\n```')
  expect(asks([said('Done.')])).toBe(false)
  for (const r of [card, said('Shall I merge it?')]) expect(asks([said('Done.'), r])).toBe(true)
  const by = { id: 'e', task: 'CO-1', shown: 'CO-1', what: 'step' as const }
  expect(asks([card], [{ ...by, at: 3000 }])).toBe(false)
  expect(asks([card], [{ ...by, at: 1000 }])).toBe(true)
})

it('takes its messages for received only when the conversation has one of its own for each, since it was given', () => {
  const given = (text: string, at = 2000, images = 0) => ({ text, at, images }), photo = '/h/.cache/herdr-web/uploads/a.png'
  const sent = (text: string, at = 2000, alone?: string) => ({ text, at, alone })
  for (const [s, g] of [
    [[], []], [[sent('two\r\nlines here ')], [given('two\nlines  here')]], [[sent(`see\n${photo}`)], [given('see', 2000, 1)]], [[sent(`see\n${photo}\n\\`)], [given('see', 2000, 1)]],
    [[sent('1go', 2000, 'go')], [given('go')]], [[sent('go', 1000), sent('go', 2000)], [given('go', 2001), given('x', 1500), given('go', 1001)]],
    // Both taken after the second was sent.
    [[sent('go', 1000), sent('go', 2000)], [given('go', 2002), given('go', 2001)]], [[sent('/model opus')], [given('/model opus')]],
  ] as const) expect(allTaken([...s], [...g]), JSON.stringify(s)).toBe(true)
  for (const [s, g] of [
    [[sent('go')], []], [[sent('go')], [given('go', 1999)]], [[sent('go')], [given('go on')]], [[sent('go')], [given('')]], [[sent(`see\n${photo}`)], [given('see')]],
    [[sent('go'), sent('go')], [given('go')]], [[sent('go', 1000), sent('go', 2000)], [given('go', 1002), given('go', 1001)]], [[sent('one', 1000), sent('two')], [given('two')]],
  ] as const) expect(allTaken([...s], [...g]), JSON.stringify(s)).toBe(false)
})

it('knows the message of a launch line, or that it does not', () => {
  const line = (words: string) => `${keeperSetup('s1')}; exec ${KEEP} ${words}`
  expect(launchMessage(line(`'claude' '--model' 'o' '--' 'it'\\''s "it" $x'`), 'claude')).toBe('it\'s "it" $x')
  expect(launchMessage(line(`'claude' '-c'`), 'claude')).toBe('')
  expect(launchMessage(line(`omp '--resume=/old' '--model' 'm' 'hello'`), 'omp')).toBe('hello')
  expect(launchMessage(line(`omp '--model' 'm'`), 'omp')).toBe('')
  for (const l of [`'claude' '--' "$(cat x)"`, `'claude' '--'`, `'claude' "$@"`]) expect(launchMessage(line(l), 'claude'), l).toBeUndefined()
  expect(launchMessage('claude x', 'claude')).toBeUndefined()
})

it('takes a conversation up again with the options of its launch line, not its message nor its old conversation', () => {
  const line = (words: string) => `${keeperSetup('s1')}; exec ${KEEP} ${words}`
  expect(wakeArgv(line(`'claude' '--model' 'o'\\''p' '--add-dir' '/a b' -c '--dangerously-skip-permissions' '--' '-c me'`), 'claude', 'S')).toEqual(['claude', '--model', 'o\'p', '--add-dir', '/a b', '--dangerously-skip-permissions', '--resume', 'S'])
  expect(wakeArgv(line(`omp '--resume=/old' '--model' 'm' 'hello'`), 'omp', '/s.jsonl')).toEqual(['omp', '--model', 'm', '--resume=/s.jsonl'])
  expect(wakeArgv('claude -c', 'claude', 'S')).toBeUndefined()
})
