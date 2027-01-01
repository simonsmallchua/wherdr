import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { USAGE_SCRIPT } from '../shared/pm/usage'
import type { PmLaunchDeps } from '../server/utils/pmLaunch'
import { forgetUsage, sampleUsage } from '../server/utils/pmUsage'
import { createUsageHistory, type UsageRecorder } from '../server/utils/pmUsageHistory'

const MIN = 60_000, DAY = 86_400_000
const T0 = Date.parse('2026-03-10T12:00:00Z')
const GB = 1024 * 1024 // in KB

let root = '', dir = '', clock = T0
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-history-'))
  dir = path.join(root, 'usage-history')
  clock = T0
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

const open = (days = 7, at = dir) => {
  const h = createUsageHistory({ dir: at, now: () => clock })
  if (days) h.tick(clock, days)
  return h
}
const line = (id: string, kb: number, secs = 0, machine = 'host-a') => ({ id, machine, kb, secs })
const names = () => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])
const saved = () => names().flatMap(n => fs.readFileSync(path.join(dir, n), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)))
const seed = (day: string, ...lines: string[]) => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${day}.jsonl`), lines.map(l => `\n${l}`).join(''))
}
const dayBefore = (n: number) => new Date(T0 - n * DAY).toISOString().slice(0, 10)

describe('recording', () => {
  it('saves one line per 5 minutes: a task\'s lines summed, then averaged, with peaks', async () => {
    const h = open()
    h.record(T0, [line('DEMO-1', GB), line('DEMO-1', GB), line('DEMO', GB), line('DEMO-2', 0)])
    h.record(T0 + MIN, [line('DEMO-1', 4 * GB, 30), line('DEMO-1', 0, 60), line('DEMO', GB, 0)], MIN)
    h.tick(T0 + 5 * MIN, 7)
    await h.close()
    expect(saved()).toEqual([{ t: T0, m: { 'host-a': [['DEMO-1', 3072, 4096, 2, 90, 60, 1.5], ['DEMO', 1024, 1024, 2, 0, 60, 0]] } }])
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
    expect(fs.statSync(path.join(dir, '2026-03-10.jsonl')).mode & 0o777).toBe(0o600)
  })

  it('saves nothing by default, and creates no folder', async () => {
    const h = open(0)
    h.tick(T0, 0)
    h.record(T0, [line('DEMO-1', GB)])
    h.tick(T0 + 5 * MIN, 0)
    await h.close()
    expect(fs.existsSync(dir)).toBe(false)
    expect(await h.read('24h')).toMatchObject({ top: [], points: [] })
  })

  it('stops when switched off, dropping the unfinished interval and keeping the saved days', async () => {
    const h = open()
    h.record(T0, [line('DEMO-1', GB)])
    h.tick(T0 + 5 * MIN, 7)
    h.record(T0 + 5 * MIN, [line('DEMO-2', GB)])
    h.tick(T0 + 6 * MIN, 0)
    h.record(T0 + 6 * MIN, [line('DEMO-2', GB)])
    await h.close()
    expect(saved().map(e => e.t)).toEqual([T0])
    clock = T0 + 7 * MIN
    expect((await h.read('24h')).top).toEqual([])
  })

  it('never throws on a folder it cannot write, and warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fs.writeFileSync(dir, 'a file')
    const h = open()
    for (const m of [0, 5, 10]) h.record(T0 + m * MIN, [line('DEMO-1', GB)])
    h.tick(T0 + 20 * MIN, 7)
    await h.close()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/^\[pm\] usage history: /)
  })

  it('stops a day\'s file at 2 MB', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const full = 'x'.repeat(2 * 1024 * 1024 - 20)
    seed('2026-03-10', full)
    const h = open()
    for (const m of [0, 5]) h.record(T0 + m * MIN, [line('DEMO-1', GB)])
    await h.close()
    expect(fs.statSync(path.join(dir, '2026-03-10.jsonl')).size).toBe(full.length + 1)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('retention', () => {
  const fill = () => {
    for (const n of [0, 7, 8, 30, 31]) seed(dayBefore(n), '{}')
    for (const other of OTHERS) fs.writeFileSync(path.join(dir, other), 'kept')
  }
  const OTHERS = ['notes.jsonl', '2025-01-01.jsonl.bak', 'old-2025-01-01.jsonl', '2025-01-01.txt']
  const kept = (...ns: number[]) => [...ns.map(n => `${dayBefore(n)}.jsonl`), ...OTHERS].sort()

  it.each([[7, [0, 7]], [30, [0, 7, 8, 30]]])('with %i days, deletes only the day files wholly older', async (days, ns) => {
    fill()
    await open(days).close()
    expect(names()).toEqual(kept(...ns))
  })

  it('deletes at once when fewer days are chosen, and only past the longest choice when off', async () => {
    fill()
    const h = open(0)
    h.tick(T0, 0)
    await h.close()
    expect(names()).toEqual(kept(0, 7, 8, 30))
    h.tick(T0 + MIN, 30)
    h.tick(T0 + 2 * MIN, 7)
    await h.close()
    expect(names()).toEqual(kept(0, 7))
    h.tick(T0 + DAY, 7)
    await h.close()
    expect(names()).toEqual(kept(0))
  })
})

describe('reading', () => {
  const entry = (t: number, m: object) => JSON.stringify({ t, m })

  it('merges an interval written twice, skips damaged lines and rows, and leaves gaps', async () => {
    seed('2026-03-10',
      entry(T0 - 60 * MIN, { 'host-a': [['DEMO-1', 100, 200, 1, 60, 60, 2]] }),
      '{"t":1,"m":', // torn
      'null',
      entry(T0 - 60 * MIN, { 'host-a': [['DEMO-1', 300, 400, 1, 180, 60, 3], ['DEMO-2', -1, 5, 1], ['DEMO-2', 'x', 5, 1], ['DEMO-2', 1], ['DEMO-2', 1, 5, 0]], 'laptop': 7 }),
      entry(T0 - 30 * MIN, { 'host-a': [['DEMO-1', 400, 500, 1], ['__proto__', 900, 900, 1]] }),
    )
    const h = open()
    const r = await h.read('24h', 'DEMO-1', 'host-a')
    expect(r).toMatchObject({ from: T0 - DAY, to: T0, step: 5 * MIN })
    expect(r.points).toEqual([
      { at: T0 - 60 * MIN, to: T0 - 55 * MIN, mb: 200, mbPeak: 400, cores: 2, coresPeak: 3 },
      { at: T0 - 30 * MIN, to: T0 - 25 * MIN, mb: 400, mbPeak: 500 },
    ])
    expect(r.top).toEqual([
      { id: '__proto__', machine: 'host-a', mb: 900, mbPeak: 900 },
      { id: 'DEMO-1', task: true, machine: 'host-a', mb: 267, mbPeak: 500, cores: 2, coresPeak: 3, cpuHours: 240 / 3600 },
    ])
  })

  it('adds the unsaved interval, and aggregates into the period\'s steps', async () => {
    seed('2026-03-09', entry(T0 - DAY - 5 * MIN, { 'host-a': [['DEMO', 10, 10, 1]] }))
    const h = open(30)
    h.record(T0 - 10 * MIN, [line('DEMO', GB)])
    h.tick(T0, 30)
    h.record(T0, [line('DEMO', 3 * GB)])
    const r = await h.read('7d', 'DEMO', 'host-a')
    expect(r.points).toEqual([
      { at: T0 - DAY - 5 * MIN, to: T0 - DAY, mb: 10, mbPeak: 10 },
      { at: T0 - 10 * MIN, to: T0 - 5 * MIN, mb: 1024, mbPeak: 1024 },
      { at: T0, to: T0 + 5 * MIN, mb: 3072, mbPeak: 3072 },
    ])
    expect((await h.read('24h', 'DEMO', 'host-a')).points.map(p => p.mb)).toEqual([1024, 3072])
    expect((await h.read('24h', 'DEMO', 'laptop')).points).toEqual([])
  })

  it.each(['unsaved', 'saved'])('ranks by the processor time measured, in %s intervals', async (how) => {
    const h = open()
    h.record(T0 + MIN, [line('DEMO-1', GB, 90)], MIN)
    for (const m of [1, 2, 3, 4]) h.record(T0 + m * MIN, [line('DEMO-2', GB, 30)], MIN)
    if (how === 'saved') await h.close()
    clock = T0 + 5 * MIN
    const top = Object.fromEntries((await h.read('24h')).top.map(r => [r.id, r]))
    expect(top['DEMO-1']).toMatchObject({ cores: 1.5, cpuHours: 90 / 3600 })
    expect(top['DEMO-2']).toMatchObject({ cores: 0.5, cpuHours: 120 / 3600 })
  })

  it('still reads the lines of the older format, one interval counting once however many parts it was written in', async () => {
    seed('2026-03-10',
      entry(T0 - 15 * MIN, { 'host-a': [['DEMO', 100, 150]] }),
      entry(T0 - 10 * MIN, { 'host-a': [['DEMO', 100, 200, 0.5, 1]] }),
      entry(T0 - 10 * MIN, { 'host-a': [['DEMO', 300, 400, 1.5, 2]] }),
      entry(T0 - 5 * MIN, { 'host-a': [['DEMO', 300, 300, 5, 60, 300, 1]] }),
    )
    const r = await open().read('24h', 'DEMO', 'host-a')
    expect(r.points).toEqual([
      { at: T0 - 15 * MIN, to: T0 - 10 * MIN, mb: 100, mbPeak: 150 },
      { at: T0 - 10 * MIN, to: T0 - 5 * MIN, mb: 200, mbPeak: 400, cores: 1, coresPeak: 2 },
      { at: T0 - 5 * MIN, to: T0, mb: 300, mbPeak: 300, cores: 0.2, coresPeak: 1 },
    ])
    expect(r.top).toMatchObject([{ mb: 200, mbPeak: 400, cores: 0.6, coresPeak: 2, cpuHours: 360 / 3600 }])
  })

  it('weighs the parts of an interval cut by a restart by their looks and time', async () => {
    const before = open()
    for (const m of [0, 1, 2, 3]) before.record(T0 + m * MIN, [line('DEMO', 100 * 1024, m && 30)], m ? MIN : undefined)
    await before.close()
    const after = open()
    after.record(T0 + 4 * MIN, [line('DEMO', 1100 * 1024, 120)], MIN)
    clock = T0 + 5 * MIN
    const whole = { mb: 300, mbPeak: 1100, cores: 0.88, coresPeak: 2 }
    for (const range of ['24h', '7d'] as const) {
      const r = await after.read(range, 'DEMO', 'host-a')
      expect(r.points).toEqual([{ at: T0, to: T0 + 5 * MIN, ...whole }])
      expect(r.top).toMatchObject([{ ...whole, cpuHours: 210 / 3600 }])
    }
  })

  it.each([['7d', 25], ['30d', 115]] as const)('keeps a gap apart in the steps of %s, and joins what has none', async (range, gap) => {
    const h = open(30), first = T0 - 5 * MIN
    h.record(first, [line('DEMO', GB), line('LIB', GB)])
    for (let m = 5; m <= gap; m += 5) h.record(first + m * MIN, [line('LIB', GB)])
    h.record(first + (gap + 5) * MIN, [line('DEMO', GB), line('LIB', GB)])
    clock = T0 + DAY / 2
    const broken = (await h.read(range, 'DEMO', 'host-a')).points
    expect(broken.map(p => [p.at, p.to])).toEqual([[first, T0], [first + (gap + 5) * MIN, first + (gap + 10) * MIN]])
    const whole = (await h.read(range, 'LIB', 'host-a')).points
    expect(whole).toHaveLength(2)
    expect(whole[1]!.at).toBe(whole[0]!.to)
  })

  it('answers only within the days kept', async () => {
    seed(dayBefore(7), entry(T0 - 7 * DAY - MIN * 5, { 'host-a': [['DEMO', 10, 10, 1]] }))
    expect((await open(7).read('30d')).top).toEqual([])
    expect((await open(14).read('30d')).top).toHaveLength(1)
  })
})

// Through the sampler: a coordinator, DEMO-1's worker and reviewer on host-a,
// LIB-1's worker on a laptop. Each agent is one process.
function world() {
  const w = {
    laptop: 'online', failing: false, cpu: 0,
    deps: undefined as unknown as PmLaunchDeps,
    // MB by pid, as the next look finds them.
    mb: { 10: 1000, 20: 200, 30: 100, 40: 500 } as Record<number, number>,
    look: (history: UsageRecorder, now: number) => {
      clock = now
      return sampleUsage(w.deps, now, async () => ({ usageHistoryDays: '7' }), history)
    },
  }
  const machines = () => [{ key: '', label: 'host-a', local: true, status: 'online' }, { key: 'laptop', label: 'laptop', local: false, status: w.laptop }]
  const run = (id: string, task: string, terminal: string, role = 'worker', machine = '') => ({ id, task, role, machine, terminal, worktree: `/work/${task}`, state: 'running', startedAt: 1 })
  const store = {
    enabled: async () => true,
    runs: async () => [run('r1', 'DEMO-1', 't2'), run('r2', 'DEMO-1', 't3', 'reviewer'), run('r3', 'LIB-1', 'laptop/t4', 'worker', 'laptop')],
    tasks: async () => [{ id: 'DEMO-1', project: 'DEMO', title: 'a private title' }, { id: 'LIB-1', project: 'LIB', title: 'another one' }],
    projects: async () => [{ key: 'DEMO', name: 'DEMO', machine: '', path: '/work/project' }, { key: 'LIB', name: 'LIB', machine: '', path: '/work/lib' }],
    coordinators: async () => [{ project: 'DEMO', terminal: 't1' }],
    updateRun: async () => {},
  }
  const call = async (method: string, params: { argv?: string[], on?: string }) => {
    if (method === 'terminal.list') return { terminals: [['t1', 10], ['t2', 20], ['t3', 30], ['laptop/t4', 40]].map(([address, pid]) => ({ address, pid, state: 'running' })) }
    const far = params.on === 'laptop'
    if (far && w.failing) return { code: 1, stdout: '' }
    const text = params.argv![2] === USAGE_SCRIPT
      ? (far ? [40] : [10, 20, 30]).map(pid => `p${pid}\nP1\ng${pid}\ncclaude --private-flag\nn/work/secret\nm${w.mb[pid]! * 1024}\nS1\nu${w.cpu}\nk0`).join('\n')
      : ''
    return { code: 0, stdout: Buffer.from(text).toString('base64') }
  }
  w.deps = { store, machines, call } as unknown as PmLaunchDeps
  return w
}
// A look a minute from minute `from` to `to`, each process using one core.
async function minutes(w: ReturnType<typeof world>, h: UsageRecorder, from: number, to: number) {
  for (let m = from; m < to; m++) {
    w.cpu = m * 60
    await w.look(h, T0 + m * MIN)
  }
}
const pointsOf = async (h: UsageRecorder, id: string, machine: string) => (await h.read('24h', id, machine)).points

describe('saving what the sampler reads', () => {
  beforeEach(() => forgetUsage())

  it('appends one line per interval, roles summed before the peak, earlier bytes unchanged', async () => {
    const w = world(), h = open(0), file = path.join(dir, '2026-03-10.jsonl')
    // The worker and the reviewer peak at different looks: never 300 + 400 at once.
    w.mb[20] = 300, w.mb[30] = 100
    await minutes(w, h, 0, 1)
    w.mb[20] = 100, w.mb[30] = 400
    await minutes(w, h, 1, 5)
    expect(fs.existsSync(file)).toBe(false)
    await minutes(w, h, 5, 6)
    await h.close()
    const first = fs.readFileSync(file, 'utf8')
    expect(saved()).toHaveLength(2)
    expect(saved()[0].m['host-a']).toContainEqual(['DEMO-1', 480, 500, 5, 480, 240, 2])
    await minutes(w, h, 10, 15)
    await minutes(w, h, 15, 16)
    await h.close()
    const later = fs.readFileSync(file, 'utf8')
    expect(later.startsWith(first)).toBe(true)
    expect(saved().map(e => e.t)).toEqual([0, 5, 10, 15].map(m => T0 + m * MIN))
  })

  it('writes ids, machines, numbers and times only', async () => {
    const w = world(), h = open(0)
    await minutes(w, h, 0, 2)
    await h.close()
    const [entry] = saved()
    expect(Object.keys(entry)).toEqual(['t', 'm'])
    expect(Object.keys(entry.m).sort()).toEqual(['host-a', 'laptop'])
    expect(entry.m['host-a'].sort()).toEqual([['DEMO', 1000, 1000, 2, 60, 60, 1], ['DEMO-1', 300, 300, 2, 120, 60, 2]])
    expect(entry.m.laptop).toEqual([['LIB-1', 500, 500, 2, 60, 60, 1]])
    expect(fs.readFileSync(path.join(dir, '2026-03-10.jsonl'), 'utf8')).not.toMatch(/private|title|claude|work|worker|reviewer/)
  })

  it.each(['offline', 'failing'])('leaves a gap while a machine is %s, its processor time not spread over it', async (how) => {
    const w = world(), h = open(0)
    await minutes(w, h, 0, 5)
    if (how === 'offline') w.laptop = 'offline'
    else w.failing = true
    await minutes(w, h, 5, 15)
    w.laptop = 'online', w.failing = false
    await minutes(w, h, 15, 20)
    const points = await pointsOf(h, 'LIB-1', 'laptop')
    expect(points).toEqual([0, 15].map(m => ({ at: T0 + m * MIN, to: T0 + (m + 5) * MIN, mb: 500, mbPeak: 500, cores: 1, coresPeak: 1 })))
    // The other machine went on.
    expect(await pointsOf(h, 'DEMO', 'host-a')).toHaveLength(4)
  })

  it('leaves a gap while wherdr is down, and keeps the history over the restart', async () => {
    const w = world(), before = open(0)
    await minutes(w, before, 0, 7)
    await before.close()
    forgetUsage()
    const after = open(0)
    // Back within the same interval, then down again for a quarter of an hour.
    w.mb[10] = 2000
    await minutes(w, after, 8, 10)
    await after.close()
    forgetUsage()
    const last = open(0)
    await minutes(w, last, 25, 26)
    const points = await pointsOf(last, 'DEMO', 'host-a')
    expect(points).toEqual([
      { at: T0, to: T0 + 5 * MIN, mb: 1000, mbPeak: 1000, cores: 1, coresPeak: 1 },
      // Minutes 5-6 and 8-9, two lines of one interval merged.
      { at: T0 + 5 * MIN, to: T0 + 10 * MIN, mb: 1500, mbPeak: 2000, cores: 1, coresPeak: 1 },
      // The first look after a restart has no processor use.
      { at: T0 + 25 * MIN, to: T0 + 30 * MIN, mb: 2000, mbPeak: 2000 },
    ])
    expect(saved().filter(e => e.t === T0 + 5 * MIN)).toHaveLength(2)
  })

  it('goes on sampling and reading when the folder cannot be one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fs.writeFileSync(dir, 'a file')
    const w = world(), h = open(0)
    await minutes(w, h, 0, 12)
    await h.close()
    expect((await h.read('24h', 'DEMO', 'host-a')).points).toEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('damaged files', () => {
  const good = (t: number) => JSON.stringify({ t, m: { 'host-a': [['DEMO', 10, 20, 1]] } })

  it('reads on past garbage and wrong types, and an append after a torn line survives', async () => {
    const file = path.join(dir, '2026-03-10.jsonl')
    seed('2026-03-10', good(T0 - 15 * MIN), '[1,2]', '"text"', '{"t":"1","m":{}}', '{"t":1,"m":[]}', `{"t":${T0},"m":{"host-a":{"DEMO":1}}}`, `{"t":${T0},"m":{"host-a":["DEMO",["",1,1,1],[7,1,1,1],["DEMO",null,1,1],["DEMO",1,1,1,1,1]]}}`)
    fs.appendFileSync(file, Buffer.from([10, 0, 255, 254, 0, 10]))
    fs.appendFileSync(file, `\n${good(T0 - 10 * MIN).slice(0, 25)}`) // torn by a crash
    const h = open()
    h.record(T0, [line('DEMO', GB)])
    await h.close()
    expect((await h.read('24h', 'DEMO', 'host-a')).points.map(p => [p.at, p.mb])).toEqual([[T0 - 15 * MIN, 10], [T0, 1024]])
  })

  it('answers an empty history when there is no folder', async () => {
    expect(await open().read('30d', 'DEMO', 'host-a')).toEqual({ from: T0 - 30 * DAY, to: T0, step: 120 * MIN, top: [], points: [] })
  })
})

describe('the periods', () => {
  it('averages and peaks each step, and adds up processor hours', async () => {
    // Every 5 minutes of the two hours before T0: 100, 200… MB.
    const lines = Array.from({ length: 24 }, (_, i) => JSON.stringify({ t: T0 - (24 - i) * 5 * MIN, m: { 'host-a': [['DEMO', (i + 1) * 100, (i + 1) * 100 + 1, 5, 450, 300, 2]] } }))
    seed('2026-03-10', ...lines)
    const h = open(30)
    for (const [range, n, mb, mbPeak, minutes] of [['24h', 24, 100, 101, 5], ['7d', 4, 350, 601, 30], ['30d', 1, 1250, 2401, 120]] as const) {
      const r = await h.read(range, 'DEMO', 'host-a')
      expect(r.points).toHaveLength(n)
      expect(r.points[0]).toEqual({ at: T0 - 120 * MIN, to: T0 - (120 - minutes) * MIN, mb, mbPeak, cores: 1.5, coresPeak: 2 })
      expect(r.top).toEqual([{ id: 'DEMO', machine: 'host-a', mb: 1250, mbPeak: 2401, cores: 1.5, coresPeak: 2, cpuHours: 3 }])
    }
  })
})
