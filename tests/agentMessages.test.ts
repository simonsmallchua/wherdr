// A message another agent sent with `hc send` is that agent's, not the user's:
// a notice naming its sender. What the user typed stays theirs.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentMessages } from '../shared/agentMessage'
import { pendingQueue } from '../app/utils/pendingQueue'
import { nameSenders } from '../server/utils/agentSenders'
import { hitsInLine } from '../server/utils/conversationSearch'
import { createPmStore } from '../server/utils/pmStore'
import { parseLines } from '../server/utils/transcripts'
import type { ChatItem } from '../shared/types'

const ts = '2026-01-01T10:00:00.000Z'
const line = (o: object) => JSON.stringify(o)
const omp = (text: string, more = {}) => line({ type: 'message', timestamp: ts, message: { role: 'user', attribution: 'user', content: [{ type: 'text', text }], ...more } })
const claude = (content: unknown, more = {}) => line({ type: 'user', timestamp: ts, message: { role: 'user', content }, ...more })
const codex = (text: string) => line({ type: 'response_item', timestamp: ts, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
const shown = (kind: string, ...lines: string[]) => parseLines(lines.join('\n'), kind).map(i => [i.role, i.from ?? null, i.text])
const NOTE = '<system-notice>\nUser interjection during work: priority; re-read.\n</system-notice>\n'

describe('hc send in a conversation', () => {
  it.each([['omp', omp], ['claude', claude], ['codex', codex]] as const)('%s: a notice with its sender, not the user\'s message', (kind, say) => {
    expect(shown(kind, say('<hc from="t7" reach="hc send t7 when done">**Rebase** first.\nThen test.</hc>'))).toEqual([['notice', 't7', '**Rebase** first.\nThen test.']])
    expect(shown(kind, say('<hc reach="x" from="host-b/t7 review">Done.</hc>'))).toEqual([['notice', 'host-b/t7 review', 'Done.']])
  })

  it.each([['omp', omp], ['claude', claude], ['codex', codex]] as const)('%s: a quoted, broken or unknown wrapper stays the user\'s, as written', (kind, say) => {
    for (const text of [
      'Why do I see <hc from="t7">hello</hc> here?',
      '<hc from="t7">hello</hc>\nwhat is this?',
      '<hc from="t7">one</hc> and <hc from="t8">two</hc>',
      '<hc from="t7">no end',
      '<hc reach="x">no sender</hc>',
      '<hc from="nobody">who?</hc>',
    ]) expect(shown(kind, say(text))).toEqual([['user', null, text]])
  })

  it('omp: the notice omp puts before a message that arrives during work is not shown', () => {
    expect(shown('omp', omp(`${NOTE}<hc from="t7">Stop there.</hc>`, { steering: true }))).toEqual([['notice', 't7', 'Stop there.']])
  })

  it('keeps wrappers the message itself quotes', () => {
    expect(agentMessages('<hc from="t7">It shows <hc from="t8">x</hc> raw.</hc>')).toEqual([{ from: 't7', text: 'It shows <hc from="t8">x</hc> raw.' }])
    expect(agentMessages('<hc from="t7">It starts with <hc from="t8">.</hc>')).toEqual([{ from: 't7', text: 'It starts with <hc from="t8">.' }])
    expect(agentMessages('<hc from="t7">a</hc>\n<hc from="t8">b</hc>')).toEqual([{ from: 't7', text: 'a' }, { from: 't8', text: 'b' }])
  })

  it('omp: the message\'s image stays with it, a long one is cut inside its wrapper', () => {
    const items = parseLines(omp('', { content: [{ type: 'text', text: '[Image #1, 10x10] <hc from="t7">Look</hc>' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }] }), 'omp')
    expect(items).toMatchObject([{ role: 'notice', from: 't7', text: 'Look', images: 1, ref: expect.any(String) }])
    expect(parseLines(omp(`<hc from="t7">${'a'.repeat(30_000)}</hc>`), 'omp')).toMatchObject([{ role: 'notice', from: 't7' }])
  })

  it('Claude: a pasted one, and one taken during the turn', () => {
    const wrapped = '<pasted_content id="1">\n<hc from="t7">Line one\nLine two</hc>\n</pasted_content id="1">'
    expect(shown('claude', claude(wrapped))).toEqual([['notice', 't7', 'Line one\nLine two']])
    expect(shown('claude', line({ type: 'attachment', timestamp: ts, attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: wrapped } }))).toEqual([['notice', 't7', 'Line one\nLine two']])
  })

  it('Claude: queued with the user\'s message and given in one text, each stays its own', () => {
    const sent = '<hc from="t7">CI is green.</hc>'
    const enqueue = (content: string) => line({ type: 'queue-operation', operation: 'enqueue', content, timestamp: ts })
    expect(shown('claude', enqueue('Ship it'), enqueue(sent), claude(`Ship it\n${sent}`))).toEqual([['user', null, 'Ship it'], ['notice', 't7', 'CI is green.']])
    expect(shown('claude', claude([{ type: 'text', text: sent }, { type: 'text', text: 'Ship it' }]))).toEqual([['notice', 't7', 'CI is green.'], ['user', null, 'Ship it']])
  })

  it('Claude: waiting in its queue, it is no bubble of the user\'s; the user\'s own is', () => {
    const items = parseLines(['<hc from="t7">CI is green.</hc>', 'Ship it'].map(content => line({ type: 'queue-operation', operation: 'enqueue', content, timestamp: ts })).join('\n'), 'claude')
    expect(pendingQueue({ mine: [], claude: items.queue!, items, screen: null }).map(q => q.raw)).toEqual(['Ship it'])
  })

  it('Claude: one cancelled by Stop leaves the conversation once the next message replaces it', () => {
    const at = { parentUuid: 'p', uuid: 'a' }
    expect(shown('claude', claude('<hc from="t7">Old</hc>', at), claude('New', { ...at, uuid: 'b' }))).toEqual([['user', null, 'New']])
  })

  it('is found by the search of all conversations', () => {
    expect(hitsInLine(omp('<hc from="t7">The invoice test fails.</hc>'), 'omp', 0, 'invoice')).toMatchObject([{ role: 'notice', text: 'The invoice test fails.' }])
  })
})

describe('the sender\'s name', () => {
  let dir = ''
  afterEach(() => fs.rm(dir, { recursive: true, force: true }))
  const from = (f: string): ChatItem => ({ role: 'notice', name: 'hc', from: f, text: 'x', ts })

  it('names the task and role, the coordinator, else the terminal, finished or on another machine', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'senders-'))
    const store = createPmStore(dir)
    await store.setEnabled(true)
    await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'SHOP', name: 'Shop', machine: '', path: '/src/shop', template: 'x', addedAt: 1 }] }))
    const run = { task: 'SHOP-12', program: 'omp', model: 'm', machine: '', worktree: '/w', branch: 'b', instructions: '/i', attempt: 1, startedAt: Date.parse(ts) - 60_000 } as const
    await store.saveRun({ ...run, id: 'r1', role: 'worker', terminal: 't7', state: 'ended' })
    await store.saveRun({ ...run, id: 'r2', role: 'reviewer', terminal: 'host-b/t7', state: 'running' })
    await store.saveCoordinator({ project: 'SHOP', tokenHash: 'h', terminal: 't1' })
    await store.updateCoordinator('SHOP', c => ({ ...c!, terminal: undefined }))
    await store.saveCoordinator({ project: 'SHOP', tokenHash: 'h', terminal: 't2' })
    const names = async (reader: string, ...f: string[]) => (await nameSenders(f.map(from), { coreAddress: reader }, store, 'host-a')).map(i => i.sender)
    const worker = { name: 'SHOP-12', role: 'worker' }, reviewer = { name: 'SHOP-12', role: 'reviewer' }, coordinator = { name: 'Shop', role: 'coordinator' }
    expect(await names('t9', 't7', 'host-b/t7', 't2', 't1', 't8', 'host-c/t8', 't8 lint')).toEqual([worker, reviewer, coordinator, coordinator, { name: 't8' }, { name: 'host-c/t8' }, { name: 't8 lint' }])
    // An address given out again: a run long over does not name who has it now.
    const long = Date.parse(ts) - 17 * 86_400_000
    await store.saveRun({ ...run, id: 'r3', role: 'worker', terminal: 't2', state: 'ended', startedAt: long })
    await store.saveRun({ ...run, id: 'r4', role: 'worker', terminal: 't8', state: 'ended', startedAt: Date.parse(ts) - 3 * 86_400_000, endedAt: Date.parse(ts) - 2 * 86_400_000 })
    await store.saveRun({ ...run, id: 'r5', role: 'worker', terminal: 't10', state: 'running', startedAt: long })
    expect(await names('t9', 't2', 't8', 't10')).toEqual([coordinator, { name: 't8' }, worker])
    // Read on host-b: a bare address is a terminal there, host-a is the wherdr host.
    expect(await names('host-b/t9', 't7', 'host-a/t7', 't8')).toEqual([reviewer, worker, { name: 'host-b/t8' }])
  })
})
