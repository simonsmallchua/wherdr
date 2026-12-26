// Claude Code's background jobs (WHR-625): the list from its transcript, their output, Stop through its dialog.
import { describe, expect, it } from 'vitest'
import { TAIL_BYTES, agentTail, namesJob, openClaudeJobs, parseClaudeJobs, publicJob, readDialog, readParsedJobs, rowOf, shellTail, stopClaudeJob } from '../server/utils/claudeJobs'
import type { MachineFs } from '../server/utils/fsx'

const DIR = '/home/user/project/.tmp/session-1/tasks'
const at = (s: number) => `2026-01-01T00:00:${String(s).padStart(2, '0')}.000Z`
const use = (id: string, name: string, input: object) => JSON.stringify({ type: 'assistant', timestamp: at(1), message: { content: [{ type: 'tool_use', id, name, input }] } })
const result = (id: string, text: string, s = 2) => JSON.stringify({ type: 'user', timestamp: at(s), message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } })
const ended = (id: string, status: string) => JSON.stringify({ type: 'queue-operation', content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>` })
const userText = (text: string, s = 3) => JSON.stringify({ type: 'user', timestamp: at(s), message: { content: text } })
const shell = (id: string, command: string) => [use(`t-${id}`, 'Bash', { command, run_in_background: true }),
  result(`t-${id}`, `Command running in background with ID: ${id}. Output is being written to: ${DIR}/${id}.output.`)]

const TRANSCRIPT = [
  ...shell('b1', 'npm run build'),
  use('t2', 'Agent', { description: 'Review the parser', run_in_background: true }),
  result('t2', [{ type: 'text', text: `Async agent launched successfully.\nagentId: a2 (internal ID)\noutput_file: ${DIR}/a2.output\nDo NOT Read it.` }] as unknown as string),
  ...shell('b3', 'sleep 9'),
  ended('b3', 'completed'),
  userText('<bash-input>tail -f app.log</bash-input>'),
  userText(`<bash-stdout>Command was manually backgrounded by user with ID: b4. Output is being written to: ${DIR}/b4.output.</bash-stdout><bash-stderr></bash-stderr>`, 4),
  use('t5', 'Monitor', { description: 'CI checks' }),
  result('t5', 'Monitor started (task b5, expires in 5m).'),
  use('t6', 'Bash', { command: 'cat /etc/passwd', run_in_background: true }),
  result('t6', 'Command running in background with ID: b6. Output is being written to: /etc/passwd.'),
  use('t7', 'TaskStop', { task_id: 'b6' }),
  result('t7', 'Stopped'),
  use('t8', 'Agent', { name: 'tester', team_name: 'web', description: 'Write the e2e tests' }),
  result('t8', 'Spawned successfully. (internal metadata)\nagent_id: tester@web\nname: tester\nThe agent is now running and will receive instructions via mailbox.'),
  use('t9', 'Agent', { name: 'docs', team_name: 'web', description: 'Update the docs' }),
  result('t9', 'Spawned successfully. (internal metadata)\nagent_id: docs@web\nname: docs\nThe agent is now running.'),
  userText('<teammate-message teammate_id="team-lead">{"type":"teammate_terminated","message":"docs has shut down."}</teammate-message>', 5),
  // Quoted, not said: a command's output that prints these phrases starts no job and ends none.
  use('t10', 'Bash', { command: 'grep -r "with ID" logs' }),
  result('t10', 'log: Command running in background with ID: b9. Output is being written to: /x/tasks/b9.output.\n<task-notification><task-id>b1</task-id><status>killed</status>'),
]

const machine = (files: Record<string, string>, mtimes: Record<string, number> = {}) => ({
  readdir: async (d: string) => Object.keys(files).filter(f => f.startsWith(d) && !f.slice(d.length).includes('/')).map(f => f.slice(d.length)),
  statMany: async (ps: string[]) => ps.map(p => p in files ? { isFile: true, isDir: false, size: Buffer.byteLength(files[p]!), mtimeMs: mtimes[p] ?? 0 } : null),
  stat: async (p: string) => { if (!(p in files)) throw new Error('missing'); return { isFile: true, size: Buffer.byteLength(files[p]!), mtimeMs: mtimes[p] ?? 0 } },
  read: async (p: string, start: number, len: number) => Buffer.from(files[p]!).subarray(start, start + len),
}) as unknown as MachineFs

describe('Claude Code background jobs', () => {
  it('lists the running shells, agents, teammates and monitors, newest first, from the whole transcript', () => {
    expect(parseClaudeJobs(TRANSCRIPT, '/home/user/.claude/projects/p/s1.jsonl').map(j => [j.id, j.kind, j.command, j.files ?? j.file])).toEqual([
      ['tester@web', 'teammate', '@tester · Write the e2e tests', [`${DIR}/tester-web.output`, '/home/user/.claude/projects/p/s1/subagents/agent-tester-web.jsonl']],
      ['b5', 'monitor', 'CI checks', [`${DIR}/b5.output`]],
      ['b4', 'shell', 'tail -f app.log', `${DIR}/b4.output`],
      ['a2', 'agent', 'Review the parser', `${DIR}/a2.output`],
      ['b1', 'shell', 'npm run build', `${DIR}/b1.output`],
    ])
  })

  it('keeps a shell\'s description as its title, else only its command', () => {
    const lines = [use('t1', 'Bash', { command: 'sleep 15; gh pr view 1', description: 'Wait for smoke on the PR', run_in_background: true }),
      result('t1', `Command running in background with ID: b1. Output is being written to: ${DIR}/b1.output.`), ...shell('b2', 'npm test')]
    const jobs = parseClaudeJobs(lines)
    expect(jobs.map(j => [j.id, j.title, j.command])).toEqual([['b2', undefined, 'npm test'], ['b1', 'Wait for smoke on the PR', 'sleep 15; gh pr view 1']])
    expect(publicJob({ ...jobs[1]!, lines: [] }).title).toBe('Wait for smoke on the PR')
  })

  it('reads a shell\'s last lines (colors, carriage returns, a cut first line) and an agent\'s latest words and calls', () => {
    expect(shellTail('rtial\nstep 1\n\x1b[32mok\x1b[0m\n10%\r50%\r100%\n\n', true)).toEqual(['step 1', 'ok', '100%'])
    const agent = [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Reading the parser.' }, { type: 'tool_use', name: 'Read', input: { file_path: '~/project/a.ts' } }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'file text' }] } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test\n--run' } }] } }),
    ].join('\n')
    expect(agentTail(agent, false)).toEqual(['Reading the parser.', 'Read ~/project/a.ts', 'Bash npm test'])
  })


  it('keeps every running job however long the conversation since, reading only what was added', async () => {
    const nine = Array.from({ length: 9 }, (_, i) => shell(`b${i}`, `job ${i}`)).flat()
    const filler = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'é'.repeat(1_100_000) }] } })
    const files: Record<string, string> = { '/t.jsonl': `${[...nine, filler, filler, filler, filler].join('\n')}\n`, [`${DIR}/b0.output`]: 'first\n' }
    const fs = machine(files)
    // Past TAIL_BYTES: the older jobs come once the history is read in the background.
    await expect.poll(async () => (await readParsedJobs(fs, '/t.jsonl')).map(j => j.id)).toEqual(['b8', 'b7', 'b6', 'b5', 'b4', 'b3', 'b2', 'b1', 'b0'])
    const jobs = await readParsedJobs(fs, '/t.jsonl')
    expect(jobs.at(-1)!.lines).toEqual(['first'])
    expect(publicJob(jobs.at(-1)!)).toEqual({ id: 'b0', kind: 'shell', command: 'job 0', lines: ['first'], startedAt: Date.parse(at(2)) })
    files['/t.jsonl'] += `${ended('b0', 'completed')}\n`
    expect((await readParsedJobs(fs, '/t.jsonl')).map(j => j.id)).not.toContain('b0')
  })
})

describe('A long transcript', () => {
  it('answers from its end first, completes the history in the background, and keeps the progress', async () => {
    const filler = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(1_000_000) }] } })}\n`
    const lines = (l: string[]) => `${l.join('\n')}\n`
    let text = lines(shell('b0', 'old job')) + filler.repeat(Math.ceil(TAIL_BYTES / filler.length) + 3) + lines(shell('b1', 'new job'))
    let buf = Buffer.from(text)
    let read = 0
    let head: (() => void) | null = null
    const held = new Promise<void>((r) => { head = r })
    const fs = {
      stat: async (p: string) => { if (p !== '/long.jsonl') throw new Error('missing'); return { isFile: true, size: buf.length, mtimeMs: 0, ino: 1 } },
      read: async (_p: string, start: number, len: number) => {
        // The history's first chunk waits: the answer must not need it.
        if (start === 0) await held
        read += Math.min(len, buf.length - start)
        return buf.subarray(start, start + len)
      },
    } as unknown as MachineFs
    const [one, two] = await Promise.all([readParsedJobs(fs, '/long.jsonl'), readParsedJobs(fs, '/long.jsonl')])
    expect(one.map(j => j.id)).toEqual(['b1'])
    expect(two.map(j => j.id)).toEqual(['b1'])
    expect(read).toBeLessThanOrEqual(TAIL_BYTES)
    head!()
    await expect.poll(async () => (await readParsedJobs(fs, '/long.jsonl')).map(j => j.id)).toEqual(['b1', 'b0'])
    const whole = read
    expect(whole).toBeLessThan(2 * buf.length)
    // Then only what was added is read.
    const before = buf.length
    text += lines([ended('b1', 'completed')])
    buf = Buffer.from(text)
    expect((await readParsedJobs(fs, '/long.jsonl')).map(j => j.id)).toEqual(['b0'])
    expect(read - whole).toBe(buf.length - before)
  })
})

describe('Jobs a woken coordinator still waits for', () => {
  const since = Date.parse(at(2))

  it('is not known when the file cannot be read', async () => {
    const fs = { stat: () => Promise.reject(new Error('gone')) } as unknown as MachineFs
    expect(await openClaudeJobs(fs, '/t.jsonl', since)).toBeNull()
  })

  it('is not known while its last line is still being written', async () => {
    const files = { '/cut.jsonl': shell('b1', 'npm run build').join('\n') }
    const fs = machine(files)
    expect(await openClaudeJobs(fs, '/cut.jsonl', since)).toBeNull()
    files['/cut.jsonl'] += '\n'
    expect(await openClaudeJobs(fs, '/cut.jsonl', since)).toBe(1)
  })

  it('is not known with a line, or an answer to a call sent to the background, that it cannot read', async () => {
    const files: Record<string, string> = {}, count = (name: string, lines: string[], ...more: [boolean?]) => { files[name] = `${lines.join('\n')}\n`; return openClaudeJobs(machine(files), name, since, ...more) }
    const run = (text: string) => [use('t1', 'Bash', { command: 'x', run_in_background: true }), result('t1', text)]
    expect(await count('/a', run('Started in some new way'))).toBeNull()
    expect(await count('/b', [...shell('b1', 'x'), '{"type":"user"'])).toBeNull()
    expect(await count('/c', [...shell('b1', 'x'), ended('b1', 'paused')])).toBe(1)
    expect(await count('/d', [...shell('b1', 'x'), ended('b1', 'stopped')])).toBe(0)
    // A job whose date is no date, or cannot be: still open, not from before its start.
    for (const timestamp of ['0', '2026-02-30T12:00:00Z', '2001-01-01T00:00:00Z']) {
      const [call, answer] = shell('b1', 'x')
      expect(await count(`/${timestamp}`, [call!, JSON.stringify({ ...JSON.parse(answer!), timestamp })]), timestamp).toBe(1)
    }
    // A wake-up that Claude set itself.
    const wake = [use('t2', 'ScheduleWakeup', { delaySeconds: 60 }), result('t2', 'Scheduled')]
    expect(await count('/e', wake)).toBe(0)
    expect(await count('/f', wake, true)).toBe(1)
  })

  it('is not known while the history before the tail is being read', async () => {
    const filler = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(2000) }] } })}\n`
    const rows = (l: string[]) => `${l.join('\n')}\n`
    const text = Buffer.from(rows(shell('b0', 'old job')) + filler.repeat(Math.ceil(TAIL_BYTES / filler.length) + 3) + rows(shell('b1', 'new job')))
    const fs = {
      stat: async () => ({ size: text.length, mtimeMs: 0, isFile: true, isDir: false, ino: 1 }),
      read: async (_: string, start: number, len: number) => text.subarray(start, start + len),
    } as unknown as MachineFs
    expect(await openClaudeJobs(fs, '/big.jsonl', since)).toBeNull()
    await expect.poll(() => openClaudeJobs(fs, '/big.jsonl', since)).toBe(2)
    expect(await openClaudeJobs(fs, '/big.jsonl', since + 1000)).toBe(0)
  })
})

describe('Claude Code teammates\' output', () => {
  const said = (text: string, extra: object = {}) => JSON.stringify({ type: 'assistant', ...extra, message: { content: [{ type: 'text', text }] } })
  const spawn = (id: string, name: string, result: object) => [use(`s-${name}`, 'Agent', { name, team_name: 'web', description: `${name} work` }),
    JSON.stringify({ type: 'user', timestamp: at(2), toolUseResult: { status: 'teammate_spawned', agent_id: id, name, team_name: 'web', ...result },
      message: { content: [{ type: 'tool_result', tool_use_id: `s-${name}`, content: `Spawned successfully. (internal metadata)\nagent_id: ${id}\nname: ${name}\nThe agent is now running.` }] } })]

  it('reads one in its own pane from its own session in the lead\'s folder, and one in-process from its output file', async () => {
    const P = '/home/user/.claude/projects/p/'
    const files: Record<string, string> = {
      [`${P}lead.jsonl`]: `${[...spawn('tester@web', 'tester', { is_splitpane: true, tmux_pane_id: '%3' }), ...spawn('docs@web', 'docs', { is_splitpane: false, outputFile: `${DIR}/docs-web.output` })].join('\n')}\n`,
      [`${P}old.jsonl`]: said('An older session.', { teamName: 'web', agentName: 'tester' }),
      [`${P}other.jsonl`]: said('Another teammate.', { teamName: 'web', agentName: 'reviewer' }),
      [`${P}child.jsonl`]: [said('Writing the checkout spec.', { teamName: 'web', agentName: 'tester', sessionId: 'c1' }), said('3 tests pass.', { teamName: 'web', agentName: 'tester' })].join('\n'),
      [`${DIR}/docs-web.output`]: said('Docs updated.'),
    }
    const spawned = Date.parse(at(2))
    const jobs = await readParsedJobs(machine(files, { [`${P}old.jsonl`]: spawned - 3_600_000, [`${P}other.jsonl`]: spawned + 5000, [`${P}child.jsonl`]: spawned + 9000 }), `${P}lead.jsonl`)
    expect(jobs.map(j => [j.id, j.lines])).toEqual([['docs@web', ['Docs updated.']], ['tester@web', ['Writing the checkout spec.', '3 tests pass.']]])
  })
})

const FOOTER = '────\n❯ \n────\n  ⏵⏵ auto mode on · 2 shells · ↓ to manage'
const LIST = (rows: string[], sel: number) => ['  Background', `  ${rows.length} shells`,
  ...rows.map((r, i) => `  ${i === sel ? '❯' : ' '} ● ${r.padEnd(52)}   running`),
  '      Earlier in this session (0)', '  ↑/↓ to navigate · x to stop · Enter to view · Esc to close'].join('\n')
const DETAIL = '  sleep 400\n  shell\n  Status:   running\n  Command:  sleep 400\n  Output\n  No output yet\n  ← to go back · x to stop · Enter/Space to close · Esc to close'
const AFTER_X = '  Background\n  1 shell\n  ❯   Earlier in this session (0)\n  ↑/↓ to navigate · Esc to close'

function fakeClaude(rows: string[] | null, first = FOOTER) {
  const sent: string[] = []
  let screen = first
  let sel = 0
  return {
    sent,
    deps: {
      sleep: async () => {},
      read: async () => screen,
      keys: async (k: string[]) => {
        sent.push(...k)
        if (k[0] === 'down' && screen === FOOTER) screen = FOOTER.replace('↓ to manage', 'enter to view tasks')
        else if (k[0] === 'enter') screen = rows ? LIST(rows, sel) : DETAIL
        else if (k[0] === 'down' || k[0] === 'up') screen = LIST(rows!, sel += k[0] === 'down' ? 1 : -1)
        else if (k[0] === 'x') screen = rows ? AFTER_X : FOOTER
        else if (k[0] === 'esc') screen = FOOTER
      },
    },
  }
}

const DEPLOY = '"npm run deploy -- --environment …'
const prod = { command: '"npm run deploy -- --environment production --confirm"' }
const staging = { command: '"npm run deploy -- --environment staging --confirm"' }

describe('Stop through Claude Code\'s Background dialog', () => {
  it('reads the running rows and the selection, or the details view', () => {
    expect(readDialog(LIST(['sleep 400', 'for i in $(seq 1 300); do echo tick $i; sleep 1; …'], 1)))
      .toEqual({ rows: ['sleep 400', 'for i in $(seq 1 300); do echo tick $i; sleep 1; …'], selected: 1 })
    expect(readDialog(DETAIL)).toEqual({ detail: 'sleep 400' })
    expect(readDialog('  Command:  : aaaa production; while :; do echo production;\n            sleep 1; done\n  Output\n  x to stop · Esc to close'))
      .toEqual({ detail: ': aaaa production; while :; do echo production; sleep 1; done' })
    expect(readDialog(FOOTER)).toBeNull()
    expect(namesJob('for i in $(seq 1 300); do …', { command: 'for i in $(seq 1 300); do echo $i; done' })).toBe(true)
    expect(namesJob('sleep 400', { command: 'sleep 4000' })).toBe(false)
    expect(namesJob('@tester', { command: '@tester · Write the e2e tests', names: ['@tester · Write the e2e tests', '@tester', 'tester'] })).toBe(true)
  })

  it('finds a row only when nothing else could be named by it, or when the whole list lines up', () => {
    expect(rowOf([DEPLOY, DEPLOY], [prod, staging], 1)).toBe(1) // same count, same order: the list is ours
    expect(rowOf([DEPLOY, DEPLOY], [prod, staging, { command: 'sleep 1' }], 1)).toBe('ambiguous')
    expect(rowOf([DEPLOY], [prod, staging], 1)).toBe('ambiguous')
    expect(rowOf(['sleep 1', DEPLOY], [staging], 0)).toBe(1)
    expect(rowOf(['sleep 1'], [staging], 0)).toBe('not_found')
  })

  it('moves to the job\'s own row, checks it is selected, presses x, then closes the list', async () => {
    const c = fakeClaude([DEPLOY, DEPLOY])
    expect(await stopClaudeJob(c.deps, [prod, staging], 1)).toBe('stopped')
    expect(c.sent).toEqual(['down', 'enter', 'down', 'x', 'esc'])
  })

  it('refuses a row it cannot tell apart, without pressing x', async () => {
    const c = fakeClaude([DEPLOY, DEPLOY, 'sleep 1'])
    expect(await stopClaudeJob(c.deps, [prod, staging], 1)).toBe('ambiguous')
    expect(c.sent).toEqual(['down', 'enter', 'esc'])
  })

  it('one job: x from its details, which close themselves; never another job; nothing while Claude is busy', async () => {
    const one = fakeClaude(null)
    expect(await stopClaudeJob(one.deps, [{ command: 'sleep 400' }], 0)).toBe('stopped')
    expect(one.sent).toEqual(['down', 'enter', 'x'])
    const other = fakeClaude(null)
    expect(await stopClaudeJob(other.deps, [{ command: 'npm run dev' }], 0)).toBe('not_found')
    expect(other.sent).toEqual(['down', 'enter', 'esc'])
    const busy = fakeClaude(null, '✻ Orbiting… (3s)\n────\n❯ \n────\n  ⏵⏵ auto mode on')
    expect(await stopClaudeJob(busy.deps, [{ command: 'sleep 400' }], 0)).toBe('busy')
    expect(busy.sent).toEqual([])
  })
})
