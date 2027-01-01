// Performance tracking: what may leave (the allow list), where it goes, and that a
// bad destination costs nothing. Against local fake receivers; never a real one.
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PERF_BATCH, PERF_LOG_MB, PERF_QUEUE, PERF_RETRY_MS, createPerf, parseDsn, parseEndpoint, toOtlp } from '../server/utils/perf'
import { coreRoutePattern } from '../shared/coreRoutes'
import { PERF_ERROR_TYPES, cleanEvent, errorFacts, type PerfEvent } from '../shared/perf'

const MARK = 'zqmarkerzq'
// Made-up keys, put together here: nothing shaped like a real one is written down.
const KEY = 'abcdef'.repeat(5) + 'ef'
const SECRET = ['made', 'up', 'value', '9876'].join('-')
const rules = { route: (r: string) => r === '/api/chat', file: (f: string) => f === 'app/abc.js' || f === 'server/chunks/a.mjs' }
const build = () => ({ version: '3.2.4+abc1234', patches: 7 })
const request = { kind: 'request', ms: 12, route: '/api/chat', method: 'GET', status: 200, bytes: 10 }

let dir: string
let clock: number
const open: http.Server[] = []
beforeEach(() => { dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'perf-')); clock = Date.parse('2026-03-01T12:00:00Z') })
afterEach(async () => {
  for (const s of open.splice(0)) { s.closeAllConnections(); await new Promise(r => s.close(r)) }
  fs.rmSync(dir, { recursive: true, force: true })
})

interface Got { url: string, headers: http.IncomingHttpHeaders, body: string }
async function receiver(answer: (res: http.ServerResponse) => void = res => res.end('{}')) {
  const got: Got[] = []
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    got.push({ url: req.url!, headers: req.headers, body })
    answer(res)
  })
  open.push(server)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  return { got, host: `127.0.0.1:${(server.address() as AddressInfo).port}` }
}
const make = (o: Partial<Parameters<typeof createPerf>[0]> = {}) => createPerf({ dataDir: dir, build, rules, now: () => clock, flushMs: 3_600_000, ...o })
const logText = () => fs.readdirSync(path.join(dir, 'perf')).map(f => fs.readFileSync(path.join(dir, 'perf', f), 'utf8')).join('')

describe('the allow list', () => {
  const fields: Record<string, string[]> = {
    page_load: ['ms', 'device'], conversation_open: ['ms', 'device'], reply_shown: ['ms', 'device'], reply_confirmed: ['ms', 'device'], reconnect: ['ms', 'device'],
    request: ['ms', 'route', 'method', 'status', 'bytes'], page_request: ['ms', 'server_ms', 'network_ms', 'route', 'method', 'status', 'device'],
    stall: ['ms'], process: ['rss_mb', 'heap_mb', 'cpu_pct'], error: ['type', 'where', 'device'], test: [],
  }
  const good: Record<string, unknown> = { ms: 5, device: 'phone', route: '/api/chat', method: 'GET', status: 200, bytes: 9, server_ms: 2, network_ms: 3, rss_mb: 1, heap_mb: 1, cpu_pct: 1, type: 'TypeError', where: 'app/abc.js:1:2' }

  it('keeps exactly the named fields of each kind, whatever comes with them', () => {
    for (const [kind, names] of Object.entries(fields)) {
      const e = cleanEvent({ ...good, kind, at: clock, message: MARK, path: MARK, user: MARK, [MARK]: 1 }, rules, clock)!
      expect(Object.keys(e).sort(), kind).toEqual(['at', 'kind', ...names].sort())
    }
    expect(cleanEvent({ ...good, kind: MARK }, rules, clock)).toBeNull()
  })

  it('lets no text through in any field, of any kind', () => {
    const hostile = [MARK, `/api/chat?${MARK}`, `/api/${MARK}`, `GET ${MARK}`, `app/${MARK}.js:1:1`, `app/../${MARK}.js:1:1`, `app/abc.js:1:1\n${MARK}`, { toString: () => MARK }, [MARK], { [MARK]: MARK }]
    for (const [kind, names] of Object.entries(fields)) for (const name of [...names, 'at']) for (const v of hostile) {
      const e = cleanEvent({ ...good, kind, at: clock, [name]: v }, rules, clock)
      expect(JSON.stringify(e), `${kind}.${name}`).not.toContain(MARK)
      if (e) expect(JSON.stringify(toOtlp([e], build()))).not.toContain(MARK)
    }
  })

  it('keeps an error\'s type and place in wherdr\'s code, never its text', () => {
    const place = (f: string) => f.startsWith('/srv/wherdr/') ? `server/${f.slice(12)}` : null
    const e = Object.assign(new TypeError(`${MARK} (/srv/wherdr/${MARK}.mjs:9:9)`), {})
    e.stack = `TypeError: ${e.message}\n    at run (/home/user/${MARK}/x.js:1:1)\n    at go (/srv/wherdr/chunks/a.mjs:12:34)`
    expect(errorFacts(e, place)).toEqual({ type: 'TypeError', where: 'server/chunks/a.mjs:12:34' })
    const named = Object.assign(new Error('x'), { name: MARK })
    expect(cleanEvent({ kind: 'error', ...errorFacts(named, place) }, rules, clock)).toEqual({ kind: 'error', at: clock, type: 'Error' })
    expect(PERF_ERROR_TYPES).not.toContain(MARK)
    for (const odd of [null, undefined, MARK, 4]) expect(JSON.stringify(errorFacts(odd, place))).not.toContain(MARK)
  })

  it('turns an address into its route pattern only', () => {
    expect(coreRoutePattern(`/api/chat?pane=${MARK}`)).toBe('/api/chat')
    expect(coreRoutePattern(`/api/client-plugins/${MARK}/${MARK}`)).toBe('/api/client-plugins/:id/:file')
    expect(coreRoutePattern(`/api/${MARK}`)).toBeNull()
  })
})

describe('destinations', () => {
  it('is off by default: nothing kept, nothing written', async () => {
    const fetch = vi.fn()
    const p = make({ fetch })
    p.record(request)
    await p.flush()
    expect(p.on()).toBe(false)
    expect(p.status().waiting).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(fs.readdirSync(dir)).toEqual([])
    await expect(p.test()).rejects.toThrow('Choose a destination first')
  })

  it('sends Sentry OTLP spans on the DSN\'s own host, and nothing about this machine', async () => {
    const r = await receiver()
    const p = make()
    const s = p.change({ dest: 'sentry', dsn: `http://${KEY}@${r.host}/42` })
    expect(s.sentry).toEqual({ host: r.host, project: '42', last4: KEY.slice(-4) })
    p.record(request)
    await p.flush()
    expect(p.status().last).toEqual({ at: clock, ok: true })
    const [hit] = r.got
    expect(hit!.url).toBe('/api/42/integration/otlp/v1/traces')
    expect(hit!.headers['x-sentry-auth']).toBe(`sentry sentry_key=${KEY}`)
    expect(hit!.headers['user-agent']).toBe('wherdr')
    const body = JSON.parse(hit!.body)
    expect(body.resourceSpans[0].resource.attributes.map((a: { key: string }) => a.key)).toEqual(['service.name', 'service.version', 'wherdr.patches'])
    expect(body.resourceSpans[0].scopeSpans[0].spans).toHaveLength(1)
    expect(body.resourceSpans[0].scopeSpans[0].spans[0]).toMatchObject({ name: 'GET /api/chat', kind: 2, startTimeUnixNano: `${clock - 12}000000`, endTimeUnixNano: `${clock}000000` })
    for (const own of [os.hostname(), os.userInfo().username, KEY, dir]) expect(hit!.body).not.toContain(own)
  })

  it('sends Other the same way, its key in the header it asks for', async () => {
    const r = await receiver()
    const p = make()
    p.change({ dest: 'other', endpoint: `http://${r.host}/otlp/`, key: SECRET })
    expect((await p.test()).ok).toBe(true)
    p.change({ dest: 'other', endpoint: `http://${r.host}/v1/traces`, key: SECRET, header: 'x-team' })
    const t = await p.test()
    expect(r.got.map(g => g.url)).toEqual(['/otlp/v1/traces', '/v1/traces'])
    expect(r.got[0]!.headers.authorization).toBe(`Bearer ${SECRET}`)
    expect(r.got[1]!.headers['x-team']).toBe(SECRET)
    // The page shows the text that went, line breaks aside.
    expect(t.sent.replaceAll('\n', '')).toBe(r.got[1]!.body)
  })

  it('keeps keys in a 0600 file and never gives them back', () => {
    const p = make()
    p.change({ dest: 'sentry', dsn: `https://${KEY}@o1.ingest.example.com/42` })
    const s = p.change({ dest: 'other', endpoint: 'https://otlp.example.com/hook/path-token', key: SECRET })
    expect(JSON.stringify(s)).not.toMatch(new RegExp(`${KEY}|${SECRET}|path-token`))
    expect(s.other).toEqual({ origin: 'https://otlp.example.com', header: 'Authorization', last4: '9876' })
    expect(fs.statSync(path.join(dir, 'perf.json')).mode & 0o777).toBe(0o600)
    expect(make().status().dest).toBe('other')
    expect(p.forget('other')).toMatchObject({ dest: 'off', other: null })
    expect(fs.readFileSync(path.join(dir, 'perf.json'), 'utf8')).not.toContain(SECRET)
  })

  it('refuses a bad address with a clear message and keeps the choice in use', () => {
    const p = make()
    p.change({ dest: 'local' })
    for (const dsn of ['', 'nonsense', 'https://sentry.example.com/42', `https://${KEY}@sentry.example.com/`, `https://${KEY}@sentry.example.com/abc`, `ftp://${KEY}@sentry.example.com/1`]) expect(() => p.change({ dest: 'sentry', dsn }), dsn).toThrow(/Sentry DSN/)
    expect(() => parseDsn(`http://${KEY}@sentry.example.com/1`)).toThrow('must start with https://')
    expect(() => parseEndpoint({ endpoint: 'http://otlp.example.com' })).toThrow('must start with https://')
    expect(() => parseEndpoint({ endpoint: 'https://user:pw@otlp.example.com' })).toThrow('put the key in its own field')
    expect(() => parseEndpoint({ endpoint: 'https://otlp.example.com', key: 'a\r\nhost: b' })).toThrow('cannot carry')
    expect(() => parseEndpoint({ endpoint: 'https://otlp.example.com', key: 'abc', header: 'Host' })).toThrow('header name')
    expect(() => p.change({ dest: 'other' })).toThrow('Enter an endpoint first')
    expect(p.status().dest).toBe('local')
    expect(parseEndpoint({ endpoint: 'http://100.100.1.2:4318' }).url).toBe('http://100.100.1.2:4318/v1/traces')
    expect(parseDsn(`https://${KEY}:oldsecret@sentry.example.com/sub/7`)).toEqual({ base: 'https://sentry.example.com/sub', project: '7', key: KEY })
  })

  it('never follows a redirect, so the key stays with the address given', async () => {
    const elsewhere = await receiver()
    const r = await receiver((res) => { res.writeHead(307, { location: `http://${elsewhere.host}/` }); res.end() })
    const p = make()
    p.change({ dest: 'other', endpoint: `http://${r.host}`, key: SECRET })
    expect(await p.test()).toEqual({ ok: false, sent: '', error: 'The destination answered with a redirect, which wherdr does not follow' })
    expect(elsewhere.got).toEqual([])
  })

  it('never gives one destination what was measured for another', async () => {
    const r = await receiver()
    const p = make()
    p.change({ dest: 'local' })
    p.record(request)
    p.change({ dest: 'sentry', dsn: `http://${KEY}@${r.host}/42` })
    await p.flush()
    expect(r.got).toEqual([])
    p.record(request)
    p.change({ dest: 'off' })
    await p.flush()
    expect(r.got).toEqual([])
  })

  it('drops a measure started before the choice changed, and knows its choice after a restart', async () => {
    const r = await receiver()
    const p = make()
    expect([p.current(), p.choice()]).toEqual(['', null])
    p.change({ dest: 'local' })
    const before = p.current()
    p.change({ dest: 'other', endpoint: `http://${r.host}` })
    p.record(request, before)
    expect(p.status().waiting).toBe(0)
    clock += 5000
    expect(p.choice()).toEqual({ id: p.current(), age: 5000 })
    expect(make().choice()).toEqual(p.choice())
    p.record(request, p.current())
    await p.flush()
    expect(r.got).toHaveLength(1)
  })

  it('says so when the destination answers 200 but keeps only some, and sends none again', async () => {
    let ack = JSON.stringify({ partialSuccess: { rejectedSpans: '1', errorMessage: MARK } })
    const r = await receiver(res => res.end(ack))
    const p = make()
    p.change({ dest: 'other', endpoint: `http://${r.host}` })
    const error = 'The destination did not accept every measure'
    const t = await p.test()
    expect(t).toMatchObject({ ok: false, error })
    expect(t.sent).toContain('wherdr.kind')
    await vi.waitFor(() => expect(p.status().waiting).toBe(0))
    p.record(request)
    p.record(request)
    await p.flush()
    expect(p.status()).toMatchObject({ waiting: 0, dropped: 1, last: { ok: false, error } })
    expect(JSON.stringify(p.status())).not.toContain(MARK)
    await p.flush()
    expect(r.got).toHaveLength(2)
    // More than was sent, nothing refused, or an answer that is no acknowledgement.
    for (const [text, dropped, ok] of [[JSON.stringify({ partialSuccess: { rejectedSpans: 99 } }), 2, false], [JSON.stringify({ partialSuccess: { rejectedSpans: 0, errorMessage: 'x' } }), 2, true], ['<html>', 2, true], ['', 2, true], [' '.repeat(70_000) + ack, 2, true]] as const) {
      ack = text
      p.record(request)
      await p.flush()
      expect(p.status(), text.slice(0, 60)).toMatchObject({ waiting: 0, dropped, last: { ok } })
    }
  })
})

describe('a bad destination', () => {
  it('keeps a bounded queue, drops past it, and tries again later', async () => {
    let status = 503
    const fetch = vi.fn(async () => new Response('{}', { status }))
    const p = make({ fetch })
    p.change({ dest: 'other', endpoint: 'https://otlp.example.com' })
    for (let i = 0; i < PERF_QUEUE + 50; i++) p.record(request)
    expect(p.status()).toMatchObject({ waiting: PERF_QUEUE, dropped: 50 })
    await p.flush()
    await p.flush()
    expect(fetch).toHaveBeenCalledTimes(1) // waiting, not hammering
    expect(p.status()).toMatchObject({ waiting: PERF_QUEUE, last: { ok: false, error: 'The destination answered with an error (HTTP 503)' } })
    status = 200
    clock += PERF_RETRY_MS[0]!
    await p.flush()
    expect(p.status().waiting).toBe(PERF_QUEUE - PERF_BATCH)
  })

  it('recording never waits: dead, slow and refusing endpoints cost the same as a good one', async () => {
    const slow = await receiver(() => { /* never answers */ })
    const refusing = await receiver((res) => { res.statusCode = 401; res.end() })
    const gone = await receiver()
    const closed = open.pop()!
    await new Promise(r => closed.close(r))
    for (const [host, error] of [[slow.host, 'The destination did not answer in time'], [refusing.host, 'The destination refused the key'], [gone.host, 'The destination cannot be reached']]) {
      const p = make({ timeoutMs: 100 })
      p.change({ dest: 'other', endpoint: `http://${host}` })
      p.record(request)
      const sending = p.flush()
      const start = performance.now()
      for (let i = 0; i < 1000; i++) p.record(request)
      expect(performance.now() - start).toBeLessThan(50)
      await sending
      expect(p.status().last).toEqual({ at: clock, ok: false, error })
    }
  })
})

describe('the local log', () => {
  it('writes one line per measure, readable by this user only', async () => {
    const p = make()
    p.change({ dest: 'local' })
    p.record(request)
    p.record({ kind: MARK, text: MARK })
    await p.flush()
    expect(JSON.parse(logText())).toEqual({ ...request, at: clock, version: '3.2.4+abc1234', patches: 7 })
    const [f] = fs.readdirSync(path.join(dir, 'perf'))
    expect(fs.statSync(path.join(dir, 'perf', f!)).mode & 0o777).toBe(0o600)
  })

  it('removes files past 7 days, and the oldest past the size limit', async () => {
    const log = path.join(dir, 'perf')
    fs.mkdirSync(log)
    const day = 86_400_000
    fs.writeFileSync(path.join(log, `${clock - 8 * day}.jsonl`), 'old\n')
    fs.writeFileSync(path.join(log, 'keep.txt'), 'not ours')
    for (let i = 1; i <= 12; i++) fs.writeFileSync(path.join(log, `${clock - i * 1000}.jsonl`), Buffer.alloc(2 * 1024 * 1024))
    await make().prune()
    const names = fs.readdirSync(log)
    expect(names).toContain('keep.txt')
    expect(names).not.toContain(`${clock - 8 * day}.jsonl`)
    expect(names).toContain(`${clock - 1000}.jsonl`)
    expect(names.filter(n => n.endsWith('.jsonl')).length * 2).toBeLessThanOrEqual(PERF_LOG_MB)
  })

  const DAY = 86_400_000
  const files = () => fs.readdirSync(path.join(dir, 'perf'))
  const size = () => files().reduce((n, f) => n + fs.statSync(path.join(dir, 'perf', f)).size, 0)

  it('lets its last file age too: once off, or with nothing new written', async () => {
    for (const off of [true, false]) {
      const p = make()
      p.change({ dest: 'local' })
      await p.test()
      if (off) p.change({ dest: 'off' })
      clock += 6 * DAY
      await p.prune()
      expect(files()).toHaveLength(1)
      clock += 2 * DAY
      await p.prune()
      expect(files()).toEqual([])
    }
  })

  it('stays under its limit through every rotation, the file being written included', async () => {
    const log = path.join(dir, 'perf')
    fs.mkdirSync(log)
    for (let i = 1; i <= 9; i++) fs.writeFileSync(path.join(log, `${clock - i * 1000}.jsonl`), Buffer.alloc(2 * 1024 * 1024))
    const p = make()
    p.change({ dest: 'local' })
    await p.test()
    for (let i = 0; i < 3; i++) {
      // The file in use, nearly full; the next batch goes past it.
      const current = files().sort().at(-1)!
      fs.writeFileSync(path.join(log, current), Buffer.alloc(2 * 1024 * 1024))
      clock += DAY / 2 * (i + 1)
      for (let n = 0; n < 200; n++) p.record(request)
      await p.flush()
      await p.prune()
      expect(size()).toBeLessThanOrEqual(PERF_LOG_MB * 1024 * 1024)
    }
  })

  it('never mixes writes and removals made at once', async () => {
    const p = make()
    p.change({ dest: 'local' })
    await Promise.all([p.test(), p.prune(), p.test(), p.prune(), p.test()])
    expect(logText().trim().split('\n')).toHaveLength(3)
    expect(files()).toHaveLength(1)
  })
})

it('the page\'s example holds every kind but the test event, built as the real ones', () => {
  const { local, remote } = make().status().example
  const kinds = local.trim().split('\n').map(l => (JSON.parse(l) as PerfEvent).kind)
  expect(kinds.sort()).toEqual(['conversation_open', 'error', 'page_load', 'page_request', 'process', 'reconnect', 'reply_confirmed', 'reply_shown', 'request', 'stall'])
  expect(JSON.parse(remote).resourceSpans[0].scopeSpans[0].spans).toHaveLength(kinds.length)
})
