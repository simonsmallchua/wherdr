// What coordinators and tasks took over the days the setting keeps, none unless
// chosen (shared/pm/usageHistory.ts), from the looks pmUsage.ts already takes: one
// line per 5 minutes, appended to one file per UTC day,
// DATA_DIR/usage-history/YYYY-MM-DD.jsonl:
//   {"t":<interval start>,"m":{"<machine>":[["<id>",mb,mbPeak,looks,cpuSeconds?,cpuSpan?,coresPeak?]]}}
// looks: how many gave the memory average; cpuSpan: the seconds cpuSeconds were measured over.
// Both make a part of an interval (a restart) count for what it is. Older lines held
// ["<id>",mb,mbPeak,cores?,coresPeak?] and are still read, each interval as a whole one.
// Only ids, machines, numbers and times. A time with no reading has no line.
// Nothing here ever throws into the sampler, which never waits for a write.
import fs from 'node:fs/promises'
import path from 'node:path'
import { USAGE_INTERVAL, USAGE_RANGES, type UsageHistory, type UsagePoint, type UsageRange, type UsageTop } from '../../shared/pm/usageHistory'
import { USAGE_HISTORY_MAX_DAYS } from '../../shared/pm/usageView'
import { DATA_DIR } from './env'

const DAY = 86_400_000
const DAY_FILE_MAX = 2 * 1024 * 1024
// A larger file is not ours: not read.
const READ_MAX = 4 * 1024 * 1024
const DAY_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/

// One line of a look: its task's id (a coordinator's: its project's key), and
// the processor seconds used since the look before.
export interface UsageReading { id: string, machine: string, kb: number, secs: number }

// Readings added up, over an interval, a chart's point or the whole period. n: the looks,
// mb: their sum; secs: processor seconds, measured over `span` seconds (0: unread).
// old: an interval with an older line in it, its looks and time assumed (WHOLE).
interface Sum { n: number, mb: number, peak: number, secs: number, span: number, coresPeak: number, old?: true }
// A whole interval: a look a minute, and its seconds.
const WHOLE = { n: 5, span: USAGE_INTERVAL / 1000 }
// By machine, then id: Maps, so that no name is taken for an object's own.
type Machines = Map<string, Map<string, Sum>>
type Row = [string, number, number, number] | [string, number, number, number, number, number, number]
interface Entry { t: number, m: Record<string, Row[]> }

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10)
const cents = (x: number) => Math.round(x * 100) / 100

const none = (): Sum => ({ n: 0, mb: 0, peak: 0, secs: 0, span: 0, coresPeak: 0 })
function plus(s: Sum, x: Sum) {
  s.n += x.n, s.mb += x.mb, s.peak = Math.max(s.peak, x.peak)
  s.secs += x.secs, s.span += x.span, s.coresPeak = Math.max(s.coresPeak, x.coresPeak)
}
function add(map: Map<string, Sum>, key: string, x: Sum) {
  let s = map.get(key)
  if (!s) map.set(key, s = none())
  plus(s, x)
}
function inner<K, V>(map: Map<K, Map<string, V>>, key: K) {
  let m = map.get(key)
  if (!m) map.set(key, m = new Map())
  return m
}

const figures = (s: Sum) => ({
  mb: Math.round(s.mb / s.n),
  mbPeak: Math.round(s.peak),
  ...(s.span ? { cores: cents(s.secs / s.span), coresPeak: cents(s.coresPeak) } : {}),
})

const entryOf = (t: number, machines: Machines): Entry => ({
  t,
  m: Object.fromEntries([...machines].map(([machine, ids]) => [machine, [...ids].map(([id, s]): Row => {
    const mb = Math.round(s.mb / s.n), peak = Math.round(s.peak)
    return s.span ? [id, mb, peak, s.n, cents(s.secs), cents(s.span), cents(s.coresPeak)] : [id, mb, peak, s.n]
  })])),
})

const fine = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0

// An interval whose older lines were written in parts is still one interval at most.
function whole(s: Sum): Sum {
  const looks = Math.min(1, WHOLE.n / s.n), time = Math.min(1, WHOLE.span / (s.span || 1))
  return { ...s, n: s.n * looks, mb: s.mb * looks, secs: s.secs * time, span: s.span * time }
}

// A day's entries by interval: lines of the same time, id and machine (an
// interval written again after a restart) merge, damaged ones are skipped.
function merge(into: Map<number, Machines>, e: unknown) {
  const { t, m } = (e ?? {}) as Partial<Entry>
  if (!fine(t) || t % USAGE_INTERVAL || !m || typeof m !== 'object' || Array.isArray(m)) return
  for (const [machine, rows] of Object.entries(m)) {
    if (!Array.isArray(rows)) continue
    for (const row of rows as unknown[]) {
      if (!Array.isArray(row) || row.length < 3 || row.length > 7 || row.length === 6) continue
      const [id, ...xs] = row
      if (typeof id !== 'string' || !id || !xs.every(fine)) continue
      if (row.length === 3 || row.length === 5) {
        const [mb, peak, cores = 0, coresPeak = 0] = xs as [number, number, number?, number?]
        const ids = inner(inner(into, t), machine), span = row.length === 5 ? WHOLE.span : 0
        add(ids, id, { n: WHOLE.n, mb: mb * WHOLE.n, peak, secs: cores * span, span, coresPeak })
        ids.get(id)!.old = true
        continue
      }
      const [mb, peak, n, secs = 0, span = 0, coresPeak = 0] = xs as [number, number, number, number?, number?, number?]
      if (n) add(inner(inner(into, t), machine), id, { n, mb: mb * n, peak, secs, span, coresPeak })
    }
  }
}

export interface UsageRecorder {
  tick: (at: number, keep: number) => void
  record: (at: number, readings: UsageReading[], ms?: number) => void
  close: () => Promise<void>
  read: (range: UsageRange, id?: string, machine?: string) => Promise<UsageHistory>
}

export function createUsageHistory({ dir, now = Date.now }: { dir: string, now?: () => number }): UsageRecorder {
  // The intervals not written yet, by their start.
  const pending = new Map<number, Machines>()
  // Writes and reads, one after another.
  let queue: Promise<unknown> = Promise.resolve()
  let warned = false, fullDay = '', pruned = ''
  // The days kept, as of the last pass; 0: off.
  let days = 0

  const warn = (e: unknown) => {
    if (!warned) console.warn(`[pm] usage history: ${(e as Error).message}`)
    warned = true
  }
  const then = <T>(fn: () => Promise<T>) => {
    const run = queue.then(fn)
    queue = run.catch(warn)
    return run
  }

  async function append(entry: Entry) {
    const day = dayOf(entry.t), file = path.join(dir, `${day}.jsonl`)
    // The newline first: a line torn by a crash never glues to the next.
    const text = `\n${JSON.stringify(entry)}`
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const size = await fs.stat(file).then(s => s.size, (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return 0
      throw e
    })
    if (size + Buffer.byteLength(text) > DAY_FILE_MAX) {
      if (fullDay !== day) console.warn(`[pm] usage history: ${day}.jsonl is full, the rest of that day is not saved`)
      fullDay = day
      return
    }
    await fs.appendFile(file, text, { mode: 0o600 })
  }

  async function prune(at: number, keep: number) {
    const names = await fs.readdir(dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    for (const name of names) {
      const day = DAY_RE.exec(name)?.[1]
      if (day && Date.parse(day) + DAY <= at - keep * DAY) await fs.rm(path.join(dir, name), { force: true })
    }
  }

  // Writes the intervals started before `before`.
  function write(before: number) {
    for (const [t, machines] of pending) {
      if (t >= before) continue
      pending.delete(t)
      const entry = entryOf(t, machines)
      void then(() => append(entry)).catch(() => {})
    }
  }

  // Each pass, with the days to keep: writes the finished intervals, and drops
  // the old files at the first one and when the day or that number changes. Off,
  // nothing more is saved, and what was goes only past the longest choice.
  function tick(at: number, keep: number) {
    try {
      days = keep
      if (!days) pending.clear()
      write(Math.floor(at / USAGE_INTERVAL) * USAGE_INTERVAL)
      const day = dayOf(at), state = `${day} ${days}`
      if (state === pruned) return
      pruned = state
      void then(() => prune(at, days || USAGE_HISTORY_MAX_DAYS)).catch(() => {})
    }
    catch (e) { warn(e) }
  }

  // One machine's good look. ms: the time since the one before, not given when
  // that is a gap: processor use is then unread.
  function record(at: number, readings: UsageReading[], ms?: number) {
    try {
      if (!days) return
      // A task's worker, reviewer and what it left make one reading, before peaks.
      const look = new Map<string, Map<string, { kb: number, secs: number }>>()
      for (const { id, machine, kb, secs } of readings) {
        const ids = inner(look, machine), sum = ids.get(id) ?? { kb: 0, secs: 0 }
        sum.kb += kb, sum.secs += secs
        ids.set(id, sum)
      }
      const t = Math.floor(at / USAGE_INTERVAL) * USAGE_INTERVAL, span = (ms ?? 0) / 1000
      for (const [machine, ids] of look) {
        for (const [id, { kb, secs }] of ids) {
          if (!kb) continue
          const mb = kb / 1024
          add(inner(inner(pending, t), machine), id, { n: 1, mb, peak: mb, secs: span ? secs : 0, span, coresPeak: span ? secs / span : 0 })
        }
      }
    }
    catch (e) { warn(e) }
  }

  // At shutdown: the unfinished interval too.
  async function close() {
    write(Infinity)
    await queue
  }

  async function read(range: UsageRange, id?: string, machine?: string): Promise<UsageHistory> {
    const { ms, step } = USAGE_RANGES[range], to = now(), from = to - ms
    if (!days) return { from, to, step, top: [], points: [] }
    // A day file may still hold what is older than the days kept.
    const since = Math.max(from, to - days * DAY)
    // Taken with the read's place in the queue: what is not in it is on disk by then.
    const unsaved = [...pending].map(([t, machines]) => entryOf(t, machines))
    return then(async () => {
      const total: Machines = new Map(), runs: { at: number, to: number, sum: Sum }[] = []
      for (let at = Math.floor(since / DAY) * DAY; at <= to; at += DAY) {
        const day = dayOf(at), file = path.join(dir, `${day}.jsonl`)
        const intervals = new Map<number, Machines>()
        // A missing or unreadable file is a gap.
        const text = await fs.stat(file).then(s => (s.size > READ_MAX ? '' : fs.readFile(file, 'utf8'))).catch(() => '')
        for (const line of text.split('\n')) {
          if (!line) continue
          try { merge(intervals, JSON.parse(line)) }
          catch { /* torn or damaged */ }
        }
        for (const e of unsaved) if (dayOf(e.t) === day) merge(intervals, e)
        for (const [t, machines] of [...intervals].sort((a, b) => a[0] - b[0])) {
          if (t < since || t > to) continue
          for (const [m, ids] of machines) {
            for (const [key, sum] of ids) {
              const s = sum.old ? whole(sum) : sum
              add(inner(total, m), key, s)
              if (key !== id || m !== machine) continue
              // A new point at each step, and after any interval missed inside one.
              let run = runs.at(-1)
              if (!run || run.to !== t || t % step === 0) runs.push(run = { at: t, to: t, sum: none() })
              plus(run.sum, s)
              run.to = t + USAGE_INTERVAL
            }
          }
        }
      }
      const top: UsageTop[] = [...total].flatMap(([m, ids]) => [...ids].map(([key, s]) => ({
        id: key,
        // A project's key holds no hyphen (KEY_RE, shared/pm/project.ts).
        ...(/-\d+$/.test(key) ? { task: true as const } : {}),
        machine: m,
        ...figures(s),
        ...(s.span ? { cpuHours: s.secs / 3600 } : {}),
      })))
      top.sort((a, b) => b.mbPeak - a.mbPeak || a.id.localeCompare(b.id, 'en', { numeric: true }) || a.machine.localeCompare(b.machine))
      const points: UsagePoint[] = runs.map(({ at, to, sum }) => ({ at, to, ...figures(sum) }))
      return { from, to, step, top, points }
    })
  }

  return { tick, record, close, read }
}

let shared: UsageRecorder | undefined
export const usageHistory = () => (shared ??= createUsageHistory({ dir: path.join(DATA_DIR, 'usage-history') }))
