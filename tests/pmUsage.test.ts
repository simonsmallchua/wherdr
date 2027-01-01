import { beforeEach, describe, expect, it } from 'vitest'
import { PEAK_SCRIPT, parsePeaks } from '../shared/pm/peaks'
import { USAGE_SCRIPT, addSpan, coresOf, cpuSince, lookTimes, parseLook, type CpuSpan, type LookProc } from '../shared/pm/usage'
import { forgetUsage, sampleUsage, usageDetail, usageOf } from '../server/utils/pmUsage'
import type { PmLaunchDeps } from '../server/utils/pmLaunch'
import type { Project } from '../shared/pm/project'
import type { Run } from '../shared/pm/run'

const HOME = '/home/user'
const PM = `${HOME}/.wherdr/pm`
const wt = (task: string) => `${PM}/worktrees/${task}`
const boss = (key: string) => `${PM}/coordinators/${key}`

// pid, ppid, pgid, comm, MB, folder, then its marks: terminal, session, task.
type P = [number, number, number, string, number, string, { i?: string, s?: string, e?: string }?]
// What the old script prints for them (Linux; macOS's lsof adds `f` lines).
const peaks = (procs: P[], mac = false) => [
  ...procs.flatMap(p => [`p${p[0]}`, `r${p[4] * 1024}`]),
  ...procs.flatMap(p => [`p${p[0]}`, ...(mac ? ['fcwd'] : []), `n${p[5]}`]),
].join('\n')
// …and what the new one adds: Linux's Pss equals the RSS here, but for the root shells.
const full = (procs: P[], mac = false) => [
  peaks(procs, mac),
  ...procs.flatMap(p => [`p${p[0]}`, `P${p[1]}`, `g${p[2]}`, `c${p[3]}`]),
  ...procs.flatMap(p => [`p${p[0]}`, `m${p[4] * 1024}`]),
  ...procs.flatMap((p) => {
    const { i, s, e } = p[6] ?? {}
    return i || s || e ? [`p${p[0]}`, ...(i ? [`i${i}`] : []), ...(s ? [`s${s}`] : []), ...(e ? [`e${e}/.wherdr-tmp`] : [])] : []
  }),
  // Processor time, when the test gives some (by pid).
  ...procs.flatMap(p => (cpu.has(p[0]) ? [`p${p[0]}`, 'S1', `u${cpu.get(p[0])}`, 'k0'] : [])),
].join('\n')
const cpu = new Map<number, number>()

const term = (i: string, task?: string, s = 'demo') => ({ i, s, ...(task ? { e: wt(task) } : {}) })
const LINUX: P[] = [
  [10, 1, 10, 'herdr-core', 40, HOME],
  [20, 10, 20, 'claude', 1000, boss('DEMO'), term('t1')],
  [30, 10, 30, 'claude', 500, wt('DEMO-2'), term('t2', 'DEMO-2')],
  [31, 30, 31, 'node', 200, `${wt('DEMO-2')}/app (deleted)`, term('t2', 'DEMO-2')],
  [40, 10, 40, 'codex', 300, wt('DEMO-2'), term('t3', 'DEMO-2')],
  [50, 1, 50, 'vite', 100, wt('DEMO-2'), term('t2', 'DEMO-2')], // detached, in the folder: the worker's
  [60, 1, 60, 'node', 80, wt('DEMO-1'), term('t9', 'DEMO-1')], // left over after its agent ended
  [61, 1, 61, 'sh', 20, `${wt('DEMO-1')}/app`], // no mark, in the worktree
  [70, 1, 70, '/usr/bin/builder', 60, HOME, term('t2', 'DEMO-2')], // a shared daemon
  [71, 1, 71, 'builder', 30, '/tmp', term('t3')],
  [80, 10, 80, 'claude', 900, HOME, term('t2', undefined, 'other')], // the same id in another session
]
// A second project of the workspace's member, on a laptop (macOS).
const MAC: P[] = [[20, 1, 20, 'claude', 700, wt('LIB-1'), term('t5', 'LIB-1')], [21, 20, 20, 'node', 50, HOME]]

const project = (key: string, more: Partial<Project> = {}) => ({ key, name: key, machine: '', path: `${HOME}/project`, ...more }) as Project
const PROJECTS = [project('DEMO'), project('WS', { kind: 'workspace' }), project('LIB', { workspace: 'WS' }), project('WEB', { workspace: 'WS' })]
const run = (id: string, task: string, more: Partial<Run> = {}) => ({ id, task, role: 'worker', machine: '', worktree: wt(task), state: 'running', startedAt: 1, ...more }) as Run

function world() {
  const runs = [
    run('r1', 'DEMO-1', { state: 'ended', terminal: 't9' }),
    run('r2', 'DEMO-2', { terminal: 't2' }),
    run('r3', 'DEMO-2', { role: 'reviewer', terminal: 't3' }),
    run('r5', 'LIB-1', { machine: 'laptop', terminal: 'laptop/t5' }),
  ]
  const w = {
    runs, on: true, setting: {} as Record<string, string>, laptop: 'online', far: undefined as string | undefined, failing: false, scripts: [] as string[],
    deps: undefined as unknown as PmLaunchDeps,
    look: async (now: number) => sampleUsage(w.deps, now, async () => w.setting),
  }
  const machines = () => [{ key: '', label: 'host-a', local: true, status: 'online' }, { key: 'laptop', label: 'laptop', local: false, status: w.laptop }]
  const store = {
    enabled: async () => w.on,
    runs: async () => w.runs,
    tasks: async () => ['DEMO-1', 'DEMO-2', 'LIB-1', 'WEB-1'].map(id => ({ id, project: id.split('-')[0], title: `title ${id}` })),
    projects: async () => PROJECTS,
    coordinators: async () => [{ project: 'DEMO', terminal: 't1' }, { project: '_main', terminal: 't8' }, ...(w.far ? [{ project: 'WS', terminal: 'laptop/t7', ...(w.far === 'stopped' ? { rested: { terminal: 'laptop/t7', at: 1 } } : {}) }] : [])],
    updateRun: async (id: string, change: (r: Run) => Run | null) => { w.runs = w.runs.map(r => (r.id === id ? change(r) ?? r : r)) },
  }
  const call = async (method: string, params: { argv?: string[], on?: string }) => {
    if (method === 'terminal.list') {
      return { terminals: [
        { address: 't1', pid: 20, state: 'running', cwd: boss('DEMO') }, { address: 't2', pid: 30, state: 'running' }, { address: 't3', pid: 40, state: 'running' },
        { address: 'laptop/t5', pid: 20, state: 'running' },
        ...(w.far === 'running' && w.laptop === 'online' ? [{ address: 'laptop/t7', pid: 10, state: 'running', cwd: boss('WS') }] : []),
      ] }
    }
    const script = params.argv![2]!, mac = params.on === 'laptop'
    w.scripts.push(`${script === USAGE_SCRIPT ? 'full' : script === PEAK_SCRIPT ? 'peaks' : script}@${params.on ?? 'host-a'}`)
    if (mac && w.failing) return { code: 1, stdout: '' }
    const procs = mac ? MAC : LINUX
    return { code: 0, stdout: Buffer.from(script === PEAK_SCRIPT ? peaks(procs, mac) : full(procs, mac)).toString('base64') }
  }
  w.deps = { store, machines, call } as unknown as PmLaunchDeps
  return w
}
const detail = (w: { deps: PmLaunchDeps }, key: string, now: number) => usageDetail(w.deps.store, key, now)

beforeEach(() => { forgetUsage(); cpu.clear() })

describe('the look\'s output', () => {
  it('gives the same peaks as the old script\'s', () => {
    for (const [procs, mac] of [[LINUX, false], [MAC, true]] as const) {
      const trees = [wt('DEMO-1'), wt('DEMO-2'), wt('LIB-1')]
      for (const p of procs) cpu.set(p[0], 5)
      expect(parsePeaks(full(procs, mac), trees)).toEqual(parsePeaks(peaks(procs, mac), trees))
    }
  })
  it('takes the fair memory, else the RSS', () => {
    const text = 'p7\nr4096\np7\nP1\ng7\ncnode\nm1024\np8\nr2048\np8\nP1\ng8\ncsh'
    expect(parseLook(text).map(p => p.kb)).toEqual([1024, 2048])
  })
})

describe('the sampler', () => {
  it('gives each process to one line: worker and reviewer apart, leftovers, a shared daemon, another session\'s id', async () => {
    const w = world()
    await w.look(1000)
    const d = await detail(w, 'DEMO', 1000)
    expect(d.lines).toEqual([
      { machine: 'host-a', mb: 1000 },
      { task: 'DEMO-1', title: 'title DEMO-1', machine: 'host-a', mb: 100 },
      { task: 'DEMO-2', title: 'title DEMO-2', role: 'worker', machine: 'host-a', mb: 800 },
      { task: 'DEMO-2', title: 'title DEMO-2', role: 'reviewer', machine: 'host-a', mb: 300 },
    ])
    expect(d.apart).toEqual([{ name: 'builder', machine: 'host-a', mb: 90 }])
    // Every MB once: all but herdr-core and the other session's agent.
    const all = LINUX.reduce((s, p) => s + p[4], 0)
    expect(d.total!.mb! + d.apart[0]!.mb).toBe(all - 40 - 900)
    expect(usageOf(PROJECTS, 'DEMO', 1000)).toEqual({ mb: 2200 })
    // The running runs' peaks, as before: what works in their worktree.
    expect(w.runs.find(r => r.id === 'r2')!.peakMb).toBe(1100)
  })

  it('adds up a workspace\'s members', async () => {
    const w = world()
    w.runs.push(run('r6', 'WEB-1', { terminal: 't2' }))
    await w.look(1000)
    expect((await detail(w, 'WS', 1000)).lines.map(l => [l.task, l.mb])).toEqual([['LIB-1', 750], ['WEB-1', 0]])
    expect(usageOf(PROJECTS, 'WS', 1000)).toEqual({ mb: 750 })
    await expect(detail(w, 'NOPE', 1000)).rejects.toThrow('Unknown project')
  })

  it('shows nothing before the first look, and a machine offline or not read', async () => {
    const w = world()
    expect(usageOf(PROJECTS, 'WS', 0)).toBeUndefined()
    await w.look(1000)
    w.failing = true
    await w.look(61_000)
    expect(usageOf(PROJECTS, 'WS', 181_000)).toEqual({ mb: 750 })
    expect(usageOf(PROJECTS, 'WS', 181_001)).toEqual({})
    w.laptop = 'offline', w.scripts = []
    await w.look(241_000)
    expect(w.scripts).toEqual(['full@host-a'])
    expect(await detail(w, 'WS', 241_000)).toEqual({ total: { offline: ['laptop'] }, apart: [], lines: [{ task: 'LIB-1', title: 'title LIB-1', role: 'worker', machine: 'laptop', offline: true, seen: 1000 }] })
  })

  it('names a coordinator on a machine offline since the server started, not one seen ended there', async () => {
    const w = world()
    w.runs = []
    w.far = 'running', w.laptop = 'offline'
    await w.look(1000)
    expect(await detail(w, 'WS', 1000)).toEqual({ total: { offline: ['laptop'] }, apart: [], lines: [{ machine: 'laptop', offline: true }] })
    w.laptop = 'online', w.far = 'ended'
    await w.look(61_000)
    w.laptop = 'offline'
    await w.look(121_000)
    expect(await detail(w, 'WS', 121_000)).toEqual({ apart: [], lines: [] })
    // Or stopped before the restart, as its record says.
    forgetUsage()
    w.far = 'stopped'
    await w.look(181_000)
    expect(await detail(w, 'WS', 181_000)).toEqual({ apart: [], lines: [] })
  })

  it('with the setting off, runs the old script where runs are and drops every figure', async () => {
    const w = world()
    await w.look(1000)
    w.setting = { coordinatorUsage: '0' }, w.scripts = [], w.runs = w.runs.filter(r => r.machine === '')
    await w.look(61_000)
    expect(w.scripts).toEqual(['peaks@host-a'])
    expect(usageOf(PROJECTS, 'DEMO', 61_000)).toBeUndefined()
    w.on = false, w.scripts = []
    await w.look(121_000)
    expect(w.scripts).toEqual([])
  })
})

describe('the history', () => {
  it('gets each good look by task, processor use but across a gap, and the days kept', async () => {
    const w = world()
    const passes: number[] = [], looks: unknown[] = []
    const history = { tick: (_: number, days: number) => { passes.push(days) }, record: (at: number, lines: { id: string, machine: string }[], ms?: number) => { looks.push([at, ms, lines.map(l => `${l.id}@${l.machine}`).filter(x => x.startsWith('LIB'))]) } }
    const look = (now: number) => sampleUsage(w.deps, now, async () => w.setting, history)
    w.setting = { usageHistoryDays: '7' }
    await look(0)
    w.failing = true
    await look(60_000)
    w.failing = false
    await look(120_000)
    await look(600_000)
    // One call per good look of a machine: the failed one of the laptop gives none.
    const laptop = (looks as [number, number | undefined, string[]][]).filter(l => l[2].length)
    expect(laptop).toEqual([[0, undefined, ['LIB-1@laptop']], [120_000, 120_000, ['LIB-1@laptop']], [600_000, undefined, ['LIB-1@laptop']]])
    expect(looks).toHaveLength(7)
    w.on = false
    await look(660_000)
    w.setting = {}
    await look(720_000)
    expect(passes).toEqual([7, 7, 7, 7, 7, 0])
  })
})

describe('processor use', () => {
  const p = (pid: number, ppid: number, own: number, reaped = 0, start = 'a') => ({ pid, ppid, pgid: pid, age: 0, comm: 'x', kb: 0, start, own, reaped }) as LookProc
  const used = (before: LookProc[], after: LookProc[]) => Object.fromEntries(cpuSince(lookTimes(before), after))

  it('counts a finished child once, whether the last look saw it or not', () => {
    // A compiler run between two looks: only its parent's children time shows it.
    expect(used([p(10, 1, 5)], [p(10, 1, 6, 30)])).toEqual({ 10: 31 })
    // 40 s of the child and its own child were seen already; the parent reaps 50.
    expect(used([p(10, 1, 5), p(11, 10, 30), p(12, 11, 10)], [p(10, 1, 5, 50)])).toEqual({ 10: 10 })
    // A child reaped by someone else never makes it negative.
    expect(used([p(10, 1, 5), p(11, 10, 30)], [p(10, 1, 7)])).toEqual({ 10: 2 })
  })

  it('takes a reused pid as a new process', () => {
    expect(used([p(10, 1, 100)], [p(10, 1, 3, 0, 'b')])).toEqual({ 10: 3 })
  })

  it('reads ps\'s times on macOS', () => {
    const at = (time: string) => parseLook(`p7\nP1\ncnode\np7\nSThuDec3114:00:002026\nu${time}`)[0]!.own
    expect([at('1:02.50'), at('1:02:03'), at('2-01:00:00')]).toEqual([62.5, 3723, 176_400])
  })

  it('averages the intervals of the last 5 minutes only', () => {
    let ring: CpuSpan[] = []
    for (let m = 0; m < 8; m++) ring = addSpan(ring, { from: m * 60_000, to: (m + 1) * 60_000, secs: m < 3 ? 600 : 30 })
    expect(coresOf(ring)).toBe(0.5)
  })

  it('shows cores from the second look, over all the time since the last one read', async () => {
    const w = world()
    for (const x of LINUX) cpu.set(x[0], 100)
    await w.look(0)
    expect(usageOf(PROJECTS, 'DEMO', 0)).toEqual({ mb: 2200 })
    cpu.set(30, 130)
    cpu.set(31, 160)
    await w.look(60_000)
    const d = await detail(w, 'DEMO', 60_000)
    expect(d.lines.map(l => l.cores)).toEqual([0, 0, 1.5, 0])
    expect(d.total).toEqual({ mb: 2200, cores: 1.5 })
    cpu.set(30, 160)
    await w.look(120_000)
    expect(usageOf(PROJECTS, 'DEMO', 120_000)!.cores).toBe(1)
  })
})
