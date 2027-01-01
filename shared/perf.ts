// Optional performance tracking (Settings › About › Performance tracking, off by
// default): what may be recorded, and nothing else. An allow list of fields and of
// value shapes: `cleanEvent` builds a new event field by field, so a field it does
// not name, or a value of another shape, can never reach a destination. The server
// runs it on its own measures and on what the page reports (server/utils/perf.ts).

/** Where the measures go: one choice per wherdr install. */
export const PERF_DESTS = ['off', 'local', 'sentry', 'other'] as const
export type PerfDest = typeof PERF_DESTS[number]

/** The destination in use, as pages know it: a new id at each change, and how long ago that was (ms).
 *  What was measured before a change never goes to the destination chosen by it. */
export interface PerfChoice { id: string, age: number }

/** GET /api/perf, and the answer of every change. Never a key in full. */
export interface PerfStatus {
  dest: PerfDest
  /** Null: off. */
  choice: PerfChoice | null
  /** Folder of the local log on the wherdr machine. */
  logDir: string
  logDays: number
  logMb: number
  /** A saved DSN: its host, its project number and its key's last 4 characters. */
  sentry: { host: string, project: string, last4: string } | null
  /** A saved endpoint: its origin only (a path can hold a token), and the key's header and last 4 characters. */
  other: { origin: string, header?: string, last4?: string } | null
  /** The last delivery that ended, since wherdr started. `error`: an English interface key. */
  last: { at: number, ok: boolean, error?: string } | null
  waiting: number
  dropped: number
  /** What each destination receives, one made-up measure of each kind: text ready to show. */
  example: { local: string, remote: string }
}

/** POST /api/perf: choose a destination, with its address when new or changed. */
export interface PerfChange { dest: PerfDest, dsn?: string, endpoint?: string, key?: string, header?: string }

/** POST /api/perf/test: the test event's delivery, and the very text that was sent. */
export interface PerfTest { ok: boolean, error?: string, sent: string }

export const PERF_ERROR_TYPES = ['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'AbortError', 'TimeoutError', 'NetworkError', 'NotAllowedError', 'NotFoundError', 'NotSupportedError', 'InvalidStateError', 'QuotaExceededError', 'SecurityError', 'DataCloneError', 'ApiError', 'HerdrError', 'H3Error', 'FetchError', 'ChunkLoadError', 'SendTimeout'] as const
const ERROR_TYPES = new Set<string>(PERF_ERROR_TYPES)
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

export type PerfDevice = 'phone' | 'desktop'
interface Base { at: number }
export type PerfEvent = Base & (
  | { kind: 'page_load' | 'conversation_open' | 'reply_shown' | 'reply_confirmed' | 'reconnect', ms: number, device: PerfDevice }
  // A request as the page saw it: the server's own time, and the rest (the network's).
  | { kind: 'page_request', ms: number, server_ms: number, network_ms: number, route: string, method: string, status: number, device: PerfDevice }
  | { kind: 'request', ms: number, route: string, method: string, status: number, bytes: number }
  | { kind: 'stall', ms: number }
  | { kind: 'process', rss_mb: number, heap_mb: number, cpu_pct: number }
  | { kind: 'error', type: string, where?: string, device?: PerfDevice }
  | { kind: 'test' }
)
export type PerfKind = PerfEvent['kind']
/** The kinds a page may report; the others are the server's own. */
export const PAGE_KINDS: ReadonlySet<unknown> = new Set<PerfKind>(['page_load', 'conversation_open', 'reply_shown', 'reply_confirmed', 'reconnect', 'page_request', 'error'])
/** At most this many events in one report of the page. */
export const PAGE_BATCH = 50

/** What only the running server knows: its route patterns and its build's files. */
export interface PerfRules {
  route: (pattern: string) => boolean
  file: (name: string) => boolean
}

const DAY = 86_400_000
const num = (v: unknown, max: number, digits = 0): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null
  const p = 10 ** digits
  return Math.round(Math.min(v, max) * p) / p
}
const device = (v: unknown): PerfDevice | null => v === 'phone' || v === 'desktop' ? v : null

const call = (e: Record<string, unknown>, rules: PerfRules) => ({
  route: typeof e.route === 'string' && rules.route(e.route) ? e.route : 'other',
  method: typeof e.method === 'string' && METHODS.has(e.method) ? e.method : 'other',
  status: typeof e.status === 'number' && Number.isInteger(e.status) && e.status >= 100 && e.status <= 599 ? e.status : 0,
})

// "app/Dx81_a.js:1:204" or "server/chunks/_/nitro.mjs:12:3": a file of wherdr's own build.
const WHERE = /^((?:app|server)\/[\w.[\]/-]{1,160}\.m?js):(\d{1,7}):(\d{1,7})$/

/** The event rebuilt from its allowed fields, or null. */
export function cleanEvent(raw: unknown, rules: PerfRules, now = Date.now()): PerfEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  // A page's clock can be wrong, or its report late: kept within a day, never in the future.
  const at = typeof e.at === 'number' && Number.isFinite(e.at) && e.at > now - DAY && e.at <= now ? Math.round(e.at) : now
  switch (e.kind) {
    case 'page_load': case 'conversation_open': case 'reply_shown': case 'reply_confirmed': case 'reconnect': {
      const ms = num(e.ms, 600_000), dev = device(e.device)
      return ms === null || !dev ? null : { kind: e.kind, at, ms, device: dev }
    }
    case 'request': {
      const ms = num(e.ms, 3_600_000), bytes = num(e.bytes, 1e12)
      return ms === null || bytes === null ? null : { kind: 'request', at, ms, bytes, ...call(e, rules) }
    }
    case 'page_request': {
      const server = num(e.server_ms, 600_000), network = num(e.network_ms, 600_000), dev = device(e.device)
      return server === null || network === null || !dev ? null : { kind: 'page_request', at, ms: server + network, server_ms: server, network_ms: network, ...call(e, rules), device: dev }
    }
    case 'stall': {
      const ms = num(e.ms, 3_600_000)
      return ms === null ? null : { kind: 'stall', at, ms }
    }
    case 'process': {
      const rss = num(e.rss_mb, 1e7), heap = num(e.heap_mb, 1e7), cpu = num(e.cpu_pct, 1e5, 1)
      return rss === null || heap === null || cpu === null ? null : { kind: 'process', at, rss_mb: rss, heap_mb: heap, cpu_pct: cpu }
    }
    case 'error': {
      const m = typeof e.where === 'string' ? WHERE.exec(e.where) : null
      const where = m && !m[1]!.split('/').includes('..') && rules.file(m[1]!) ? m[0] : null
      const dev = device(e.device)
      return { kind: 'error', at, type: typeof e.type === 'string' && ERROR_TYPES.has(e.type) ? e.type : 'Error', ...(where ? { where } : {}), ...(dev ? { device: dev } : {}) }
    }
    case 'test': return { kind: 'test', at }
    default: return null
  }
}

/** An error's type and wherdr's own code location, never its text. `place`: turns a stack line's file into 'app/…' or 'server/…', or null. */
export function errorFacts(error: unknown, place: (file: string) => string | null): { type: string, where?: string } {
  let type = 'Error'
  let stack = ''
  try {
    const e = error as { name?: unknown, stack?: unknown, message?: unknown } | null | undefined
    if (typeof e?.name === 'string') type = e.name
    if (typeof e?.stack === 'string') stack = e.stack
    // The stack begins with the message, whose text could pass for a location.
    if (typeof e?.message === 'string' && e.message) {
      const at = stack.indexOf(e.message)
      if (at >= 0) stack = stack.slice(at + e.message.length)
    }
    stack = stack.slice(0, 20_000)
  } catch { /* a hostile getter: nothing more to say */ }
  for (const m of stack.matchAll(/((?:file|https?):\/\/[^\s()]+?|\/[^\s()]+?):(\d{1,7}):(\d{1,7})(?=\)?$)/gm)) {
    const file = place(m[1]!)
    if (file) return { type, where: `${file}:${m[2]}:${m[3]}` }
  }
  return { type }
}
