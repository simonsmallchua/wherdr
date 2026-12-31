// Account quotas as the local omp sees them (`omp usage --json`), for display
// only. Opt-in (server/plugins/ompQuotas.ts), and collected only while the
// synced showQuotas setting is on. Only numbers, times and a truncated account
// hash are kept: never the output itself, e-mail addresses or tokens, and
// nothing is logged. A failed, slow or older reading keeps the last good one of
// each account.
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { USER_PATH_SETUP } from './agentAvailability'
import { loadSettings, onSettingsChange } from './settings'
import type { Quota, QuotaWindow } from '../../shared/types'

export type OmpReading = { agent: 'claude' | 'codex' | 'glm', q: Quota, fingerprint: string | null }

const INTERVAL = 10 * 60000
const TIMEOUT = 30000
const MAX_OUTPUT = 1024 * 1024
const WEEK_MS = 7 * 24 * 3600000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Slot = 'five' | 'week'
// The only providers and limits read; the account-wide ones, not a model's.
const PROVIDERS: Record<string, { agent: OmpReading['agent'], slot: (id: unknown, durationMs: number) => Slot | null }> = {
  'anthropic': { agent: 'claude', slot: id => (id === 'anthropic:5h' ? 'five' : id === 'anthropic:7d' ? 'week' : null) },
  'openai-codex': { agent: 'codex', slot: (id, ms) => ((id === 'openai-codex:primary' || id === 'openai-codex:secondary') && ms === WEEK_MS ? 'week' : null) },
  'zai': { agent: 'glm', slot: id => (id === 'zai:credits:5h' ? 'five' : id === 'zai:credits:1w' ? 'week' : null) },
}

const sha = (s: string) => crypto.createHash('sha256').update(`wherdr:${s}`).digest('hex').slice(0, 16)
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

function parse(output: string): OmpReading[] {
  const reports = JSON.parse(output)?.reports
  if (!Array.isArray(reports)) return []
  const out: OmpReading[] = []
  for (const report of reports) {
    const provider = Object.hasOwn(PROVIDERS, report?.provider) ? PROVIDERS[report.provider] : undefined
    if (!provider || !positive(report.fetchedAt) || !Array.isArray(report.limits)) continue
    const windows: Record<Slot, QuotaWindow | null> = { five: null, week: null }
    for (const limit of report.limits) {
      const used = limit?.amount?.usedFraction
      const durationMs = limit?.window?.durationMs
      if (typeof used !== 'number' || !Number.isFinite(used) || !positive(durationMs)) continue
      const slot = provider.slot(limit.id, durationMs)
      if (!slot || windows[slot]) continue
      const resetsAt = limit.window.resetsAt
      windows[slot] = { used: Math.max(0, Math.min(100, used * 100)), resetsAt: positive(resetsAt) ? resetsAt : null, minutes: durationMs / 60000 }
    }
    if (!windows.five && !windows.week) continue
    const id = report.metadata?.accountId
    out.push({
      agent: provider.agent,
      fingerprint: provider.agent !== 'glm' && typeof id === 'string' && UUID.test(id) ? sha(id) : null,
      q: { ...windows, at: report.fetchedAt },
    })
  }
  return out
}

const cache = new Map<string, OmpReading>()

// Each account is replaced whole, never completed from another reading. Without
// an account id two readings cannot be told apart over time: an agent's new
// ones replace all of its former anonymous ones.
function keep(readings: OmpReading[]) {
  for (const agent of new Set(readings.map(r => r.agent))) {
    const batch = readings.filter(r => r.agent === agent)
    const newest = Math.max(...batch.map(r => r.q.at))
    for (const [key, last] of cache) {
      if (last.agent === agent && !last.fingerprint && last.q.at <= newest) cache.delete(key)
    }
    let anonymous = 0
    for (const reading of batch) {
      const key = `${agent}:${reading.fingerprint ?? `?${anonymous++}`}`
      const last = cache.get(key)
      if (!last || reading.q.at >= last.q.at) cache.set(key, reading)
    }
  }
}

function run(signal: AbortSignal): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  execFile('sh', ['-c', `${USER_PATH_SETUP}; exec omp usage --json`], { signal, timeout: TIMEOUT, maxBuffer: MAX_OUTPUT, killSignal: 'SIGKILL', encoding: 'utf8' },
    (error, stdout) => (error ? reject(error) : resolve(stdout)))
  return promise
}

let stop: (() => void) | null = null
let enabled = false

export function ompReadings(): readonly OmpReading[] {
  return enabled ? [...cache.values()] : []
}

// One per server: a second start returns the running one's stop.
export function startOmpQuotas(): () => void {
  if (stop) return stop
  let timer: NodeJS.Timeout | undefined
  let flight: AbortController | null = null
  // The settings file read at startup never overrides a change made meanwhile.
  let changedSince = false

  const check = () => {
    if (flight) return
    const current = flight = new AbortController()
    void run(current.signal)
      .then((output) => { if (!current.signal.aborted) keep(parse(output)) })
      // Silent: the error may quote the output. The next interval reads again.
      .catch(() => {})
      .finally(() => { if (flight === current) flight = null })
  }
  const set = (on: boolean) => {
    if (on === enabled) return
    enabled = on
    if (on) {
      check()
      timer = setInterval(check, INTERVAL)
    } else {
      clearInterval(timer)
      flight?.abort()
      flight = null
    }
  }

  const unsubscribe = onSettingsChange((changed) => {
    if (changed.showQuotas === undefined) return
    changedSince = true
    set(changed.showQuotas !== '0')
  })
  let stopped = false
  // An unreadable settings file may hide an "off": nothing is read then.
  void loadSettings()
    .then((settings) => { if (!stopped && !changedSince) set(settings.showQuotas !== '0') })
    .catch(() => {})

  return stop = () => {
    if (stopped) return
    stopped = true
    unsubscribe()
    set(false)
    stop = null
  }
}
