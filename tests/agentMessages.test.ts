// A message another agent sent with `hc send` is that agent's, not the user's:
// a notice naming its sender. What the user typed stays theirs.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentMessages } from '../shared/agentMessage'
import { turnOpens } from '../shared/uiOpen'
import { landedIn, pendingQueue } from '../app/utils/pendingQueue'
import { nameSenders } from '../server/utils/agentSenders'
import { ownHits, ownQueue, ownSends } from '../server/utils/agentMessages'
import { hitsInLine, searchFile } from '../server/utils/conversationSearch'
import { createDelivered } from '../server/utils/delivered'
import { parseDevin } from '../server/utils/devinTranscripts'
import { localFs } from '../server/utils/fsx'
import { parseHermes } from '../server/utils/hermesParse'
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
    expect(agentMessages('<hc from="t7">Use `</hc>` here.</hc>\n<hc from="t8">b</hc>')).toEqual([{ from: 't7', text: 'Use `</hc>` here.' }, { from: 't8', text: 'b' }])
    expect(agentMessages('<hc from="t7">It got <hc from="t8">x</hc>\n<hc from="t9">y</hc></hc>')).toEqual([{ from: 't7', text: 'It got <hc from="t8">x</hc>\n<hc from="t9">y</hc>' }])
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

  const queued = (content: string) => line({ type: 'queue-operation', operation: 'enqueue', content, timestamp: ts })

  it('Claude: once given, the user may quote it in their own words', () => {
    const sent = '<hc from="t7">Ship.</hc>', quote = `Why did ${sent} appear?`
    for (const say of [claude(sent), claude(`Go on\n${sent}`)]) expect(shown('claude', queued(sent), say, claude(quote)).at(-1)).toEqual(['user', null, quote])
    // Taken back into Claude's field, never given.
    const back = line({ type: 'queue-operation', operation: 'popAll', content: sent, timestamp: ts })
    expect(shown('claude', queued(sent), back, claude(quote))).toEqual([['user', null, quote]])
  })

  it('Claude: a photo the user queued stays theirs, next to an agent\'s message', () => {
    const sent = '<hc from="t7">CI is green.</hc>', image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
    const items = parseLines([queued('[Image #1]'), queued(sent), claude([{ type: 'text', text: '[Image #1]' }, image, { type: 'text', text: sent }])].join('\n'), 'claude')
    expect(items.map(i => [i.role, i.text, i.images ?? 0])).toEqual([['user', '', 1], ['notice', 'CI is green.', 0]])
    expect(items.queue ?? []).toEqual([])
    // With their text too, the photo queued apart: nothing is left waiting.
    const texts = [{ type: 'text', text: '[Image #1]' }, image, { type: 'text', text: 'Ship it' }, { type: 'text', text: sent }]
    const mixed = parseLines([queued('[Image #1]'), queued('Ship it'), queued(sent), claude(texts)].join('\n'), 'claude')
    expect(mixed.map(i => [i.role, i.text, i.images ?? 0])).toEqual([['user', 'Ship it', 1], ['notice', 'CI is green.', 0]])
    expect(mixed.queue ?? []).toEqual([])
    // A photo that came with its own text says nothing of another one still waiting.
    const waits = parseLines([queued('[Image #1]'), queued('[Image #2] Ship it'), claude([{ type: 'text', text: '[Image #2] Ship it' }, image])].join('\n'), 'claude')
    expect(waits.queue).toMatchObject([{ text: '', images: 1 }])
  })

  it.each(['omp', 'claude'] as const)('%s: a wrapper the user sent from wherdr stays theirs, another agent\'s same words do not', (kind) => {
    const text = '<hc from="t7">Ship.</hc>', at = Date.parse(ts), say = kind === 'omp' ? omp : claude
    const mem = createDelivered(undefined, () => at)
    mem.record('t9', 'w-1', text)
    const read = (terminal: string) => ownSends(parseLines([say(text), say(text)].join('\n'), kind), mem.to(terminal))
    expect(read('t9').map(i => [i.role, i.text])).toEqual([['user', text], ['notice', 'Ship.']])
    expect(read('t8').map(i => i.role)).toEqual(['notice', 'notice'])
    expect(JSON.stringify(read('t9'))).not.toContain('"raw"')
    expect(landedIn({ text, at }, read('t9'), true)).toBe(true)
    // Sent later than the message: another one.
    const later = createDelivered(undefined, () => at + 60_000)
    later.record('t9', 'w-1', text)
    expect(ownSends(parseLines(say(text), kind), later.to('t9')).map(i => i.role)).toEqual(['notice'])
    // A receipt from before wherdr noted such texts.
    const old = mem.to('t9').map(({ hc: _, ...r }) => r)
    expect(landedIn({ text, at }, ownSends(parseLines(say(text), kind), old), true)).toBe(true)
    // Found once, it is kept as a new one is: past many sends or three days, also after a restart.
    for (const [sends, days] of [[500, 0], [0, 4], [500, 4]] as const) {
      let day = at, file: unknown = old
      const legacy = { load: () => file, save: (l: unknown) => { file = JSON.parse(JSON.stringify(l)) } }
      const upgraded = createDelivered(legacy, () => day)
      const reopen = (m: typeof upgraded) => landedIn({ text, at }, ownSends(parseLines(say(text), kind), m.to('t9'), m.keep), true)
      expect(reopen(upgraded)).toBe(true)
      for (let i = 0; i < sends; i++) upgraded.record('t8', `w-z${i}`, `Message ${i}`)
      day += days * 86_400_000
      expect(upgraded.ids('t9')).toEqual([])
      expect([reopen(upgraded), reopen(createDelivered(legacy, () => day))]).toEqual([true, true])
    }
    // Long after, once its receipt no longer answers a Retry, also after a restart.
    let now = at, disk: unknown = null
    const store = { load: () => disk, save: (l: unknown) => { disk = JSON.parse(JSON.stringify(l)) } }
    const kept = createDelivered(store, () => now)
    kept.record('t9', 'w-1', text)
    for (let i = 0; i < 600; i++) kept.record('t9', `w-x${i}`, `Message ${i}`)
    now += 30 * 86_400_000
    kept.record('t9', 'w-y', 'Hello')
    for (const m of [kept, createDelivered(store, () => now)]) {
      expect(ownSends(parseLines(say(text), kind), m.to('t9')).map(i => i.role)).toEqual(['user'])
      expect(m.ids('t9')).toEqual(['w-y'])
    }
    // The search says whose they are as the conversation does, newest first.
    const hits = (raw: string, query: string, offset = 0) => hitsInLine(say(raw), kind, offset, query)
    expect(ownHits([...hits(text, 'Ship', 200), ...hits(text, 'Ship')], mem.to('t9'))).toMatchObject([{ role: 'notice' }, { role: 'user' }])
    const pair = `<hc from="t7">Go on.</hc>\n<hc from="t8">Go home.</hc>`
    mem.record('t9', 'w-3', pair)
    expect(ownHits(hits(pair, 'Go'), mem.to('t9')).map(h => h.role)).toEqual(['user', 'user'])
    expect(ownHits(hits(pair, 'home'), mem.to('t9')).map(h => h.role)).toEqual(['user'])
    expect(ownHits(hits(pair, 'home'), [])).toEqual([expect.not.objectContaining({ raw: expect.anything() })])
    // Several messages in one text, and one waiting in Claude's queue.
    const two = `${text}\n<hc from="t8">Wait.</hc>`
    mem.record('t9', 'w-2', two)
    expect(ownSends(parseLines(say(two), kind), mem.to('t9')).map(i => [i.role, i.text])).toEqual([['user', two]])
    const queue = ownQueue(parseLines(queued(text), 'claude').queue!, mem.to('t9'))
    expect(pendingQueue({ mine: [], claude: queue, items: [], screen: null }).map(q => q.raw)).toEqual([text])
  })

  it('starts a turn: a place opened before it is not one of this turn\'s', () => {
    const items = parseLines([omp('Show me.'), line({ type: 'message', timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: '```wherdr\nopen #/tasks\n```' }] } })].join('\n'), 'omp')
    expect(turnOpens(items)).toEqual(['#/tasks'])
    expect(turnOpens([...items, ...parseLines(omp('<hc from="t7">Ship.</hc>'), 'omp')])).toEqual([])
  })

  it('omp: its own notice of that name, with no sender, stays a plain notice', async () => {
    const items = parseLines(line({ type: 'custom_message', customType: 'hc', display: true, content: 'Done', timestamp: ts }), 'omp')
    expect(items).toMatchObject([{ role: 'notice', name: 'hc', text: 'Done' }])
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'senders-'))
    try { expect(await nameSenders(items, { coreAddress: 't9' }, createPmStore(dir))).toEqual(items) }
    finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('Hermes: each message of a row keeps the row, so the last one is not lost', () => {
    const rows = [{ id: 1, session_id: 's', role: 'user', content: '<hc from="t7">a</hc>\n<hc from="t8">b</hc>', timestamp: 1767268900 }] as unknown as Parameters<typeof parseHermes>[0]
    expect(parseHermes(rows).map(i => [i.from, i.ref])).toEqual([['t7', '1:u'], ['t8', '1:u']])
  })

  it('Devin: a long one is cut inside its wrapper', () => {
    const items = parseDevin([{ step_id: 1, source: 'user', message: `<hc from="t7">${'a'.repeat(30_000)}</hc>` }] as Parameters<typeof parseDevin>[0])
    expect(items).toMatchObject([{ role: 'notice', from: 't7' }])
    expect(items[0]!.text.length).toBeLessThan(20_010)
  })

  it('the search of all conversations splits what Claude gave in one text, as the conversation does', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'search-')), file = path.join(dir, 'c.jsonl')
    const sent = '<hc from="t7">CI is green.</hc>'
    try {
      for (const between of [[], [line({ type: 'progress', blob: 'y'.repeat(300 * 1024) })]]) {
        await fs.writeFile(file, [queued('Ship it'), queued(sent), ...between, claude(`Ship it\n${sent}`), claude(`What is ${sent}?`)].join('\n') + '\n')
        const { hits } = await searchFile(localFs, file, 'claude', '', 'green', Date.now() + 5000)
        expect(hits.map(h => [h.role, h.text])).toEqual([['user', `What is ${sent}?`], ['notice', 'CI is green.']])
      }
      // Past what a user message shows, and queued long before it was given.
      const long = 'Ship it '.repeat(2700), progress = Array.from({ length: 6 }, () => line({ type: 'progress', blob: 'y'.repeat(250 * 1024) }))
      for (const [said, between] of [[long, []], ['Ship it', progress]] as const) {
        await fs.writeFile(file, [queued(said), queued(sent), ...between, claude(`${said}\n${sent}`)].join('\n') + '\n')
        expect((await searchFile(localFs, file, 'claude', '', 'green', Date.now() + 5000)).hits).toMatchObject([{ role: 'notice', text: 'CI is green.' }])
      }
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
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
    // As kept before wherdr noted the times.
    await store.saveCoordinator({ project: 'SHOP', tokenHash: 'h' })
    await fs.writeFile(path.join(store.files.coordinators, 'SHOP.json'), JSON.stringify({ project: 'SHOP', tokenHash: 'h', terminal: 't2', past: ['t1'] }))
    const names = async (reader: string, ...f: string[]) => (await nameSenders(f.map(from), { coreAddress: reader }, store, 'host-a')).map(i => i.sender)
    const worker = { name: 'SHOP-12', role: 'worker' }, reviewer = { name: 'SHOP-12', role: 'reviewer' }, coordinator = { name: 'Shop', role: 'coordinator' }
    expect(await names('t9', 't7', 'host-b/t7', 't2', 't1', 't8', 'host-c/t8', 't8 lint')).toEqual([worker, reviewer, coordinator, coordinator, { name: 't8' }, { name: 'host-c/t8' }, { name: 't8 lint' }])
    // An address given out again: a run long over does not name who has it now.
    const long = Date.parse(ts) - 17 * 86_400_000
    await store.saveRun({ ...run, id: 'r3', role: 'worker', terminal: 't2', state: 'ended', startedAt: long })
    await store.saveRun({ ...run, id: 'r4', role: 'worker', terminal: 't8', state: 'ended', startedAt: Date.parse(ts) - 3 * 86_400_000, endedAt: Date.parse(ts) - 2 * 86_400_000 })
    await store.saveRun({ ...run, id: 'r5', role: 'worker', terminal: 't10', state: 'running', startedAt: long })
    expect(await names('t9', 't2', 't8', 't10')).toEqual([coordinator, { name: 't8' }, worker])
    // One terminal, two coordinators: the one that had it then; neither when that is not known.
    const files = store.files.coordinators, at = Date.parse(ts)
    const record = (project: string, more: object) => fs.writeFile(path.join(files, `${project}.json`), JSON.stringify({ project, tokenHash: 'h', ...more }))
    await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: ['SHOP', 'CART'].map(key => ({ key, name: key === 'SHOP' ? 'Shop' : 'Cart', machine: '', path: `/src/${key}`, template: 'x', addedAt: 1 })) }))
    const pair = async (shop: object, cart: object) => { await record('SHOP', shop); await record('CART', cart); return (await names('t9', 't1'))[0]!.name }
    const DAY = 86_400_000
    expect(await pair({ past: ['t1'] }, { terminal: 't1' })).toBe('t1')
    expect(await pair({ past: [{ terminal: 't1', from: at - DAY, to: at + DAY }] }, { terminal: 't1', since: at + 2 * DAY })).toBe('Shop')
    expect(await pair({ past: [{ terminal: 't1', from: at - 3 * DAY, to: at - 2 * DAY }] }, { terminal: 't1', since: at - DAY })).toBe('Cart')
    // Just after one left it and before the next took it, or before the next's start was noted.
    expect(await pair({ past: [{ terminal: 't1', from: at - DAY, to: at + 10_000 }] }, { terminal: 't1', since: at + 30_000 })).toBe('Shop')
    expect(await pair({ past: [{ terminal: 't1', from: at - DAY, to: at - 10_000 }] }, { terminal: 't1', since: at + 30_000 })).toBe('Shop')
    expect(await pair({}, { terminal: 't1', since: at + 30_000 })).toBe('Cart')
    await record('CART', {})
    await record('SHOP', { terminal: 't2' })
    // Read on host-b: a bare address is a terminal there, host-a is the wherdr host.
    expect(await names('host-b/t9', 't7', 'host-a/t7', 't8')).toEqual([reviewer, worker, { name: 'host-b/t8' }])
    // Its task moved here from host-a since: a bare address was one of host-a's.
    await store.saveRun({ ...run, id: 'r6', role: 'reviewer', task: 'SHOP-13', terminal: 't20', state: 'ended', startedAt: at - 9 * DAY })
    await store.saveRun({ ...run, id: 'r7', role: 'reviewer', task: 'SHOP-13', terminal: 'host-b/t20', state: 'running', startedAt: at + DAY })
    expect(await names('host-b/t20', 't7')).toEqual([worker])
  })

  it('notes when a coordinator had each terminal, and saves nothing itself', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'senders-'))
    const store = createPmStore(dir), t0 = Date.now()
    await store.setEnabled(true)
    await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'SHOP', name: 'Shop', machine: '', path: '/src/shop', template: 'x', addedAt: 1 }] }))
    const c = { project: 'SHOP', tokenHash: 'h' }
    for (const terminal of ['t1', 't1', 't2', 't1']) await store.saveCoordinator({ ...c, terminal })
    const saved = (await store.coordinator('SHOP'))!
    expect(saved.since).toBeGreaterThanOrEqual(t0)
    expect(saved.past).toEqual([{ terminal: 't1', from: expect.any(Number), to: expect.any(Number) }, { terminal: 't2', from: expect.any(Number), to: expect.any(Number) }])
    const before = await fs.readFile(store.files.projects, 'utf8')
    await nameSenders([from('t1')], { coreAddress: 't9' }, { ...store, projects: () => { throw new Error('may save') } })
    expect(await fs.readFile(store.files.projects, 'utf8')).toBe(before)
  })
})
