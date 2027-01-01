// The page's own measures for performance tracking (Settings › About), reported to
// the wherdr server, which checks them and sends them on (shared/perf.ts). Until the
// server says whether tracking is on, a few are held; off, they are forgotten.
import { coreRoutePattern } from '#shared/coreRoutes'
import { PAGE_BATCH, errorFacts, type PerfDevice, type PerfKind } from '#shared/perf'
import { DESK_QUERY } from './layoutMode'

const REPORT_MS = 10_000
const ERRORS_MAX = 20
// Requests come in numbers: the rest of a report is kept for the other measures.
const REQUESTS_MAX = 35
let on: boolean | null = null
let held: Record<string, unknown>[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let hiddenAt = 0
let errors = 0

const device = (): PerfDevice => matchMedia(DESK_QUERY).matches ? 'desktop' : 'phone'

function note(e: { kind: PerfKind } & Record<string, unknown>) {
  if (on === false || held.length >= PAGE_BATCH) return
  held.push({ ...e, at: Date.now(), device: device() })
  if (on) plan()
}

function plan() { timer ??= setTimeout(() => { void report() }, REPORT_MS) }

/** Whether the server has a destination: from its config, and after each change in Settings. */
export function setPerfOn(value: boolean) {
  on = value
  if (!on) held = []
  else if (held.length) plan()
}

async function report() {
  clearTimeout(timer)
  timer = undefined
  if (!on || !held.length) return
  const events = held
  held = []
  try {
    // keepalive: still leaves when the page is being closed. A lost report is not sent again.
    const r = await fetch('/api/perf/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events }), keepalive: true, priority: 'low' })
    if (r.ok && (await r.json()).on === false) setPerfOn(false)
  } catch { /* offline */ }
}

/** Starts a measure; the function returned ends it once the next frame is drawn. A page hidden meanwhile measures nothing. */
export function perfStart(kind: 'page_load' | 'conversation_open' | 'reply_shown' | 'reply_confirmed' | 'reconnect', start = performance.now()): () => void {
  let done = on === false
  return () => {
    if (done) return
    done = true
    requestAnimationFrame(() => {
      if (!document.hidden && hiddenAt <= start) note({ kind, ms: performance.now() - start })
    })
  }
}

/** A request api() made, its answer read: the time the server says it took, and the rest. */
export function perfRequest(path: string, method: string, answer: Response, start: number) {
  const server = Number(/^app;dur=([\d.]+)$/.exec(answer.headers.get('server-timing') ?? '')?.[1] ?? NaN)
  if (!on || Number.isNaN(server) || document.hidden || hiddenAt > start || path.startsWith('/api/perf')) return
  if (held.reduce((n, e) => n + Number(e.kind === 'page_request'), 0) >= REQUESTS_MAX) return
  note({ kind: 'page_request', route: coreRoutePattern(path) ?? 'other', method, status: answer.status, server_ms: server, network_ms: Math.max(0, performance.now() - start - server) })
}

function noteError(error: unknown) {
  if (on === false || errors >= ERRORS_MAX) return
  errors++
  const root = `${location.origin}/_nuxt/`
  note({ kind: 'error', ...errorFacts(error, file => file.startsWith(root) ? `app/${file.slice(root.length)}` : null) })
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
