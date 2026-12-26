// Claude Code's background jobs (WHR-625): what its footer only counts ("· 1 shell"),
// read from its transcript, their output from the files Claude Code writes them to,
// and Stop through its own Background dialog.
//
// Transcript (Claude Code 2.1.x), one JSON line each:
//   assistant tool_use Bash { command, description?, run_in_background } (the description: the job's title) / Agent { description, name?, team_name? } / Monitor
//   its tool_result: "Command running in background with ID: b1x. Output is being written to: <dir>/tasks/b1x.output."
//                    (toolUseResult.backgroundTaskId); after a ctrl+b: "Command was manually backgrounded by user with ID: …"
//                    "Async agent launched successfully. … agentId: a1x … output_file: <dir>/tasks/a1x.output"
//                    "Spawned successfully. … agent_id: name@team / name: name" (a teammate, toolUseResult.status "teammate_spawned")
//                    "Monitor started (task b2x, …"
//   a "!" command sent to the background (ctrl+b): <bash-input>cmd</bash-input>, then
//                    <bash-stdout>Command was manually backgrounded by user with ID: b3x. Output is being written to: …
//   its end:         <task-notification><task-id>b1x</task-id>…<status>completed|failed|killed|stopped</status>
//                    a teammate's: a message carrying {"type":"teammate_terminated","message":"name has shut down."}
//                    or {"type":"shutdown_approved","from":"name"}; any job: Claude's own TaskStop / KillShell on it.
// A shell's or a monitor's output file is its plain output; an agent's is its own transcript
// A teammate's: in-process, the spawn result's own toolUseResult.outputFile (else <dir>/tasks/<id>.output,
// <session>/subagents/agent-<id>.jsonl); in its own pane (toolUseResult.is_splitpane), another Claude
// started with --agent-id name@team --team-name team --parent-session-id: its own session file, in the
// lead's project folder, whose lines carry "agentName":"name" and "teamName":"team" (findTeammate).
// Only the start or the end of a message counts, never a phrase quoted inside other text.
import type { BackgroundJob } from '../../shared/types'
import type { MachineFs } from './fsx'
import { LATE_MS, lineDate } from './lineDate'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
// `names`: what Claude's Background list may show for it (the command, a teammate's @name…).
// `team`: a teammate running in its own pane, whose session is looked for (findTeammate).
export interface ParsedJob extends Omit<BackgroundJob, 'lines'> { file: string | null, files?: string[], names: string[], team?: { name: string, team: string } }

const STARTED = /^(?:Command running in background|Command was manually backgrounded by user) with ID: ([\w-]+)\. Output is being written to: (\S+?\.output)/
const AGENT = /^Async agent launched successfully\.[\s\S]*?\nagentId: ([\w-]+)[\s\S]*?\noutput_file: (\S+?\.output)/
const TEAMMATE = /^Spawned successfully\.[\s\S]*?\nagent_id: (\S+)\nname: (\S+)/
const MONITOR = /^Monitor started \(task ([\w-]+)/
const ENDED = /^<task-notification>[\s\S]*?<task-id>([\w-]+)<\/task-id>[\s\S]*?<status>(?:completed|failed|killed|stopped)<\/status>/
const TEAM_END = /"type":\s*"teammate_terminated"[\s\S]*?"message":\s*"([^"\s]+) has shut down|"type":\s*"shutdown_approved"[\s\S]*?"from":\s*"([^"]+)"/
const BASH_INPUT = /^<bash-input>([\s\S]*)<\/bash-input>$/
const MARKS = ['tool_use', 'with ID:', 'agentId:', 'agent_id:', 'Monitor started', '<task-notification>', '<bash-input>', 'teammate_terminated', 'shutdown_approved']
// The calls whose result may start or stop a job: the others are forgotten at once.
const JOB_TOOLS = new Set(['Bash', 'Agent', 'Task', 'Monitor', 'TaskStop', 'KillShell', 'CronCreate', 'ScheduleWakeup'])

const textOf = (c: Json): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => typeof p === 'string' ? p : p?.text ?? textOf(p?.content)).join('\n') : ''
// Only a file named after the job, in a tasks folder: never a path the transcript could point elsewhere.
const safeFile = (id: string, file: string) => (file.startsWith('/') && file.endsWith(`/tasks/${id}.output`) && !file.includes('/../') ? file : null)
const fileId = (id: string) => id.replace(/[^\w-]/g, '-')

/** The transcript read so far: fed line by line, it keeps only what a still-running job needs. */
export class JobScan {
  private calls = new Map<string, { name: string, input: Json }>()
  private jobs = new Map<string, ParsedJob>()
  private bashInput = ''
  /** A line of it could not be read. */
  torn = false
  /** When a call was last sent to the background with an answer not known here, and when a wake-up was last set (Infinity: at no known time). */
  unknownAt = 0
  scheduledAt = 0
  private latest = 0
  constructor(private transcript = '') {}

  private add(id: string, kind: BackgroundJob['kind'], command: string, file: string | null, at: number | null, names: string[] = [], title = '') {
    this.jobs.delete(id)
    const c = command.trim()
    const t = title.trim()
    this.jobs.set(id, { id, kind, command: c, ...(t && t !== c ? { title: t } : {}), file: file && safeFile(id, file), startedAt: at, names: [c, ...names].filter(Boolean) })
  }

  feed(lines: Iterable<string>) {
    for (const line of lines) {
      if (line && !line.endsWith('}')) { this.torn = true; continue }
      if (!MARKS.some(m => line.includes(m))) continue
      let d: Json
      try { d = JSON.parse(line) } catch { this.torn = true; continue }
      this.line(d)
    }
    return this
  }

  private line(d: Json) {
    // Not one from well before an earlier line: its date is wrong.
    const stamp = lineDate(d?.timestamp), at = stamp !== null && stamp < this.latest - LATE_MS ? null : stamp
    this.latest = Math.max(this.latest, stamp ?? 0)
    const content = d?.message?.content
    const said = (d.type === 'queue-operation' ? String(d.content || '') : textOf(content)).trimStart()
    const ended = ENDED.exec(said)
    if (ended) { this.jobs.delete(ended[1]!); return }
    if (d.type !== 'assistant') {
      const team = TEAM_END.exec(said)
      if (team) for (const [id, j] of this.jobs) if (j.kind === 'teammate' && j.names.includes(`@${team[1] || team[2]}`)) this.jobs.delete(id)
    }
    if (d.type === 'assistant' && Array.isArray(content)) {
      for (const p of content) if (p?.type === 'tool_use' && p.id && JOB_TOOLS.has(p.name)) this.calls.set(p.id, { name: String(p.name), input: p.input || {} })
      return
    }
    if (d.type !== 'user') return
    if (typeof content === 'string') {
      const b = BASH_INPUT.exec(content.trim())
      if (b) { this.bashInput = b[1]!; return }
      const m = content.startsWith('<bash-stdout>') ? STARTED.exec(content.slice('<bash-stdout>'.length)) : null
      if (m) this.add(m[1]!, 'shell', this.bashInput, m[2]!, at)
      return
    }
    if (!Array.isArray(content)) return
    for (const p of content) {
      if (p?.type !== 'tool_result') continue
      const call = this.calls.get(p.tool_use_id)
      this.calls.delete(p.tool_use_id)
      if (!call || p.is_error) continue
      const input = call.input
      const text = textOf(p.content).trimStart()
      let m: RegExpExecArray | null
      if ((m = AGENT.exec(text))) this.add(m[1]!, 'agent', String(input.description || input.prompt || ''), m[2]!, at)
      else if ((m = TEAMMATE.exec(text))) this.teammate(m[1]!, m[2]!, input, d.toolUseResult || {}, at)
      else if ((m = STARTED.exec(text))) this.add(m[1]!, 'shell', String(input.command || input.description || ''), m[2]!, at, [], String(input.description || ''))
      else if ((m = MONITOR.exec(text))) this.add(m[1]!, 'monitor', String(input.description || input.command || ''), null, at)
      // Stopped by Claude itself (TaskStop, KillShell): gone once the call answered.
      else if (call.name === 'TaskStop' || call.name === 'KillShell') this.jobs.delete(String(input.task_id || input.shell_id || ''))
      else if (call.name === 'CronCreate' || call.name === 'ScheduleWakeup') this.scheduledAt = at ?? Infinity
      else if (input.run_in_background) this.unknownAt = at ?? Infinity
    }
  }

  private teammate(id: string, name: string, input: Json, result: Json, at: number | null) {
    const what = String(input.description || '').trim()
    this.add(id, 'teammate', what ? `@${name} · ${what}` : `@${name}`, null, at, [`@${name}`, name, what])
    const j = this.jobs.get(id)!
    const out = String(result.outputFile || '')
    if (out.startsWith('/') && out.includes('/tasks/') && out.endsWith('.output') && !out.includes('/../')) j.file = out
    const team = String(result.team_name || input.team_name || id.split('@')[1] || '')
    if (result.is_splitpane === true && team) j.team = { name, team }
  }

  /** The jobs still running, newest first. */
  running(): ParsedJob[] {
    const jobs = [...this.jobs.values()].map(j => ({ ...j }))
    // A monitor's or a teammate's output sits next to the others' (same session folder).
    const dir = jobs.find(j => j.file)?.file?.replace(/[^/]+$/, '')
    const session = this.transcript.replace(/\.jsonl$/, '')
    for (const j of jobs) {
      if (j.file || j.team) continue
      const id = fileId(j.id)
      j.files = [...(dir ? [`${dir}${id}.output`] : []), ...(j.kind === 'teammate' && session ? [`${session}/subagents/agent-${id}.jsonl`] : [])]
      j.file = j.files[0] ?? null
    }
    return jobs.reverse()
  }
}

/** Pure: the jobs still running, newest first, from transcript lines (JSONL). */
export const parseClaudeJobs = (lines: string[], transcript = ''): ParsedJob[] => new JobScan(transcript).feed(lines).running()

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g
export const JOB_LINES = 12

/** Pure: the last lines a shell printed (its output file's end; the first line may be cut). */
export function shellTail(text: string, cut: boolean, max = JOB_LINES): string[] {
  const lines = text.replace(ANSI, '').split('\n').map(l => (l.split('\r').filter(Boolean).pop() ?? '').trimEnd())
  if (cut) lines.shift()
  while (lines.length && !lines[lines.length - 1]) lines.pop()
  return lines.slice(-max)
}

/** Pure: what a background agent did last, from the end of its transcript: its words and its tool calls. */
export function agentTail(text: string, cut: boolean, max = JOB_LINES): string[] {
  const lines = text.split('\n')
  if (cut) lines.shift()
  const out: string[] = []
  for (const line of lines) {
    if (!line.includes('"assistant"')) continue
    let d: Json
    try { d = JSON.parse(line) } catch { continue }
    if (d.type !== 'assistant' || !Array.isArray(d.message?.content)) continue
    for (const p of d.message.content) {
      if (p?.type === 'text') out.push(...String(p.text || '').split('\n').map(l => l.trimEnd()).filter(Boolean))
      else if (p?.type === 'tool_use') {
        const i = p.input || {}
        const arg = String(i.command || i.description || i.file_path || i.pattern || i.url || '').split('\n')[0]!
        out.push(`${p.name}${arg ? ` ${arg}` : ''}`)
      }
    }
  }
  return out.slice(-max)
}

const OUTPUT_BYTES = 16 * 1024
const CHUNK_BYTES = 4 * 1024 * 1024
async function tail(fs: MachineFs, file: string, bytes: number): Promise<{ text: string, cut: boolean } | null> {
  const st = await fs.stat(file).catch(() => null)
  if (!st?.isFile) return null
  const start = Math.max(0, st.size - bytes)
  return { text: (await fs.read(file, start, st.size - start)).toString('utf8'), cut: start > 0 }
}

// A long transcript (hundreds of MB, read 4 MB per exec on a remote machine) is first scanned
// from its last TAIL_BYTES only, cut at a line start: a running job was nearly always started
// recently, so the first answer comes after a couple of reads. The whole file is then scanned
// from byte 0 in the background, and its scan replaces the tail's once it reaches the same point.
// Until then, a job started more than TAIL_BYTES of conversation before the end at the first
// read is missed (also a job whose tool_use sits before the window and its result after it):
// rare, and only for the first seconds after a server start on a very long conversation.
// Every scan keeps its progress as it goes (cached before its first read, moved after each
// chunk), so a request that gives up never starts over, and requests at once share one read.
// After that, only what was added is read (append-only JSONL). Per machine, per file.
// The background read always runs once per file and server start, like the whole scan did before.
export const TAIL_BYTES = 8 * 1024 * 1024
interface Scanned { size: number, rest: Buffer, scan: JobScan, cut: boolean }
interface Entry { ino?: number, from: number, s: Scanned, full: Scanned | null, busy: Promise<unknown> | null, filling: Promise<void> | null }
const scanned = new WeakMap<MachineFs, Map<string, Entry>>()
const fresh = (file: string, from: number): Scanned => ({ size: from, rest: Buffer.alloc(0), scan: new JobScan(file), cut: from > 0 })

/** Reads `s` on to `size`, one chunk at a time, `s` moved after each. */
async function advance(fs: MachineFs, file: string, s: Scanned, size: number) {
  while (s.size < size) {
    const chunk = await fs.read(file, s.size, Math.min(CHUNK_BYTES, size - s.size))
    if (!chunk.length) break
    s.size += chunk.length
    let buf = s.rest.length ? Buffer.concat([s.rest, chunk]) : chunk
    // A window that starts inside a line: that line is dropped.
    if (s.cut) {
      const first = buf.indexOf(10)
      if (first < 0) { s.rest = Buffer.from(buf); continue }
      buf = buf.subarray(first + 1)
      s.cut = false
    }
    const nl = buf.lastIndexOf(10)
    s.scan.feed(buf.subarray(0, nl + 1).toString('utf8').split('\n'))
    s.rest = Buffer.from(buf.subarray(nl + 1))
  }
}

// One read of a file at a time: a request that comes meanwhile waits for it, then reads what is left.
function serial<T>(e: Entry, run: () => Promise<T>): Promise<T> {
  const next = (e.busy ?? Promise.resolve()).catch(() => {}).then(run)
  e.busy = next
  return next
}

// The history before the tail's window, in the background: from byte 0 to where the tail is,
// then it takes the tail's place (the same lines seen, and the older ones too).
function fill(fs: MachineFs, file: string, e: Entry) {
  if (e.filling || !e.full) return
  const full = e.full
  e.filling = (async () => {
    while (e.full === full) {
      const target = e.s.size
      if (full.size >= target) {
        await serial(e, async () => {
          if (e.full !== full) return
          await advance(fs, file, full, e.s.size)
          if (full.size === e.s.size) { e.s = full; e.full = null; e.from = 0 }
        })
        continue
      }
      const was = full.size
      await advance(fs, file, full, target)
      if (full.size === was) return // the file got shorter: the next request starts over
    }
  })().catch(() => {}).finally(() => { e.filling = null })
}

async function scanOf(fs: MachineFs, file: string): Promise<{ entry: Entry, size: number } | null> {
  const st = await fs.stat(file).catch(() => null)
  if (!st?.isFile) return null
  let files = scanned.get(fs)
  if (!files) scanned.set(fs, files = new Map())
  let e = files.get(file)
  // Shorter or another file under the same name: read again.
  if (!e || st.size < e.s.size || (e.ino && st.ino && e.ino !== st.ino)) {
    const from = st.size > TAIL_BYTES ? st.size - TAIL_BYTES : 0
    e = { ino: st.ino, from, s: fresh(file, from), full: from ? fresh(file, 0) : null, busy: null, filling: null }
  }
  files.delete(file)
  files.set(file, e)
  if (files.size > 64) files.delete(files.keys().next().value!)
  const entry = e
  await serial(entry, () => advance(fs, file, entry.s, st.size))
  fill(fs, file, entry)
  return { entry, size: st.size }
}

// A teammate in its own pane writes its own session in the lead's project folder: the newest
// session files changed since its spawn are read from their start, and the one whose lines name
// it ("agentName":"tester" and "teamName":"web") is it. Found once per lead and teammate; a miss
// is looked for again after TEAM_RETRY_MS.
const TEAM_HEAD = 64 * 1024
const TEAM_CANDIDATES = 20
const TEAM_RETRY_MS = 10_000
const teammates = new WeakMap<MachineFs, Map<string, { file: string | null, at: number }>>()
export async function findTeammate(fs: MachineFs, lead: string, who: { name: string, team: string }, since: number | null, now = Date.now()): Promise<string | null> {
  let found = teammates.get(fs)
  if (!found) teammates.set(fs, found = new Map())
  const key = `${lead}|${who.name}@${who.team}`
  const was = found.get(key)
  if (was && (was.file || now - was.at < TEAM_RETRY_MS)) return was.file
  const dir = lead.replace(/[^/]+$/, '')
  const names = (await fs.readdir(dir)).filter(n => n.endsWith('.jsonl') && `${dir}${n}` !== lead).map(n => `${dir}${n}`)
  const stats = await fs.statMany(names)
  const fresh = names.map((f, i) => ({ f, st: stats[i] }))
    .filter(c => c.st?.isFile && (since === null || c.st.mtimeMs >= since - 60_000))
    .sort((a, b) => b.st!.mtimeMs - a.st!.mtimeMs).slice(0, TEAM_CANDIDATES)
  const marks = [`"agentName":"${who.name}"`, `"teamName":"${who.team}"`]
  let file: string | null = null
  for (const c of fresh) {
    const head = (await fs.read(c.f, 0, Math.min(TEAM_HEAD, c.st!.size))).toString('utf8')
    if (head.split('\n').some(l => marks.every(m => l.includes(m)))) { file = c.f; break }
  }
  found.set(key, { file, at: now })
  if (found.size > 256) found.delete(found.keys().next().value!)
  return file
}

/** What the app gets of a job: never its files' paths. */
export const publicJob = (j: ParsedJob & { lines: string[] }): BackgroundJob =>
  ({ id: j.id, kind: j.kind, command: j.command, ...(j.title ? { title: j.title } : {}), lines: j.lines, startedAt: j.startedAt })
/** The running jobs of a Claude Code conversation file, with their latest output (all of them, newest first). */
export async function readParsedJobs(fs: MachineFs, transcript: string): Promise<(ParsedJob & { lines: string[] })[]> {
  const jobs = (await scanOf(fs, transcript))?.entry.s.scan.running() ?? []
  const out: (ParsedJob & { lines: string[] })[] = []
  // Four output files at a time.
  for (let i = 0; i < jobs.length; i += 4) {
    out.push(...await Promise.all(jobs.slice(i, i + 4).map(async (j) => {
      const transcriptLike = j.kind === 'agent' || j.kind === 'teammate'
      let lines: string[] = []
      const own = j.team ? await findTeammate(fs, transcript, j.team, j.startedAt).catch(() => null) : null
      for (const f of own ? [own] : j.files ?? (j.file ? [j.file] : [])) {
        const t = await tail(fs, f, transcriptLike ? 8 * OUTPUT_BYTES : OUTPUT_BYTES).catch(() => null)
        if (t) { lines = (transcriptLike ? agentTail : shellTail)(t.text, t.cut); break }
      }
      return { ...j, lines }
    })))
  }
  return out
}

/**
 * How many jobs started since `since` still run (their output is not read). null: not known,
 * the file or a line of it cannot be read, nor the answer to a call sent to the background, the
 * scan stopped short of its end (its last line is still being
 * written), or the history before the tail's window is still being read (a later call has it).
 * `scheduled`: a wake-up it set itself since then counts as one, done or not.
 */
export async function openClaudeJobs(fs: MachineFs, transcript: string, since: number, scheduled = false): Promise<number | null> {
  const r = await scanOf(fs, transcript).catch(() => null)
  if (!r || r.entry.from > 0 || r.entry.s.size < r.size || r.entry.s.rest.length) return null
  const { scan } = r.entry.s
  if (scan.torn || scan.unknownAt >= since) return null
  return scan.running().filter(j => !j.startedAt || j.startedAt >= since).length + (scheduled && scan.scheduledAt >= since ? 1 : 0)
}

// ---------------------------------------------------------------- Stop
// Through Claude Code's own Background dialog, never a kill of the process:
//   ↓ (the footer's "· 1 shell · ↓ to manage" becomes "enter to view tasks"), Enter:
//   one job: its details ("Command:  sleep 400", "← to go back · x to stop · …"), x stops it and closes;
//   several: a list, newest first ("❯ ● sleep 400   running"), ↓/↑ move, x stops the selected row, Esc closes.
// The list shows no job ID: the row is the job's only when nothing else could be named by it,
// or when every row lines up with the running jobs read from the transcript (same count, same order).
export interface StopDeps {
  keys: (keys: string[]) => Promise<unknown>
  read: () => Promise<string>
  sleep?: (ms: number) => Promise<void>
}
export type StopResult = 'stopped' | 'not_found' | 'busy' | 'ambiguous'
type Named = { command: string, names?: string[] }
const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
/** Pure: does a row or a title of Claude's dialog name this job ("long comma…" is cut)? */
export function namesJob(shown: string, job: Named): boolean {
  const cut = shown.trim().endsWith('…')
  const s = norm(shown).replace(/\s*…$/, '')
  return !!s && (job.names?.length ? job.names : [job.command]).some((n) => {
    const c = norm(n)
    return !!c && (cut ? c.startsWith(s) : c === s)
  })
}
const lastLines = (screen: string, n: number) => screen.trimEnd().split('\n').slice(-n).map(l => l.trimEnd())
const DONE = /^(?:completed|failed|killed|stopped|done|error)$/i
const ROW = /^\s*(❯)?\s*[●○◐◯•✓✗✔✘] (.*?)(?:\s{2,}(\S+))?$/

/** Pure: Claude's Background dialog as the screen shows it, or null when it is not open. */
export function readDialog(screen: string): { detail: string } | { rows: string[], selected: number } | null {
  const lines = lastLines(screen, 40)
  if (!lines.some(l => /\bx to stop\b/.test(l))) return null
  // A long command wraps onto lines indented under its value, up to "Output".
  const c = lines.findIndex(l => /^\s*Command:\s+\S/.test(l))
  if (c >= 0) {
    const indent = lines[c]!.length - lines[c]!.replace(/^\s*Command:\s+/, '').length
    const parts = [lines[c]!.slice(indent)]
    for (let i = c + 1; i < lines.length && /^\s+\S/.test(lines[i]!) && lines[i]!.length - lines[i]!.trimStart().length >= indent; i++) parts.push(lines[i]!.trim())
    return { detail: parts.join(' ') }
  }
  const rows: string[] = []
  let selected = -1
  for (const l of lines) {
    const m = ROW.exec(l)
    if (!m || (m[3] && DONE.test(m[3]))) continue
    if (m[1]) selected = rows.length
    rows.push(m[2]!)
  }
  return rows.length ? { rows, selected } : null
}

/** Pure: the row of `target` in the dialog's running rows, or why there is none. */
export function rowOf(rows: string[], jobs: Named[], target: number): number | 'not_found' | 'ambiguous' {
  if (rows.length === jobs.length && rows.every((r, i) => namesJob(r, jobs[i]!))) return target
  const mine = rows.flatMap((r, i) => namesJob(r, jobs[target]!) ? [i] : [])
  if (!mine.length) return 'not_found'
  if (mine.length > 1 || jobs.some((j, i) => i !== target && namesJob(rows[mine[0]!]!, j))) return 'ambiguous'
  return mine[0]!
}

// Still open (after x, a list whose selected row is gone shows only "↑/↓ to navigate · Esc to close").
const dialogOpen = (screen: string) => lastLines(screen, 3).some(l => /\bEsc to close\b/.test(l))

/** `jobs`: every running job, newest first (readParsedJobs); `target`: the one to stop. */
export async function stopClaudeJob(deps: StopDeps, jobs: Named[], target: number): Promise<StopResult> {
  const sleep = deps.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms)))
  const step = async (k: string[]) => { await deps.keys(k); await sleep(400); return deps.read() }
  const close = async (screen: string, r: StopResult) => { if (dialogOpen(screen)) await deps.keys(['esc']); return r }
  // Only from Claude at rest with its footer offering the jobs: never into a turn or a typed field.
  if (!lastLines(await deps.read(), 4).some(l => /↓ to manage/.test(l))) return 'busy'
  if (!lastLines(await step(['down']), 4).some(l => /enter to view tasks/.test(l))) { await deps.keys(['esc']); return 'busy' }
  let screen = await step(['enter'])
  let d = readDialog(screen)
  if (!d) return close(screen, 'not_found')
  if ('detail' in d) {
    if (!namesJob(d.detail, jobs[target]!)) return close(screen, 'not_found')
    if (jobs.some((j, i) => i !== target && namesJob(d && 'detail' in d ? d.detail : '', j))) return close(screen, 'ambiguous')
    return close(await step(['x']), 'stopped')
  }
  const at = rowOf(d.rows, jobs, target)
  if (typeof at !== 'number') return close(screen, at)
  const rows = d.rows
  for (let moves = 0; d && 'rows' in d && d.selected !== at && moves <= rows.length; moves++) {
    screen = await step([d.selected < at ? 'down' : 'up'])
    d = readDialog(screen)
  }
  // The selection must stand on that row of the same list before x.
  if (!d || !('rows' in d) || d.selected !== at || d.rows.join('\n') !== rows.join('\n')) return close(screen, 'not_found')
  return close(await step(['x']), 'stopped')
}
