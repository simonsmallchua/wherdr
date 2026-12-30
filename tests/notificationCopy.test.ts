import { expect, it } from 'vitest'
import { notificationCopy } from '../shared/notificationCopy'

it('takes the actionable question out of a message without copying the options or surrounding transcript', () => {
  const detail = ['Are these details useful?', '', 'The checks passed. Which port should the demo use?', '', '```wherdr', 'choices "Port A" | "Port B"', '```'].join('\n')
  expect(notificationCopy('ask', 'DEMO-43', detail, 'Check the demo')).toEqual({ title: 'DEMO-43: Which port should the demo use?', body: 'Check the demo' })
  expect(notificationCopy('ask', 'Demo coordinator', String.raw`"Which \"demo\" do you mean?" | "A" | "B"`).title).toBe('Demo coordinator: Which "demo" do you mean?')
  expect(notificationCopy('ask', 'DEMO-43', 'Earlier context.\nWhich port?').title).toBe('DEMO-43: Which port?')
  const separated = 'Which port?\n\nChoose from the options below.\n\n```wherdr\nchoices "A" | "B"\n```'
  expect(notificationCopy('ask', 'DEMO-43', separated).title).toBe('DEMO-43: Which port?')
  expect(notificationCopy('ask', 'DEMO-43', '```sh\necho "Which port?"\n```').title).toBe('DEMO-43: Asks a question')
})

it('removes terminal glyphs, paths, links, credentials and subsequent lines from lock-screen text', () => {
  const detail = 'Use \x1b[31m/tmp/demo\x1b[m or https://example.com/demo?token=demo?'
  const body = 'Test "~/folder with spaces/file" token="not for the lock screen"\nThis is only for the conversation.'
  expect(notificationCopy('ask', '\uE001 De\u{F0001}mo', detail, body)).toEqual({
    title: 'Demo: Use [path] or [link]?',
    body: 'Test [path] [credential]',
  })
})

it('titles a question with the one its card asks, not an earlier one in the message', () => {
  const said = 'Can you confirm the scope is the dashboard only?\n\nThe build needs a port.\n\nWhich port should it use?\n\n```wherdr\nchoices "80" | "81"\n```'
  expect(notificationCopy('ask', 'DEMO-43', said).title).toBe('DEMO-43: Which port should it use?')
})

it.each([
  'Should the import be and/or export?',
  'Use a yes/no flag?',
  'Keep old/new or v1/v2?',
  'What about km/h and 12/31?',
  'Keep v1.0/v2.0?',
  'Is 5€/month or (client)/server fine?',
  'Garder été/hiver?',
  'Which token: the API one or the sync one?',
  'Which password: "old" or "new"?',
  'Use basic authentication or bearer tokens?',
  'Add a basic 10-minute timer?',
])('keeps ordinary words: %s', (text) => {
  expect(notificationCopy('ask', 'DEMO-43', text)).toEqual({ title: `DEMO-43: ${text}`, body: '' })
  expect(notificationCopy('finished', 'Demo', '', text).body).toBe(text)
})

it.each([
  ['Edit src/app.ts.', 'Edit [path].'],
  ['Read .config/demo and ../demo and ./demo/file', 'Read [path] and [path] and [path]'],
  ['Read ~/demo, /srv/demo, C:\\demo\\file', 'Read [path], [path], [path]'],
  ['Open example.com/demo', 'Open [path]'],
  ['password: example1', '[credential]'],
  ['password=example', '[credential]'],
  ['{"token": "example"}', '{"[credential]}'],
  ['DEMO_API_KEY: "exampleExampleExample"', '[credential]'],
  ['Authorization: Bearer example', 'Authorization: [credential]'],
  ['Send Basic ZGVtbzpkZW1v now', 'Send [credential] now'],
])('masks paths and credentials: %s', (text, shown) => {
  expect(notificationCopy('finished', 'Demo', '', text).body).toBe(shown)
})

it('shows recognizable permission commands without their private arguments or shell syntax', () => {
  expect(notificationCopy('permission', 'DEMO-43', 'npm test').title).toBe('DEMO-43: Allow `npm test`?')
  expect(notificationCopy('permission', 'DEMO-43', 'curl -H "Authorization: Bearer example" https://example.com/demo').title).toBe('DEMO-43: Allow `curl …`?')
  expect(notificationCopy('permission', 'DEMO-43', '/home/user/demo.sh').title).toBe('DEMO-43: Needs permission')
})

it('bounds notification text without splitting Unicode characters', () => {
  const body = `A${'🚀'.repeat(100)}\nNever shown`
  const copy = notificationCopy('review', 'Demo '.repeat(100), 'Review '.repeat(100), body)
  expect(copy.title.length).toBeLessThanOrEqual(170)
  expect(copy.body).toBe(`A${'🚀'.repeat(69)}…`)
})
