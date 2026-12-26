// Transcripts: Claude (real lines from a test session + a few synthetic
// lines) and Codex (reduced test rollout + synthetic tool calls).
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { chatSince } from '../server/utils/chatSince'
import { createShellFs, type ShellExec } from '../server/utils/fsx'
import { claudeParser, createTranscripts, extractImage, ompTerminalName, parseLines, stripBlobs } from '../server/utils/transcripts'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const HOME = '/home/user'

describe('Claude', () => {
  const items = parseLines(fx('claude-session.jsonl'), 'claude', 0, HOME)
  const texts = items.map(i => `${i.role}:${i.text}`)

  it('keeps user messages and replies', () => {
    expect(texts).toContain('user:Réponds seulement par le mot : pong')
    expect(texts).toContain('assistant:pong')
    expect(texts).toContain('assistant:ok')
  })

  it('summarizes tools (paths shortened with ~) and marks errors', () => {
    const write = items.find(i => i.role === 'tool' && i.name === 'Write')!
    expect(write.text).toBe('~/dev/sandbox/hello.txt')
    const sleep = items.find(i => i.role === 'tool' && i.name === 'Bash' && i.text === 'Wait 25 seconds')!
    expect(sleep.error).toBe(true)
    const ask = items.find(i => i.role === 'tool' && i.name === 'AskUserQuestion')!
    expect(ask.text).toMatch(/couleur/)
  })

  it('updates each tool call when its own result arrives, without changing a previous read', () => {
    const parser = claudeParser()
    parser.feed([JSON.stringify({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: 'notes.txt' } },
      { type: 'tool_use', id: 'bash', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_use', name: 'Glob', input: { pattern: '*.txt' } },
    ] } })])
    const started = parser.result()
    expect(started.map(i => i.toolPending)).toEqual([true, true, undefined])

    const result = (id: string) => JSON.stringify({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: id, content: 'ok' },
    ] } })
    parser.feed([result('bash')])
    expect(parser.result().map(i => i.toolPending)).toEqual([true, false, undefined])
    expect(started[1]!.toolPending).toBe(true)

    parser.feed([result('read')])
    expect(parser.result().map(i => i.toolPending)).toEqual([false, false, undefined])
  })

  it('montre un message pris en cours de tour (attachment queued_command)', () => {
    expect(texts).toContain('user:Ensuite, réponds aussi : encore')
  })

  it('follows Claude\'s queue (enqueue, remove, dequeue)', () => {
    expect(items.queue).toEqual([{ text: 'Encore une chose', ts: '2026-09-25T11:40:05.000Z', images: 1 }])
  })

  it('counts images and keeps the line position', () => {
    const img = items.find(i => i.role === 'user' && i.images)!
    expect(img.images).toBe(1)
    expect(img.text).toBe('Regarde cette image et décris-la en 3 mots maximum.')
    expect(img.ref).toMatch(/^\d+:\d+$/)
  })

  it('translates compaction, interruption and commands; ignores noise and subagents', () => {
    expect(texts).toContain('system:Conversation compacted')
    expect(texts).toContain('system:Interrupted')
    expect(texts).toContain('cmd:/compact garde le plan')
    expect(texts.some(t => t.startsWith('cmd:/context'))).toBe(true)
    expect(texts.some(t => t.includes('bruit'))).toBe(false)
    expect(texts.some(t => t.includes('sous-agent'))).toBe(false)
    expect(texts.some(t => t.includes('Context Usage'))).toBe(false) // isMeta
    expect(texts.some(t => t.includes('task-notification'))).toBe(false)
  })

  it('keeps Claude Code\'s recap (away_summary) as a quiet system line, where it sits', () => {
    const lines = [
      JSON.stringify({ type: 'assistant', timestamp: '2026-01-01T00:00:01.000Z', message: { content: [{ type: 'text', text: 'Done.' }] } }),
      JSON.stringify({ type: 'system', subtype: 'away_summary', content: 'Fixing the **parser**; next: tests.', timestamp: '2026-01-01T00:00:02.000Z' }),
    ].join('\n')
    expect(parseLines(lines, 'claude', 0, HOME).map(i => [i.role, i.name, i.text])).toEqual([
      ['assistant', undefined, 'Done.'],
      ['system', 'recap', 'Fixing the **parser**; next: tests.'],
    ])
  })

  it('empties base64 images of very long lines before JSON.parse', () => {
    const big = JSON.stringify({ type: 'user', message: { content: [{ type: 'image', source: { data: 'A'.repeat(60000) } }] } })
    const s = stripBlobs(big)
    expect(s.length).toBeLessThan(200)
    expect(JSON.parse(s).message.content[0].source.data).toBe('')
  })
})

describe('Codex', () => {
  const items = parseLines(fx('codex-rollout.jsonl'), 'codex')
  it('keeps the real messages (not the environment context)', () => {
    const msgs = items.filter(i => i.role !== 'tool').map(i => `${i.role}:${i.text}`)
    expect(msgs[0]).toBe('user:Réponds juste : pong')
    expect(msgs[1]).toBe('assistant:pong')
    expect(msgs.some(m => m.includes('environment_context'))).toBe(false)
  })
  it('summarizes tool calls', () => {
    const tools = items.filter(i => i.role === 'tool').map(i => `${i.name}:${i.text}`)
    expect(tools).toEqual(['shell:bash -lc ls -la', 'exec:git status --short', 'exec:write_stdin', 'shell:npm test'])
  })
  it.each([true, false])('completes only the returned call (function output uses an array: %s)', functionArray => {
    const response = (payload: object) => JSON.stringify({ type: 'response_item', payload })
    const output = [{ type: 'input_text', text: 'tool output' }]
    const lines = [
      response({ type: 'function_call', call_id: 'a', name: 'shell', arguments: '{"command":"pwd"}', status: 'completed' }),
      response({ type: 'custom_tool_call', call_id: 'b', name: 'exec', input: 'ls' }),
      response({ type: 'function_call_output', call_id: 'missing', output: 'unmatched result' }),
      response({ type: 'custom_tool_call_output', call_id: 'b', output: functionArray ? '' : output }),
      response({ type: 'function_call_output', call_id: 'a', output: functionArray ? output : '' }),
    ]
    const started = parseLines(lines.slice(0, 3).join('\n'), 'codex')
    expect(started.map(item => item.toolPending)).toEqual([true, true])
    expect(parseLines(lines.slice(0, 4).join('\n'), 'codex').map(item => item.toolPending)).toEqual([true, false])
    const finished = parseLines(lines.join('\n'), 'codex')
    expect(finished.map(item => ({ text: item.text, pending: item.toolPending }))).toEqual([
      { text: 'pwd', pending: false }, { text: 'ls', pending: false },
    ])
    expect(finished.every(item => item.out === undefined && item.omp === undefined)).toBe(true)
    expect(started.map(item => item.toolPending)).toEqual([true, true])
  })
  it('keeps progress unknown for tool calls without an identifier', () => {
    expect(items.filter(item => item.role === 'tool').map(item => item.toolPending))
      .toEqual([undefined, undefined, undefined, undefined])
  })
  it('tracks local shell completion from matching execution events or a function result', () => {
    const call = (ids: object) => JSON.stringify({ type: 'response_item', payload: {
      type: 'local_shell_call', status: 'completed', action: { type: 'exec', command: ['pwd'] }, ...ids,
    } })
    const completed = (id: string, source = 'agent') => JSON.stringify({ type: 'event_msg', payload: {
      type: 'item_completed', item: { type: 'CommandExecution', source, id, status: 'failed', exit_code: 1 },
    } })
    const result = JSON.stringify({ type: 'response_item', payload: {
      type: 'function_call_output', call_id: 'legacy', output: '/work/demo',
    } })
    const lines = [
      completed('a'), call({ call_id: 'a' }), call({ call_id: 'b', id: 'item-b' }), call({ id: 'legacy' }),
      completed('item-b'), completed('b', 'user_shell'), completed('b'), result,
    ]
    const pending = (count: number) => parseLines(lines.slice(0, count).join('\n'), 'codex').map(item => item.toolPending)
    expect(pending(6)).toEqual([false, true, true])
    expect(pending(7)).toEqual([false, false, true])
    expect(pending(8)).toEqual([false, false, false])
  })
  it('compte les images', () => {
    const img = items.find(i => i.images)!
    expect(img.text).toBe('Regarde ça')
    expect(img.images).toBe(1)
  })
})

describe('extractImage', () => {
  const b64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')
  it('never serves an SVG image (or an unknown type) as such', () => {
    const codex = { payload: { content: [{ type: 'input_image', image_url: `data:image/svg+xml;base64,${b64}` }] } }
    expect(extractImage(codex, 0)!.type).toBe('application/octet-stream')
    const claude = { message: { content: [{ type: 'image', source: { media_type: 'text/html', data: b64 } }] } }
    expect(extractImage(claude, 0)!.type).toBe('application/octet-stream')
  })
  it('keeps common image types', () => {
    const d = { message: { content: [{ type: 'image', source: { media_type: 'image/PNG', data: b64 } }] } }
    expect(extractImage(d, 0)!.type).toBe('image/png')
    expect(extractImage(d, 1)).toBeNull()
  })
  it('finds the images of Claude and Codex tool results', () => {
    const b64 = Buffer.from('x').toString('base64')
    const j = (o: object) => JSON.stringify(o)
    const claude = [
      j({ type: 'assistant', timestamp: 't', message: { content: [{ type: 'tool_use', id: 'u1', name: 'Read', input: { file_path: '/x/a.png' } }] } }),
      j({ type: 'user', timestamp: 't', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } }] }] } }),
    ].join('\n')
    const ct = parseLines(claude, 'claude', 0, HOME).find(i => i.role === 'tool')!
    expect(ct.images).toBe(1)
    expect(extractImage(JSON.parse(claude.split('\n')[1]!), ct.imageAt || 0)!.type).toBe('image/jpeg')
    const codex = [
      j({ type: 'response_item', timestamp: 't', payload: { type: 'function_call', name: 'view_image', call_id: 'c1', arguments: '{"path":"/x/a.png"}' } }),
      j({ type: 'response_item', timestamp: 't', payload: { type: 'function_call_output', call_id: 'c1', output: [{ type: 'input_image', image_url: `data:image/webp;base64,${b64}` }] } }),
    ].join('\n')
    const xt = parseLines(codex, 'codex').find(i => i.role === 'tool')!
    expect(xt.images).toBe(1)
    expect(xt.toolPending).toBe(false)
    expect(extractImage(JSON.parse(codex.split('\n')[1]!), 0)!.type).toBe('image/webp')
  })
})

describe('createTranscripts', () => {
  // A temporary $HOME with a Claude transcript and a Codex rollout.
  const home = mkdtempSync(path.join(tmpdir(), 'hw-home-'))
  const claudeDir = path.join(home, '.claude/projects/-home-x')
  mkdirSync(claudeDir, { recursive: true })
  writeFileSync(path.join(claudeDir, 'abc-123.jsonl'), fx('claude-session.jsonl'))
  const codexDir = path.join(home, '.codex/sessions/2026/09/25')
  mkdirSync(codexDir, { recursive: true })
  writeFileSync(path.join(codexDir, 'rollout-2026-09-25T21-29-56-00000000-0000-4000-8000-00000000c0de.jsonl'), fx('codex-rollout.jsonl'))
  const herdr = async () => { throw new Error('pas de Herdr dans les tests') }
  const t = createTranscripts({ home, herdr })
  const claude = { id: 'w1:p1', agent: 'claude', cwd: '/home/x', agentSession: 'abc-123' }

  it('finds the transcript by session id and replies "unchanged"', async () => {
    const r = await t.chat(claude, {})
    expect(r.available).toBe(true)
    expect(r.file).toBe('abc-123.jsonl')
    expect(r.items!.length).toBeGreaterThan(10)
    const again = await t.chat(claude, { since: r.token })
    expect(again.unchanged).toBe(true)
  })

  it('re-reads an older slice (before) and the bottom from a byte (from)', async () => {
    const size = Buffer.byteLength(fx('claude-session.jsonl'))
    const older = await t.chat(claude, { before: Math.floor(size / 2) })
    expect(older.older).toBe(true)
    const tail = await t.chat(claude, { from: Math.floor(size / 2) })
    expect(tail.start).toBe(Math.floor(size / 2))
    expect(tail.items!.length).toBeLessThan((await t.chat(claude, {})).items!.length)
  })

  it('fresh: looks again for a transcript a brand new Claude just wrote', async () => {
    // Herdr answering, with no process yet: the "no file" result is cached.
    const t = createTranscripts({ home, herdr: async () => ({ process_info: { foreground_processes: [] } }) })
    const pane = { id: 'w9:p1', agent: 'claude', cwd: '/home/x', agentSession: 'new-456' }
    expect(await t.chat(pane, {})).toEqual({ available: false, reason: 'not_found' })
    writeFileSync(path.join(claudeDir, 'new-456.jsonl'), fx('claude-session.jsonl'))
    // "No file" stays cached for a few seconds…
    expect((await t.chat(pane, {})).available).toBe(false)
    // …except for a fresh read (Stop or Cancel of the first message).
    expect((await t.chat(pane, { fresh: true })).available).toBe(true)
    expect((await t.chat(pane, {})).available).toBe(true)
  })

  it('gives the preview of the last reply', async () => {
    expect(await t.preview(claude)).toBe('fini encore') // markdown and line breaks flattened
  })

  it('keeps a stable notification identity across reads and changes it for a new reply', async () => {
    const file = path.join(claudeDir, 'notice-example.jsonl')
    const pane = { ...claude, id: 'w8:p1', agentSession: 'notice-example' }
    const line = (text: string, timestamp: string) => JSON.stringify({ type: 'assistant', timestamp, message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n'
    writeFileSync(file, line('First answer', '2026-01-01T00:00:00Z'))
    const first = await t.latestReply(pane)
    expect(first?.text).toBe('First answer')
    expect(await t.latestReply(pane)).toEqual(first)
    writeFileSync(file, line('First answer, with more streamed text', '2026-01-01T00:00:00Z'))
    expect((await t.latestReply(pane))?.key).toBe(first?.key)
    writeFileSync(file, line('First answer', '2026-01-01T00:00:00Z') + line('Next answer', '2026-01-01T00:01:00Z'))
    const next = await t.latestReply(pane)
    expect(next?.text).toBe('Next answer')
    expect(next?.key).not.toBe(first?.key)
  })

  it('re-reads an image by its position', async () => {
    const r = await t.chat(claude, {})
    const it2 = r.items!.find(i => i.images)!
    const img = await t.image(claude, r.file!, it2.ref!, 0)
    // Photo shrunk to JPEG by the browser before sending.
    expect(img!.type).toBe('image/jpeg')
    expect([...img!.body.subarray(0, 2)]).toEqual([0xFF, 0xD8])
    expect(await t.image(claude, 'autre.jsonl', it2.ref!, 0)).toBeNull()
  })

  it('finds a Codex rollout by its id', async () => {
    const codex = { id: 'w2:p1', agent: 'codex', cwd: '/x', agentSession: '00000000-0000-4000-8000-00000000c0de' }
    const r = await t.chat(codex, {})
    expect(r.available).toBe(true)
    expect(r.items![0]!.text).toBe('Réponds juste : pong')
    const it2 = r.items!.find(i => i.images)!
    const img = await t.image(codex, r.file!, it2.ref!, 0)
    expect(img!.type).toBe('image/png')
  })

  it.each(['initial', 'older'] as const)('matches Codex tool results across read windows on the %s page', async page => {
    const id = page === 'initial' ? '00000000-0000-4000-8000-0000000000a1' : '00000000-0000-4000-8000-0000000000b2'
    const codex = { id: `codex:${page}`, agent: 'codex', cwd: '/x', agentSession: id }
    const response = (payload: object) => `${JSON.stringify({ type: 'response_item', payload })}\n`
    const call = (call_id: string, input: string) => response({ type: 'custom_tool_call', call_id, name: 'exec', input })
    const output = (call_id: string, output: unknown) => response({ type: 'custom_tool_call_output', call_id, output })
    const shell = (id: string, command: string) => response({ type: 'local_shell_call', id, action: { command: [command] } })
    const completed = (id: string, source = 'agent') => `${JSON.stringify({
      type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', id, source } },
    })}\n`
    const windowBytes = 2 * 1024 * 1024
    const gap = `${JSON.stringify({ type: 'turn_context', padding: 'x'.repeat(windowBytes / 2) })}\n`.repeat(2)
    const rollout = [
      call('a', 'first call'), call('b', 'second call'), call('reused', 'earlier call'),
      shell('shell-late', 'first shell'), shell('user-shell', 'second shell'),
      completed('shell-early'), output('start-later', 'premature result'),
      gap,
      output('a', { invalid: true }),
      output('b', [{ type: 'input_image', image_url: 'data:image/png;base64,AQID' }]),
      output('b', 'no more images'), completed('shell-late'), completed('user-shell', 'user_shell'),
      call('reused', 'later call'), output('reused', ''), shell('shell-early', 'third shell'),
      call('start-later', 'started after result'),
    ].join('')
    // On the older-page path, the initial read stops at the start of this
    // full page. Use its actual cursor, just like loadOlder.
    const newer = output('a', 'outside the requested older page') + Array.from({ length: 120 }, () => response({
      type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Newer reply' }],
    })).join('')
    const newestPage = `${'{}'.padEnd(windowBytes - newer.length - 1)}\n${newer}`
    writeFileSync(path.join(codexDir, `rollout-2026-09-25T21-30-00-${id}.jsonl`), rollout + (page === 'older' ? newestPage : ''))

    let r = await t.chat(codex, {})
    if (page === 'older') {
      expect(r.items).toHaveLength(120)
      expect(r.start).toBe(Buffer.byteLength(rollout))
      r = await t.chat(codex, { before: r.start })
      expect(r.older).toBe(true)
    }
    expect(r.start).toBe(0)
    expect(r.items?.map(item => [item.text, item.toolPending])).toEqual([
      ['first call', true], ['second call', false], ['earlier call', true],
      ['first shell', false], ['second shell', true],
      ['later call', false], ['third shell', false], ['started after result', true],
    ])
    const image = r.items![1]!
    expect(image.images).toBe(1)
    expect(image.hashes).toEqual(['039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81'])
    expect(await t.image(codex, r.file!, image.ref!, 0)).toEqual({ type: 'image/png', body: Buffer.from([1, 2, 3]) })
  })

  it('answers "no conversation" when the session path is a directory', async () => {
    // A folder named like a rollout (or a Claude transcript): no EISDIR.
    const id = '00000000-0000-4000-8000-0000000d1e00'
    mkdirSync(path.join(codexDir, `rollout-2026-09-25T21-30-00-${id}.jsonl`))
    mkdirSync(path.join(claudeDir, 'dir-789.jsonl'))
    const codex = { id: 'w4:p1', agent: 'codex', cwd: '/x', agentSession: id }
    expect(await t.chat(codex, {})).toEqual({ available: false, reason: 'not_found' })
    const claudeDirPane = { id: 'w5:p1', agent: 'claude', cwd: '/home/x', agentSession: 'dir-789' }
    const t2 = createTranscripts({ home, herdr: async () => ({ process_info: { foreground_processes: [] } }) })
    expect(await t2.chat(claudeDirPane, {})).toEqual({ available: false, reason: 'not_found' })
  })

  it('refuses an unsupported agent', async () => {
    expect(await t.chat({ id: 'w3:p1', agent: null, cwd: null }, {})).toEqual({ available: false, reason: 'unsupported' })
  })
})

describe('omp', () => {
  const j = (o: object) => JSON.stringify(o)
  const msg = (message: object, ts: string, extra = {}) => j({ type: 'message', id: ts, timestamp: ts, message, ...extra })
  const hash = 'ab'.repeat(32)
  const lines = [
    j({ type: 'session', version: 3, id: 's1', timestamp: '2026-01-01T00:00:00Z', cwd: '/home/user/x' }),
    j({ type: 'model_change', timestamp: '2026-01-01T00:00:00Z', model: 'anthropic/claude-opus-5-5' }),
    msg({ role: 'user', content: [{ type: 'text', text: 'rappel injecté' }], synthetic: true, attribution: 'agent' }, '2026-01-01T00:00:01Z'),
    msg({ role: 'developer', content: [{ type: 'text', text: '<system-reminder>todo</system-reminder>' }] }, '2026-01-01T00:00:01Z'),
    msg({ role: 'user', content: [{ type: 'text', text: 'Regarde ça [Image #1, 756x477]' }, { type: 'image', data: `blob:sha256:${hash}`, mimeType: 'image/webp' }], attribution: 'user' }, '2026-01-01T00:00:02Z'),
    msg({ role: 'assistant', content: [
      { type: 'thinking', thinking: 'réflexion privée' },
      { type: 'text', text: 'Je lis.' },
      { type: 'toolCall', id: 't1', name: 'read', arguments: { path: '/home/user/x/a.ts', i: 'Reading a.ts' } },
      { type: 'toolCall', id: 't2', name: 'bash', arguments: { command: 'false\necho' } },
    ] }, '2026-01-01T00:00:03Z'),
    msg({ role: 'toolResult', toolCallId: 't2', toolName: 'bash', content: [{ type: 'text', text: 'exit 1' }], isError: true }, '2026-01-01T00:00:04Z'),
    j({ type: 'custom_message', customType: 'skill-prompt', attribution: 'user', timestamp: '2026-01-01T00:00:05Z', content: '# Skill…', details: { name: 'plan', args: 'la suite' } }),
    j({ type: 'custom_message', customType: 'mid-run-todo-nudge', display: false, attribution: 'agent', timestamp: '2026-01-01T00:00:05Z', content: 'note interne' }),
    j({ type: 'custom_message', customType: 'advisor', display: true, attribution: 'agent', timestamp: '2026-01-01T00:00:05Z', content: '<advisory>\n`a &lt; b`\n</advisory>', details: { notes: [{ note: 'Vérifie `a < b`.', severity: 'concern' }, { note: 'Sinon ok.' }] } }),
    j({ type: 'custom_message', customType: 'irc:incoming', display: true, attribution: 'agent', timestamp: '2026-01-01T00:00:05Z', content: '<irc>\nIncoming IRC message from agent `Main`:\n\nSalut\n</irc>' }),
    msg({ role: 'assistant', content: [], stopReason: 'aborted', errorMessage: 'Interrupted by user' }, '2026-01-01T00:00:06Z'),
    j({ type: 'compaction', timestamp: '2026-01-01T00:00:07Z', summary: 'résumé' }),
    msg({ role: 'user', content: 'Continue', attribution: 'user', steering: true }, '2026-01-01T00:00:08Z'),
    msg({ role: 'assistant', content: [{ type: 'text', text: '**Fini**' }] }, '2026-01-01T00:00:09Z'),
  ].join('\n') + '\n'

  it('keeps user messages, replies and tools; ignores agent injections', () => {
    const items = parseLines(lines, 'omp', 0, HOME)
    expect(items.map(i => `${i.role}:${i.name ? i.name + ' ' : ''}${i.text}${i.error ? ' !' : ''}`)).toEqual([
      'user:Regarde ça',
      'thinking:réflexion privée',
      'assistant:Je lis.',
      'tool:Read Reading a.ts',
      'tool:Bash false !',
      'user:/skill:plan la suite',
      'notice:advisor **concern** — Vérifie `a < b`.\n\nSinon ok.',
      'notice:irc:incoming Incoming IRC message from agent `Main`:\n\nSalut',
      'system:Interrupted',
      'system:Conversation compacted',
      'user:Continue',
      'assistant:**Fini**',
    ])
    expect(items[0]!.images).toBe(1)
    expect(items[0]!.ref).toMatch(/^\d+:\d+$/)
  })

  it('puts "/name args" back instead of a file command\'s text', () => {
    const body = '# Aside\n\nRéponds vite, puis reprends la tâche.'
    const long = `Revue complète du code. ${'Vérifie chaque fichier modifié. '.repeat(8)}`
    const said = (text: string) => msg({ role: 'user', content: [{ type: 'text', text }], attribution: 'user' }, '2026-01-01T00:00:10Z')
    const items = parseLines([said(`${body}\n\nquelle heure ?`), said(body), said(`${long}\n\nfichier : a.ts`), said('# Aside mais autre chose')].join('\n'), 'omp', 0, HOME,
      [{ name: 'aside', body }, { name: 'review', body: `${long}\n\nPlus de consignes : $ARGUMENTS` }])
    expect(items.map(i => i.text)).toEqual(['/aside quelle heure ?', '/aside', '/review', '# Aside mais autre chose'])
  })

  it('attaches the images a tool returned to its action', () => {
    const png = 'cd'.repeat(32)
    const text = [
      msg({ role: 'assistant', content: [
        { type: 'toolCall', id: 'r1', name: 'read', arguments: { path: '/x/shot.png' } },
        { type: 'toolCall', id: 'r2', name: 'bash', arguments: { command: 'ls' } },
      ] }, '2026-01-01T00:00:01Z'),
      msg({ role: 'toolResult', toolCallId: 'r2', content: [{ type: 'text', text: 'a' }] }, '2026-01-01T00:00:02Z'),
      msg({ role: 'toolResult', toolCallId: 'r1', content: [{ type: 'text', text: '' }, { type: 'image', mimeType: 'image/png', data: `blob:sha256:${png}` }] }, '2026-01-01T00:00:03Z'),
    ].join('\n')
    const items = parseLines(text, 'omp', 0, HOME)
    const read = items.find(i => i.name === 'Read')!
    expect(items.find(i => i.name === 'Bash')!.images).toBeUndefined()
    expect(read.images).toBe(1)
    const [start, len] = read.ref!.split(':').map(Number)
    const line = Buffer.from(text).subarray(start, start! + len!).toString()
    expect(extractImage(JSON.parse(line), 0)).toEqual({ type: 'image/png', blob: png })
  })

  it('reads the session reported by the integration (path) and re-reads its images in ~/.omp/agent/blobs', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'hw-omp-'))
    const dir = path.join(home, '.omp/agent/sessions/-x')
    mkdirSync(dir, { recursive: true })
    mkdirSync(path.join(home, '.omp/agent/blobs'), { recursive: true })
    const file = path.join(dir, '2026-01-01T00-00-00-000Z_s1.jsonl')
    writeFileSync(file, lines)
    writeFileSync(path.join(home, '.omp/agent/blobs', hash), Buffer.from('RIFF0000WEBP'))
    const t = createTranscripts({ home, herdr: async () => { throw new Error('pas de Herdr') } })
    const omp = { id: 'wO:p1', agent: 'omp', cwd: '/x', agentSession: file }
    const r = await t.chat(omp, {})
    expect(r.available).toBe(true)
    expect(r.file).toBe(path.basename(file))
    expect(await t.preview(omp)).toBe('Fini')
    const img = await t.image(omp, r.file!, r.items!.find(i => i.images)!.ref!, 0)
    expect(img!.type).toBe('image/webp')
    expect(img!.body.toString()).toBe('RIFF0000WEBP')
    expect((await t.search(omp, 'regarde', Date.now() + 5000)).hits.map(h => h.text)).toEqual(['Regarde ça'])
    expect(await t.chat({ ...omp, id: 'wO:p2', agentSession: path.join(dir, 'absent.jsonl') }, {})).toEqual({ available: false, reason: 'not_found' })
    // Another readable .jsonl, outside omp's sessions: never served.
    const other = path.join(home, 'autre.jsonl')
    writeFileSync(other, lines)
    expect(await t.chat({ ...omp, id: 'wO:p3', agentSession: other }, {})).toEqual({ available: false, reason: 'not_found' })
    expect(await t.chat({ ...omp, id: 'wO:p4', agentSession: `${dir}/../../../../autre.jsonl` }, {})).toEqual({ available: false, reason: 'not_found' })
    // File command from ~/.omp/agent/commands: the conversation shows "/name args".
    mkdirSync(path.join(home, '.omp/agent/commands'), { recursive: true })
    writeFileSync(path.join(home, '.omp/agent/commands/aside.md'), '---\ndescription: Aparté\n---\n# Aside\n\nRéponds vite.\n')
    const withCmd = path.join(dir, '2026-01-02T00-00-00-000Z_s2.jsonl')
    writeFileSync(withCmd, msg({ role: 'user', content: [{ type: 'text', text: '# Aside\n\nRéponds vite.\n\nquelle heure ?' }], attribution: 'user' }, '2026-01-02T00:00:00Z') + '\n')
    const t2 = createTranscripts({ home, herdr: async () => { throw new Error('pas de Herdr') } })
    expect((await t2.chat({ ...omp, id: 'wO:p5', agentSession: withCmd }, {})).items!.map(i => i.text)).toEqual(['/aside quelle heure ?'])
  })

  // Calls a (its result fails, with a photo), b and c, their results past a read window; c has none.
  const split = {
    omp: {
      call: (id: string, ts: string) => ({ type: 'message', timestamp: ts, message: { role: 'assistant', content: [{ type: 'toolCall', id, name: 'bash', arguments: { command: id } }] } }),
      result: (id: string, ts: string, isError = false) => ({ type: 'message', timestamp: ts, message: { role: 'toolResult', toolCallId: id, isError, content: [{ type: 'text', text: 'out' }, ...(isError ? [{ type: 'image', data: 'AQID', mimeType: 'image/png' }] : [])] } }),
      reply: (ts: string) => ({ type: 'message', timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: 'Reply' }] } }),
    },
    claude: {
      call: (id: string, ts: string) => ({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: id } }] } }),
      result: (id: string, ts: string, is_error = false) => ({ type: 'user', timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content: is_error ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AQID' } }] : 'out' }] } }),
      reply: (ts: string) => ({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'text', text: 'Reply' }] } }),
    },
  }
  it.each(['omp', 'claude'] as const)('matches %s results with their calls across read windows and pages', async (agent) => {
    const home = mkdtempSync(path.join(tmpdir(), 'hw-split-')), id = '00000000-0000-4000-8000-0000000000c3'
    const dir = path.join(home, agent === 'omp' ? '.omp/agent/sessions/-x' : '.claude/projects/-x'), file = path.join(dir, `${id}.jsonl`)
    mkdirSync(dir, { recursive: true })
    const k = split[agent], at = (s: number) => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString()
    const text = (lines: object[]) => lines.map(l => `${JSON.stringify(l)}\n`).join('')
    const gap = text(Array.from({ length: 3 }, () => ({ type: 'custom', padding: 'x'.repeat(1024 * 1024) })))
    const calls = text([k.call('a', at(10)), k.call('b', at(11)), k.call('c', at(12))])
    const results = text([k.result('a', at(20), true), k.result('b', at(21)), k.result('unknown', at(22))])
    const t = createTranscripts({ home, herdr: async () => ({}) })
    const pane = { id: 'wS:p1', agent, cwd: '/x', agentSession: agent === 'omp' ? file : id }
    writeFileSync(file, calls + gap + results)
    const tools = (list: { role: string }[] | null | undefined) => list?.filter(i => i.role === 'tool')
    const known = [{ toolPending: false, error: true, images: 1, hashes: [expect.any(String)] }, { toolPending: false }, { toolPending: true }]
    const near = await t.chat(pane, {})
    expect(tools(near.items)).toMatchObject(known)
    const shown = near.items!.find(i => i.images)!
    expect((await t.image(pane, near.file!, shown.ref!, shown.imageAt ?? 0))?.body).toEqual(Buffer.from([1, 2, 3]))
    // More than a page of replies since the calls.
    writeFileSync(file, text([k.reply(at(1))]) + gap + calls + gap + text(Array.from({ length: 130 }, () => k.reply(at(15)))) + results + gap + text(Array.from({ length: 130 }, () => k.reply(at(30)))))
    expect(tools((await t.chat(pane, {})).items)).toEqual([])
    expect(tools(await chatSince(o => t.chat(pane, o), Date.parse(at(5))))).toMatchObject(known)
  })

  it('names omp terminals like omp does', () => {
    expect(ompTerminalName('pts/3')).toBe('pts-3')
    expect(ompTerminalName('/dev/pts/15\n')).toBe('pts-15')
    expect(ompTerminalName('ttys003')).toBe('ttys003')
    expect(ompTerminalName('s003')).toBe('ttys003')
    for (const none of ['?', '??', '-', '', null, undefined, '../x', 'pts/../../x']) expect(ompTerminalName(none)).toBeNull()
  })

  it('finds the session of an omp terminal from its tty (terminal-sessions)', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'hw-omp-tty-'))
    const dir = path.join(home, '.omp/agent/sessions/-x')
    mkdirSync(dir, { recursive: true })
    mkdirSync(path.join(home, '.omp/agent/terminal-sessions'), { recursive: true })
    const crumb = (name: string, session: string) => writeFileSync(path.join(home, '.omp/agent/terminal-sessions', name), `/x\n${session}\ncwdstat 1 2\n`)
    const file = path.join(dir, '2026-01-01T00-00-00-000Z_s1.jsonl')
    writeFileSync(file, lines)
    const herdr = async () => ({ process_info: { foreground_processes: [{ pid: 321, name: 'omp', argv: ['omp'] }] } })
    const ttys: Record<number, string | null> = { 321: 'pts/3' }
    const t = createTranscripts({ home, herdr, ttyOf: async pid => ttys[pid] ?? null })
    const pane = (id: string) => ({ id, agent: 'omp', cwd: '/x' })

    // No terminal-sessions file for that tty (and no session folder for /x): nothing.
    expect(await t.locate(pane('a'))).toBeNull()
    // Valid mapping pts/3 -> pts-3.
    crumb('pts-3', file)
    expect(await t.locate(pane('b'))).toEqual({ file, session: file })
    expect((await t.chat(pane('b2'), {})).available).toBe(true)
    // /new: the terminal now points at another file (a pane looked up again).
    const next = path.join(dir, '2026-01-02T00-00-00-000Z_s2.jsonl')
    writeFileSync(next, lines)
    crumb('pts-3', next)
    t.forget('b')
    expect(await t.locate(pane('b'))).toEqual({ file: next, session: next })
    // A tty with no terminal, or no breadcrumb for it: only the folder lookup remains (empty for /x).
    ttys[321] = null
    expect(await t.locate(pane('c'))).toBeNull()
    ttys[321] = 'pts/9'
    expect(await t.locate(pane('d'))).toBeNull()
    // Without a way to read the tty (no ttyOf): the folder lookup alone, empty for /x.
    expect(await createTranscripts({ home, herdr }).locate(pane('e'))).toBeNull()

    // Only an omp session file under ~/.omp/agent/sessions, absolute, .jsonl, existing.
    ttys[321] = 'pts/3'
    const outside = path.join(home, 'autre.jsonl')
    writeFileSync(outside, lines)
    const other = path.join(home, '.claude/projects/-x/s.jsonl')
    mkdirSync(path.dirname(other), { recursive: true })
    writeFileSync(other, lines)
    const bad = [outside, other, `${dir}/../../../../autre.jsonl`, path.join(dir, 'absent.jsonl'), path.relative(home, file), path.join(dir, 'x.txt'), dir, '']
    for (const [i, session] of bad.entries()) {
      crumb('pts-3', session)
      expect(await t.locate(pane(`bad${i}`)), session).toBeNull()
    }
  })

  it('falls back to the newest session of the terminal\'s omp folder when its tty names none', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'hw-omp-folder-'))
    const cwd = path.join(home, 'proj')
    const dir = path.join(home, '.omp/agent/sessions/-proj')
    const crumbs = path.join(home, '.omp/agent/terminal-sessions')
    mkdirSync(dir, { recursive: true })
    mkdirSync(crumbs, { recursive: true })
    const older = path.join(dir, '2026-01-01T00-00-00-000Z_s1.jsonl')
    const newest = path.join(dir, '2026-01-02T00-00-00-000Z_s2.jsonl')
    for (const [file, ago] of [[older, 7_200_000], [newest, 3_600_000]] as const) {
      writeFileSync(file, lines)
      const at = new Date(Date.now() - ago)
      utimesSync(file, at, at)
    }
    const herdr = async () => ({ process_info: { foreground_processes: [{ pid: 321, name: 'omp', argv: ['omp'] }] } })
    const ttys: Record<number, string | null> = { 321: 'pts/3' }
    const t = createTranscripts({ home, herdr, ttyOf: async pid => ttys[pid] ?? null })
    const pane = (id: string) => ({ id, agent: 'omp', cwd })
    const guess = { file: newest, session: path.basename(newest, '.jsonl'), guessed: true }

    // No terminal-sessions file for the tty, no tty, no way to read it: the folder's newest session.
    expect(await t.locate(pane('a'))).toEqual(guess)
    ttys[321] = null
    expect(await t.locate(pane('b'))).toEqual(guess)
    expect(await createTranscripts({ home, herdr }).locate(pane('c'))).toEqual(guess)
    // The terminal's own file is no guess, and wins over a newer file of the folder.
    ttys[321] = 'pts/3'
    writeFileSync(path.join(crumbs, 'pts-3'), `${cwd}\n${older}\ncwdstat 1 2\n`)
    expect(await t.locate(pane('d'))).toEqual({ file: older, session: older })
    // The file it names does not exist yet (omp writes it with its first reply): not another conversation meanwhile.
    writeFileSync(path.join(crumbs, 'pts-3'), `${cwd}\n${path.join(dir, '2026-01-03T00-00-00-000Z_s3.jsonl')}\ncwdstat 1 2\n`)
    expect(await t.locate(pane('e'))).toBeNull()
  })

  it('looks for an omp session again after a second, not 8: its file only appears with the first reply', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'hw-omp-miss-'))
    const dir = path.join(home, '.omp/agent/sessions/-x')
    mkdirSync(dir, { recursive: true })
    mkdirSync(path.join(home, '.omp/agent/terminal-sessions'), { recursive: true })
    const crumb = (session: string, fresh: boolean) => writeFileSync(path.join(home, '.omp/agent/terminal-sessions/pts-3'), `/x\n${session}\n${fresh ? 'fresh\n' : ''}cwdstat 1 2\n`)
    const file = path.join(dir, '2026-01-01T00-00-00-000Z_s1.jsonl')
    const next = path.join(dir, '2026-01-02T00-00-00-000Z_s2.jsonl')
    const herdr = async () => ({ process_info: { foreground_processes: [{ pid: 321, name: 'omp', argv: ['omp'] }] } })
    const t = createTranscripts({ home, herdr, ttyOf: async () => 'pts/3' })
    const omp = { id: 'wM:p1', agent: 'omp', cwd: '/x' }
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // A new omp has written its terminal-sessions file (marked fresh), not its session file.
      crumb(file, true)
      expect(await t.chat(omp, {})).toEqual({ available: false, reason: 'not_found' })
      // Its first reply creates the file: the next poll still gets the answer it just had…
      writeFileSync(file, lines)
      crumb(file, false)
      vi.advanceTimersByTime(500)
      expect((await t.chat(omp, {})).available).toBe(false)
      // …and the conversation shows a second later (8 s would leave "No conversation" that long).
      vi.advanceTimersByTime(600)
      const r = await t.chat(omp, {})
      expect(r.available).toBe(true)
      expect(r.items!.map(i => i.role)).toContain('assistant')
      // A conversation found is kept 8 s, as for every agent: /new shows after that.
      writeFileSync(next, lines)
      crumb(next, false)
      vi.advanceTimersByTime(5000)
      expect(await t.locate(omp)).toEqual({ file, session: file })
      vi.advanceTimersByTime(4000)
      expect(await t.locate(omp)).toEqual({ file: next, session: next })
    } finally { vi.useRealTimers() }
  })

  it('ignores the terminal-sessions file a tty\'s previous omp left, unless omp continues a session', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'hw-omp-stale-'))
    const dir = path.join(home, '.omp/agent/sessions/-x')
    const crumbs = path.join(home, '.omp/agent/terminal-sessions')
    mkdirSync(dir, { recursive: true })
    mkdirSync(crumbs, { recursive: true })
    const previous = path.join(dir, '2026-01-01T00-00-00-000Z_s1.jsonl')
    writeFileSync(previous, lines)
    const found = { file: previous, session: previous }
    // The terminal's folder holds a session written since the terminal appeared: it never stands in for a
    // terminal-sessions file refused as stale (the folder lookup is for a tty that names nothing).
    const recent = path.join(home, '.omp/agent/sessions/--x--/2026-01-02T00-00-00-000Z_s2.jsonl')
    mkdirSync(path.dirname(recent), { recursive: true })
    writeFileSync(recent, lines)
    // The terminal-sessions file of the tty, last written `ago` ms ago.
    const crumb = (ago: number) => {
      const f = path.join(crumbs, 'ttys002')
      writeFileSync(f, `/x\n${previous}\ncwdstat 1 2\n`)
      const at = new Date(Date.now() - ago)
      utimesSync(f, at, at)
    }
    let argv = ['omp']
    const herdr = async () => ({ process_info: { foreground_processes: [{ pid: 7, name: 'omp', argv }] } })
    const t = createTranscripts({ home, herdr, ttyOf: async () => 'ttys002' })
    const born = Date.now() - 60_000 // the terminal appeared a minute ago
    let n = 0
    const pane = () => ({ id: `wS:p${++n}`, agent: 'omp', cwd: '/x', bornAt: born })

    // Written an hour ago, before this terminal existed: the previous omp's, not this one's.
    crumb(3_600_000)
    expect(await t.locate(pane())).toBeNull()
    // The new omp rewrote it when it started its session.
    crumb(30_000)
    expect(await t.locate(pane())).toEqual(found)
    // A margin for the clocks and the file's date: a second before the terminal counts, three do not.
    crumb(61_000)
    expect(await t.locate(pane())).toEqual(found)
    crumb(63_000)
    expect(await t.locate(pane())).toBeNull()

    // omp asked to continue a session keeps the file it finds, unchanged, so older than the terminal.
    crumb(3_600_000)
    for (const args of [['omp', '-c'], ['omp', '--continue'], ['omp', '-r', 'abc'], ['omp', '--resume=abc'], ['omp', '--restore', previous], ['omp', '--session', previous]]) {
      argv = args
      expect(await t.locate(pane()), args.join(' ')).toEqual(found)
    }
    // Other launches (a prompt, other flags, no session at all) have nothing of the previous omp's.
    for (const args of [['omp'], ['omp', '--model', 'opus'], ['omp', 'continue the work'], ['omp', '--no-session'], ['omp', '--session-dir', '/tmp/s']]) {
      argv = args
      expect(await t.locate(pane()), args.join(' ')).toBeNull()
    }
    // A pane whose birth is unknown has nothing to be compared with: the file is read as before.
    argv = ['omp']
    expect(await t.locate({ id: 'wS:nb', agent: 'omp', cwd: '/x' })).toEqual(found)
  })

  it('the session a terminal\'s omp is in: read each time, only from a record written since the terminal started', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'hw-omp-now-'))
    const dir = path.join(home, '.omp/agent/sessions/-x'), record = path.join(home, '.omp/agent/terminal-sessions/pts-3')
    mkdirSync(dir, { recursive: true })
    mkdirSync(path.dirname(record), { recursive: true })
    const [a, b] = ['a', 'b'].map(n => path.join(dir, `${n}.jsonl`)) as [string, string]
    writeFileSync(a, lines)
    writeFileSync(b, lines)
    const crumb = (session: string, ago = 0) => {
      writeFileSync(record, `/x\n${session}\ncwdstat 1 2\n`)
      const at = new Date(Date.now() - ago)
      utimesSync(record, at, at)
    }
    const herdr = async () => ({ process_info: { foreground_processes: [{ pid: 7, name: 'omp', argv: ['omp', `--resume=${a}`] }] } })
    const t = createTranscripts({ home, herdr, ttyOf: async () => 'pts/3' })
    const omp = { id: 'wN:p1', agent: 'omp', cwd: '/x', bornAt: Date.now() - 15_000 }
    // The tty's previous omp wrote it, be it in the very second this terminal started: it says nothing of this one.
    crumb(b, 60_000)
    expect(await t.ompSession(omp)).toBeNull()
    for (const [written, born, known] of [[10_200, 10_800, false], [10_000, 10_800, false], [10_800, 10_800, true], [10_900, 10_800, true]] as const) {
      utimesSync(record, written / 1000, written / 1000)
      expect(await t.ompSession({ ...omp, bornAt: born }), `${written} for ${born}`).toEqual(known ? { file: b } : null)
    }
    crumb(a)
    expect(await t.ompSession(omp)).toEqual({ file: a })
    // /new or /resume right after: seen at once, where locate still keeps the one before.
    await t.locate(omp)
    crumb(b)
    expect(await t.locate(omp)).toMatchObject({ file: a })
    expect(await t.ompSession(omp)).toEqual({ file: b })
    crumb(path.join(dir, 'absent.jsonl'))
    expect(await t.ompSession(omp)).toEqual({ file: null })
    expect(await t.ompSession({ ...omp, bornAt: undefined })).toBeNull()
  })

  it('the session a remote terminal\'s omp is in is read past the cache of file dates', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'hw-omp-remote-'))
    const dir = path.join(home, '.omp/agent/sessions/-x'), record = path.join(home, '.omp/agent/terminal-sessions/pts-3')
    mkdirSync(dir, { recursive: true })
    mkdirSync(path.dirname(record), { recursive: true })
    const [a, b] = ['a', 'b'].map(n => path.join(dir, `${n}.jsonl`)) as [string, string]
    writeFileSync(a, lines)
    const born = Date.now() - 5_000
    const crumb = (session: string, at: number) => {
      writeFileSync(record, `/x\n${session}\ncwdstat 1 2\n`)
      utimesSync(record, at / 1000, at / 1000)
    }
    const herdr = async () => ({ process_info: { foreground_processes: [{ pid: 7, name: 'omp', argv: ['omp', `--resume=${a}`] }] } })
    const shell: ShellExec = async (script, args = []) => {
      const r = spawnSync('sh', ['-c', script, 'sh', ...args])
      return { code: r.status, stdout: r.stdout, stderr: String(r.stderr) }
    }
    const t = createTranscripts({ home, herdr, fs: createShellFs(shell, { statTtlMs: 60_000 }), ttyOf: async () => 'pts/3' })
    const omp = { id: 'wR:p1', agent: 'omp', cwd: '/x', bornAt: born }
    // Cached: the previous omp's date, and no file b.
    crumb(a, born - 600)
    expect(await t.ompSession(omp)).toBeNull()
    crumb(b, born + 600)
    expect(await t.ompSession(omp)).toEqual({ file: null })
    writeFileSync(b, lines)
    expect(await t.ompSession(omp)).toEqual({ file: b })
  })

  it('keeps reading an omp session as omp while the pane reports another agent', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'hw-omp-kind-'))
    const dir = path.join(home, '.omp/agent/sessions/-x')
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, '2026-01-01T00-00-00-000Z_s1.jsonl')
    const say = (text: string) => msg({ role: 'user', content: [{ type: 'text', text }], attribution: 'user' }, '2026-01-01T00:00:00Z') + '\n'
    writeFileSync(file, say('first'))
    const t = createTranscripts({ home, herdr: async () => { throw new Error('pas de Herdr') } })
    const omp = { id: 'wK:p1', agent: 'omp', cwd: '/x', agentSession: file }
    expect((await t.chat(omp, {})).items!.map(i => i.text)).toEqual(['first'])
    // The file grows, then the pane is first read while it reports Codex with the same session.
    writeFileSync(file, say('first') + say('second'))
    expect((await t.chat({ ...omp, agent: 'codex' }, {})).items!.map(i => i.text)).toEqual(['first', 'second'])
    expect((await t.chat({ ...omp, agent: 'codex' }, { from: 0 })).items!.map(i => i.text)).toEqual(['first', 'second'])
    expect((await t.chat(omp, {})).items!.map(i => i.text)).toEqual(['first', 'second'])
    expect((await t.chat(omp, { from: 0 })).items!.map(i => i.text)).toEqual(['first', 'second'])
  })
})

describe('Codex with a shared daemon (session hook reported to the wrong pane)', () => {
  // Three Codex in the same folder; the app-server daemon, started by the first,
  // reports the third one's session to the first pane.
  const home = mkdtempSync(path.join(tmpdir(), 'hw-codex-'))
  const now = new Date()
  const dir = path.join(home, '.codex/sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'))
  mkdirSync(dir, { recursive: true })
  const T = now.getTime() - 3 * 3600000
  const born = { a: T, b: T + 3600000, c: T + 3600000 + 200000 }
  const roll = (id: string, ts: number) => writeFileSync(path.join(dir, `rollout-x-${id}.jsonl`), JSON.stringify({
    type: 'session_meta', payload: { id, timestamp: new Date(ts).toISOString(), cwd: '/repo', thread_source: 'user' },
  }) + '\n')
  roll('ra', born.a + 4000)
  roll('rb', born.b + 1000)
  roll('rc', born.c + 1000)
  roll('guardian', born.c + 1200) // not a main conversation: never chosen
  writeFileSync(path.join(dir, 'rollout-x-guardian.jsonl'), JSON.stringify({
    type: 'session_meta', payload: { id: 'guardian', parent_thread_id: 'rc', timestamp: new Date(born.c + 1200).toISOString(), cwd: '/repo', thread_source: 'guardian_review' },
  }) + '\n')
  const t = createTranscripts({ home, herdr: async () => { throw new Error('pas de Herdr') } })
  const a = { id: 'wA:p1', agent: 'codex', cwd: '/repo', agentSession: 'rc', bornAt: born.a }
  const b = { id: 'wB:p1', agent: 'codex', cwd: '/repo', agentSession: null, bornAt: born.b }
  const c = { id: 'wC:p1', agent: 'codex', cwd: '/repo', agentSession: null, bornAt: born.c }
  t.observe([a, b, c])

  it('attaches each Codex to the conversation born with it', async () => {
    expect((await t.locate(a))?.session).toBe('ra')
    expect((await t.locate(b))?.session).toBe('rb')
    expect((await t.locate(c))?.session).toBe('rc')
  })

  it('reads the session noted when it was put to sleep, whichever other pane has it, or none', async () => {
    expect((await t.locate({ ...a, asleep: 'asleep' }))?.session).toBe('rc')
    expect(await t.locate({ ...a, agentSession: 'nowhere', asleep: 'failed' })).toBeNull()
    expect((await t.locate(a))?.session).toBe('ra')
  })

  it('follows a reported session that belongs to no other pane (/new, resume)', async () => {
    roll('rnew', born.c + 600000)
    t.forget(a.id)
    expect((await t.locate({ ...a, agentSession: 'rnew' }))?.session).toBe('rnew')
  })
})

describe('Codex resumed conversations without a session hook', () => {
  const oldId = '01a15c41-b7d5-74d3-97e2-dff010dfdda8'
  const newId = '01a18706-8e7e-7063-8a6d-0ca13e80f862'
  function setup(args = ['codex', 'resume', oldId]) {
    const home = mkdtempSync(path.join(tmpdir(), 'hw-codex-resume-'))
    const now = Date.now()
    const write = (id: string, ts: number, mtime: number, text: string) => {
      const date = new Date(ts)
      const dir = path.join(home, '.codex/sessions', String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'))
      mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `rollout-test-${id}.jsonl`)
      writeFileSync(file, [
        { type: 'session_meta', payload: { id, cwd: '/repo', timestamp: date.toISOString(), thread_source: 'user' } },
        { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
      ].map(v => JSON.stringify(v)).join('\n') + '\n')
      utimesSync(file, new Date(mtime), new Date(mtime))
      return file
    }
    const old = write(oldId, now - 9 * 86400000, now - 1000, 'Existing conversation is still here.')
    const pane = { id: 'w1:p1', agent: 'codex', cwd: '/repo', agentSession: null, bornAt: now - 120000 }
    const herdr = async () => ({ process_info: { foreground_processes: [{ name: 'codex', argv: args }] } })
    const t = createTranscripts({ home, herdr })
    return { t, pane, old, write, now }
  }

  it('reads the explicit resumed transcript even when it predates the pane and recent directories', async () => {
    const { t, pane, old } = setup()
    expect(await t.locate(pane)).toEqual({ file: old, session: oldId })
    const response = await t.chat(pane, {})
    expect(response.available).toBe(true)
    expect(response.items?.map(i => i.text)).toEqual(['Existing conversation is still here.'])
  })

  it('keeps the recent conversation claimed by another pane separate', async () => {
    const { t, pane, old, write, now } = setup()
    write(newId, now - 60000, now, 'Another pane.')
    t.observe([pane, { ...pane, id: 'w1:p2', bornAt: now - 60000 }])
    expect(await t.locate(pane)).toEqual({ file: old, session: oldId })
  })

  it('can follow /new instead of permanently pinning the resumed launch session', async () => {
    const { t, pane, write, now } = setup()
    const file = write(newId, now - 5000, now, 'A new conversation.')
    expect(await t.locate(pane)).toEqual({ file, session: newId, guessed: true })
  })

  it('does not treat the prompt after --last as an explicit session id', async () => {
    const { t, pane } = setup(['codex', 'resume', '--last', oldId])
    expect(await t.locate(pane)).toBeNull()
  })
})

describe('/clear', () => {
  const j = (o: object) => JSON.stringify(o)
  const u = (content: string, ts: string) => j({ type: 'user', timestamp: ts, message: { role: 'user', content } })
  it('"Conversation effacée" separator, without attached output', () => {
    const items = parseLines([
      u('<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>', '2026-01-01T00:00:00Z'),
      u('<local-command-stdout>✔ Update installed · Restart to update</local-command-stdout>', '2026-01-01T00:00:01Z'),
      j({ type: 'system', subtype: 'local_command', timestamp: '2026-01-01T00:00:02Z', content: '<command-name>/new</command-name><command-args></command-args>' }),
      j({ type: 'system', subtype: 'local_command', timestamp: '2026-01-01T00:00:03Z', content: '<local-command-stdout>(no content)</local-command-stdout>' }),
      u('<command-name>/compact</command-name><command-args></command-args>', '2026-01-01T00:00:04Z'),
      u('<local-command-stdout>Compacted</local-command-stdout>', '2026-01-01T00:00:05Z'),
    ].join('\n'), 'claude')
    expect(items.map(i => `${i.role}:${i.text}`)).toEqual(['system:Conversation cleared', 'system:Conversation cleared', 'cmd:/compact'])
    expect(items.some(i => i.out)).toBe(false)
  })
})

describe('"/" commands', () => {
  const j = (o: object) => JSON.stringify(o)
  const u = (content: unknown, ts: string, extra = {}) => j({ type: 'user', timestamp: ts, message: { role: 'user', content }, ...extra })
  const a = (text: string, ts: string) => j({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text }] } })
  const cmd = (name: string, args = '') => `<command-message>${name.slice(1)}</command-message>\n<command-name>${name}</command-name>\n<command-args>${args}</command-args>`
  const run = (lines: string[]) => parseLines(lines.join('\n'), 'claude').map(i => `${i.role}:${i.text}${i.out ? `|${i.out}` : ''}`)

  it('skill followed by a reply: normal user message, without screen output', () => {
    expect(run([
      u(cmd('/daily-log', 'hier'), '2026-01-01T00:00:00Z'),
      u('<local-command-stdout>Running 1 shell command…\n* Working… (1s · ↓ 113 tokens · thinking)\nTip: use /help</local-command-stdout>', '2026-01-01T00:00:01Z'),
      u([{ type: 'text', text: 'Base directory for this skill: /x' }], '2026-01-01T00:00:01Z', { isMeta: true }),
      a('Voici le journal.', '2026-01-01T00:00:02Z'),
    ])).toEqual(['user:/daily-log hier', 'assistant:Voici le journal.'])
  })

  it('local command: one useful line, the full output kept for a tap', () => {
    expect(run([
      u(cmd('/cost'), '2026-01-01T00:00:00Z'),
      u('<local-command-stdout>Total cost: $0.12\nTotal duration: 3m</local-command-stdout>', '2026-01-01T00:00:01Z'),
      u(cmd('/status'), '2026-01-01T00:00:02Z'),
      u('<local-command-stdout>* Working… (1s)\nTip: press ?</local-command-stdout>', '2026-01-01T00:00:03Z'),
      a('Rien à voir.', '2026-01-01T00:00:10Z'),
    ])).toEqual(['cmd:/cost → Total cost: $0.12|Total cost: $0.12\nTotal duration: 3m', 'user:/status', 'assistant:Rien à voir.'])
  })

  it('local command: no full output when the line says it all, or when it is screen text only', () => {
    expect(run([
      u(cmd('/cost'), '2026-01-01T00:00:00Z'),
      u('<local-command-stdout>Total cost: $0.12</local-command-stdout>', '2026-01-01T00:00:01Z'),
      u(cmd('/doctor'), '2026-01-01T00:00:02Z'),
      u('<local-command-stdout>✔ Update installed · Restart to update</local-command-stdout>', '2026-01-01T00:00:03Z'),
    ])).toEqual(['cmd:/cost → Total cost: $0.12', 'cmd:/doctor'])
  })

  it('"!" command: keeps its block and its real output', () => {
    expect(run([
      u('<bash-input>ls</bash-input>', '2026-01-01T00:00:00Z'),
      u('<bash-stdout>a.txt</bash-stdout><bash-stderr></bash-stderr>', '2026-01-01T00:00:01Z'),
    ])).toEqual(['bash:ls|a.txt'])
  })
})

describe('Claude narration stored in a thinking block', () => {
  const line = (o: object) => JSON.stringify(o)
  const lines = [
    line({ type: 'user', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: 'Is the cache size fine?' } }),
    line({ type: 'assistant', timestamp: '2026-01-01T00:00:01Z', message: { id: 'm1', role: 'assistant', content: [
      { type: 'thinking', thinking: '' },
      { type: 'thinking', thinking: 'Checked: the cache keeps files as they are.' },
      { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'du -sh cache', description: 'Measure cache' } },
    ] } }),
    line({ type: 'user', timestamp: '2026-01-01T00:00:02Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: '12M cache' }] } }),
    line({ type: 'assistant', timestamp: '2026-01-01T00:00:03Z', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'The cache is 12 MB.' }] } }),
  ].join('\n') + '\n'

  it('shows the narration in order and hides empty thinking', () => {
    const items = parseLines(lines, 'claude', 0, HOME)
    const seq = items.map(i => i.role)
    expect(seq.filter(r => r === 'assistant')).toHaveLength(2)
    const texts = items.filter(i => i.role === 'assistant').map(i => i.text)
    expect(texts).toEqual(['Checked: the cache keeps files as they are.', 'The cache is 12 MB.'])
    const user = seq.indexOf('user')
    const narration = items.findIndex(i => i.text === 'Checked: the cache keeps files as they are.')
    const tool = seq.indexOf('tool')
    expect(user).toBeLessThan(narration)
    expect(narration).toBeLessThan(tool)
  })
})


describe('user paragraph spacing', () => {
  const text = 'First paragraph.\n\nSecond paragraph.\n\n\nThird paragraph.'
  const cases = [
    ['claude', { type: 'user', message: { role: 'user', content: text } }],
    ['claude', { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }],
    ['claude', { type: 'user', message: { role: 'user', content: `<pasted_content id="example">\n${text}\n</pasted_content id="example">` } }],
    ['codex', { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }],
    ['omp', { type: 'message', message: { role: 'user', content: [{ type: 'text', text }], attribution: 'user' } }],
  ] as const

  it.each(cases)('%s preserves every internal newline', (kind, line) => {
    expect(parseLines(JSON.stringify(line), kind).find(i => i.role === 'user')?.text).toBe(text)
  })
})
