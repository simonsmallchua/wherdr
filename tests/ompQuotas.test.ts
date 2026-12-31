import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Collector from '../server/utils/ompQuotas'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))

const settings = vi.hoisted(() => ({
  stored: {} as Record<string, string>,
  broken: false,
  listeners: new Set<(changed: Record<string, string | null>) => void>(),
}))
vi.mock('../server/utils/settings', () => ({
  loadSettings: async () => {
    if (settings.broken) throw new Error('damaged')
    return { ...settings.stored }
  },
  onSettingsChange: (fn: (changed: Record<string, string | null>) => void) => {
    settings.listeners.add(fn)
    return () => settings.listeners.delete(fn)
  },
}))

type Done = (error: Error | null, stdout: string) => void
let calls: { signal: AbortSignal, done: Done, options: { timeout: number, maxBuffer: number } }[] = []
let collector: typeof Collector
let close: (() => void) | undefined

const A = '11111111-2222-4333-8444-555555555555'
const B = '99999999-8888-4777-8666-555555555555'
const hash = (id: string) => crypto.createHash('sha256').update(`wherdr:${id}`).digest('hex').slice(0, 16)

const HOUR = 3600000
const limit = (id: string, usedFraction: unknown, hours = 5, resetsAt: unknown = 9000) =>
  ({ id, amount: { usedFraction }, window: { durationMs: hours * HOUR, resetsAt } })
const report = (provider: string, accountId: string | undefined, limits: unknown[], fetchedAt = 1000) =>
  ({ provider, fetchedAt, metadata: { accountId, email: 'alice@example.com' }, limits })
const claude = (accountId: string | undefined, used: number, fetchedAt = 1000) =>
  report('anthropic', accountId, [limit('anthropic:5h', used)], fetchedAt)

const settle = () => vi.advanceTimersByTimeAsync(0)
async function answer(reports: unknown[] | string | Error) {
  const call = calls.at(-1)!
  if (reports instanceof Error) call.done(reports, '')
  else call.done(null, typeof reports === 'string' ? reports : JSON.stringify({ reports }))
  await settle()
}
const nextCheck = () => vi.advanceTimersByTimeAsync(10 * 60000)
const change = async (showQuotas: string | null) => {
  for (const fn of settings.listeners) fn({ showQuotas })
  await settle()
}
const used = () => collector.ompReadings().map(r => [r.agent, r.fingerprint, r.q.five?.used])

async function start() {
  close = collector.startOmpQuotas()
  await settle()
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  calls = []
  settings.stored = {}
  settings.broken = false
  settings.listeners.clear()
  vi.mocked(execFile).mockReset().mockImplementation(((_file: string, _args: string[], options: { signal: AbortSignal, timeout: number, maxBuffer: number }, done: Done) => {
    calls.push({ signal: options.signal, done, options })
  }) as unknown as typeof execFile)
  // Dynamic: each test needs the module's state afresh (vi.resetModules).
  collector = await import('../server/utils/ompQuotas')
})
afterEach(() => {
  close?.()
  close = undefined
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('omp quota reports', () => {
  it('keeps the account-wide windows of the three providers only', async () => {
    await start()
    await answer([
      report('anthropic', A, [limit('anthropic:5h', 0.25), limit('anthropic:7d', 0.5, 168), limit('anthropic:7d:fable', 0.9, 168)]),
      report('openai-codex', B, [limit('openai-codex:primary', 0.9, 5), limit('openai-codex:secondary', 0.4, 168)]),
      report('zai', 'glm-account', [limit('zai:credits:5h', 1.4), limit('zai:credits:1w', 0.1, 168, undefined)]),
      report('github-copilot', A, [limit('anthropic:5h', 0.7)]),
      report('constructor', A, [limit('anthropic:5h', 0.7)]),
    ])
    expect(collector.ompReadings()).toEqual([
      { agent: 'claude', fingerprint: hash(A), q: { at: 1000, five: { used: 25, resetsAt: 9000, minutes: 300 }, week: { used: 50, resetsAt: 9000, minutes: 10080 } } },
      { agent: 'codex', fingerprint: hash(B), q: { at: 1000, five: null, week: { used: 40, resetsAt: 9000, minutes: 10080 } } },
      { agent: 'glm', fingerprint: null, q: { at: 1000, five: { used: 100, resetsAt: 9000, minutes: 300 }, week: { used: 10, resetsAt: 9000, minutes: 10080 } } },
    ])
  })

  it('gives no fingerprint without a UUID and leaks nothing else from the output', async () => {
    await start()
    await answer([claude(undefined, 0.1), report('openai-codex', 'alice@example.com', [limit('openai-codex:primary', 0.2, 168)])])
    expect(collector.ompReadings().map(r => r.fingerprint)).toEqual([null, null])
    expect(JSON.stringify(collector.ompReadings())).not.toContain('alice')
  })

  it('keeps the last good reading on a failed, malformed, empty or older one, without logging', async () => {
    const logs = (['log', 'warn', 'error'] as const).map(m => vi.spyOn(console, m))
    await start()
    await answer([claude(A, 0.3, 2000)])
    const bad = [
      new Error('alice@example.com token'),
      'not json {alice',
      'null',
      '{"reports":{}}',
      [null, report('anthropic', A, [null, limit('anthropic:5h', 'x')], 3000), claude(A, 0.8, 0)],
      [claude(A, 0.9, 1500)],
      [],
    ]
    for (const output of bad) {
      await nextCheck()
      await answer(output)
      expect(used()).toEqual([['claude', hash(A), 30]])
    }
    for (const log of logs) expect(log).not.toHaveBeenCalled()
  })

  it('never mixes accounts, and keeps one missing from a later check', async () => {
    await start()
    await answer([claude(A, 0.3), report('anthropic', B, [limit('anthropic:7d', 0.6, 168)])])
    await nextCheck()
    await answer([claude(B, 0.2, 2000)])
    expect(collector.ompReadings().map(r => [r.fingerprint, r.q.five?.used ?? null, r.q.week?.used ?? null]))
      .toEqual([[hash(A), 30, null], [hash(B), 20, null]])
  })

  it('does not pile up readings without an account', async () => {
    await start()
    await answer([claude(undefined, 0.3)])
    await nextCheck()
    await answer([claude(undefined, 0.4, 2000)])
    expect(used()).toEqual([['claude', null, 40]])
    await nextCheck()
    await answer([claude(undefined, 0.9, 1500)])
    expect(used()).toEqual([['claude', null, 40]])
    await nextCheck()
    await answer([claude(A, 0.5, 3000)])
    expect(used()).toEqual([['claude', hash(A), 50]])
  })
})

describe('omp quota collection', () => {
  it('runs at start and every 10 minutes, one at a time, with bounded time and output', async () => {
    await start()
    expect(collector.startOmpQuotas()).toBe(close)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.options).toMatchObject({ timeout: 30000, maxBuffer: 1024 * 1024 })
    await nextCheck()
    expect(calls).toHaveLength(1)
    await answer(new Error('timeout'))
    expect(calls).toHaveLength(1)
    await nextCheck()
    expect(calls).toHaveLength(2)
  })

  it('stops while showQuotas is off, dropping the check in flight, and resumes at once', async () => {
    settings.stored = { showQuotas: '0' }
    await start()
    await nextCheck()
    expect(calls).toHaveLength(0)
    await change(null)
    expect(calls).toHaveLength(1)
    await change('0')
    expect(calls[0]!.signal.aborted).toBe(true)
    await answer([claude(A, 0.3)])
    await nextCheck()
    expect(calls).toHaveLength(1)
    await change('1')
    expect(calls).toHaveLength(2)
    expect(collector.ompReadings()).toEqual([])
  })

  it('hides the readings while off and shows the kept ones again', async () => {
    await start()
    await answer([claude(A, 0.3)])
    await change('0')
    expect(collector.ompReadings()).toEqual([])
    await change('1')
    expect(used()).toEqual([['claude', hash(A), 30]])
  })

  it('reads nothing when the settings file cannot be read', async () => {
    settings.broken = true
    await start()
    await nextCheck()
    expect(calls).toHaveLength(0)
  })

  it('ends everything when the server closes', async () => {
    await start()
    close!()
    expect(calls[0]!.signal.aborted).toBe(true)
    await change('1')
    await nextCheck()
    expect(calls).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not start when the server closes before the settings are read', async () => {
    collector.startOmpQuotas()()
    await nextCheck()
    expect(calls).toHaveLength(0)
  })

  it('is started by the server only with WHERDR_OMP_QUOTAS=1, and closed with it', async () => {
    vi.stubGlobal('defineNitroPlugin', (plugin: unknown) => plugin)
    // Dynamic: the plugin calls defineNitroPlugin, stubbed above, as it loads.
    const plugin = (await import('../server/plugins/ompQuotas')).default as unknown as (app: unknown) => void
    const app = { hooks: { hook: (_name: string, fn: () => void) => { close = fn } } }
    for (const value of [undefined, '0', 'true']) {
      vi.stubEnv('WHERDR_OMP_QUOTAS', value)
      plugin(app)
    }
    await settle()
    expect(calls).toHaveLength(0)
    vi.stubEnv('WHERDR_OMP_QUOTAS', '1')
    plugin(app)
    await settle()
    expect(calls).toHaveLength(1)
    close!()
    expect(calls[0]!.signal.aborted).toBe(true)
  })
})
