// Crash recovery (shared/pm/recovery.ts): a task whose agent an incident took
// waits for the engine; every minute, once its cause is gone and its machine
// has room (placement, the account's pace), the engine resumes it through
// startTask (one agent per task), the tasks before it first, one per machine
// and tick. Claude and omp take their conversation up again (--resume); else a
// new agent reads its instructions with a handover note.
import { randomUUID } from 'node:crypto'
import { MAIN } from '../../shared/pm/coordinator'
import { enqueue } from '../../shared/pm/wakes'
import { incidentReasons, toTell } from '../../shared/pm/incidentWake'
import { showIds } from '../../shared/pm/projectKey'
import { isOpen, type Incident } from '../../shared/pm/incident'
import { causeGone, interrupted, interruptedWhy, loginRestartText, resumeOrder, resumeText } from '../../shared/pm/recovery'
import { handoverText } from '../../shared/pm/stop'
import { isThrottleHold } from '../../shared/pm/throttle'
import type { Run, Task } from '../../shared/pm/run'
import { taskWorker } from '../../shared/pm/attempts'
import { machineOn } from './coreCreate'
import { HerdrError } from './herdr'
import { hearsWakes } from './pmCoordinatorRest'
import { limitOf, readAccounts, type IncidentDeps } from './pmIncidents'
import { RoomTaken, exec, startTask, type PmLaunchDeps } from './pmLaunch'
import { killTerminal } from './pmProcs'
import { attemptTerminal } from './pmAttemptWaits'
import { inAttemptWorktree } from './pmAttempts'
import { keptSession, lostNote } from './pmSession'
import { holdStart, paceOf, placeFor } from './pmPlace'
import { forgetMemory } from './pmMemory'
import { coordinatorKey } from '../../shared/pm/workspace'
import { keptHolds, resumedByCore, type KeptTerminal } from '../../shared/pm/programResume'
import { LABEL } from '../../shared/pm/run'
import { load } from './pmStop'

// The task's agent gone with this incident: it waits for the engine's resume,
// or, the same cause again right after one, for the coordinators (told in the incident's wake).
export async function interruptTask(deps: PmLaunchDeps, task: Task, i: Incident, now = Date.now()): Promise<Task> {
  const r = interrupted(task, i, now)
  if (!r.escalate) return deps.store.saveTask(r.task)
  return deps.store.logTask(r.task, 'engine', `not resumed again: the same cause right after a resume; the coordinators are told in incident ${i.id}'s wake`)
}

// Programs whose credentials file wherdr knows (CREDENTIALS below): only their
// renewal can be seen, so only they get a login incident.
const LOGIN_PROGRAMS = ['claude', 'codex']

// A running agent on its login prompt: the open login incident of its
// machine and program takes it (one notice for them all), else a new one.
// false: no incident (the program has no known credentials file, so its renewal
// would never be seen: the task waits for the user like any prompt, and goes on
// when they answer).
export async function loginExpired(deps: PmLaunchDeps, task: Task, run: Run, now = Date.now()) {
  const i = await loginIncident(deps, task, run, now)
  if (!i) return false
  const t = await interruptTask(deps, task, i, now)
  await deps.store.logTask(t, 'engine', `incident ${i.id} on ${i.label}: ${run.program}'s login expired; restarted once the login is renewed`)
  return true
}

// That incident, with this run in it; undefined: as loginExpired's false.
export async function loginIncident(deps: PmLaunchDeps, task: Task, run: Run, now = Date.now()): Promise<Incident | undefined> {
  if (!LOGIN_PROGRAMS.includes(run.program)) return
  const { store } = deps
  const tasks = await store.tasks()
  const i = (await store.incidents()).find(x => x.cause === 'login' && x.machine === run.machine && x.program === run.program && !x.renewed && isOpen(x, tasks))
  const label = deps.machines().find(m => m.key === run.machine)?.label ?? (run.machine || 'this machine')
  if (i) await store.linkIncident(i.id, task.id, run.id)
  return i ?? (await store.addIncidents([{ at: now, machine: run.machine, label, cause: 'login', program: run.program, evidence: [`${task.id} ${run.role}: its terminal shows the login prompt at ${new Date(now).toISOString()}`], tasks: [task.id], runs: [run.id] }]))[0]!
}

// Whether what took an attempt's agent is over (rest: pmAttemptStart.ts), its machine in reach; else what it waits for.
export async function attemptWaitsFor(deps: IncidentDeps, rest: { cause: Incident['cause'], id?: string, at: number }, run: Run, now = Date.now()): Promise<string | undefined> {
  const label = deps.machines().find(m => m.key === run.machine)?.label || run.machine || 'its machine'
  try { machineOn(deps, run.machine) } catch { return `Waits for ${label} (offline)` }
  const limited = rest.cause === 'limit' && !!limitOf(await readAccounts(deps))(run.program, run.machine, now)
  const login = rest.cause === 'login' ? (await deps.store.incidents()).find(i => i.id === rest.id) : undefined
  if (causeGone(rest, { online: true, limited, renewed: login && await renewedAt(deps, login) })) return
  return limited ? `Waits for ${run.program}'s limit to reset on ${label}` : `Waits for a login: ${run.program} on ${label}`
}

// A gone worker herdr-core takes up again by itself (a kept terminal, as resumeInterrupted): where it runs now, or
// 'wait', not there yet. A plain shell where it was goes; undefined: it is started again.
export async function backByCore(deps: IncidentDeps, worker: Run): Promise<string | undefined> {
  const install = await deps.store.install(), terminals = await liveTerminals(deps, install).catch(() => null)
  if (!terminals) return 'wait'
  const live = terminals.filter(t => t.state !== 'finished' && t.labels?.[LABEL.run] === worker.id)
  const kept = live[0]
  if (kept) {
    if (live.length !== 1 || !attemptTerminal(install, { ...worker, terminal: kept.address }, kept) || !inAttemptWorktree(worker, kept)) return 'wait'
    if (kept.address !== worker.terminal) {
      // A moved terminal must not displace a live worker or cross to another machine.
      const host = (address: string) => address.slice(0, address.lastIndexOf('/') + 1)
      if ((worker.terminal && host(kept.address) !== host(worker.terminal))
        || terminals.some(t => t.state !== 'finished' && t.address === worker.terminal)
        || (await deps.store.runs()).some(r => r.id !== worker.id && r.state !== 'ended' && r.terminal === kept.address)) return 'wait'
    }
  }
  const holds = kept && keptHolds(worker, kept)
  if (holds === 'shell') await killTerminal(deps, kept!.address).catch(() => {})
  return holds === 'wait' ? 'wait' : holds === 'agent' ? kept!.address : undefined
}

// The login renewed on the machine: its credentials file changed after the incident (mtime in seconds).
const CREDENTIALS = `case $1 in claude) f="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/.credentials.json";; codex) f="\${CODEX_HOME:-$HOME/.codex}/auth.json";; *) exit 2;; esac
[ -f "$f" ] || exit 1; stat -c %Y "$f" 2>/dev/null || stat -f %m "$f"`
async function renewedAt(deps: PmLaunchDeps, i: Incident): Promise<number | undefined> {
  if (i.renewed) return i.renewed
  let on: string | undefined
  try { on = machineOn(deps, i.machine).on } catch { return }
  const r = await exec(deps, on, CREDENTIALS, [i.program ?? 'claude'], undefined, 10).catch(() => null)
  const at = r?.code === 0 ? Number(r.out) * 1000 : NaN
  if (!(at > i.at)) return
  await deps.store.renewIncident(i.id, at)
  return at
}

// One Incident wake per incident, once no resume of it is under way (busy):
// to the coordinator of each project it hit (a member's: its workspace's), and to the main one with them all;
// only those that run, or that a wake about one of these projects may start.
export async function wakeIncidents(deps: PmLaunchDeps, busy: Set<string>, now = Date.now()) {
  const { store } = deps
  const told = toTell(await store.incidents(), busy, now)
  if (!told.length) return []
  const tasks = await store.tasks(), projects = await store.projects()
  for (const i of told) {
    const hit = [...new Set(i.tasks.map(id => tasks.find(t => t.id === id)?.project).filter((k): k is string => !!k))]
    const by = new Map<string, string[]>()
    for (const k of hit) { const key = coordinatorKey(k, projects); by.set(key, [...by.get(key) ?? [], k]) }
    for (const [key, about] of [...by, [MAIN, [MAIN]] as const]) {
      const hears: string[] = []
      for (const k of about) if (await hearsWakes(store, key, k)) hears.push(k)
      if (!hears.length) continue
      const reasons = showIds(projects, incidentReasons(i, tasks, key === MAIN ? undefined : [...about]))
      await store.saveWakes([enqueue(await store.wakes(), key, reasons, now, randomUUID().replace(/-/g, '').slice(0, 8), false, { kind: 'incident', about: i.id, projects: hears })])
    }
  }
  await store.toldIncidents(told.map(i => i.id), now)
  return told.map(i => i.id)
}

// An unanswered query is not evidence that a kept terminal is gone.
const liveTerminals = (deps: IncidentDeps, install: string) =>
  deps.call<{ terminals: KeptTerminal[] }>('terminal.list', { all: true, labels: { [LABEL.install]: install } }, 8000).then(l => l.terminals)

export async function resumeInterrupted(deps: IncidentDeps, now = Date.now()) {
  const { store } = deps
  const runs = await store.runs(), projects = await store.projects(), machines = new Set<string>(), resumed: string[] = []
  // Incidents with a resume under way this tick: their wake waits for the next one.
  const busy = new Set<string>()
  let accounts: Awaited<ReturnType<typeof readAccounts>> | undefined
  let incidents: Incident[] | undefined
  const renewals: Record<string, number | undefined> = {}
  let live: KeptTerminal[] | undefined, install: string | undefined
  for (const t of resumeOrder(await store.tasks())) {
    const r = t.recovery!
    const worker = taskWorker(runs, t)
    const p = projects.find(x => x.key === t.project)
    // Never started (its first start found the machine out of reach): it starts there once it is back.
    const machine = r.run ? worker?.machine : r.machine
    if ((r.run && !worker) || machine === undefined || !p) continue
    if (machines.has(machine)) { busy.add(r.incident); continue }
    let online = true
    try { machineOn(deps, machine) } catch { online = false }
    const limited = online && !!worker && r.cause === 'limit' && !!limitOf(accounts ??= await readAccounts(deps))(worker.program, machine, now)
    const login = r.cause === 'login' ? (incidents ??= await store.incidents()).find(i => i.id === r.incident) : undefined
    const renewed = login && online ? (renewals[login.id] ??= await renewedAt(deps, login)) : undefined
    if (!causeGone(r, { online, limited, renewed })) continue
    // herdr-core resumed the worker itself (a kept terminal, OSC 7577): its terminal
    // is live again, the engine takes it back and starts no second one. Not a login:
    // that agent never left its terminal.
    let kept: KeptTerminal | undefined
    if (worker && r.run === worker.id && worker.state === 'ended' && r.cause !== 'login') {
      install ??= await store.install()
      live ??= await liveTerminals(deps, install).catch(() => []) ?? []
      kept = resumedByCore(worker, live, install)
    }
    const holds = kept && worker ? keptHolds(worker, kept) : undefined
    // Not respawned yet: a start now would make a second worker beside the one it resumes.
    if (holds === 'wait') { busy.add(r.incident); continue }
    // A plain shell where the worker was: it goes, and the worker starts again below.
    if (kept && holds === 'shell') await killTerminal(deps, kept.address).catch(() => {})
    const back = holds === 'agent' ? kept : undefined
    if (back && worker) {
      await store.saveRun({ ...worker, terminal: back.address, state: 'running', endedBy: undefined })
      const going = await store.saveTask({ ...t, state: 'working', waiting: undefined, held: undefined, run: worker.id, recovery: { ...r, waits: undefined, resumedAt: now } })
      await store.logTask(going, 'engine', `herdr-core resumed its worker after incident ${r.incident}: not started again`)
      resumed.push(t.id)
      continue
    }
    // The agent still sits on its login prompt: it ends; a reviewer starts again as a reviewer.
    const stuck = login && runs.find(x => x.id === r.run)
    if (stuck?.role === 'reviewer') {
      // say: its new reviewer's first message tells it to go on (pmAdvance.ts reviewer).
      await store.saveTask({ ...t, state: 'working', waiting: undefined, recovery: { ...r, waits: undefined, resumedAt: now, say: true } })
      // Imported here: pmWatchdog imports the mechanic, which imports this file.
      await (await import('./pmWatchdog')).restartReview(deps, t.id, 'engine', `the login is renewed (incident ${r.incident}): its reviewer started again`)
        .catch(async (e: Error) => store.logTask((await store.task(t.id))!, 'engine', `could not restart its reviewer after incident ${r.incident}: ${e.message}`))
      busy.add(r.incident)
      resumed.push(t.id)
      continue
    }
    if (stuck && stuck.state !== 'ended') {
      if (stuck.terminal) await killTerminal(deps, stuck.terminal).catch(() => {})
      await store.saveRun({ ...stuck, state: 'ended', endedBy: 'exit' })
    }
    const { waits } = await paceOf(store, p, t, now), placed = await placeFor(deps, t, { waits })
    if ('hold' in placed) {
      if (isThrottleHold(placed.hold) || t.state === 'todo') {
        await holdStart(store, t, 'engine', placed.hold)
        busy.add(r.incident)
      } else if (t.held !== placed.hold) await store.logTask({ ...t, held: placed.hold }, 'engine', `resumes once there is room: ${placed.hold}`)
      continue
    }
    machines.add(placed.machine)
    busy.add(r.incident)
    forgetMemory(placed.machine)
    // Not waiting any more: a failed start is the user's, never tried again in a loop.
    const fresh = await store.saveTask({ ...t, held: undefined, recovery: { ...r, waits: undefined, resumedAt: now } })
    // An attempt leaves it no room there: as it was, for the next tick.
    const again = async (e: Error) => { if (e instanceof RoomTaken) await store.saveTask({ ...t, held: e.message }); throw e }
    if (!r.run || !worker) {
      const res = await startTask(deps, t.id, { on: placed.machine }).catch(again).catch((e: Error) => (e instanceof HerdrError && e.code === 'busy' ? null : store.saveTask({ ...fresh, state: 'waiting', waiting: e.message })))
      if (!res) continue
      // Out of reach again: held by machineHold (its log says so).
      if (res.state !== 'working' && (res.recovery?.waits || res.machineWait)) continue
      await store.logTask((await store.task(t.id))!, 'engine', res.state === 'working' ? `started after incident ${r.incident}: ${r.label} is back` : `could not start after incident ${r.incident}: ${res.waiting ?? ''}`)
      resumed.push(t.id)
      continue
    }
    const { plan } = await load(deps, t.id)
    // After a login incident, one message sets it going again: the resumed conversation's first, else its handover's next step (as tell --fix).
    const said = r.cause === 'login' ? loginRestartText('worker') : undefined
    const kin = worker.program === 'claude' || worker.program === 'omp' ? await keptSession(deps, worker) : {}
    const session = kin.session ? { session: kin.session, text: said ?? resumeText(r, worker.instructions), program: worker.program, agent: worker.agent, model: worker.model } : undefined
    const handover = handoverText({ ...fresh, stopped: { by: 'the engine', why: interruptedWhy(r), at: now } }, plan, worker.branch)
      + (said && !session ? `\nWhat to do now:\n\n${said}\n` : '')
    const res = await startTask(deps, t.id, { handover, ...(session ? { resume: session } : {}) }).catch(again).catch(async (e: Error) => {
      // Started another way meanwhile (the user, the coordinator): nothing to do.
      if (e instanceof HerdrError && e.code === 'busy') return null
      // Its machine out of reach again: not a failed resume, it waits for the engine still (no wake).
      if (e instanceof HerdrError && (e.code === 'unreachable' || e.code === 'offline')) { await store.saveTask({ ...(await store.task(t.id))!, state: 'waiting', waiting: t.waiting, run: t.run, recovery: r }); return null }
      return store.saveTask({ ...(await store.task(t.id))!, state: 'waiting', waiting: e.message })
    })
    if (!res) continue
    // Not taken up when another agent started, or omp refused it: the start's own line says why.
    const took = !!session && (await store.runs()).find(x => x.id === res.run)?.session === session.session
    await store.logTask((await store.task(t.id))!, 'engine', res.state === 'working'
      ? `resumed after incident ${r.incident} (${r.cause})${took ? ', the worker\'s conversation taken up again' : ''}${lostNote(kin.lost)}${said ? `; told it: ${said}` : ''}`
      : `could not resume after incident ${r.incident}: ${res.waiting ?? ''}`)
    resumed.push(t.id)
  }
  return { resumed, busy }
}
