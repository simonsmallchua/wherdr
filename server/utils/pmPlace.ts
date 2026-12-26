// Where a task of a project starts (shared/pm/placement.ts): each allowed
// machine read now (capacity, settings, agents at work, readiness, pace),
// then placeTask picks one or holds the start with each machine's reason.
import { isDeepStrictEqual } from 'node:util'
import { HerdrError } from './herdr'
import { TEMPORARY } from './coreCreate'
import { PAUSED, allowedMachines, isPaused, preferredMachineOf, taskMachine, type Project } from '../../shared/pm/project'
import { machineLine, machineNow, placeTask, waitsForRoom, type Candidate, type Estimate, type MachineView, type Placement } from '../../shared/pm/placement'
import { isThrottleHold, throttleHit, throttleHold, throttleOf } from '../../shared/pm/throttle'
import { DEFAULT_MEMORY } from '../../shared/pm/memory'
import { weightOf, type Weight } from '../../shared/pm/weight'
import { paceWait } from '../../shared/pm/pace'
import type { PaceVerdict } from '../../shared/pm/pacing'
import { mergeStartWait, taskAgents, taskPlan, type Task } from '../../shared/pm/run'
import { agentsMissing } from '../../shared/pm/namedAgents'
import { namedAgents } from './settings'
import { busyNext, busyQueue, coordinatorStartRefusal, holdsSlot, type SlotOf } from '../../shared/pm/autopilot'
import { byBoardOrder } from '../../shared/pm/boardOrder'
import { racingRefusal } from '../../shared/pm/attempts'
import { sameFilesText } from '../../shared/pm/files'
import { showIds, shownTaskId } from '../../shared/pm/projectKey'
import type { PmStore } from './pmStore'
import { coordinatorKey, handledBy, isWorkspace } from '../../shared/pm/workspace'
import { atWork, attemptsOn, machineCapacity, readMemorySettings } from './pmMemory'
import { cachedReadiness, lastReadiness, readiness } from './pmReady'
import { projectPace } from './pmPace'
import { projectEstimates } from './pmPeaks'
import type { PmLaunchDeps } from './pmLaunch'
import type { CoreMachine } from '../../shared/coreState'
import type { MachineInfo } from '../../shared/types'
import type { Template } from '../../shared/pm/workflow'

// The pace of automatic work for a task, per allowed machine (each may use
// another account): the verdict the project's limits see (home's when it goes,
// else the first machine's that goes) and the machines whose account waits,
// which placement skips.
export async function paceOf(store: PmStore, p: Project, task?: Pick<Task, 'type' | 'prefs'>, now = Date.now()) {
  const all = await Promise.all(allowedMachines(p).map(async m => [m, (await projectPace(store, p.key, task, now, false, m))?.verdict] as const))
  const waits: Record<string, string> = {}
  for (const [m, v] of all) if (v && !v.go) waits[m] = `paced: ${paceWait(v)}`
  const verdict: PaceVerdict | undefined = all.find(([m]) => !waits[m])?.[1] ?? all[0]?.[1]
  return { verdict, waits }
}

const anywayLogged = new Set<string>()
// Machines where a task paused for room waits to go on (pmPark.ts resumeParked): a new task starts elsewhere or waits.
export interface RoomWait { task: string, text: string }
export const roomWaits = new Map<string, RoomWait[]>()
// starting: tasks' workers being started count as at work (an attempt's placement).
type PlaceOptions = { asked?: string, waits?: Record<string, string>, weight?: Weight, starting?: boolean }

// The live inventory can be newer than the UI's (e.g. a machine just disconnected).
async function inventory(deps: PmLaunchDeps): Promise<Inventory> {
  const listed = await Promise.resolve().then(() => deps.call<{ machines?: CoreMachine[] }>('machine.list', {}, 3000))
    .then(r => Array.isArray(r?.machines) ? r.machines : null, () => null)
  return { listed, known: deps.machines() }
}
interface Inventory { listed: CoreMachine[] | null, known: MachineInfo[] }
function machineState({ known, listed }: Inventory, key: string) {
  const m = known.find(x => x.key === key)
  const temporary = !!m?.temporary || !!listed?.some(x => x.name === m?.label && x.temporary)
  return { label: m?.label ?? key, temporary, online: !!m && (m.local || (listed ? listed.some(x => x.name === m.label && x.state === 'connected') : m.status === 'online')) }
}

// The same selection policy for a launch and Next; the read-only preview
// won't promise offline fallback to a clone without an exact, fresh check.
async function placementOf(deps: PmLaunchDeps, p: Project, task: Task, { asked, waits = {}, weight, starting }: PlaceOptions,
  read?: { machines: Inventory, template: Template | null, estimates: Record<Weight, Estimate>, now: Date }): Promise<Placement> {
  const fresh = task.machine === undefined && !task.run
  const prefer = fresh ? asked ?? task.startOn : undefined
  const fixed = taskMachine(task, p, asked ?? prefer)
  if ('refused' in fixed) {
    if (asked !== undefined) throw new HerdrError('refused', fixed.refused)
    const hold = `Waits: ${fixed.refused}`
    return prefer !== undefined ? { hold, waitFor: prefer } : { hold }
  }
  const pinned = fresh ? undefined : fixed.machine
  const home = preferredMachineOf(p)
  const t = read ? read.template : await deps.store.workflow(p.key)
  const [settings, machines] = await Promise.all([readMemorySettings(), read?.machines ?? inventory(deps)])
  // The named agents its worker and reviewer use: a machine without one takes nothing.
  const named = await namedAgents(), needed = t ? taskAgents(t, task, named) : []
  const candidates = await Promise.all((pinned === undefined ? allowedMachines(p) : [pinned]).map(async (key): Promise<Candidate> => {
    const { label, online, temporary } = machineState(machines, key)
    const paused = fresh && isPaused(p, key)
    const wait = temporary ? TEMPORARY : paused ? PAUSED : agentsMissing(needed, named, key) ?? waits[key] ?? (fresh ? roomWaits.get(key)?.[0]?.text : undefined)
    // The readiness exemption belongs to the original clone, not the Home preference.
    let notReady = '', unchecked = false
    if (online && fresh && !wait && key !== p.machine) {
      if (read) {
        const cached = cachedReadiness(p.key, t, task, key)
        unchecked = cached === undefined
        notReady = cached ?? lastReadiness(p.key, key) ?? ''
      } else {
        notReady = await readiness(deps, p, t, task, key).catch(e => e instanceof Error && e.message ? e.message : 'the check could not run')
      }
    }
    const [capacity, running] = online ? await Promise.all([machineCapacity(deps, key), atWork(deps.store, key, starting).catch(() => null)]) : [null, undefined] as const
    return {
      key, label, online, wait: wait ?? (notReady ? `not ready (${notReady})` : running === null ? 'could not read agents at work' : undefined),
      settings: settings[key] ?? DEFAULT_MEMORY, capacity, running: running ?? [], unchecked,
    }
  }))
  const w = weight ?? weightOf(t, task).weight
  const estimate = (read?.estimates ?? await projectEstimates(deps.store, p.key))[w]
  const throttle = throttleOf(p)
  const placed = placeTask({ weight: w, estimate, home, pinned, prefer, candidates, strategy: p.placement, offlineFallback: p.offlineFallback, throttle, now: read?.now })
  if ('hold' in placed && placed.waitFor === undefined && placed.best === undefined) {
    // An online Home that fails readiness still gives the user's start the
    // normal launch refusal, unless even that fallback is over the throttle.
    const homeReady = !isPaused(p, home) && candidates.find(c => c.key === home && c.online)
    const fallback = homeReady || candidates.find(c => c.key === fixed.machine && c.online)
    if (fallback) {
      const hit = throttleHit(fallback.capacity, throttle)
      if (hit) return { hold: throttleHold([{ label: fallback.label || 'this host', hit }]), waitFor: fallback.key }
    }
    if (homeReady) return { ...placed, best: home }
  }
  return placed
}

// asked: the machine the user or coordinator named for a new task. waits:
// machines that take nothing now (paceOf). weight: work this start does when
// not the task's usual weight (reviveWeight).
export async function placeFor(deps: PmLaunchDeps, task: Task, opts: PlaceOptions = {}): Promise<Placement> {
  const race = racingRefusal(task)
  if (race) throw new HerdrError('refused', race)
  const p = (await deps.store.projects()).find(x => x.key === task.project)
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  const placed = await placementOf(deps, p, task, opts)
  if ('anyway' in placed && placed.anyway && !anywayLogged.has(task.id)) {
    anywayLogged.add(task.id)
    await deps.store.logTask((await deps.store.task(task.id)) ?? task, 'engine', placed.anyway)
  }
  return placed
}

// No room for this start on that machine because an attempt is there: asked at the launch itself, whatever
// placed it (pmLaunch.ts for every worker, pmAdvance.ts for a reviewer). With no attempt there, never in the way.
export async function besideAttempt(deps: PmLaunchDeps, p: Project, task: Task, machine: string, weight?: Weight): Promise<boolean> {
  if (!await attemptsOn(deps.store, machine)) return false
  const placed = await placementOf(deps, p, { ...task, machine }, { weight })
  return 'hold' in placed ? waitsForRoom(placed.hold) : !!placed.anyway
}

// A path that could already force ordinary room (Continue, reviewer, login retry)
// still waits on the throttle. Off needs no placement read on these paths.
export async function throttleFor(deps: PmLaunchDeps, p: Project, task: Task) {
  if (throttleOf(p) === undefined) return
  const placed = await placementOf(deps, p, task, {})
  if ('hold' in placed && placed.waitFor !== undefined && isThrottleHold(placed.hold))
    return { hold: placed.hold, waitFor: placed.waitFor }
}

// A waitFor hold never reaches startTask; the other results retain manual force.
export const goesTo = (placed: Exclude<Placement, { waitFor: string }>) =>
  'machine' in placed ? { on: placed.machine } : { on: placed.best, short: placed.hold }

// The start remains queued. A user's or file release's retry is already
// authorized (machineWait), whereas a wake still needs to pass its limits.
export async function holdStart(store: PmStore, task: Task, by: string, hold: string, opts: {
  asked?: string, retry?: string, wake?: boolean, anyway?: true, startWait?: Task['startWait'], fromWorking?: true
} = {}) {
  const { asked, retry, wake, anyway, fromWorking } = opts
  const requested = opts.startWait ?? (retry !== undefined && isThrottleHold(hold) ? { kind: 'manual' as const, ...(anyway ? { anyway } : {}) } : undefined)
  const saved = await store.updateTask(task.id, t => {
    if ((t.state === 'working' && !(fromWorking && task.state === 'working')) || t.machine !== task.machine || t.run !== task.run
      || t.step?.at !== task.step?.at || t.step?.since !== task.step?.since || t.step?.done !== task.step?.done || t.stopped?.at !== task.stopped?.at) return null
    // An automatic dispatch planned before the user's queued start must not replace it.
    if (requested?.kind === 'busy' && t.held && t.startWait?.kind !== 'busy') return null
    let startWait = wake && retry === undefined && t.startWait?.kind === 'manual' ? t.startWait : mergeStartWait(t.startWait, requested)
    if (t.parked && startWait?.kind === 'revive' && !startWait.parked) startWait = { ...startWait, parked: true }
    const startOn = asked ?? t.startOn, machineWait = retry ?? t.machineWait, autopilot = wake ? true as const : t.autopilot
    const sameFiles = startWait?.kind === 'manual' && startWait.anyway ? undefined : t.sameFiles
    if (t.state === 'todo' && t.held === hold && t.startOn === startOn && t.machineWait === machineWait && t.autopilot === autopilot
      && t.sameFiles === sameFiles && isDeepStrictEqual(t.startWait, startWait)) return null
    return { ...t, state: 'todo', waiting: undefined, waitKind: undefined, held: hold, startOn, machineWait, autopilot, startWait, sameFiles }
  }, { by, text: hold })
  return saved ?? await store.task(task.id) ?? task
}

// The project's cards use the last readiness check; Next looks up the
// task's own cached check and account pace without running readiness checks.
async function machineViews(deps: PmLaunchDeps, p: Project, now: number, machines: Inventory = { known: deps.machines(), listed: null }): Promise<MachineView[]> {
  const [settings, { waits }] = await Promise.all([readMemorySettings(), paceOf(deps.store, p, undefined, now).catch(() => ({ waits: {} as Record<string, string> }))])
  const homeKey = preferredMachineOf(p), throttle = throttleOf(p)
  return Promise.all(allowedMachines(p).map(async (key) => {
    const { label, online, temporary } = machineState(machines, key)
    const ready = key === p.machine ? '' : lastReadiness(p.key, key)
    const paused = isPaused(p, key), wait = (temporary ? TEMPORARY : undefined) ?? waits[key] ?? roomWaits.get(key)?.[0]?.text ?? (ready ? `not ready (${ready})` : undefined)
    const [capacity, running] = online ? await Promise.all([machineCapacity(deps, key), atWork(deps.store, key).catch(() => null)]) : [null, undefined] as const
    const blocked = wait ?? (running === null ? 'could not read agents at work' : undefined)
    return {
      key, label, online, home: key === homeKey, paused, wait: blocked ?? throttleHit(capacity, throttle)?.text, unchecked: ready === undefined,
      settings: settings[key] ?? DEFAULT_MEMORY, capacity, running: running ?? [],
    }
  }))
}

// `autopilot show`: one line per allowed machine (machineLine).
export async function machineLines(deps: PmLaunchDeps, p: Project, now = Date.now()) {
  const [views, estimates] = await Promise.all([machineViews(deps, p, now), projectEstimates(deps.store, p.key)])
  return views.map(v => machineLine(v, estimates))
}

// The project sheet's Machines view: its strategy, each allowed machine's card
// (machineNow, by the project's learned estimates), and the next to-do task
// with where it would go, or the hold. Placed as startNext places it: with the
// pace of that task's worker account on each machine. why: what keeps it from
// starting by itself: busyNext's reason, or, when only chained, held or
// same-files tasks are left, the first one's wait.
export async function machinesNow(deps: PmLaunchDeps, p: Project, now = Date.now()) {
  const [inventoryNow, projects, all, estimates] = await Promise.all([inventory(deps), deps.store.projects(), deps.store.tasks(), projectEstimates(deps.store, p.key)])
  const tasks = all.filter(x => x.project === p.key), head = busyQueue(tasks)[0]
  const task = head ?? tasks.filter(t => t.kind !== 'feature' && t.state === 'todo' && !t.step?.started).sort(byBoardOrder)[0]
  const shown = (id: string) => shownTaskId(projects, id)
  const date = new Date(now), views = await machineViews(deps, p, now, inventoryNow)
  const machines = views.map(v => machineNow({ ...v, running: v.running.map(r => ({ ...r, ...(r.task ? { task: shown(r.task) } : {}) })) }, estimates, date))
  const strategy = p.placement ?? 'strongest'
  if (!task) return { strategy, machines, next: null }
  const [template, pace] = await Promise.all([deps.store.workflow(p.key), paceOf(deps.store, p, task, now).catch(() => undefined)])
  const weight = weightOf(template, task).weight
  const placed = await placementOf(deps, p, task, { weight, waits: pace?.waits }, { machines: inventoryNow, template, estimates, now: date })
  // A member's limits: its workspace's autopilot, over all its projects' tasks.
  const { ap, all: counted, holds } = await pilotOf(deps.store, projects, p.key), runs = await deps.store.runs()
  const n = head ? busyNext(ap, counted, runs, now, { pace: pace?.verdict, holds }) : undefined
  const why = n ? ('why' in n ? n.why : undefined)
    : task.held || (task.sameFiles ? sameFilesText(task.sameFiles) : coordinatorStartRefusal(ap, task, counted, runs, now, false, { engine: true }) ?? `${task.id} starts after ${task.after}`)
  const on = 'machine' in placed ? machines.find(m => m.key === placed.machine)?.label ?? placed.machine : undefined
  return { strategy, machines, next: showIds(projects, { task: task.id, title: task.title, weight, ...(on !== undefined ? { on } : { hold: 'hold' in placed ? placed.hold : '' }), ...(why ? { why } : {}) }) }
}

// Which tasks of these projects take a tasks-at-once slot (holdsSlot), by their plan.
// The autopilot a project's automatic starts hold to, with the tasks its
// limits count: its own, or a member's workspace's, over all the projects it
// handles (held), and which of their tasks hold a slot. A workspace's own
// tasks (features, no agent) are never started, so left out.
export function pilotOf(store: PmStore, projects: Project[], key: string) {
  const pk = coordinatorKey(key, projects), held = handledBy(pk, projects)
  // Task types and the workflows that give them slots must come from the
  // same side of a rename, including for other members in this workspace.
  return store.readWorkflowSnapshot(async read => {
    const all = (await read.tasks()).filter(t => held.some(x => x.key === t.project && !isWorkspace(x)))
    return { ap: (await read.coordinator(pk))?.autopilot, all, held, holds: await slotsOf(read, held) }
  })
}

export async function slotsOf(store: Pick<PmStore, 'workflow'>, projects: Project[]): Promise<SlotOf> {
  const tpl = new Map(await Promise.all(projects.map(async p => [p.key, { p, t: await store.workflow(p.key).catch(() => null) }] as const)))
  return (task) => {
    const x = tpl.get(task.project)
    return holdsSlot(task, x?.t ? taskPlan(x.t, task, x.p) : undefined)
  }
}
