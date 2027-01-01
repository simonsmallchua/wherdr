// Optional performance tracking (Settings › About › Performance tracking, off by
// default). One choice per install, DATA_DIR/perf.json (mode 0600): nothing, a log
// on this machine, or one small sender of our own, OpenTelemetry's OTLP over HTTP
// as JSON, which Sentry takes on the DSN's own host and any collector takes too.
// What may be recorded: shared/perf.ts, applied here to every event, whoever made it.
//
// Nothing waits for a delivery: events go in a bounded queue (new ones are dropped
// when it is full) and one batch at a time leaves it. Keys are never logged and
// never sent back to a page (last 4 characters only).
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomicSync } from './atomicWrite'
import { HerdrError } from './herdr'
import { tailnetName } from './hosts'
import { isLoopbackIp, isTailnetIp } from './network'
import { PERF_DESTS, cleanEvent, type PerfChange, type PerfChoice, type PerfDest, type PerfEvent, type PerfRules, type PerfStatus, type PerfTest } from '../../shared/perf'

export const PERF_QUEUE = 2000
export const PERF_BATCH = 200
export const PERF_FLUSH_MS = 10_000
export const PERF_TIMEOUT_MS = 10_000
export const PERF_RETRY_MS = [30_000, 60_000, 120_000, 300_000]
export const PERF_LOG_DAYS = 7
export const PERF_LOG_MB = 20
const SEGMENT_BYTES = 2 * 1024 * 1024
const ACK_BYTES = 64 * 1024
const DAY = 86_400_000

interface Sentry { base: string, project: string, key: string }
interface Other { url: string, header?: string, key?: string }
// `id`, `since`: this choice of a destination (shared/perf.ts PerfChoice).
interface Saved { dest: PerfDest, id: string, since: number, sentry?: Sentry, other?: Other }
interface Build { version: string, patches: number | null }

// A key may cross plain HTTP only where nobody else can read it.
function safeUrl(raw: unknown, what: string): URL {
  let u: URL
  try { u = new URL(typeof raw === 'string' ? raw.trim() : '') }
  catch { throw new HerdrError('bad_address', `This is not a valid ${what}`) }
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const near = host === 'localhost' || isLoopbackIp(host) || isTailnetIp(host) || tailnetName(host)
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && near)) {
    throw new HerdrError('bad_address', `The ${what} must start with https:// (http:// only for this machine or your tailnet)`)
  }
  return u
}

export function parseDsn(raw: unknown): Sentry {
  const u = safeUrl(raw, 'Sentry DSN')
  const m = /^(.*)\/(\d{1,20})\/?$/.exec(u.pathname)
  if (!/^[a-z0-9]{8,64}$/i.test(u.username) || !m || u.search || u.hash) {
    throw new HerdrError('bad_address', 'This is not a valid Sentry DSN: it looks like https://<key>@<host>/<project number>')
  }
  // An old DSN's secret half (user:password) is not needed, so not kept.
  return { base: `${u.origin}${m[1]}`, project: m[2]!, key: u.username }
}

const HEADER_RE = /^(authorization|api-key|x-[a-z0-9-]{1,60})$/i
export function parseEndpoint(c: Pick<PerfChange, 'endpoint' | 'key' | 'header'>): Other {
  const u = safeUrl(c.endpoint, 'endpoint')
  if (u.username || u.password || u.search || u.hash) {
    throw new HerdrError('bad_address', 'The endpoint cannot hold a user name, a password, ? or #: put the key in its own field')
  }
  const at = u.pathname.replace(/\/+$/, '')
  const url = `${u.origin}${at.endsWith('/v1/traces') ? at : `${at}/v1/traces`}`
  const key = typeof c.key === 'string' ? c.key.trim() : ''
  const header = (typeof c.header === 'string' ? c.header.trim() : '') || 'Authorization'
  if (!HEADER_RE.test(header)) throw new HerdrError('bad_header', 'The header name must be Authorization, api-key or start with x-')
  if (!key) return { url }
  if (!/^[\x20-\x7E]{1,2000}$/.test(key)) throw new HerdrError('bad_key', 'The key has characters a header cannot carry')
  return { url, header, key }
}

const newId = () => crypto.randomBytes(8).toString('hex')
const str = (key: string, v: string) => ({ key, value: { stringValue: v } })
const int = (key: string, v: number) => ({ key, value: { intValue: String(v) } })

/** One span per event. Only the cleaned event's own fields: no host, process or SDK attributes. */
export function toOtlp(events: PerfEvent[], build: Build) {
  const spans = events.map((e) => {
    const ms = 'ms' in e ? e.ms : 0
    const attributes: ({ key: string, value: object })[] = [str('wherdr.kind', e.kind)]
    if ('device' in e && e.device) attributes.push(str('wherdr.device', e.device))
    if (e.kind === 'request' || e.kind === 'page_request') attributes.push(str('http.route', e.route), str('http.request.method', e.method), int('http.response.status_code', e.status))
    if (e.kind === 'request') attributes.push(int('http.response.size', e.bytes))
    if (e.kind === 'page_request') attributes.push(int('wherdr.server_ms', e.server_ms), int('wherdr.network_ms', e.network_ms))
    if (e.kind === 'process') attributes.push(int('wherdr.rss_mb', e.rss_mb), int('wherdr.heap_mb', e.heap_mb), { key: 'wherdr.cpu_pct', value: { doubleValue: e.cpu_pct } })
    if (e.kind === 'error') attributes.push(str('error.type', e.type), ...(e.where ? [str('wherdr.where', e.where)] : []))
    const failed = e.kind === 'error' || (e.kind === 'request' && e.status >= 500)
    // A measure is taken at its end.
    return {
      traceId: crypto.randomBytes(16).toString('hex'),
      spanId: crypto.randomBytes(8).toString('hex'),
      name: e.kind === 'request' ? `${e.method} ${e.route}` : e.kind === 'page_request' ? `page ${e.method} ${e.route}` : e.kind,
      kind: e.kind === 'request' ? 2 : e.kind === 'page_request' ? 3 : 1,
      startTimeUnixNano: `${e.at - ms}000000`,
      endTimeUnixNano: `${e.at}000000`,
      attributes,
      status: failed ? { code: 2 } : {},
    }
  })
  return {
    resourceSpans: [{
      resource: { attributes: [str('service.name', 'wherdr'), str('service.version', build.version), ...(build.patches === null ? [] : [int('wherdr.patches', build.patches)])] },
      scopeSpans: [{ scope: { name: 'wherdr' }, spans }],
    }],
  }
}

const toLines = (events: PerfEvent[], build: Build) => events.map(e => `${JSON.stringify({ ...e, version: build.version, ...(build.patches === null ? {} : { patches: build.patches }) })}\n`).join('')
// One span per line: the same JSON, readable.
const readable = (body: string) => body.replaceAll('{"traceId"', '\n{"traceId"')

const EXAMPLE: (now: number) => PerfEvent[] = now => [
  { kind: 'page_load', at: now, ms: 840, device: 'phone' },
  { kind: 'conversation_open', at: now, ms: 210, device: 'desktop' },
  { kind: 'reply_shown', at: now, ms: 24, device: 'phone' },
  { kind: 'reply_confirmed', at: now, ms: 380, device: 'phone' },
  { kind: 'request', at: now, ms: 12, route: '/api/chat', method: 'GET', status: 200, bytes: 5120 },
  { kind: 'page_request', at: now, ms: 92, server_ms: 12, network_ms: 80, route: '/api/chat', method: 'GET', status: 200, device: 'phone' },
  { kind: 'reconnect', at: now, ms: 640, device: 'phone' },
  { kind: 'stall', at: now, ms: 260 },
  { kind: 'process', at: now, rss_mb: 310, heap_mb: 120, cpu_pct: 4.2 },
  { kind: 'error', at: now, type: 'TypeError', where: 'server/index.mjs:1:1' },
]

// How many spans the destination says it did not keep (OTLP's partialSuccess): it answers 200 all
// the same. An answer too long, cut or not JSON says nothing, so the 200 stands.
async function rejectedSpans(r: Response, sent: number): Promise<number> {
  const reader = r.body?.getReader()
  if (!reader) return 0
  try {
    const parts: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > ACK_BYTES) return 0
      parts.push(value)
    }
    const n = Number(JSON.parse(Buffer.concat(parts).toString('utf8'))?.partialSuccess?.rejectedSpans)
    return n > 0 ? Math.min(Math.ceil(n), sent) : 0
  } catch { return 0 } finally { void reader.cancel().catch(() => {}) }
}
const PARTIAL = 'The destination did not accept every measure'

class Refused extends Error {
  constructor(message: string, readonly retry: boolean) { super(message) }
}

export function createPerf(o: { dataDir: string, build: () => Build, rules: PerfRules, fetch?: typeof fetch, now?: () => number, timeoutMs?: number, flushMs?: number, onSwitch?: (on: boolean) => void }) {
  const now = o.now || Date.now
  const file = path.join(o.dataDir, 'perf.json')
  const logDir = path.join(o.dataDir, 'perf')
  let saved: Saved = load()
  let queue: PerfEvent[] = []
  let dropped = 0
  let last: PerfStatus['last'] = null
  let failures = 0
  let retryAt = 0
  let sending = false
  let timer: ReturnType<typeof setTimeout> | undefined
  // A new choice: what was measured for the old destination never goes to the new one.
  let cut = new AbortController()
  // The log's writes and removals, one after the other.
  let logging: Promise<unknown> = Promise.resolve()
  let segment: { file: string, size: number, day: number } | null = null

  function load(): Saved {
    try {
      const s = { id: newId(), since: now(), ...JSON.parse(fs.readFileSync(file, 'utf8')) } as Saved
      const ready = s.dest === 'local' || (s.dest === 'sentry' && s.sentry) || (s.dest === 'other' && s.other)
      return { ...s, dest: ready ? s.dest : 'off' }
    } catch { return { dest: 'off', id: newId(), since: now() } }
  }

  function use(chosen: Saved) {
    const next = { ...chosen, id: newId(), since: now() }
    writeFileAtomicSync(file, `${JSON.stringify(next)}\n`)
    fs.chmodSync(file, 0o600)
    saved = next
    cut.abort()
    cut = new AbortController()
    clearTimeout(timer)
    timer = undefined
    queue = []
    dropped = failures = retryAt = 0
    last = null
    sending = false
    o.onSwitch?.(saved.dest !== 'off')
    return status()
  }

  function change(c: PerfChange): PerfStatus {
    if (!PERF_DESTS.includes(c?.dest)) throw new HerdrError('bad_dest', 'Unknown destination')
    const next: Saved = { ...saved, dest: c.dest }
    if (c.dest === 'sentry') {
      if (c.dsn !== undefined) next.sentry = parseDsn(c.dsn)
      if (!next.sentry) throw new HerdrError('no_address', 'Enter a Sentry DSN first')
    }
    if (c.dest === 'other') {
      if (c.endpoint !== undefined) next.other = parseEndpoint(c)
      if (!next.other) throw new HerdrError('no_address', 'Enter an endpoint first')
    }
    return use(next)
  }

  function forget(of: unknown): PerfStatus {
    if (of !== 'sentry' && of !== 'other') throw new HerdrError('bad_dest', 'Unknown destination')
    const { [of]: _gone, ...rest } = saved
    return use({ ...rest, dest: saved.dest === of ? 'off' : saved.dest })
  }

  function status(): PerfStatus {
    const { sentry, other } = saved
    const sample = EXAMPLE(now())
    return {
      dest: saved.dest, choice: choice(), logDir, logDays: PERF_LOG_DAYS, logMb: PERF_LOG_MB,
      sentry: sentry ? { host: new URL(sentry.base).host, project: sentry.project, last4: sentry.key.slice(-4) } : null,
      // A short key is not hinted at: 4 characters would be too much of it.
      other: other ? { origin: new URL(other.url).origin, ...(other.key ? { header: other.header, last4: other.key.length >= 12 ? other.key.slice(-4) : '' } : {}) } : null,
      last, waiting: queue.length, dropped,
      example: { local: toLines(sample, o.build()), remote: readable(JSON.stringify(toOtlp(sample, o.build()))) },
    }
  }

  /** The choice in use, or '' when off: a measure that takes time keeps it from its start. */
  const current = () => saved.dest === 'off' ? '' : saved.id
  const choice = (): PerfChoice | null => saved.dest === 'off' ? null : { id: saved.id, age: Math.max(0, now() - saved.since) }

  /** `of`: the choice in use when the measure started; dropped if it changed since. */
  function record(raw: unknown, of = saved.id) {
    if (saved.dest === 'off' || of !== saved.id) return
    if (queue.length >= PERF_QUEUE) { dropped++; return }
    const e = cleanEvent(raw, o.rules, now())
    if (!e) return
    queue.push(e)
    plan(o.flushMs ?? PERF_FLUSH_MS)
  }

  function plan(ms: number) {
    if (timer || sending) return
    timer = setTimeout(() => { timer = undefined; void flush() }, ms)
    timer.unref?.()
  }

  // One batch at a time. Kept for a later try when the destination is away or busy;
  // dropped when it refuses them (the same bytes would be refused again).
  async function flush(): Promise<void> {
    if (sending || !queue.length || saved.dest === 'off') return
    if (now() < retryAt) return plan(retryAt - now())
    const mine = cut
    const batch = queue.slice(0, PERF_BATCH)
    sending = true
    let keep = false
    let rejected = 0
    let error: string | undefined
    try { rejected = (await deliver(saved, batch, mine.signal)).rejected }
    catch (e) {
      error = e instanceof Refused ? e.message : 'The local log could not be written'
      keep = !(e instanceof Refused) || e.retry
    }
    if (mine !== cut) return
    sending = false
    last = { at: now(), ok: !error && !rejected, ...(error ? { error } : rejected ? { error: PARTIAL } : {}) }
    dropped += rejected
    if (!keep) queue.splice(0, batch.length)
    if (error) {
      if (!keep) dropped += batch.length
      retryAt = now() + PERF_RETRY_MS[Math.min(failures++, PERF_RETRY_MS.length - 1)]!
    } else failures = retryAt = 0
    if (queue.length) plan(error ? retryAt - now() : queue.length >= PERF_BATCH ? 0 : o.flushMs ?? PERF_FLUSH_MS)
  }

  /** Delivers the batch to the destination `to`; returns the exact text that went, and how many of its events were not accepted. */
  async function deliver(to: Saved, events: PerfEvent[], signal: AbortSignal): Promise<{ text: string, rejected: number }> {
    if (to.dest === 'local') {
      const text = toLines(events, o.build())
      await append(text)
      return { text, rejected: 0 }
    }
    const target = to.dest === 'sentry'
      ? { url: `${to.sentry!.base}/api/${to.sentry!.project}/integration/otlp/v1/traces`, headers: { 'x-sentry-auth': `sentry sentry_key=${to.sentry!.key}` } }
      : { url: to.other!.url, headers: authHeader(to.other!) }
    const body = JSON.stringify(toOtlp(events, o.build()))
    const timeout = AbortSignal.timeout(o.timeoutMs ?? PERF_TIMEOUT_MS)
    let r: Response
    try {
      r = await (o.fetch || fetch)(target.url, {
        method: 'POST', body, redirect: 'manual', signal: AbortSignal.any([signal, timeout]),
        headers: { ...target.headers, 'content-type': 'application/json', 'user-agent': 'wherdr' },
      })
    } catch {
      // Never the error's own text: it can name the address.
      throw new Refused(timeout.aborted ? 'The destination did not answer in time' : 'The destination cannot be reached', true)
    }
    if (r.ok) return { text: body, rejected: await rejectedSpans(r, events.length) }
    void r.body?.cancel().catch(() => {})
    if (r.status >= 300 && r.status < 400) throw new Refused('The destination answered with a redirect, which wherdr does not follow', false)
    if (r.status === 401 || r.status === 403) throw new Refused('The destination refused the key', false)
    throw new Refused(`The destination answered with an error (HTTP ${r.status})`, r.status === 429 || r.status >= 500)
  }

  function authHeader(to: Other): Record<string, string> {
    if (!to.key) return {}
    const bare = to.header!.toLowerCase() === 'authorization' && !/^(bearer|basic) /i.test(to.key)
    return { [to.header!]: bare ? `Bearer ${to.key}` : to.key }
  }

  async function test(): Promise<PerfTest> {
    if (saved.dest === 'off') throw new HerdrError('off', 'Choose a destination first')
    const mine = cut
    const events: PerfEvent[] = [{ kind: 'test', at: now() }]
    let out: PerfTest
    try {
      const { text, rejected } = await deliver(saved, events, mine.signal)
      out = { ok: !rejected, ...(rejected ? { error: PARTIAL } : {}), sent: readable(text) }
    } catch (e) { out = { ok: false, error: e instanceof Refused ? e.message : 'The local log could not be written', sent: '' } }
    if (mine === cut) {
      last = { at: now(), ok: out.ok, ...(out.error ? { error: out.error } : {}) }
      // It works now: what waits leaves at once.
      if (out.ok && !sending) {
        failures = retryAt = 0
        clearTimeout(timer)
        timer = undefined
        void flush()
      }
    }
    return out
  }

  // ------------------------------------------------------------ local log
  // Files of 2 MB or one day at most, so the oldest entries go with a file's removal.
  function inLog<T>(job: () => Promise<T>): Promise<T> {
    const done = logging.then(job, job)
    logging = done.catch(() => {})
    return done
  }

  const append = (text: string) => inLog(async () => {
    const size = Buffer.byteLength(text)
    if (segment && (segment.day !== today() || segment.size + size > SEGMENT_BYTES)) segment = null
    if (!segment) {
      await fs.promises.mkdir(logDir, { recursive: true, mode: 0o700 })
      // Room for the whole new file, so the log stays under its limit until the next one.
      await trim(SEGMENT_BYTES)
      let at = now()
      while (fs.existsSync(path.join(logDir, `${at}.jsonl`))) at++
      segment = { file: path.join(logDir, `${at}.jsonl`), size: 0, day: today() }
    }
    segment.size += size
    await fs.promises.appendFile(segment.file, text, { mode: 0o600 })
  })

  const today = () => Math.floor(now() / DAY)

  /** Removes the log's files past 7 days, then the oldest ones past the size limit. */
  const prune = () => inLog(async () => {
    // Nothing more goes into a file of another day, or once the log is not in use: it ages like the others.
    if (segment && (segment.day !== today() || saved.dest !== 'local')) segment = null
    await trim(segment ? SEGMENT_BYTES : 0)
  })

  async function trim(total: number) {
    const names = (await fs.promises.readdir(logDir).catch(() => [])).filter(n => /^\d+\.jsonl$/.test(n)).sort((a, b) => parseInt(b) - parseInt(a))
    for (const n of names) {
      const f = path.join(logDir, n)
      if (f === segment?.file) continue
      total += (await fs.promises.stat(f).catch(() => null))?.size ?? 0
      if (parseInt(n) < now() - PERF_LOG_DAYS * DAY || total > PERF_LOG_MB * 1024 * 1024) await fs.promises.rm(f, { force: true })
    }
  }

  return { on: () => saved.dest !== 'off', current, choice, status, change, forget, record, flush, test, prune }
}
