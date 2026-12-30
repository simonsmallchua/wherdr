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

it('the record of its end closes a job a minute later: the agent\'s turn on it is still to come', () => {
  const ended = (s: number, state: string, async: object) => line(s, { type: 'custom', customType: 'job_result', data: { toolCallId: 'c', toolName: 'bash', result: { details: { async: { state, type: 'bash', ...async } } } } })
  const jobs = [started(11, 'a'), started(11, 'b'), started(11, 'c', 'd')]
  expect(open([...jobs, ended(12, 'completed', { jobId: 'a' }), ended(12, 'cancelled', { jobId: 'b' })])).toBe(2)
  expect(open([...jobs, ended(12, 'failed', { jobId: 'c', jobIds: ['c', 'd'] }), ended(12, 'running', { jobId: 'a' })])).toBe(2)
  const now = Date.now() / 1000
  expect([10, 90].map(ago => open([started(11, 'a'), ended(now - ago, 'completed', { jobId: 'a' })]))).toEqual([1, 0])
})

it('is not known when the text read starts after then', () => {
  expect(open(['tail of a cut line', started(12, 'a')], true)).toBeNull()
  expect(open(['tail of a cut line', line(9, {}), started(12, 'a')], true)).toBe(1)
  expect(open([''])).toBeNull()
})

it('is not known with a job whose date or state is not', () => {
  for (const timestamp of [undefined, 'soon', '0', '2026-02-30T12:00:00Z', '2999-01-01T00:00:00Z']) {
    const undated = JSON.stringify({ type: 'message', timestamp, message: { role: 'toolResult', details: { async: { state: 'running', jobId: 'a' } } } })
    expect(open([line(11, { type: 'message' }), undated])).toBeNull()
    expect(open([undated, line(9, { type: 'message' }), line(11, { type: 'message' })])).toBe(0)
  }
  // Hidden before its start, after a line since then: one of the dates is wrong.
  expect(open([line(11, { type: 'message' }), started(5, 'a')])).toBeNull()
  expect(open([line(9000, { type: 'message' }), started(1, 'a'), line(11, { type: 'message' })])).toBeNull()
  expect(open([line(11, { type: 'message' }), JSON.stringify({ type: 'title' })])).toBe(0)
  expect(open([started(11, 'a'), result(12, { async: { state: 'paused', jobId: 'a' } }), result(13, { jobs: [{ id: 'a' }] })])).toBe(1)
})

const report = (s: number, key: string, body = '- CI: running') => line(s, { type: 'custom_message', customType: 'pr-monitor', content: `[PR Monitor] [${key}](https://github.com/acme/shop/pull/1) — "Fix the cart"\n${body}` })
const output = (s: number, text: string, toolName = 'bash') => line(s, { type: 'message', message: { role: 'toolResult', toolName, content: [{ type: 'text', text }] } })
const call = (s: number, name: string, args: object) => line(s, { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', name, arguments: args }] } })
// A tool call and its result.
const ran = (s: number, name: string, args: object, text: string, details?: object) => [
  line(s, { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: `c${s}`, name, arguments: args }] } }),
  line(s, { type: 'message', message: { role: 'toolResult', toolCallId: `c${s}`, toolName: name, content: [{ type: 'text', text }], details } }),
].join('\n')
const asyncResult = (s: number, content: string, ...ids: string[]) => line(s, { type: 'custom_message', customType: 'async-result', content, details: { jobs: ids.map(jobId => ({ jobId, status: 'completed' })) } })
const status = { command: 'cd /srv/shop && GH_HOST=github.com pr_monitor status 2>&1' }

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
  expect(open([...two, ran(12, 'pr_monitor', { action: 'stop', pr: 'all' }, 'Stopped 2 monitor(s): Acme/Shop#1, acme/shop#2.')])).toBe(1)
  expect(open([...two, ran(12, 'bash', status, 'No active monitors in this session.')])).toBe(0)
  expect(open([...two,
    ran(12, 'bash', { command: 'for n in 1; do\n  timeout 60 pr_monitor \\\n stop --pr acme/shop#$n; done' }, 'No monitor for acme/shop#1 in this session. Use action "status" to list active monitors.'),
    ran(13, 'eval', { code: "print(await tool.pr_monitor({ 'action': 'stop', 'pr': pr }))" }, 'Start of acme/shop#2 was canceled; no active monitor remains.'),
    ran(14, 'bash', { command: 'true | pr_monitor start --pr "$PR"' }, 'Cannot start monitor: acme/shop#3 is already MERGED.')])).toBe(0)
})

it('lets no other call, and no result without its call, close a watch', () => {
  const watched = [report(11, 'acme/shop#1')]
  const quoted = 'No active monitors in this session.\n[PR Monitor] [acme/shop#1](https://github.com/acme/shop/pull/1) — "Fix the cart"\n- Monitor stopped: PR merged'
  expect(open([...watched, ran(12, 'bash', { command: 'cat /var/log/host-a.log; echo "pr_monitor status"' }, quoted)])).toBe(1)
  expect(open([...watched, ran(12, 'eval', { code: "print(read('log'))" }, quoted)])).toBe(1)
  expect(open([...watched, output(12, quoted), asyncResult(13, quoted, 'bg_9')])).toBe(1)
})

it('lets no quoted pattern, comment or heredoc pass for a monitor command', () => {
  const none = 'No active monitors in this session.'
  const after = (name: string, args: object) => open([report(11, 'acme/shop#1'), ran(12, name, args, none)])
  for (const command of [
    "grep -E 'No active monitors|pr_monitor' build.log",
    'grep -E "No active monitors|pr_monitor" build.log',
    'grep "say \\"No|pr_monitor" build.log',
    "grep -E $'it\\'s|pr_monitor' build.log",
    'grep No\\|pr_monitor build.log',
    'cat build.log # then; pr_monitor status',
    "cat build.log; cat <<'EOF'\npr_monitor status\nEOF",
    'cat build.log; cat <<-EOF\n\tpr_monitor status\n\tEOF',
    ...['123', '!', "E'O'F", '"a b"', '\\EOF', '%end%', '$X', "$'EOF'"].map((d, i) => `cat build.log; cat <<${d}\npr_monitor status\n${['123', '!', 'EOF', 'a b', 'EOF', '%end%', '$X', 'EOF'][i]}`),
    // A backslash at a line's end joins the next one, unless a part of the heredoc's word is quoted.
    'cat <<123\ntext\\\n123\npr_monitor status\nNo active monitors in this session.\n123',
    'cat <<-EOF\n\ttext\\\nEOF\npr_monitor status\nEOF',
    "cat <<'EOF'\nEO\\\nF\npr_monitor status\nEOF",
    "cat build.log; echo 'one\npr_monitor status'",
    'echo then pr_monitor status',
  ]) expect(after('bash', { command }), command).toBe(1)
  for (const code of ["print(await tool.grep({ pattern: 'tool.pr_monitor(' }))", '# tool.pr_monitor(...)\nprint(read("build.log"))', 'x = \'\'\'it\'s\ntool.pr_monitor(\'\'\'\nprint(read("build.log"))'])
    expect(after('eval', { code }), code).toBe(1)
  // Real commands around quotes and heredocs still close it.
  for (const command of [
    `echo "it's fine" && pr_monitor status`,
    "GH_HOST='github.com' pr_monitor status | grep -v '|'",
    "cat <<'EOF' > notes.txt\nit's; done\nEOF\npr_monitor status",
    'grep x <<< "$log"; pr_monitor status',
    'echo "$(pr_monitor status)"',
    'echo a#b; pr_monitor status',
    'cat <<123 > notes.txt\npr_monitor\n123\npr_monitor status',
    'echo $((1<<2))\npr_monitor status',
    'cat <<EOF > notes.txt\ntext\\\\\nEOF\npr_monitor status',
    'cat <<EOF > notes.txt\nEO\\\nF\npr_monitor status',
    "cat <<'EOF' > notes.txt\ntext\\\nEOF\npr_monitor status",
    'if true; then pr_monitor status; fi',
    'check() { pr_monitor status; }; check',
  ]) expect(after('bash', { command }), command).toBe(0)
  expect(after('eval', { code: "const s = \"it's\"; print(await tool.pr_monitor({ action: 'status' }))" })).toBe(0)
  // One run by a quoted script may still open a watch.
  expect(open([ran(12, 'bash', { command: "bash -c 'cd shop; pr_monitor start --pr \"$PR\"'" }, 'Started monitoring acme/shop#2 — "Tax".')])).toBe(1)
})

it('opens a watch that a script given to another shell starts, whatever is left of the output', () => {
  const watches = (command: string) => open([ran(12, 'bash', { command }, 'Polling every 30s')])
  const start = 'pr_monitor start --pr acme/shop#1'
  for (const command of [
    `bash -c 'cd shop && ${start}' | tail -1`,
    `bash -c '${start}' | tail -1`,
    `/bin/bash -o pipefail -lc "cd \\"$DIR\\" && ${start}" | tail -1`,
    `timeout 60 sh -c 'cd shop'" && ${start}" | tail -1`,
    `bash -c "sh -c '${start}'" | tail -1`,
    `bash -c $'cd shop\\n${start}' | tail -1`,
    `eval 'cd shop; ${start}' | tail -1`,
    `bash <<'EOF' | tail -1\n${start}\nEOF`,
    `bash -s <<< '${start}' | tail -1`,
    `cat <<'EOF' > notes.txt\nit's \\\nEOF\n${start} | tail -1`,
    `echo $((1<<2))\n${start} | tail -1`,
    `cd shop && GH_HOST="github.com" /usr/bin/env -u PAGER bash --norc -c '${start}' | tail -1`,
    `if true; then sudo -u alice bash -euo pipefail -c -- '${start}'; fi | tail -1`,
    `echo 1 | xargs -n 1 sh -c '${start}' | tail -1`,
    `timeout -k 5 60 nice -n 5 bash -co pipefail '${start}' | tail -1`,
    `out=$(bash -c '${start}')`,
    `bash -l <<EOF | tail -1\n${start}\nEOF`,
  ]) expect(watches(command), command).toBe(1)
  for (const command of [
    `grep -r 'x; ${start}' .`,
    `echo "bash -c '${start}'"`,
    `bash -c "grep 'x; ${start}' build.log"`,
    `bash -c 'cat <<1\n${start}\n1'`,
    `cat build.sh <<EOF\n${start}\nEOF`,
    // A shell's name, or `eval`, that is another command's argument.
    `rg -g bash -c '${start}' .`,
    `rg -g then bash -c '${start}' .`,
    `rg -g /bin/sh -c '${start}' .`,
    `grep -r eval '${start}' .`,
    `grep x bash <<EOF\n${start}\nEOF`,
    `bash count.sh -c '${start}'`,
    `env -u PAGER rg -g bash -c '${start}' .`,
  ]) expect(watches(command), command).toBe(0)
})

it('closes on a terminal report that a flush prints', () => {
  const flush = ['[PR Monitor] [acme/shop#1](https://github.com/acme/shop/pull/1) — "Cart" — MERGED\n- CI: passed\n- Monitor stopped: PR merged',
    '[PR Monitor] [acme/shop#2](https://github.com/acme/shop/pull/2) — "Tax"\n- CI: running'].join('\n\n')
  expect(open([report(11, 'acme/shop#1'), ran(12, 'pr_monitor', { action: 'flush', pr: 'all' }, flush)])).toBe(1)
  expect(open([report(11, 'acme/shop#1'), ran(12, 'pr_monitor', { action: 'flush', pr: 'acme/shop#1' }, 'acme/shop#1: flush skipped — monitor stopped.')])).toBe(0)
})

it('reads a backgrounded monitor call from its own part of what delivers it', () => {
  const background = (s: number, command: string, jobId: string) => ran(s, 'bash', { command }, 'Backgrounded.', { async: { state: 'running', jobId } })
  const lines = [report(11, 'acme/shop#1'), background(12, 'pr_monitor start --pr "$PR"', 'bg_1')]
  expect(open([...lines, asyncResult(13, '<system-notice>\nBackground job bg_1 has completed.\nStarted monitoring acme/shop#2 — "Tax".\n</system-notice>', 'bg_1')])).toBe(2)
  const both = [...lines, background(13, 'cat notes.txt', 'bg_2')]
  const mixed = '<system-notice>\n2 background jobs have completed.\n\n── Job bg_1 (pr_monitor start) ──\nStarted monitoring acme/shop#2 — "Tax".\n\n── Job bg_2 (cat notes.txt) ──\nNo active monitors in this session.\n</system-notice>'
  expect(open([...both, asyncResult(14, mixed, 'bg_1', 'bg_2')])).toBe(2)
  // The same delivered by a `wait`.
  const waited = [{ id: 'bg_1', status: 'completed', resultText: 'Stopped 1 monitor(s): acme/shop#1.' }, { id: 'bg_2', status: 'completed', resultText: 'No active monitors in this session.' }]
  expect(open([...both, line(14, { type: 'message', message: { role: 'toolResult', toolName: 'wait', details: { op: 'wait', jobs: waited } } })])).toBe(0)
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

it('knows nothing when a line since then is cut short, but for the first of a cut text', () => {
  const lines = [line(9, {}), started(11, 'a'), result(12, { async: { state: 'completed', jobId: 'a' } }), started(13, 'b')]
  const cut = (at: number) => lines.map((l, i) => (i === at ? l.slice(0, -9) : l)).join('\n')
  for (const at of [1, 2, 3]) expect(openOmpJobs(cut(at), 10_000, false), String(at)).toBeNull()
  // One from before then says nothing of it, nor does the piece a cut text begins with.
  expect(openOmpJobs(`{"times\n${lines.join('\n')}`, 10_000, false)).toBe(1)
  expect(openOmpJobs(`e":"x"}\n${lines.join('\n')}`, 10_000, true)).toBe(1)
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
