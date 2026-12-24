import { expect, it } from 'vitest'
import { openOmpJobs, readOmpJobs } from '../server/utils/ompJobs'

const at = (s: number) => new Date(s * 1000).toISOString()
const line = (s: number, o: object) => JSON.stringify({ timestamp: at(s), ...o })
const result = (s: number, details: object) => line(s, { type: 'message', message: { role: 'toolResult', details } })
const started = (s: number, ...ids: string[]) => result(s, { async: { state: 'running', jobId: ids[0], ...(ids.length > 1 ? { jobIds: ids } : {}) } })
const open = (lines: string[], cut = false) => openOmpJobs(lines.join('\n'), 10_000, cut)

it('counts the jobs started since then that nothing closed', () => {
  expect(open([line(11, { type: 'message' }), started(12, 'a'), started(13, 'b', 'c')])).toBe(3)
  // Before: ended with the program that ran them.
  expect(open([started(5, 'old'), line(11, { type: 'message' })])).toBe(0)
})

it('an async result, a wait that lists it ended and its own later state close it', () => {
  const lines = [started(11, 'a'), started(11, 'b'), started(11, 'c'), started(11, 'd')]
  expect(open([...lines,
    line(12, { type: 'custom_message', customType: 'async-result', details: { jobs: [{ jobId: 'a', status: 'completed' }] } }),
    result(13, { op: 'wait', jobs: [{ id: 'b', status: 'failed' }, { id: 'd', status: 'running' }] }),
    result(14, { async: { state: 'completed', jobId: 'c' } })])).toBe(1)
})

it('is not known when the text read starts after then', () => {
  expect(open(['tail of a cut line', started(12, 'a')], true)).toBeNull()
  expect(open(['tail of a cut line', line(9, {}), started(12, 'a')], true)).toBe(1)
  expect(open([''])).toBeNull()
})

const report = (s: number, key: string, body = '- CI: running') => line(s, { type: 'custom_message', customType: 'pr-monitor', content: `[PR Monitor] [${key}](https://github.com/acme/shop/pull/1) — "Fix the cart"\n${body}` })
const output = (s: number, text: string, toolName = 'bash') => line(s, { type: 'message', message: { role: 'toolResult', toolName, content: [{ type: 'text', text }] } })
const call = (s: number, name: string, args: object) => line(s, { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', name, arguments: args }] } })

it('counts a reported PR once, until a report says its monitor stopped', () => {
  const watched = [report(11, 'acme/shop#12'), report(12, 'Acme/Shop#12', '- Auto-merge succeeded: squash-merged acme/shop#12'), report(13, 'acme/shop#13'), started(14, 'a')]
  expect(open(watched)).toBe(3)
  expect(open([...watched,
    report(15, 'acme/shop#12', '- Monitor stopped: PR merged'),
    line(16, { type: 'custom_message', customType: 'pr-monitor', content: '[PR Monitor] [acme/shop#13](https://github.com/acme/shop/pull/13) — Monitor stopped: 10 consecutive poll failures. Last error: x' })])).toBe(1)
  // Before: the watch died with the program that ran it.
  expect(open([report(5, 'acme/shop#1'), line(11, {})])).toBe(0)
})

it('opens a PR from what the plugin prints, in a result or a backgrounded one', () => {
  expect(open([
    output(11, 'Started monitoring acme/shop#1 — "Cart".\nPolling every 30s'),
    output(12, 'Already monitoring acme/shop#2 in this session.', 'pr_monitor'),
    output(13, 'acme/shop#3 — ci-hold, quiet, baseline 2m ago\nacme/shop#4 — watching, activity buffered, baseline 0m ago', 'eval'),
    line(14, { type: 'custom_message', customType: 'async-result', content: '<system-notice>\nBackground job bg_1 has completed.\nStarted monitoring acme/shop#5 — "Tax".\n</system-notice>' }),
  ])).toBe(5)
})

it('closes on the stop, status and failed-start sentences', () => {
  const two = [report(11, 'acme/shop#1'), report(11, 'acme/shop#2'), report(11, 'acme/shop#3')]
  expect(open([...two, output(12, 'Stopped 2 monitor(s): Acme/Shop#1, acme/shop#2.')])).toBe(1)
  expect(open([...two, output(12, 'No active monitors in this session.')])).toBe(0)
  expect(open([...two,
    output(12, 'No monitor for acme/shop#1 in this session. Use action "status" to list active monitors.'),
    output(13, 'Start of acme/shop#2 was canceled; no active monitor remains.'),
    output(14, 'Cannot start monitor: acme/shop#3 is already MERGED.')])).toBe(0)
})

it('opens a PR from the call that starts it, when the output is cut', () => {
  expect(open([
    call(11, 'bash', { command: 'cd /srv/shop && pr_monitor start --pr acme/shop#1 --no-autoMerge 2>&1 | tail -1' }),
    call(12, 'eval', { code: "await tool.pr_monitor({ action: 'start', pr: 'https://github.com/acme/shop/pull/2' })" }),
    call(13, 'pr_monitor', { action: 'start', pr: 'acme/shop#3' }),
  ])).toBe(3)
  expect(open([
    call(11, 'bash', { command: 'pr_monitor start --help; pr_monitor reply --pr acme/shop#1 --body ok; echo "pr_monitor start --pr acme/shop#2"' }),
    call(12, 'pr_monitor', { action: 'mark_ready', pr: 'acme/shop#3' }),
    call(13, 'eval', { code: "tool.pr_monitor(action='feedback', pr='acme/shop#4')" }),
  ])).toBe(0)
})

it('ignores the sentences outside the output of those tools', () => {
  const quoted = 'Started monitoring acme/shop#1 — "Cart".'
  expect(open([
    line(11, { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: quoted }] } }),
    line(12, { type: 'message', message: { role: 'user', content: quoted } }),
    output(13, quoted, 'read'),
    output(14, '12:Already monitoring acme/shop#2 in this session.\nStart it with "owner/repo#123" or `Already monitoring ${displayKey} in this session`'),
  ])).toBe(0)
})

it('reads back chunk by chunk until it reaches then', async () => {
  const file = Buffer.from([line(8, {}), line(9, { pad: 'é'.repeat(300) }), started(11, 'a'), ...Array.from({ length: 20 }, (_, i) => line(12 + i, { pad: '€'.repeat(40) })), report(40, 'acme/shop#1'), ''].join('\n'))
  const reads: number[] = []
  const fs = {
    stat: async () => ({ size: file.length, mtimeMs: 0, isFile: true, isDir: false }),
    read: async (_: string, start: number, len: number) => { reads.push(start); return file.subarray(start, start + len) },
  }
  expect(await readOmpJobs(fs, '/s.jsonl', 10_000, 256)).toBe(2)
  expect(reads.length).toBeGreaterThan(5)
  expect(await readOmpJobs({ ...fs, stat: () => Promise.reject(new Error('gone')) }, '/s.jsonl', 10_000)).toBeNull()
})
