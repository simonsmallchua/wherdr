// What an omp conversation still waits for, read from its session file.
// Background jobs: a tool result whose `details.async` runs opens them (one job,
// or a batch), the `async-result` message, a later state of the same call or a
// `wait` that lists them ended closes them.
// PR watches (the pr_monitor plugin, which runs inside the program): its report
// messages open and close them, and so does what a monitor call prints: the
// plugin's tool, a shell command or eval code that runs it, also delivered later
// as a background job's output. A call that starts one with a literal PR (the
// output is often cut) opens it. Output of any other call is only text; output
// whose call is not in the text read may open a watch, never close one.
import type { MachineFs } from './fsx'

type Json = Record<string, unknown>
interface Part { type?: string, id?: string, text?: string, name?: string, arguments?: { command?: unknown, code?: unknown, action?: unknown, pr?: unknown } }
interface Job { id?: string, jobId?: string, status?: string, resultText?: string, errorText?: string }
interface Entry { type?: string, timestamp?: string, customType?: string, content?: string | Part[], details?: Json, message?: { role?: string, toolName?: string, toolCallId?: string, content?: string | Part[], details?: Json } }

// How much of the file's end is read at a time for them.
export const OMP_JOBS_BYTES = 8 * 1024 * 1024
const OPEN = new Set(['running', 'queued', 'pending'])

// The tools whose own output can be the plugin's. Any other only shows text, such as a file that
// quotes these sentences.
const PR_TOOLS = new Set(['bash', 'eval', 'pr_monitor'])
const PR = String.raw`[\w.-]+\/[\w.-]+#\d+`
// Whole line starts only, so that a quoted or numbered line is not the plugin speaking.
// The one before last is a report's first line.
const SAID = new RegExp(String.raw`^(?:(?:Already monitoring|Started monitoring) (${PR}) (?:in this session|— ")|(${PR}) — (?:watching|ci-hold), |Stopped \d+ monitor\(s\): (.+)\.$|(No active monitors in this session\.)|(?:No monitor for|Cannot start monitor for|Cannot start monitor:|Canceled the pending start for|Monitor for|Start of|Monitor session ended while) (${PR})(?=:|\.| in this session| is already| stopped before| was canceled| was starting)|\[PR Monitor\] \[(${PR})\]\([^)\n]*\) — |(${PR}): flush skipped — monitor stopped\.)`, 'gm')
const REPORT_STOPPED = /^(?:- |\[PR Monitor\][^\n]*\) — )Monitor stopped:/m
// A job's part in the message that delivers several.
const JOB_HEAD = /^── Job (\S+)/gm
const REF = String.raw`(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)|(${PR}))`
// `pr_monitor` where a command begins: after a separator, and any keywords, wrappers or assignments.
const RUN = String.raw`(?:^|[;&|\n({]|\b(?:do|then|else)\b)[ \t]*(?:(?:[A-Za-z_]\w*=(?:'[^']*'|"[^"]*"|[^\s;&|'"]*)|if|while|until|time|nohup|command|exec|env|!|timeout[ \t]+[\w.]+)[ \t]+)*pr_monitor`
const CLI_RUN = new RegExp(String.raw`${RUN}(?![\w.-])`)
// `pr_monitor start`, up to the end of that command.
const CLI_START = new RegExp(String.raw`${RUN}[ \t]+start\b([^\n;&|]*)`, 'dg')
const EVAL_CALL = /\btool\.pr_monitor\(([^)]*)\)/dg
const ARG_START = /\baction['"]?\s*[:=]\s*['"]start['"]/
const ARG_PR = new RegExp(String.raw`\bpr['"]?\s*[:=]\s*['"]${REF}`)
const ANY_REF = new RegExp(REF)

const textOf = (c: string | Part[] | undefined) => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p?.type === 'text' ? p.text ?? '' : '').join('\n') : ''
const prKey = (m: RegExpExecArray | null) => m ? (m[3] ?? `${m[1]}#${m[2]}`).toLowerCase() : null

// What the plugin says in `text`. `monitor`: whether it is a monitor call's output; undefined, not
// known (its call is not in the text read), which may open but never close.
function said(watched: Set<string>, text: string, monitor: boolean | undefined) {
  if (monitor === false) return
  for (const m of text.matchAll(SAID)) {
    let opened = m[1] ?? m[2]
    const report = m[6]
    if (report) {
      const end = text.indexOf('\n[PR Monitor] [', m.index + 1)
      if (!REPORT_STOPPED.test(text.slice(m.index, end < 0 ? undefined : end))) opened = report
      else if (monitor) watched.delete(report.toLowerCase())
    }
    if (opened) watched.add(opened.toLowerCase())
    else if (!monitor || report) continue
    else if (m[3]) for (const k of m[3].split(', ')) watched.delete(k.toLowerCase())
    else if (m[4]) watched.clear()
    else watched.delete((m[5] ?? m[7])!.toLowerCase())
  }
}

// An `async-result` message: with the output of several jobs, each part speaks for its own job.
function delivered(watched: Set<string>, jobs: Map<string, boolean>, text: string, list: Job[]) {
  if (list.length > 1) {
    const ids = new Set(list.map(j => j?.jobId ?? ''))
    const heads = [...text.matchAll(JOB_HEAD)].filter(m => ids.has(m[1]!))
    if (heads.length) {
      heads.forEach((m, i) => said(watched, text.slice(m.index, heads[i + 1]?.index), jobs.get(m[1]!)))
      return
    }
  }
  said(watched, text, list.length === 1 ? jobs.get(list[0]?.jobId ?? '') : undefined)
}

const blank = (s: string) => s.replace(/[^\n]/g, '_')

// A shell command, the same length, with what is only text in it blanked: quoted words, escapes, comments and
// heredocs. A `$(…)` in double quotes is code again.
function shellCode(s: string): string {
  let out = ''
  // Where the reading is: in double quotes, or in code (its open parentheses, once inside a quoted `$(`).
  const inside: ('"' | { depth: number })[] = [{ depth: 0 }]
  const docs: { end: string, tabs: boolean }[] = []
  const at = (re: RegExp) => { re.lastIndex = out.length; return re.exec(s) }
  while (out.length < s.length) {
    const i = out.length, c = s[i]!, top = inside.at(-1)!
    if (c === '\\') out += blank(s.slice(i, i + 2))
    else if (top === '"') {
      if (c === '"') { inside.pop(); out += c }
      else if (c === '$' && s[i + 1] === '(') { inside.push({ depth: 1 }); out += '$(' }
      else out += '_'
    } else if (c === '"') { inside.push('"'); out += c }
    else if (c === '\'') out += blank(at(s[i - 1] === '$' ? /'(?:\\[^]|[^'\\])*'?/y : /'[^']*'?/y)![0])
    else if (c === '#' && (i === 0 || /[\s;&|(]/.test(s[i - 1]!))) out += blank(at(/[^\n]*/y)![0])
    else if (c === '<' && s[i + 1] === '<') {
      const doc = s[i + 2] === '<' ? null : at(/<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([A-Za-z_][\w.-]*))/y)
      if (doc) docs.push({ end: doc[2] ?? doc[3] ?? doc[4]!, tabs: !!doc[1] })
      out += blank(doc?.[0] ?? s.slice(i, i + 3))
    } else if (c === '\n' && docs.length) {
      out += c
      for (const { end, tabs } of docs.splice(0)) {
        for (let line = ''; out.length < s.length;) {
          line = at(/[^\n]*\n?/y)![0]
          out += blank(line)
          if ((tabs ? line.replace(/^\t+/, '') : line).replace(/\n$/, '') === end) break
        }
      }
    } else {
      if (c === '(') top.depth++
      else if (c === ')' && --top.depth === 0 && inside.length > 1) inside.pop()
      out += c
    }
  }
  return out
}
// The same for eval code, JavaScript or Python: its strings and comments.
const evalCode = (s: string) => s.replace(/'''[^]*?'''|"""[^]*?"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[^]|[^`\\])*`|\/\*[^]*?\*\/|(?:#|\/\/)[^\n]*/g, blank)
const oneCommand = (s: string) => s.replaceAll('\\\n', '  ')

// undefined: only quoted there (a search pattern, or a script given to another shell).
function runsMonitor({ name, arguments: a }: Part): boolean | undefined {
  if (name === 'pr_monitor') return true
  if (name === 'bash') {
    if (typeof a?.command !== 'string' || !a.command.includes('pr_monitor')) return false
    const command = oneCommand(a.command)
    return CLI_RUN.test(shellCode(command)) || (CLI_RUN.test(command) ? undefined : false)
  }
  if (name !== 'eval' || typeof a?.code !== 'string' || !a.code.includes('tool.pr_monitor(')) return false
  return evalCode(a.code).includes('tool.pr_monitor(') || undefined
}

// The PRs a tool call starts watching, when they are written out in it.
function starts(watched: Set<string>, p: Part) {
  const a = p.arguments
  if (!a) return
  const add = (m: RegExpExecArray | null) => { const k = prKey(m); if (k) watched.add(k) }
  // The arguments of its real calls (found in `code`), as written in `raw`.
  const args = (re: RegExp, code: string, raw: string) => [...code.matchAll(re)].map(m => raw.slice(...m.indices![1]!))
  if (p.name === 'pr_monitor') {
    if (a.action === 'start' && typeof a.pr === 'string') add(ANY_REF.exec(a.pr))
  } else if (p.name === 'bash' && typeof a.command === 'string') {
    const command = oneCommand(a.command)
    for (const x of args(CLI_START, shellCode(command), command)) if (!x.includes('--help')) add(ANY_REF.exec(x))
  } else if (p.name === 'eval' && typeof a.code === 'string') {
    for (const x of args(EVAL_CALL, evalCode(a.code), a.code)) if (ARG_START.test(x)) add(ARG_PR.exec(x))
  }
}

// How many are open, among those started since `since` (older ones ended with
// the program that ran them). null: not known, the text (cut: not the file's
// start) begins after `since`, or none of it can be read.
export function openOmpJobs(text: string, since: number, cut: boolean): number | null {
  const open = new Set<string>()
  const watched = new Set<string>()
  // By call id, then by the id of the job it left running: whether it is a monitor call.
  const calls = new Map<string, boolean>()
  const jobs = new Map<string, boolean>()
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
    let details: Json | undefined
    let monitor: boolean | undefined
    if (e.type === 'custom_message') {
      if (e.customType === 'pr-monitor') said(watched, textOf(e.content), true)
      else if (e.customType === 'async-result') {
        details = e.details
        delivered(watched, jobs, textOf(e.content), Array.isArray(details?.jobs) ? details.jobs as Job[] : [])
      }
    } else if (m?.role === 'assistant') {
      if (Array.isArray(m.content)) for (const p of m.content) {
        if (p?.type !== 'toolCall') continue
        const runs = runsMonitor(p)
        if (p.id) runs === undefined ? calls.delete(p.id) : calls.set(p.id, runs)
        if (runs) starts(watched, p)
      }
    } else if (m?.role === 'toolResult') {
      details = m.details
      monitor = calls.get(m.toolCallId ?? '')
      if (monitor !== false && PR_TOOLS.has(m.toolName ?? '')) said(watched, textOf(m.content), monitor)
      // A backgrounded command's output, handed over by the `wait` itself.
      else if (m.toolName === 'wait' && Array.isArray(details?.jobs)) {
        for (const j of details.jobs as Job[]) {
          const out = j?.resultText ?? j?.errorText
          if (out) said(watched, out, jobs.get(j.id ?? ''))
        }
      }
    }
    if (!details) continue
    const async = details.async as { state?: string, jobId?: string, jobIds?: string[] } | undefined
    if (async) for (const id of async.jobIds ?? (async.jobId ? [async.jobId] : [])) {
      if (!OPEN.has(async.state ?? '')) open.delete(id)
      else {
        open.add(id)
        monitor === undefined ? jobs.delete(id) : jobs.set(id, monitor)
      }
    }
    if (Array.isArray(details.jobs)) {
      for (const j of details.jobs as Job[]) if (!OPEN.has(j?.status ?? '')) open.delete(j?.jobId ?? j?.id ?? '')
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
