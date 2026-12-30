// What an omp conversation still waits for, read from its session file.
// Background jobs: a tool result whose `details.async` runs opens them (one job,
// or a batch), the `async-result` message, a later state of the same call, a
// `wait` that lists them ended or the `job_result` record omp keeps of its end closes them.
// PR watches (the pr_monitor plugin, which runs inside the program): its report
// messages open and close them, and so does what a monitor call prints: the
// plugin's tool, a shell command or eval code that runs it, also delivered later
// as a background job's output. A call that starts one with a literal PR (the
// output is often cut) opens it, also in a script given to another shell (`bash -c`). Output of any other call is only text; output
// whose call is not in the text read may open a watch, never close one.
import type { MachineFs } from './fsx'
import { LATE_MS, NEAR_MS, lineDate } from './lineDate'

type Json = Record<string, unknown>
interface Part { type?: string, id?: string, text?: string, name?: string, arguments?: { command?: unknown, code?: unknown, action?: unknown, pr?: unknown } }
interface Job { id?: string, jobId?: string, status?: string, resultText?: string, errorText?: string }
interface Entry { type?: string, timestamp?: string, customType?: string, data?: { result?: { details?: Json } }, content?: string | Part[], details?: Json, message?: { role?: string, toolName?: string, toolCallId?: string, content?: string | Part[], details?: Json } }

// How much of the file's end is read at a time for them.
export const OMP_JOBS_BYTES = 8 * 1024 * 1024
// How a job ends. Any other state leaves it open.
const ENDED = new Set(['completed', 'failed', 'cancelled'])
// A `job_result` is written before its output is given to the agent, whose turn on it is still to come.
const HANDOVER_MS = 60_000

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
const WORD = String.raw`[^\s;&|()<>]+`
// A program that runs the command after its options; `valued`: the letters of those whose value is the next word.
const wrapper = (name: string, valued: string) => String.raw`(?:[\w.~/-]*\/)?${name}(?:[ \t]+-(?:[${valued}][ \t]+${WORD}|(?![${valued}][ \t])${WORD}))*`
// Where a command begins: after a separator, and any keywords, wrappers or assignments.
const COMMAND = String.raw`(?:^|[;&|\n(])[ \t]*(?:(?:${[
  String.raw`[A-Za-z_]\w*=(?:'[^']*'|"[^"]*"|[^\s;&|'"]*)`,
  String.raw`(?:\)[ \t]*)?\{|function[ \t]+[\w-]+|if|elif|while|until|do|then|else|!|(?:time|command)(?:[ \t]+-p)?|exec|builtin|nohup`,
  wrapper('env', 'uC'), wrapper('nice', 'n'), wrapper('setsid', 'X'), wrapper('stdbuf', 'ioe'), wrapper('sudo', 'ugCDhpRT'), wrapper('xargs', 'adEILnPs'),
  String.raw`${wrapper('timeout', 'ks')}[ \t]+[\w.]+`,
].join('|')})[ \t]+)*`
const RUN = String.raw`${COMMAND}pr_monitor`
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

// The shell word at `i` as the shell reads it, its quotes and escapes gone, and where it ends.
function shellWord(s: string, i: number): { text: string, end: number } {
  const part = /\$'((?:\\[^]|[^'\\])*)'|'([^']*)'|\$?"((?:\\[^]|[^"\\])*)"|\\([^])|[^\s;&|<>()'"\\]/y
  let text = ''
  part.lastIndex = i
  for (let m; (m = part.exec(s)); i = part.lastIndex) {
    text += m[1]?.replace(/\\([^])/g, (_, c: string) => c === 'n' ? '\n' : c === 't' ? '\t' : c)
      ?? m[2] ?? m[3]?.replace(/\\([$`"\\\n])/g, (_, c: string) => c === '\n' ? '' : c) ?? (m[4] === '\n' ? '' : m[4]) ?? m[0]
  }
  return { text, end: i }
}
// What comes just before a script given to a shell: as an argument (`bash -c`, `eval`), or on its input.
// Only options come before it: after any other word, `-c` is an argument of that script.
const SHELL = String.raw`${COMMAND}(?:[\w.~/-]*\/)?(?:ba|da|z|k|a)?sh`
const SHELL_OPTIONS = String.raw`(?:[ \t]+(?:[-+]\w*[oO][ \t]+\w+|--(?:rcfile|init-file)[ \t]+${WORD}|[-+][^\s;&|()<>]*))*`
const SCRIPT_ARG = new RegExp(String.raw`(?:${SHELL}${SHELL_OPTIONS}[ \t]+-(?:(?=\w*c)\w*[oO][ \t]+\w+|\w*c\w*)${SHELL_OPTIONS}|${COMMAND}eval(?:[ \t]+--)?)[ \t]+$`)
const SCRIPT_INPUT = new RegExp(String.raw`${SHELL}${SHELL_OPTIONS}(?:[ \t]+-s[ \t][^\n;&|]*)?[ \t]*$`)
const ARITHMETIC = /\(\((?:(?!\)\))[^\n])*$/

// A shell command, the same length, with what is only text in it blanked: quoted words, escapes, comments and
// heredocs. A `$(…)` in double quotes is code again. `scripts` gets the ones it gives to another shell.
function shellCode(s: string, scripts: string[]): string {
  let out = ''
  // Where the reading is: in double quotes, or in code (its open parentheses, once inside a quoted `$(`).
  const inside: ('"' | { depth: number })[] = [{ depth: 0 }]
  const docs: { end: string, tabs: boolean, script: boolean, literal: boolean }[] = []
  const at = (re: RegExp) => { re.lastIndex = out.length; return re.exec(s) }
  const after = (re: RegExp, end = out.length) => re.test(out.slice(out.lastIndexOf('\n', end - 1) + 1, end))
  while (out.length < s.length) {
    const i = out.length, c = s[i]!, top = inside.at(-1)!
    if (top !== '"' && (c === '"' || c === '\'')) {
      const from = s[i - 1] === '$' ? i - 1 : i
      if (after(SCRIPT_ARG, from)) scripts.push(shellWord(s, from).text)
    }
    if (c === '\\') out += s[i + 1] === '\n' ? '  ' : blank(s.slice(i, i + 2))
    else if (top === '"') {
      if (c === '"') { inside.pop(); out += c }
      else if (c === '$' && s[i + 1] === '(') { inside.push({ depth: 1 }); out += '$(' }
      else out += '_'
    } else if (c === '"') { inside.push('"'); out += c }
    else if (c === '\'') out += blank(at(s[i - 1] === '$' ? /'(?:\\[^]|[^'\\])*'?/y : /'[^']*'?/y)![0])
    else if (c === '#' && (i === 0 || /[\s;&|(]/.test(s[i - 1]!))) out += blank(at(/[^\n]*/y)![0])
    else if (c === '<' && s[i + 1] === '<') {
      const [op] = at(/<<(?:<|-)?[ \t]*/y)!, script = after(SCRIPT_INPUT)
      if (op[2] === '<') {
        if (script) scripts.push(shellWord(s, i + op.length).text)
        out += '___'
      } else if (after(ARITHMETIC)) out += '__'
      else {
        // Any word ends a heredoc: a number, one partly quoted.
        const { text, end } = shellWord(s, i + op.length)
        if (end > i + op.length) docs.push({ end: text, tabs: op[2] === '-', script, literal: /[\\'"]/.test(s.slice(i, end)) })
        out += blank(s.slice(i, end))
      }
    } else if (c === '\n' && docs.length) {
      out += c
      for (const { end, tabs, script, literal } of docs.splice(0)) {
        const from = out.length
        for (let line = ''; out.length < s.length;) {
          // Unless a part of its word is quoted, a backslash at a line's end joins the next one.
          line = at(literal ? /[^\n]*\n?/y : /(?:\\[^]|[^\\\n])*\\?\n?/y)![0]
          out += blank(line)
          if (!literal) line = line.replace(/\\([^])/g, (pair, c: string) => c === '\n' ? '' : pair)
          if ((tabs ? line.replace(/^\t+/, '') : line).replace(/\n$/, '') === end) break
        }
        if (script) scripts.push(s.slice(from, out.length))
      }
    } else {
      if (c === '(') top.depth++
      else if (c === ')' && --top.depth === 0 && inside.length > 1) inside.pop()
      out += c
    }
  }
  return out
}
// The command, then each script it gives to another shell, those of these scripts too: as written, and its code.
function shellRuns(command: string): { raw: string, code: string }[] {
  const raws = [command], runs: { raw: string, code: string }[] = []
  // Each script is shorter than the text that holds it: this ends.
  for (const raw of raws) runs.push({ raw, code: shellCode(raw, raws) })
  return runs
}
// The same for eval code, JavaScript or Python: its strings and comments.
const evalCode = (s: string) => s.replace(/'''[^]*?'''|"""[^]*?"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[^]|[^`\\])*`|\/\*[^]*?\*\/|(?:#|\/\/)[^\n]*/g, blank)

// undefined: only quoted there (a search pattern, or a script given to another shell).
function runsMonitor({ name, arguments: a }: Part): boolean | undefined {
  if (name === 'pr_monitor') return true
  if (name === 'bash') {
    if (typeof a?.command !== 'string' || !a.command.includes('pr_monitor')) return false
    const [own, ...scripts] = shellRuns(a.command)
    return CLI_RUN.test(own!.code) || ([own!, ...scripts].some(x => CLI_RUN.test(x.raw.replaceAll('\\\n', '  '))) ? undefined : false)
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
    if (!a.command.includes('pr_monitor')) return
    for (const { raw, code } of shellRuns(a.command)) for (const x of args(CLI_START, code, raw)) if (!x.includes('--help')) add(ANY_REF.exec(x))
  } else if (p.name === 'eval' && typeof a.code === 'string') {
    for (const x of args(EVAL_CALL, evalCode(a.code), a.code)) if (ARG_START.test(x)) add(ARG_PR.exec(x))
  }
}

// How many are open, among those started since `since` (older ones ended with
// the program that ran them). null: not known, the text (cut: not the file's
// start) begins after `since`, or one of its lines since then cannot be read or has no certain date.
export function openOmpJobs(text: string, since: number, cut: boolean): number | null {
  const open = new Set<string>()
  const watched = new Set<string>()
  // By call id, then by the id of the job it left running: whether it is a monitor call.
  const calls = new Map<string, boolean>()
  const jobs = new Map<string, boolean>()
  let first: number | undefined, latest = 0, torn = false
  const lines = text.split('\n')
  for (const line of cut ? lines.slice(1) : lines) {
    if (!line) continue
    let e: Entry
    try { e = JSON.parse(line) as Entry } catch { torn = true; continue }
    const at = lineDate(e?.timestamp)
    // When it was said is not known: before `since`, or since. Also a date from before one of an earlier line.
    if (at === null ? e?.type !== 'title' || e.timestamp !== undefined : at < latest - LATE_MS || (at < since && latest >= since)) torn = true
    if (at === null) continue
    first ??= at
    if (at < since) {
      if (at >= latest && latest < since) torn = false
      latest = Math.max(latest, at)
      continue
    }
    latest = Math.max(latest, at)
    const m = e.message
    let details: Json | undefined
    let monitor: boolean | undefined
    if (e.type === 'custom' && e.customType === 'job_result') {
      if (Date.now() - at >= HANDOVER_MS) details = e.data?.result?.details
    } else if (e.type === 'custom_message') {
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
        if (runs !== false) starts(watched, p)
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
      if (ENDED.has(async.state ?? '')) open.delete(id)
      else {
        open.add(id)
        monitor === undefined ? jobs.delete(id) : jobs.set(id, monitor)
      }
    }
    if (Array.isArray(details.jobs)) {
      for (const j of details.jobs as Job[]) if (ENDED.has(j?.status ?? '')) open.delete(j?.jobId ?? j?.id ?? '')
    }
  }
  return torn || first === undefined || (cut && first > since) ? null : open.size + watched.size
}

// Whether a line wholly inside `buf` (after its first break) is dated at or before `since`:
// the oldest one that has a date says it.
function reaches(buf: Buffer, since: number): boolean {
  for (let from = buf.indexOf(10) + 1, to; from > 0 && (to = buf.indexOf(10, from)) >= 0; from = to + 1) {
    let at: number | null
    try { at = lineDate((JSON.parse(buf.toString('utf8', from, to)) as Entry)?.timestamp) } catch { continue }
    if (at !== null) return at <= since && at >= since - NEAR_MS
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
