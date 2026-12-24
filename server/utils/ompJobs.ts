// What an omp conversation still waits for, read from its session file.
// Background jobs: a tool result whose `details.async` runs opens them (one job,
// or a batch), the `async-result` message, a later state of the same call or a
// `wait` that lists them ended closes them.
// PR watches (the pr_monitor plugin, which runs inside the program): its report
// messages, what its tool and command print, and a call that starts one with a
// literal PR (the output is often cut) open them; its stop sentences close them.
import type { MachineFs } from './fsx'

type Json = Record<string, unknown>
interface Part { type?: string, text?: string, name?: string, arguments?: { command?: unknown, code?: unknown, action?: unknown, pr?: unknown } }
interface Entry { type?: string, timestamp?: string, customType?: string, content?: string | Part[], details?: Json, message?: { role?: string, toolName?: string, content?: string | Part[], details?: Json } }

// How much of the file's end is read at a time for them.
export const OMP_JOBS_BYTES = 8 * 1024 * 1024
const OPEN = new Set(['running', 'queued', 'pending'])

// The tools whose output is the plugin's or a shell's (`wait`: a backgrounded command's). Any other
// only shows text, such as a file that quotes these sentences.
const PR_TOOLS = new Set(['bash', 'eval', 'pr_monitor', 'wait'])
const PR = String.raw`[\w.-]+\/[\w.-]+#\d+`
// Whole line starts only, so that a quoted or numbered line is not the plugin speaking.
const SAID = new RegExp(String.raw`^(?:(?:Already monitoring|Started monitoring) (${PR}) (?:in this session|— ")|(${PR}) — (?:watching|ci-hold), |Stopped \d+ monitor\(s\): (.+)\.$|(No active monitors in this session\.)|(?:No monitor for|Cannot start monitor for|Cannot start monitor:|Canceled the pending start for|Monitor for|Start of|Monitor session ended while) (${PR})(?=:|\.| in this session| is already| stopped before| was canceled| was starting))`, 'gm')
const REPORT = new RegExp(String.raw`^\[PR Monitor\] \[(${PR})\]\([^)\n]*\) — `)
const REPORT_STOPPED = /^(?:- |\[PR Monitor\][^\n]*\) — )Monitor stopped:/m
const REF = String.raw`(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)|(${PR}))`
// `pr_monitor start` where a command begins, up to the end of that command.
const CLI_START = /(?:^|[;&|\n(]|\bdo\b|\bthen\b)[ \t]*pr_monitor[ \t]+start\b([^\n;&|]*)/g
const EVAL_CALL = /\btool\.pr_monitor\(([^)]*)\)/g
const ARG_START = /\baction['"]?\s*[:=]\s*['"]start['"]/
const ARG_PR = new RegExp(String.raw`\bpr['"]?\s*[:=]\s*['"]${REF}`)
const ANY_REF = new RegExp(REF)

const textOf = (c: string | Part[] | undefined) => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p?.type === 'text' ? p.text ?? '' : '').join('\n') : ''
const prKey = (m: RegExpExecArray | null) => m ? (m[3] ?? `${m[1]}#${m[2]}`).toLowerCase() : null

function said(watched: Set<string>, text: string) {
  for (const m of text.matchAll(SAID)) {
    const opened = m[1] ?? m[2]
    if (opened) watched.add(opened.toLowerCase())
    else if (m[3]) for (const k of m[3].split(', ')) watched.delete(k.toLowerCase())
    else if (m[4]) watched.clear()
    else watched.delete(m[5]!.toLowerCase())
  }
}

// The PRs a tool call starts watching, when they are written out in it.
function starts(watched: Set<string>, p: Part) {
  const a = p.arguments
  if (!a) return
  const add = (m: RegExpExecArray | null) => { const k = prKey(m); if (k) watched.add(k) }
  if (p.name === 'pr_monitor') {
    if (a.action === 'start' && typeof a.pr === 'string') add(ANY_REF.exec(a.pr))
  } else if (p.name === 'bash' && typeof a.command === 'string') {
    for (const m of a.command.replaceAll('\\\n', ' ').matchAll(CLI_START)) if (!m[1]!.includes('--help')) add(ANY_REF.exec(m[1]!))
  } else if (p.name === 'eval' && typeof a.code === 'string') {
    for (const m of a.code.matchAll(EVAL_CALL)) if (ARG_START.test(m[1]!)) add(ARG_PR.exec(m[1]!))
  }
}

// How many are open, among those started since `since` (older ones ended with
// the program that ran them). null: not known, the text (cut: not the file's
// start) begins after `since`, or none of it can be read.
export function openOmpJobs(text: string, since: number, cut: boolean): number | null {
  const open = new Set<string>()
  const watched = new Set<string>()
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
    const m = e.message
    if (e.type === 'custom_message') {
      if (e.customType === 'pr-monitor') {
        const report = textOf(e.content)
        const key = REPORT.exec(report)?.[1]?.toLowerCase()
        if (key) REPORT_STOPPED.test(report) ? watched.delete(key) : watched.add(key)
      } else if (e.customType === 'async-result') said(watched, textOf(e.content))
    } else if (m?.role === 'assistant') {
      if (Array.isArray(m.content)) for (const p of m.content) if (p?.type === 'toolCall') starts(watched, p)
    } else if (m?.role === 'toolResult' && PR_TOOLS.has(m.toolName ?? '')) said(watched, textOf(m.content))
    const details = e.type === 'custom_message' && e.customType === 'async-result' ? e.details : m?.role === 'toolResult' ? m.details : undefined
    if (!details) continue
    const async = details.async as { state?: string, jobId?: string, jobIds?: string[] } | undefined
    if (async) for (const id of async.jobIds ?? (async.jobId ? [async.jobId] : [])) OPEN.has(async.state ?? '') ? open.add(id) : open.delete(id)
    if (Array.isArray(details.jobs)) {
      for (const j of details.jobs as { id?: string, jobId?: string, status?: string }[]) if (!OPEN.has(j?.status ?? '')) open.delete(j?.jobId ?? j?.id ?? '')
    }
  }
  return first === undefined || (cut && first > since) ? null : open.size + watched.size
}

// Whether a line wholly inside `buf` (after its first break) is dated at or before `since`:
// the oldest one that has a date says it.
function reaches(buf: Buffer, since: number): boolean {
  for (let from = buf.indexOf(10) + 1, to; from > 0 && (to = buf.indexOf(10, from)) >= 0; from = to + 1) {
    let at: number
    try { at = Date.parse((JSON.parse(buf.toString('utf8', from, to)) as Entry)?.timestamp ?? '') } catch { continue }
    if (!Number.isNaN(at)) return at <= since
  }
  return false
}

/** openOmpJobs on the file's end, read back one chunk at a time until it reaches `since`; null also when the file cannot be read. */
export async function readOmpJobs(fs: Pick<MachineFs, 'stat' | 'read'>, file: string, since: number, chunk = OMP_JOBS_BYTES): Promise<number | null> {
  try {
    let start = (await fs.stat(file)).size
    const chunks: Buffer[] = []
    while (start > 0) {
      const from = Math.max(0, start - chunk)
      const buf = await fs.read(file, from, start - from)
      // A short read would leave a hole.
      if (buf.length < start - from) return null
      chunks.unshift(buf)
      start = from
      if (start > 0 && reaches(buf, since)) break
    }
    return openOmpJobs(Buffer.concat(chunks).toString('utf8'), since, start > 0)
  } catch {
    return null
  }
}
