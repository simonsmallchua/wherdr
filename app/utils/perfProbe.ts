// The page's own measures for performance tracking (Settings › About), reported to
// the wherdr server, which checks them and sends them on (shared/perf.ts). Until the
// server says whether tracking is on, a few are held; off, they are forgotten.
import { coreRoutePattern } from '#shared/coreRoutes'
import { PAGE_BATCH, cleanEvent, errorFacts, type PerfChoice, type PerfDevice, type PerfEvent, type PerfKind, type PerfRules } from '#shared/perf'
import { DESK_QUERY } from './layoutMode'

const REPORT_MS = 10_000
const ERRORS_MAX = 20
// Requests come in numbers: the rest of a report is kept for the other measures.
const REQUESTS_MAX = 35
// The destination in use: null when off, undefined until the server has said.
let choice: PerfChoice | null | undefined
// What started before this (performance.now()) was measured for an earlier choice.
let since = 0
let held: { start: number, event: PerfEvent }[] = []
// The server alone knows its build's files; here the shape is enough (coreRoutePattern gives the route).
const RULES: PerfRules = { route: () => true, file: () => true }
let timer: ReturnType<typeof setTimeout> | undefined
let hiddenAt = 0
let errors = 0

const device = (): PerfDevice => matchMedia(DESK_QUERY).matches ? 'desktop' : 'phone'

// The same allow list as the server's, before anything is kept or sent from here.
function note(e: { kind: PerfKind } & Record<string, unknown>, start: number) {
  if (choice === null || start < since || held.length >= PAGE_BATCH) return
  const event = cleanEvent({ ...e, device: device() }, RULES)
  if (!event) return
  held.push({ start, event })
  if (choice) plan()
}

function plan() { timer ??= setTimeout(() => { void report() }, REPORT_MS) }

/** The server's choice: from its config, its answers, and after each change in Settings. */
export function setPerf(next: PerfChoice | null) {
  // First known: what started since that choice was made is its own. Changed: nothing from before is.
  if (next && next.id !== choice?.id) since = performance.now() - (choice === undefined ? next.age : 0)
  choice = next
  held = next ? held.filter(h => h.start >= since) : []
  if (held.length) plan()
}

async function report() {
  clearTimeout(timer)
  timer = undefined
  if (!choice || !held.length) return
  const sent = choice.id
  const events = held.map(h => h.event)
  held = []
  try {
    // keepalive: still leaves when the page is being closed. A lost report is not sent again.
    const r = await fetch('/api/perf/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice: sent, events }), keepalive: true, priority: 'low' })
    const now = r.ok ? (await r.json()).choice as PerfChoice | null | undefined : undefined
    // Changed here meanwhile: this answer is the older one.
    if (now !== undefined && choice?.id === sent) setPerf(now)
  } catch { /* offline */ }
}

/** Starts a measure; the function returned ends it once the next frame is drawn. A page hidden meanwhile measures nothing. */
export function perfStart(kind: 'page_load' | 'conversation_open' | 'reply_shown' | 'reply_confirmed' | 'reconnect', start = performance.now()): () => void {
  let done = choice === null
  return () => {
    if (done) return
    done = true
    requestAnimationFrame(() => {
      if (!document.hidden && hiddenAt <= start) note({ kind, ms: performance.now() - start }, start)
    })
  }
}

/** A request api() made, its answer read: the time the server says it took, and the rest. */
export function perfRequest(path: string, method: string, answer: Response, start: number) {
  const server = Number(/^app;dur=([\d.]+)$/.exec(answer.headers.get('server-timing') ?? '')?.[1] ?? NaN)
  if (!choice || Number.isNaN(server) || document.hidden || hiddenAt > start || path.startsWith('/api/perf')) return
  if (held.reduce((n, e) => n + Number(e.event.kind === 'page_request'), 0) >= REQUESTS_MAX) return
  note({ kind: 'page_request', route: coreRoutePattern(path) ?? 'other', method, status: answer.status, server_ms: server, network_ms: Math.max(0, performance.now() - start - server) }, start)
}

function noteError(error: unknown) {
  if (choice === null || errors >= ERRORS_MAX) return
  errors++
  const root = `${location.origin}/_nuxt/`
  note({ kind: 'error', ...errorFacts(error, file => file.startsWith(root) ? `app/${file.slice(root.length)}` : null) }, performance.now())
}

/** Once, at startup (app/plugins/perf.client.ts). */
export function watchPage(onVueError: (fn: (error: unknown) => void) => void) {
  if (document.hidden) hiddenAt = performance.now()
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return
    hiddenAt = performance.now()
    void report()
  })
  onVueError(noteError)
  addEventListener('error', e => noteError(e.error))
  addEventListener('unhandledrejection', e => noteError(e.reason))
}
