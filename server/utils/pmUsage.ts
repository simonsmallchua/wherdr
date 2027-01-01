// The one look per machine and minute (shared/pm/usage.ts): it raises the
// running runs' memory peaks (pmPeaks.ts) and, unless the setting is off,
// keeps in memory what each coordinator and its tasks' agents take there:
// after a restart, nothing shows until the first look. Only the history, off
// unless chosen, is saved, from the same looks (pmUsageHistory.ts).
import { PEAK_SCRIPT } from '../../shared/pm/peaks'
import { MAIN } from '../../shared/pm/coordinator'
import { USAGE_SCRIPT, addSpan, attribute, byLine, coresOf, cpuSince, lookTimes, parseLook, usageTotal, type CpuSpan, type LookProc, type LookTimes } from '../../shared/pm/usage'
import { usageHistoryDays, usageShown, type UsageDetail, type UsageLine } from '../../shared/pm/usageView'
import { coordinatorKey, handledBy } from '../../shared/pm/workspace'
import type { Project } from '../../shared/pm/project'
import type { Task } from '../../shared/pm/run'
import { HerdrError } from './herdr'
import { readSettings } from './settings'
import { exec, runOn, type PmLaunchDeps } from './pmLaunch'
import { raisePeaks } from './pmPeaks'
import type { PmStore } from './pmStore'
import type { UsageRecorder } from './pmUsageHistory'

// A machine online whose look fails keeps its figures this long.
const STALE_MS = 3 * 60_000

interface Terminal { address: string, pid?: number, state?: string, cwd?: string }
// One agent, or (no role) what a task left running; project: whose it is.
type Line = Pick<UsageLine, 'task' | 'role' | 'machine' | 'mb' | 'cores'> & { project: string }
// One machine (its sessions together). at: its last good look; times: its
// processes' then; rings: each line's processor time (lineId).
interface Look { at?: number, times?: LookTimes, rings?: Map<string, CpuSpan[]>, offline?: boolean, lines: Line[], apart: (UsageDetail['apart'][number] & { project: string })[] }
const looks = new Map<string, Look>()
// Coordinators' terminals found ended while their machine answered: once it is offline, those are not running there.
const ended = new Set<string>()
export const forgetUsage = () => { looks.clear(); ended.clear() }

const lineId = (l: Line) => `${l.project} ${l.task ?? ''} ${l.role ?? ''}`

export async function sampleUsage(deps: PmLaunchDeps, now = Date.now(), settings: typeof readSettings = readSettings, history?: Pick<UsageRecorder, 'tick' | 'record'>) {
  const { store } = deps
  const set = await settings()
  // Even when nothing is measured below: what is due gets written, old days go.
  history?.tick(now, usageHistoryDays(set))
  if (!(await store.enabled())) return forgetUsage()
  const shown = usageShown(set)
  if (!shown) forgetUsage()
  const machines = deps.machines()
  const hostOf = (key: string) => machines.find(x => x.key === key)?.baseKey ?? key
  const labelOf = (key: string) => machines.find(x => x.key === key)?.label ?? key
  const members = (host: string) => machines.filter(m => (m.baseKey ?? m.key) === host)
  const runs = await store.runs(), live = runs.filter(r => r.state !== 'ended')
  // The script's output on a machine; null: it could not be run.
  const run = async (host: string, script: string) => {
    const m = members(host).find(x => x.local || x.status === 'online')
    if (!m) return null
    try {
      const r = await exec(deps, runOn(deps, { machine: m.key }), script, [], undefined, 20)
      return r.code === 0 ? r.out : null
    }
    catch { return null }
  }
  const peaks = (host: string, out: string) => raisePeaks(store, live.filter(r => r.worktree && hostOf(r.machine) === host), out)

  if (!shown) {
    await Promise.all([...new Set(live.filter(r => r.worktree).map(r => hostOf(r.machine)))].map(async (host) => {
      const out = await run(host, PEAK_SCRIPT)
      if (out !== null) await peaks(host, out)
    }))
    return
  }

  const [tasks, projects, records] = [await store.tasks(), await store.projects(), await store.coordinators()]
  const taskBy = new Map(tasks.map(t => [t.id, t]))
  const list = await deps.call<{ terminals: Terminal[], machines?: { name: string, state: string }[] }>('terminal.list', { all: true }, 8000).catch(() => null)
  const terms = new Map(list?.terminals.map(t => [t.address, t]))
  const liveTerm = (address: string) => {
    const t = terms.get(address)
    return t && t.state !== 'finished' ? t : undefined
  }
  const offline = (host: string) => !members(host).some(m => m.local || m.status === 'online')
  // Online, but the list does not hold its terminals.
  const cut = (host: string) => members(host).every(m => !m.local && list?.machines && !list.machines.some(x => x.name === m.label && x.state === 'connected'))

  // The project coordinators' stored terminals, on the machine their address names.
  const coordinators = records.flatMap((c) => {
    const p = c.project !== MAIN && c.terminal && coordinatorKey(c.project, projects) === c.project ? projects.find(x => x.key === c.project) : undefined
    if (!p) return []
    const prefix = c.terminal!.slice(0, Math.max(0, c.terminal!.lastIndexOf('/')))
    const key = machines.find(m => (m.local ? !prefix : m.label === prefix))?.key ?? p.machine
    const host = hostOf(key)
    const running = !!liveTerm(c.terminal!)
    if (running) ended.delete(c.terminal!)
    else if (terms.has(c.terminal!) || (list && !offline(host) && !cut(host))) ended.add(c.terminal!)
    return running || (offline(host) && !ended.has(c.terminal!) && c.rested?.terminal !== c.terminal) ? [{ host, terminal: c.terminal!, folder: liveTerm(c.terminal!)?.cwd ?? '', line: { project: p.key, machine: labelOf(key) } as Line }] : []
  })
  const agents = [...coordinators, ...live.flatMap((r) => {
    const task = taskBy.get(r.task)
    return r.terminal && task ? [{ host: hostOf(r.machine), terminal: r.terminal, folder: r.worktree, line: { project: task.project, task: r.task, role: r.role, machine: labelOf(r.machine) } as Line }] : []
  })]
  const hosts = new Set([...live.filter(r => r.worktree || r.terminal).map(r => hostOf(r.machine)), ...coordinators.map(c => c.host)])
  // Without the list, whose terminals live is not known: the lines age as they are.
  if (list) for (const host of [...looks.keys()]) if (!hosts.has(host)) looks.delete(host)

  // Each machine is published as it answers: a slow one holds back no other.
  await Promise.all([...hosts].map(async (host) => {
    const off = offline(host)
    // The agents there, with what was read of each before, and what was left running.
    const carry = () => {
      const prev = looks.get(host)
      const before = new Map(prev?.lines.map(l => [lineId(l), { mb: l.mb, cores: l.cores }]))
      const known = new Map(agents.filter(a => a.host === host && (off || liveTerm(a.terminal))).map(a => [lineId(a.line), { ...a.line, ...before.get(lineId(a.line)) }]))
      looks.set(host, { ...prev, offline: off, lines: [...known.values(), ...(prev?.lines.filter(l => l.task && !l.role) ?? [])], apart: prev?.apart ?? [] })
    }
    if (off) {
      if (list) carry()
      return
    }
    const out = await run(host, USAGE_SCRIPT)
    if (out !== null) await peaks(host, out)
    if (!list) return
    const procs = out === null ? [] : parseLook(out)
    if (!procs.length || cut(host)) return carry()
    const here = agents.filter(a => a.host === host && liveTerm(a.terminal))
    const trees = new Map<string, Task>()
    for (const r of runs) {
      const task = taskBy.get(r.task)
      if (r.worktree && task && hostOf(r.machine) === host) trees.set(r.worktree, task)
    }
    const found = attribute(procs, here.map(a => ({ pid: liveTerm(a.terminal)!.pid ?? 0, term: a.terminal.slice(a.terminal.lastIndexOf('/') + 1), folder: a.folder })), [...trees.keys()])
    const prev = looks.get(host), since = prev?.times && cpuSince(prev.times, procs)
    const sums = new Map<string, Line & { kb: number, secs: number }>()
    const add = (line: Line, own: LookProc[]) => {
      const at = sums.get(lineId(line)) ?? { ...line, kb: 0, secs: 0 }
      for (const p of own) at.kb += p.kb, at.secs += since?.get(p.pid) ?? 0
      sums.set(lineId(line), at)
    }
    here.forEach((a, i) => add(a.line, found.mine[i]!))
    ;[...trees.values()].forEach((task, i) => {
      if (found.left[i]!.length) add({ project: task.project, task: task.id, machine: labelOf(host) }, found.left[i]!)
    })
    const apart = new Map<string, { project: string, name: string, kb: number }>()
    for (const { agent, proc } of found.apart) {
      const { project } = here[agent]!.line, name = proc.comm.split('/').pop()!, id = `${project} ${name}`
      apart.set(id, { project, name, kb: proc.kb + (apart.get(id)?.kb ?? 0) })
    }
    const rings = new Map<string, CpuSpan[]>()
    if (since) for (const [id, { secs }] of sums) rings.set(id, addSpan(prev.rings?.get(id) ?? [], { from: prev.at!, to: now, secs }))
    // A look long after the one before spans a gap: no processor use from it.
    const ms = since && now - prev.at! <= STALE_MS ? now - prev.at! : undefined
    history?.record(now, [...sums].map(([id, l]) => ({ id: l.task ?? l.project, machine: l.machine, kb: l.kb, secs: since ? l.secs : 0 })), ms)
    looks.set(host, {
      at: now,
      times: lookTimes(procs),
      rings,
      lines: [...sums].map(([id, { kb, secs, ...l }]) => ({ ...l, mb: Math.round(kb / 1024), cores: coresOf(rings.get(id) ?? []) })),
      apart: [...apart.values()].map(({ kb, ...a }) => ({ ...a, machine: labelOf(host), mb: Math.round(kb / 1024) })),
    })
  }))
}

// What a coordinator's row and sheet show: its project and, for a workspace, its members'.
function seen(projects: Project[], key: string, now: number) {
  const keys = new Set(handledBy(key, projects).map(p => p.key))
  const lines: UsageLine[] = [], apart = new Map<string, UsageDetail['apart'][number]>()
  for (const look of looks.values()) {
    const fresh = !look.offline && look.at !== undefined && now - look.at <= STALE_MS
    for (const { project, mb, cores, ...l } of look.lines) {
      if (!keys.has(project)) continue
      const read = fresh && mb !== undefined ? { mb, ...(cores === undefined ? {} : { cores }) } : {}
      lines.push({ ...l, ...(look.offline ? { offline: true as const, ...(look.at === undefined ? {} : { seen: look.at }) } : read) })
    }
    if (!fresh) continue
    for (const { project, ...a } of look.apart) {
      if (!keys.has(project)) continue
      const id = `${a.machine} ${a.name}`
      apart.set(id, { ...a, mb: a.mb + (apart.get(id)?.mb ?? 0) })
    }
  }
  return { lines: lines.sort(byLine), apart: [...apart.values()] }
}

export const usageOf = (projects: Project[], key: string, now = Date.now()) => usageTotal(seen(projects, key, now).lines)

// GET /api/pm/usage?project=KEY.
export async function usageDetail(store: PmStore, key: string, now = Date.now()): Promise<UsageDetail> {
  const projects = await store.projects()
  if (!projects.some(p => p.key === key)) throw new HerdrError('not_found', 'Unknown project')
  const titles = new Map((await store.tasks()).map(t => [t.id, t.title]))
  const { lines, apart } = seen(projects, key, now)
  const total = usageTotal(lines)
  return { ...(total ? { total } : {}), lines: lines.map(l => (l.task ? { ...l, title: titles.get(l.task) } : l)), apart }
}
