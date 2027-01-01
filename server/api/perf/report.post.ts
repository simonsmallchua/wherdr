// What a page measured: { events }. Never trusted: only a page's own kinds, rebuilt
// field by field (shared/perf.ts). `on: false` tells the page to stop measuring.
import { PAGE_BATCH, PAGE_KINDS } from '../../../shared/perf'
import { perf } from '../../utils/perfServer'

const perMinute = createRateLimit(30, 60_000)

export default defineApi((event, b) => {
  const on = perf.on()
  if (on && Array.isArray(b?.events) && perMinute.take(clientKey(event))) {
    for (const e of b.events.slice(0, PAGE_BATCH)) if (PAGE_KINDS.has(e?.kind)) perf.record(e)
  }
  return { on }
})
