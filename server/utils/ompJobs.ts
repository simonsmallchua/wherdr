// The background jobs an omp conversation started and has not heard back from,
// read from its session file: a tool result whose `details.async` runs opens
// them (one job, or a batch), the `async-result` message, a later state of the
// same call or a `wait` that lists them ended closes them.
type Json = Record<string, unknown>
interface Entry { type?: string, timestamp?: string, customType?: string, details?: Json, message?: { role?: string, details?: Json } }

// The end of the file read for them.
export const OMP_JOBS_BYTES = 8 * 1024 * 1024
const OPEN = new Set(['running', 'queued', 'pending'])

// How many are open, among those started since `since` (older ones ended with
// the program that ran them). null: not known, the text (cut: not the file's
// start) begins after `since`, or none of it can be read.
export function openOmpJobs(text: string, since: number, cut: boolean): number | null {
  const open = new Set<string>()
  let first: number | undefined
  const lines = text.split('\n')
  for (const line of cut ? lines.slice(1) : lines) {
    if (!line) continue
    let e: Entry
    try { e = JSON.parse(line) as Entry } catch { continue }
    const at = Date.parse(e?.timestamp ?? '')
    if (Number.isNaN(at)) continue
    first ??= at
    if (at < since) continue
    const details = e.type === 'custom_message' && e.customType === 'async-result' ? e.details : e.message?.role === 'toolResult' ? e.message.details : undefined
    if (!details) continue
    const async = details.async as { state?: string, jobId?: string, jobIds?: string[] } | undefined
    if (async) for (const id of async.jobIds ?? (async.jobId ? [async.jobId] : [])) OPEN.has(async.state ?? '') ? open.add(id) : open.delete(id)
    if (Array.isArray(details.jobs)) {
      for (const j of details.jobs as { id?: string, jobId?: string, status?: string }[]) if (!OPEN.has(j?.status ?? '')) open.delete(j?.jobId ?? j?.id ?? '')
    }
  }
  return first === undefined || (cut && first > since) ? null : open.size
}
