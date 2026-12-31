// The engine's wakes, every 30 s (server/plugins/pm.ts): reasons are gathered
// (a coordinator step that starts or rechecks, the autopilot's events, its
// interval and fixed times with the health lines, skipped when there is nothing
// to report and nothing to do, nothing it could act on changed, or the worker's account is ahead of its pace) into
// the persisted queue, then each coordinator's queue ticks (shared/pm/wakes.ts): delivery once it is idle and the user is quiet, the
// end of an open wake, a missed ack tried again, then a push to the user. A stopped
// coordinator is started for its wake, and stopped again after it, when the user chose so (pmCoordinatorRest.ts).
import { randomUUID } from 'node:crypto'
import { notificationCopy } from '../../shared/notificationCopy'
import { MAIN, coordinatorBy, coordinatorWake } from '../../shared/pm/coordinator'
import { LOOK_REASON, SKIP_WHY, quietEvents, autopilotEvents, bump, inHours, routinesDue, scheduledWake, sentence, skippedWake, today } from '../../shared/pm/autopilot'
import { projectPace } from './pmPace'
import { currentStep, durationMs, pauseClock, recheckNews } from '../../shared/pm/steps'
import { clockStops } from '../../shared/pm/blocked'
import { taskPlan } from '../../shared/pm/run'
import { taskRun } from '../../shared/pm/attempts'
import { addSkip, enqueue, tickWakes, wakesFor, wakeText, type CoordStatus, type WakeFrom, type WakeSkip } from '../../shared/pm/wakes'
import { healthRepeats, healthSummary, oneSchedule } from '../../shared/pm/health'
import { adoptedSince } from '../../shared/pm/workspaceAdopt'
import { allowedMachines, projectCoordinatorName, type Project } from '../../shared/pm/project'
import type { Run, Task } from '../../shared/pm/run'
import type { Template } from '../../shared/pm/workflow'
import type { CoreAdminDeps } from './coreCreate'
import type { PmStore } from './pmStore'
import { alfredView, noteTurn } from './pmCoordinator'
import { isGone } from './coordinatorFirst'
import { hearsWakes, noteStopped, restCoordinators, startForWake } from './pmCoordinatorRest'
import { pushSend } from './push'
import { projectNotificationAllowed } from './notificationRules'
import { HerdrError } from './herdr'
import { projectOf, showIds } from '../../shared/pm/projectKey'
import { coordinatorKey, handledBy } from '../../shared/pm/workspace'
import { typingInto } from './terminalTurns'
import { answerWake, noticeLines } from './pmReply'
import { tellKeptNotes } from './cardOutcome'

export interface WakeDeps extends CoreAdminDeps { store: PmStore, notify?: (title: string, body: string, project: string, wakeId: string) => Promise<unknown> }
const newId = () => randomUUID().replace(/-/g, '').slice(0, 8)

const pushNotify = async (title: string, body: string, project: string, wakeId: string) =>
  await projectNotificationAllowed(project, 'stuck')
    ? pushSend({ title, body, tag: `pm-wake-${project}`, url: '/#/board', source: { kind: 'wake', key: project, occurrence: wakeId } })
    : 0

// What herdr-core says of the coordinator's terminal; null: unknown this tick.
async function statusOf(deps: WakeDeps, terminal: string | undefined): Promise<CoordStatus | null> {
  if (!terminal) return 'gone'
  try {
    const st = await deps.call<{ state?: string, status?: string | { state?: string } | null }>('terminal.get', { terminal }, 3000)
    if (st?.state === 'finished') return 'gone'
    const s = typeof st?.status === 'string' ? st.status : st?.status?.state
    return s === 'idle' || s === 'done' ? 'idle' : 'working'
  } catch (e) { return isGone(e) ? 'gone' : null }
}

// The project's machines online with no agent at work, by name: the health lines'.
const idleMachines = (deps: WakeDeps, p: Project, runs: Run[]) => {
  const busy = new Set(runs.filter(r => r.state !== 'ended').map(r => r.machine))
  return allowedMachines(p).flatMap((key) => {
    const m = deps.machines().find(x => x.key === key)
    return m?.status === 'online' && !busy.has(key) ? [m.label] : []
  })
}

// Reasons of this tick, per project.
async function gather(deps: WakeDeps, now: number) {
  const { store } = deps
  // One entry per coordinator, source and project they are about: a step check is its own wake, per task and step.
  const reasons: { key: string, about: string, reasons: string[], from: WakeFrom }[] = []
  const add = (key: string, r: string[], from: Omit<WakeFrom, 'projects'>, about = key) => {
    if (!r.length) return
    const e = reasons.find(x => x.key === key && x.about === about && x.from.kind === from.kind && x.from.about === from.about)
    if (!e) return void reasons.push({ key, about, reasons: [...r], from: { ...from, projects: [about] } })
    e.from = { ...e.from, ...from }
    e.reasons.push(...r)
  }
  const projects = await store.projects(), tasks = await store.tasks(), runs = await store.runs()
  // The user answered a task's agent in its session and it has since answered: its coordinator hears it (pmReply.ts).
  for (const task of tasks) await answerWake(store, task, now)
  const templates = new Map<string, Template | null>()
  for (const p of projects) templates.set(p.key, p ? await store.workflow(p.key) : null)
  for (const task of tasks) {
    const t = templates.get(task.project)
    if (!task.step?.started || task.step.done || !t) continue
    const plan = taskPlan(t, task, projects.find(p => p.key === task.project))
    // Its holder cannot work (machine offline, an incident, no room): the step's clock stops.
    const run = taskRun(runs.filter(r => r.state !== 'ended'), task)
    const m = run && deps.machines().find(x => x.key === run.machine)
    // News on the task (its log, its CI, the user's message to the coordinator) resets the recheck's backoff.
    // A member's task: its workspace's coordinator.
    const ck = coordinatorKey(task.project, projects), coord = await store.coordinator(ck)
    const user = Math.max(task.log?.findLast(e => e.by === 'user')?.at ?? 0, coord?.userAt ?? 0)
    const news = { at: Math.max(task.log?.at(-1)?.at ?? 0, user), user, ...(task.ci ? { ci: `${task.ci.head}:${task.ci.red}:${!!task.ci.running}` } : {}) }
    const stepped = recheckNews(plan, pauseClock(task.step, clockStops(task, !!m && !m.local && m.status !== 'online'), now), news, now)
    const w = coordinatorWake(plan, stepped, now)
    if (JSON.stringify(w.state) === JSON.stringify(task.step)) continue
    // No coordinator to hear it: the tick still counts (timeouts), the step start stays to announce.
    const has = await hearsWakes(store, ck, task.project)
    // Saved on the task as it is now: a step the user moved since this tick's
    // read (approved, done) is kept, and this tick's news for it dropped.
    const step0 = JSON.stringify(task.step)
    const saved = await store.updateTask(task.id, cur => JSON.stringify(cur.step) === step0 ? { ...cur, step: has ? w.state : { ...w.state, told: task.step!.told } } : null)
    if (!saved) continue
    const step = currentStep(plan, task.step)
    if (has) add(ck, w.texts.map(x => `${task.id} (${task.title}): ${x}`), { kind: 'step', about: `${task.id} (${step?.id ?? 'step'})` }, task.project)
  }
  // The main coordinator (Alfred) has no autopilot: one saved before is turned off.
  const main = await store.coordinator(MAIN)
  if (main?.autopilot?.on) await store.saveCoordinator({ ...main, autopilot: { ...main.autopilot, on: false } })
  // Each project's autopilot: its own goal, limits, hours and pace.
  for (const p of projects) {
    let c = await store.coordinator(p.key)
    if (!c) continue
    // Routine events off by default: an autopilot saved with the old default events drops them, once.
    if (!c.quiet) c = await store.updateCoordinator(p.key, f => f && { ...f, quiet: true, ...(f.autopilot ? { autopilot: quietEvents(f.autopilot) } : {}) }) ?? c
    // The health check's own interval joins Every, once (oneSchedule).
    // Its first interval counts from the last health check.
    if (!c.oneWake) c = await store.updateCoordinator(p.key, f => f && { ...f, oneWake: true, ranAt: f.ranAt ?? f.health?.at ?? now, ...(f.autopilot ? { autopilot: oneSchedule(f.autopilot) } : {}) }) ?? c
    // A workspace's: its members' tasks too (their events, health lines and limits).
    const held = handledBy(p.key, projects), ap = c.autopilot, mine = tasks.filter(x => held.some(y => y.key === x.project))
    const ev = autopilotEvents(ap ?? { on: false, goal: '', events: [], perDay: 0, atOnce: 0 }, mine, c.seen ?? {}, { key: p.key, by: coordinatorBy(p.key) })
    // Its schedule is its own; an event, its task's project's (a member may have its own choice).
    const hears = await hearsWakes(store, p.key), awake = !!ap?.on && inHours(ap.hours, new Date(now)), on = awake && hears
    // The first look only notes where tasks stand. Each wake not sent is noted (autopilot show).
    const skips: WakeSkip[] = []
    if (awake && c.seen) {
      for (const [i, r] of ev.reasons.entries()) if (hears || await hearsWakes(store, p.key, ev.projects[i])) add(p.key, [r], { kind: 'autopilot' }, ev.projects[i])
      if (hears) skips.push(...ev.skipped.map(why => ({ at: now, what: 'question' as const, why })))
    }
    const due = on && ap!.every && now - (c.ranAt ?? 0) >= durationMs(ap!.every)
    // Routines: a slot missed while the coordinator was not running wakes it once.
    const ran = { ...(c.atRan ? { at: c.atRan } : {}), ...c.routineRan }
    const routines = hears ? routinesDue(ap, ran, now) : { wake: [], ran }
    const ranChanged = JSON.stringify(routines.ran) !== JSON.stringify(c.routineRan ?? {})
    const goal = `Your goal: ${sentence(ap?.goal || '(none set)')} Run \`wherdr pm autopilot show\` for what is left of today's limits.`
    // The health lines since the last slot: the first look only notes where
    // tasks stand; off (or outside the hours), they start over once back on.
    const slot = due || routines.wake.length > 0
    const lines = slot && c.health ? healthSummary(mine, c.health.seen, now, idleMachines(deps, p, runs), adoptedSince(await store.projectLog(p.key), c.health.at)) : []
    // A line not in the last ones sent (or 12 h since) sends the wake whatever the rest.
    const report = lines.length > 0 && !healthRepeats(lines, c.health?.sent, now)
    // Nothing to report and nothing to do, or the worker's account ahead of its
    // pace: the slot counts as run, the paid turn is saved. The pace is read only for a wake that would go.
    let kind = due ? scheduledWake(ap!, mine, c.woke ?? {}, c.userAt, today(c.lookAdded, now)) : null
    if (kind === 'send' || kind === 'look') kind = scheduledWake(ap!, mine, c.woke ?? {}, c.userAt, today(c.lookAdded, now), (await projectPace(store, p.key, undefined, now))?.verdict)
    const skip = skippedWake(kind) && !report
    if (skip) skips.push({ at: now, what: 'autopilot', why: `Scheduled wake: ${SKIP_WHY[kind as keyof typeof SKIP_WHY]}${lines.length ? ', the health lines as the last ones sent' : ''}` })
    if (kind && !skip) add(p.key, [`Scheduled wake (every ${ap!.every}). ${kind === 'look' ? `${LOOK_REASON} ` : ''}${goal}`, ...lines], { kind: 'autopilot', scheduled: true })
    // Routines: their own goal, whatever is left to do; held only by the worker's pace.
    const paced = routines.wake.length > 0 && (await projectPace(store, p.key, undefined, now))?.verdict.go === false
    if (paced) skips.push({ at: now, what: 'autopilot', why: `Routine: ${SKIP_WHY.paced}` })
    const routineSent = routines.wake.length > 0 && !paced
    if (routineSent) add(p.key, [...routines.wake.map(r => `Routine: ${sentence(r.goal || ap!.goal || '(none set)')}`), ...(kind && !skip ? [] : lines)], { kind: 'autopilot', scheduled: true })
    const sent = ((kind && !skip) || routineSent) && lines.length ? { lines, at: now } : c.health?.sent
    const health = on && (!c.health || slot) ? { health: { at: now, seen: ev.seen, ...(sent ? { sent } : {}) } } : !on && c.health ? { health: undefined } : null
    const woke = reasons.some(x => x.key === p.key)
    const noted = (old: WakeSkip[] | undefined) => skips.reduce((list, x) => addSkip(list, x) ?? list, old)
    if (due || ranChanged || woke || health || noted(c.skips) !== c.skips || JSON.stringify(ev.seen) !== JSON.stringify(c.seen ?? null)) {
      // On the record as it is now: the user may have stopped it or written to it since this read.
      await store.updateCoordinator(p.key, f => f && {
        ...f, seen: ev.seen, ...(due ? { ranAt: now } : {}), ...(ranChanged ? { routineRan: routines.ran, atRan: undefined } : {}), ...health,
        ...(woke ? { woke: { at: now, seen: ev.seen } } : {}),
        ...(skip ? { skipped: bump(f.skipped, now) } : {}),
        ...(skips.length ? { skips: noted(f.skips) } : {}),
      })
    }
  }
  // Task ids as the user sees them (CMP-9, not its fixed CP-9).
  return reasons.map(x => ({ ...x, reasons: showIds(projects, x.reasons) }))
}

// The user's "run now": queued at once, delivered at the next idle moment,
// whatever wake is still open.
export async function runNow(deps: WakeDeps, key: string, now = Date.now()) {
  const c = await deps.store.coordinator(key)
  if (!c || !(await hearsWakes(deps.store, key))) throw new HerdrError('not_found', 'The coordinator is not running: start it first')
  const goal = c.autopilot?.goal ? ` Your goal: ${sentence(c.autopilot.goal)}` : ''
  const w = enqueue(await deps.store.wakes(), key, [`The user asked you to run now.${goal}`], now, newId(), true)
  await deps.store.saveWakes([w])
  return wakeTick(deps, now)
}

export async function wakeTick(deps: WakeDeps, now = Date.now()) {
  const { store } = deps
  // Alfred's too, with project management off.
  await tellKeptNotes(deps)
  if (!(await store.enabled())) return []
  await noteStopped(deps, now)
  const reasons = await gather(deps, now)
  // Those of several projects join one wake: each reads the queue the one before left.
  const queue = new Map((await store.wakes()).map(w => [w.id, w])), fresh = new Set<string>()
  for (const r of reasons) {
    const w = enqueue([...queue.values()], r.key, r.reasons, now, newId(), false, r.from)
    queue.set(w.id, w)
    fresh.add(w.id)
  }
  if (fresh.size) await store.saveWakes([...fresh].map(id => queue.get(id)!))
  const sent: string[] = [], projects = await store.projects()
  for (const key of new Set((await store.wakes()).filter(w => !w.ackedAt && w.ended !== 'unanswered' && w.ended !== 'merged').map(w => w.coordinator))) {
    const c = await store.coordinator(key)
    // A message being typed into it now (the user's, see terminalTurns.ts): not
    // idle, so the wake is not queued behind it and taken by Claude in the same turn.
    const status = c?.terminal && typingInto(c.terminal) ? 'working' : await statusOf(deps, c?.terminal)
    if (!status) continue
    if (status === 'gone' && c && await startForWake(deps, c, now)) continue
    // Read now: a start (another coordinator's, or its own that failed) takes a while, and reasons join meanwhile.
    const r = tickWakes(await store.wakes(), key, { status, lastUserAt: c?.userAt, now })
    if (r.deliver) {
      await noteTurn(store, key, 'wake', undefined, r.deliver.reasons.some(x => x.includes(LOOK_REASON)))
      // Other coordinators' actions on this project since its last wake (reach.ts), said once.
      const visits = c?.visits ?? [], last = visits.at(-1)?.at ?? 0
      // What the user did on its tasks elsewhere than through it (an agent's session, a step button, Mark done) not said yet (pmReply.ts): up to ten, each once.
      const { lines: user, ids } = noticeLines(await store.replies(key)), said = new Set(ids)
      const told = visits.length || user.length ? { ...r.deliver, reasons: [...r.deliver.reasons, ...user, ...(visits.length ? [`Other coordinators acted on your project since your last wake (each action is in its task's or the project's log): ${visits.map(v => `${v.by}: ${v.what}`).join('; ')}.`] : [])] } : r.deliver
      try {
        await deps.call('terminal.send', { terminal: c!.terminal, text: showIds(projects, wakeText(told, key !== MAIN && !!c?.autopilot?.on)) }, 30000)
        // Sent: drops what it said, as it is now (a reply recorded meanwhile stays).
        if (last) await store.updateCoordinator(key, f => f && ({ ...f, visits: f.visits?.filter(v => v.at > last) }))
        if (said.size) await store.updateReplies(key, list => list.filter(e => !said.has(e.id)))
      }
      catch { r.changed.splice(r.changed.indexOf(r.deliver), 1, { ...r.deliver, deliveredAt: undefined, tries: r.deliver.tries - 1 }) }
    }
    await store.saveWakes(r.changed)
    if (r.deliver && r.changed.some(w => w.id === r.deliver!.id && w.deliveredAt)) sent.push(key)
    if (r.notify) {
      const project = projectOf(projects, key)
      const subject = project ? projectCoordinatorName(project) : key === MAIN
        ? (await alfredView({ store }).catch(() => null))?.name ?? 'Alfred'
        : `${key} coordinator`
      const reason = showIds(projects, r.notify.reasons[0] ?? '')
      const copy = notificationCopy('unanswered', subject, undefined, reason)
      await (deps.notify ?? pushNotify)(copy.title, copy.body, key, r.notify.id).catch(() => {})
    }
  }
  await restCoordinators(deps, now)
  return sent
}

// The task's coordinators whose autopilot wakes them for stuck tasks, woken with why; who was woken.
// A member's task: its workspace's coordinator, the wake's first line naming the task.
export async function wakeCoordinators(deps: { store: PmStore }, task: Pick<Task, 'project' | 'id'>, why: string, now: number) {
  const { store } = deps, projects = await store.projects()
  const own = coordinatorKey(task.project, projects), member = own !== task.project
  const shownId = showIds(projects, task.id), text = member && !showIds(projects, why).startsWith(shownId) ? `${task.id}: ${why}` : why
  const coords = new Map([[own, await store.coordinator(own)], [MAIN, await store.coordinator(MAIN)]])
  const hears = await hearsWakes(store, own, task.project)
  const keys = wakesFor([own, MAIN], (k) => { const c = coords.get(k); return c ? { ...c, hears: k === own && hears } : undefined }, now)
  for (const key of keys) await store.saveWakes([enqueue(await store.wakes(), key, [text], now, newId(), false, { kind: 'engine', ...(key === own ? { projects: [task.project] } : {}) })])
  return keys.map(k => (k === MAIN ? 'the main coordinator' : member ? 'the workspace\'s coordinator' : 'the project\'s coordinator'))
}
