// Performance tracking's own measures (server/utils/perfServer.ts), only while a
// destination is chosen: each request once its response has ended, the server's
// stalls, its memory and processor use, and its errors (type and place, no text).
import { errorFacts } from '../../shared/perf'
import { onPerfSwitch, perf, serverPlace } from '../utils/perfServer'

const TICK_MS = 500
const STALL_MS = 200
const SAMPLE_MS = 60_000
const PRUNE_MS = 3_600_000
const MB = 1024 * 1024

export default defineNitroPlugin((nitroApp) => {
  let tick: ReturnType<typeof setInterval> | undefined
  let sample: ReturnType<typeof setInterval> | undefined
  onPerfSwitch((on) => {
    clearInterval(tick)
    clearInterval(sample)
    if (!on) return
    let expected = performance.now() + TICK_MS
    tick = setInterval(() => {
      const late = performance.now() - expected
      expected = performance.now() + TICK_MS
      if (late >= STALL_MS) perf.record({ kind: 'stall', ms: late })
    }, TICK_MS).unref()
    let cpu = process.cpuUsage(), since = performance.now()
    sample = setInterval(() => {
      const used = process.cpuUsage(cpu), at = performance.now()
      const memory = process.memoryUsage()
      perf.record({ kind: 'process', rss_mb: memory.rss / MB, heap_mb: memory.heapUsed / MB, cpu_pct: (used.user + used.system) / 10 / (at - since) })
      cpu = process.cpuUsage()
      since = at
    }, SAMPLE_MS).unref()
  })
  // Old entries go even once the log is off.
  void perf.prune()
  const pruning = setInterval(() => { void perf.prune() }, PRUNE_MS).unref()

  nitroApp.hooks.hook('request', (event) => {
    const choice = perf.current()
    if (!choice) return
    const { req, res } = event.node
    const socket = req.socket
    const start = performance.now(), sent = socket?.bytesWritten ?? 0
    // The server's own time, for the page to tell it from the network's (app/utils/perfProbe.ts).
    if (event.path.startsWith('/api/')) {
      const writeHead = res.writeHead
      res.writeHead = function (...args: unknown[]) {
        if (!res.headersSent) res.setHeader('server-timing', `app;dur=${(performance.now() - start).toFixed(1)}`)
        return Reflect.apply(writeHead, res, args)
      } as typeof res.writeHead
    }
    // 'close' rather than Nitro's afterResponse: errors and cut downloads end here too.
    res.once('close', () => {
      const route = event.context.matchedRoute?.path
      // Its own reports would measure themselves.
      if (route?.startsWith('/api/perf')) return
      perf.record({
        kind: 'request', ms: performance.now() - start, method: req.method, status: res.statusCode,
        route: route ?? (res.statusCode < 400 ? 'static' : 'refused'), bytes: Math.max(0, (socket?.bytesWritten ?? 0) - sent),
      }, choice)
    })
  })
  nitroApp.hooks.hook('error', (error) => {
    if (perf.on()) perf.record({ kind: 'error', ...errorFacts(error.cause ?? error, serverPlace) })
  })
  nitroApp.hooks.hook('close', () => {
    clearInterval(tick)
    clearInterval(sample)
    clearInterval(pruning)
  })
})
