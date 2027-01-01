// What a page measured: { choice, events }. Never trusted: only a page's own kinds, rebuilt
// field by field (shared/perf.ts). `choice`: the destination in use when it was measured
// (PerfChoice.id); after a change the report is dropped, and the answer tells the page.
import { PAGE_BATCH, PAGE_KINDS } from '../../../shared/perf'
import { perf } from '../../utils/perfServer'

const perMinute = createRateLimit(30, 60_000)

export default defineApi((event, b) => {
  const choice = perf.choice()
  if (choice && b?.choice === choice.id && Array.isArray(b.events) && perMinute.take(clientKey(event))) {
    for (const e of b.events.slice(0, PAGE_BATCH)) if (PAGE_KINDS.has(e?.kind)) perf.record(e)
  }
  return { choice }
})
