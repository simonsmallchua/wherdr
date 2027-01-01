// The board's data, and the user's button on a step that waits for them.
import { boardColumns, cardOf, goesWhenDone, shownTexts, type Board, type BoardMachine, type BoardProject, type Card, type Waiter } from '../../shared/pm/board'
import { afterIds, mergeAfterIds } from '../../shared/pm/advance'
import { SUMMARY_VERSION, summaryCard, summaryProject, type BoardSummary, type SummaryCards } from '../../shared/pm/boardSummary'
import { initialState, onEvent, planSteps, reviewedCommit, reworkSince, waitsToMerge, type PlannedStep, type StepEvent } from '../../shared/pm/steps'
import { endsMerged, taskGuards, type ActionResult } from '../../shared/pm/actions'
import type { MergeBy, Template } from '../../shared/pm/workflow'
import { addShot, isImage, needsShots, POINTED_SHOTS, SHOT_FILE_RE, SHOT_TOKEN_HEADER, SHOT_TYPES, shotUrl, type Shot } from '../../shared/pm/shots'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { linkedMerge, taskPlan, type Run, type Task } from '../../shared/pm/run'
import { taskWorker } from '../../shared/pm/attempts'
import { boardOrder } from '../../shared/pm/boardOrder'
import { parseStatusBlock, prView } from '../../shared/statusBlock'
import { weightOf, weightText } from '../../shared/pm/weight'
import { allowedMachines, isPaused, type Project } from '../../shared/pm/project'
import { canTakeUp } from '../../shared/pm/park'
import { moveRefusal, type CardMove } from '../../shared/pm/move'
import { FEATURE, isWorkspace } from '../../shared/pm/workspace'
import type { MachineInfo } from '../../shared/types'
import { lastReadiness } from './pmReady'
import { projectOf, showIds, shownTaskId } from '../../shared/pm/projectKey'
import { commitMessageFor } from '../../shared/pm/branchName'
import { taskAgents, type TaskAgent } from '../../shared/pm/taskAgents'
import { CHOICES, type Choice } from '../../shared/pm/verdict'
import { tellTarget } from '../../shared/pm/coordinator'
import { actionShell, dropMergedBranch, runAction } from './pmActions'
import { thrownReason } from '../../shared/pm/refusal'
import type { CoreAdminDeps } from './coreCreate'
import { runOn, wherdrBase } from './pmLaunch'
import { HerdrError } from './herdr'
import { localMachineLabel } from './machines'
import { Holds, type Release } from './pmHold'
import { noteTaskError } from './pmSentinel'
import { wakeCoordinators } from './pmWakes'
import { mergeAfterWake, mergeHold, mergeWaits } from '../../shared/pm/mergeQueue'
import type { PmStore, PmTrayReads } from './pmStore'
import { dismiss, hideOf, readHidden, show as showHidden, snooze, snoozeEnd, writeHidden } from '../../shared/pm/reviewHide'
import { patchSettings, readSettings } from './settings'
import { archiveDays, archiveDue, archivedMatch, archivedText, doneAt } from '../../shared/pm/archive'
import { stallOccurrence } from '../../shared/pm/blocked'
import { decisionOccurrence, taskDecisions } from '../../shared/pm/decisions'

const planOf = (t: Template | null, task: Task, p?: Project) => (t ? taskPlan(t, task, p) : [])

type BoardReads = Pick<PmTrayReads, 'projects' | 'workflow' | 'runs' | 'tasks'>

// only: the projects whose workflow is read (all by default).
async function templatesOf(read: Pick<BoardReads, 'workflow'>, projects: Project[], only?: Set<string>) {
  return new Map(await Promise.all(projects.filter(p => !only || only.has(p.key)).map(async p => [p.key, await read.workflow(p.key)] as const)))
}

interface BoardPlans { projects: Project[], templates: Map<string, Template | null>, runs: Run[] }
// pick: the projects whose tasks and workflow are read, chosen from all of them (all by default).
async function readBoardRecords(read: BoardReads, pick?: (projects: Project[]) => Set<string>) {
  const projects = await read.projects(), keys = pick?.(projects)
  const [templates, tasks, runs] = await Promise.all([templatesOf(read, projects, keys), read.tasks(), read.runs()])
  return { projects, keys, templates, tasks: keys ? tasks.filter(t => keys.has(t.project)) : tasks, runs }
}
const boardRecords = (store: PmStore, pick?: (projects: Project[]) => Set<string>) => store.readWorkflowSnapshot(read => readBoardRecords(read, pick))

// What the mechanic last read of each task's PR (prNow), for the cards' status
// line. In memory: read again within a minute of a restart.
export const prSeen = new Map<string, string>()
const withPr = (c: Card): Card => (prSeen.has(c.id) ? { ...c, prNow: prSeen.get(c.id)! } : c)

const machinesOf = (p: Project, known: MachineInfo[]): BoardMachine[] => allowedMachines(p).map((key) => {
  const m = known.find(x => x.key === key), unready = key === p.machine ? undefined : lastReadiness(p.key, key)
  return { key, label: m?.label ?? key, online: !!m && (m.local || m.status === 'online'), ...(unready !== undefined ? { unready } : {}) }
})

// Where the user may move a started task, or why not now (shared/pm/move.ts).
function moveOf(task: Task, plan: PlannedStep[], p: Project | undefined, runs: Run[], known: MachineInfo[]): CardMove | undefined {
  if (!p || task.kind === 'feature' || !task.step?.started || task.step.done) return
  const worker = taskWorker(runs, task)
  if (!worker) return
  // Its own machine may be allowed no more: the one left is still offered.
  const to = machinesOf(p, known).filter(m => m.key !== worker.machine && !isPaused(p, m.key))
  if (!to.length) return
  const refused = moveRefusal(task, plan[task.step.at], worker, !!worker.terminal && worker.state !== 'ended')
  const from = known.find(m => m.key === worker.machine)?.label ?? (worker.machine || localMachineLabel())
  return { from, to, ...(canTakeUp(worker) ? {} : { fresh: true as const }), ...(refused ? { refused } : {}), ...(task.move?.failed ? { failed: `${task.move.toLabel}: ${task.move.failed}` } : {}) }
}

// The cards of these tasks, as the board shows them.
function cardsOf({ projects, templates, runs: all }: BoardPlans, tasks: Task[], known: MachineInfo[]): Card[] {
  const runsOf = new Map<string, Run[]>()
  for (const task of tasks) runsOf.set(task.id, [])
  for (const run of all) runsOf.get(run.task)?.push(run)
  const projectAt = new Map<string, Project>()
  for (const p of projects) if (!projectAt.has(p.key)) projectAt.set(p.key, p)
  return tasks.map((task) => {
    const p = projectAt.get(task.project), runs = runsOf.get(task.id)!
    // A project with several machines: the card names the one its task went to.
    const on = task.machine !== undefined && p && allowedMachines(p).length > 1 ? known.find(m => m.key === task.machine)?.label ?? (task.machine || localMachineLabel()) : undefined
    const plan = planOf(templates.get(task.project) ?? null, task, p), move = moveOf(task, plan, p, runs, known)
    const card = shownTexts(projects, cardOf(task, plan, runs))
    const stall = task.stall
    const stallView = stall && card.stall && stall.cause === card.stall.cause && stall.since === card.stall.since ? stallOccurrence(task, stall) : undefined
    const tick = task.planTick
    const planUpdate = tick && (tick.skipped !== undefined || tick.ticked?.length === 0) ? { at: tick.at, ...(tick.skipped ? { skipped: showIds(projects, tick.skipped) } : {}) } : undefined
    const decisions = task.stopped || task.state === 'waiting' || card.state?.yourTurn ? taskDecisions(card, task) : undefined
    return withPr({
      ...card, shown: shownTaskId(projects, task.id),
      ...(move ? { move: showIds(projects, move) } : {}),
      ...(p?.color ? { color: p.color } : {}), ...(on ? { machine: on } : {}),
      ...(task.sameFiles && task.state === 'todo' ? { sameFiles: shownTaskId(projects, task.sameFiles) } : {}),
      ...(stallView ? { stallView } : {}), ...(planUpdate ? { planUpdate } : {}),
      ...(decisions?.length ? { decisionViews: Object.fromEntries(decisions.map(d => [d.group, decisionOccurrence(d)])) } : {}),
    })
  })
}

// The cards as every list shows them: with what the user snoozed or dismissed (Card.hidden).
const listedCards = async (cards: Card[]) => hiddenCards(cards, readHidden((await readSettings()).reviewHidden))
// The cards of the live tasks (not done, not archived: only they can wait for the user), as the board has
// them, for the counts that must agree with Tasks to review: the coordinators' workspace rows, so none
// without a workspace. The tasks are the caller's; the projects' workflows and the runs are read together.
export const countedCards = async (store: PmStore, projects: Pick<Project, 'kind'>[], tasks: Task[]) => {
  if (!projects.some(isWorkspace)) return []
  const live = tasks.filter(t => !t.archived && !t.step?.done), only = new Set(live.map(t => t.project))
  const plans = await store.readWorkflowSnapshot(async (read) => {
    const all = await read.projects()
    const [templates, runs] = await Promise.all([templatesOf(read, all, only), store.runs()])
    return { projects: all, templates, runs }
  })
  return listedCards(cardsOf(plans, live, []))
}

// The tasks the board lists, in its order: those not done in board order, then the done ones not archived, newest done first.
const boardTasks = (all: Task[]) => [...all.filter(t => !t.step?.done), ...all.filter(t => t.step?.done && !t.archived).sort((a, b) => doneAt(b) - doneAt(a))]
const archivedPer = (all: Task[]) => {
  const archived: Record<string, number> = {}
  for (const t of all) if (t.archived) archived[t.project] = (archived[t.project] ?? 0) + 1
  return archived
}

// A project as the board describes it: its columns, task types and machines.
function boardProject(p: Project, t: Template | null | undefined, known: MachineInfo[]): BoardProject {
  const machines = allowedMachines(p).length > 1 ? machinesOf(p, known) : undefined
  const plans = t ? Object.keys(t.taskTypes).map(type => ({ id: type, steps: planSteps(t, { type }, p.base) })) : []
  return { key: p.key, ...(p.kind ? { kind: p.kind } : {}), ...(p.workspace ? { workspace: p.workspace } : {}), ...(p.base ? { base: p.base } : {}), ...(p.label ? { label: p.label } : {}), ...(p.aliases ? { aliases: p.aliases } : {}), ...(p.color ? { color: p.color } : {}), name: p.name, columns: boardColumns(plans.map(x => x.steps)), types: isWorkspace(p) ? [{ id: FEATURE, plan: '' }] : plans.map(x => ({ id: x.id, plan: x.steps.map(s => s.id).join(' → '), weight: weightText(weightOf(t, { type: x.id })) })), ...(machines ? { machines } : {}) }
}

// The board's decision inputs, read under the caller's snapshot.
export async function decisionBoard(read: BoardReads) {
  const records = await readBoardRecords(read), { projects, tasks } = records
  return { projects, tasks, cards: await listedCards(cardsOf(records, boardTasks(boardOrder(tasks)), [])) }
}

// known: the machines wherdr knows, to name those a project allows.
// Archived tasks stay off it: only their count per project.
export async function board(store: PmStore, known: MachineInfo[] = []): Promise<Board> {
  const records = await boardRecords(store), { projects, templates } = records, all = boardOrder(records.tasks)
  return {
    projects: projects.map(p => boardProject(p, templates.get(p.key), known)),
    // Done ones last, newest done first; the others in board order.
    cards: await listedCards(cardsOf(records, boardTasks(all), known)),
    archived: archivedPer(all),
  }
}

// GET /api/pm/board?view=summary&projects=A,B: the board's cards of these projects (all when none named) without
// what only a sheet needs (boardSummary.ts), in the board's own order, the same cards the full board lists:
// the projects are chosen before any card is built, so a small filter costs a small share of the board.
// A name that is no project of this wherdr is refused, never read as an empty project.
// part: only the active cards (no done one is built) or only the done ones; archived tasks are only counted.
export async function boardSummary(store: PmStore, known: MachineInfo[] = [], names?: string[], part?: SummaryCards): Promise<BoardSummary> {
  const readAt = Date.now()
  // Only a filter narrows the tasks: with none, the board's own list, a removed project's retained tasks included.
  const records = await boardRecords(store, names && ((projects) => new Set(names.map((n) => {
    const p = projectOf(projects, n)
    if (!p) throw new HerdrError('bad_input', `projects: unknown project ${n}`)
    return p.key
  }))))
  const { projects, templates } = records, keys = records.keys ?? new Set(projects.map(p => p.key)), all = boardOrder(records.tasks)
  // Tasks to handle lists nothing while project management is off: no card waits for the user then.
  const on = await store.enabled()
  return {
    v: SUMMARY_VERSION, readAt,
    projects: projects.filter(p => keys.has(p.key)).map(p => summaryProject(boardProject(p, templates.get(p.key), known))),
    cards: (await listedCards(cardsOf(records, boardTasks(all).filter(t => !part || (part === 'done') === !!t.step?.done), known))).map(c => summaryCard(c, on)),
    archived: archivedPer(all),
  }
}

// Mark done only needs the dependency graph, not workflows, agents or proofs.
export async function waitingForTask(store: Pick<PmStore, 'tasks'>, id: string) {
  const tasks = boardTasks(boardOrder(await store.tasks()))
  return goesWhenDone(id, tasks.map((t): Waiter => ({
    id: t.id, phase: t.step?.done ? 'done' : 'todo', state: t.step, stopped: t.stopped,
    after: t.after ? afterIds(t) : undefined, mergeAfter: t.mergeAfter ? mergeAfterIds(t) : undefined,
  })))
}

// A PR number is project-local. Match links (including step proofs) in board
// order, but only build candidate cards and return just the status line.
export async function prStatus(store: PmStore, arg: string) {
  const refs = parseStatusBlock(`status pr:${arg}`)
  if (refs?.length !== 1 || refs[0]!.arg !== arg) return null
  const [key, number] = arg.split('#') as [string, string]
  const records = await boardRecords(store, projects => new Set([projectOf(projects, key)?.key ?? key.toUpperCase()]))
  const project = [...records.keys!][0]!
  const needle = `/${number}`
  const matches = records.tasks.filter(t => t.links?.some(l => l.url.includes(needle))
    || Object.values(t.step?.proofs ?? {}).some(p => p.link?.includes(needle)))
  const view = prView(cardsOf(records, boardTasks(boardOrder(matches)), []), `${project}#${number}`)
  return view && { ...view, title: `PR ${arg.toUpperCase()}` }
}

// GET /api/pm/archived: the archived tasks of these projects (all when none
// named), newest archived first, matching the search, a page at a time.
export const ARCHIVED_PAGE = 30
export async function archivedCards(store: PmStore, known: MachineInfo[], q: { projects?: string[], search?: string, offset?: number }) {
  const records = await boardRecords(store), { projects } = records
  const tasks = records.tasks.filter(t => t.archived && (!q.projects?.length || q.projects.includes(t.project)))
    .sort((a, b) => b.archived! - a.archived!)
  const found = cardsOf(records, tasks, known).filter(c => archivedMatch({ ...c, shown: shownTaskId(projects, c.id) }, q.search ?? ''))
  const at = Math.max(0, Math.floor(q.offset ?? 0))
  return { cards: found.slice(at, at + ARCHIVED_PAGE), total: found.length }
}

// One task's card by any key it had, archived or not: a link, a notification or
// a chat's task card opens an archived task, which the board leaves out. null: unknown.
export async function cardById(store: PmStore, known: MachineInfo[], id: unknown) {
  return store.readWorkflowSnapshot(async (read) => {
    const task = await read.task(id)
    if (!task) return { card: null }
    const [projects, template, runs] = await Promise.all([read.projects(), read.workflow(task.project), store.runs()])
    return { card: cardsOf({ projects, templates: new Map([[task.project, template]]), runs }, [task], known)[0]! }
  })
}

// Brings an archived task back to Done; its delay runs again from now.
export async function unarchiveTask(store: PmStore, id: unknown) {
  const task = await store.task(id)
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  if (!task.archived) throw new HerdrError('refused', `${task.id} is not archived`)
  return store.logTask({ ...task, archived: undefined, unarchived: Date.now() }, 'user', 'unarchived: back in Done')
}

// The engine's pass: archives each done task past its project's delay, once at
// start (older done tasks too) then with the other periodic sweeps. A feature's
// sub-task waits for its feature to be closed: its card counts it (featureCard.ts).
export async function archiveDone(store: Pick<PmStore, 'projects' | 'tasks' | 'logTask'>, now = Date.now()) {
  const projects = await store.projects(), tasks = await store.tasks()
  const open = new Set(tasks.filter(t => t.kind === 'feature' && !t.closed).map(t => t.id))
  for (const t of tasks) {
    if (t.feature && open.has(t.feature)) continue
    const days = archiveDays(projects.find(p => p.key === t.project))
    if (archiveDue(t, days, now)) await store.logTask({ ...t, archived: now }, 'engine', archivedText(days))
  }
}

// The running agents of tasks, by herdr-core address: their task and role (sidebar rows).
export async function boardAgents(store: PmStore, now = Date.now()): Promise<Record<string, TaskAgent>> {
  if (!await store.enabled()) return {}
  const { projects, templates, tasks, runs } = await boardRecords(store)
  return taskAgents(tasks, runs, t => planOf(templates.get(t.project) ?? null, t, projects.find(p => p.key === t.project)), id => shownTaskId(projects, id), now)
}

// The step's userLabel button: the same 'user' event as "it is merged" said
// by the user. A step with an action (git.verify-merged) runs it at once,
// started by the user, and its result moves the task on or back to Your turn.
// userSaid: the user's own words (step done --user-said): they end the step even
// when its verify-merged check disagrees, whose answer the log keeps as a warning.
export const userStep = (deps: CoreAdminDeps & { store: PmStore }, id: unknown, userSaid = false) => stepAction(deps, id, 'user', userSaid)

// by 'engine': a failed action tried again, or one entered and not run yet
// (a merge the branch rule gives the engine); its guard is checked again.
// Tasks whose engine action runs now: one at a time (the user's gesture, the
// engine's pass). Its hold is freed when it ends, or after 30 minutes, logged
// (pmHold.ts): an action that never ends cannot hold its task forever.
export const ACTION_LIMIT_MS = 30 * 60_000
const running = new Holds('step action of', ACTION_LIMIT_MS)
// A step action of this task runs now in this process (its `acting` is not stale).
export const actionRunning = (id: string) => running.has(id)
// held: the hold startAction took already.
export async function stepAction(deps: CoreAdminDeps & { store: PmStore }, id: unknown, by: MergeBy, userSaid = false, held?: Release): Promise<Task> {
  const { store } = deps
  let release = held
  try {
    const { task, p, t } = await store.taskWorkflow(id)
    if (!task) throw new HerdrError('not_found', 'Unknown task')
    if (task.state === 'todo' && task.step?.started && task.held) return task
    if (task.stopped) throw new HerdrError('refused', 'The task is stopped: continue it first')
    // A reported problem that blocks the merge: no step action, the engine's neither.
    if (task.report?.block) { if (by === 'user') throw new HerdrError('refused', 'A problem you reported blocks the merge: withdraw it, or wait for the coordinator'); return task }
    release ??= running.take(task.id, by === 'user' ? 'the user\'s step action' : 'the engine\'s step action')
    if (!release) throw new HerdrError('busy', 'Already checking')
    if (!p || !t) throw new HerdrError('not_found', 'The project has no template')
    return await stepActionOf(deps, task, p, t, by, userSaid, release.lost)
  } finally { release?.() }
}

// The engine's passes start a task's step action and go on, never waiting for
// it: it saves and logs its result when it ends (stepActionOf), and the next
// pass reads it. false: one runs already. failed: its error, after the pass
// went on (logged on the task by default).
const started = new Set<Promise<unknown>>()
export function startAction(deps: CoreAdminDeps & { store: PmStore }, id: string, failed?: (e: Error) => unknown): boolean {
  const release = running.take(id, 'the engine\'s step action')
  if (!release) return false
  const p = stepAction(deps, id, 'engine', false, release).catch((e: Error) => (failed ?? (x => noteTaskError(deps.store, id, x)))(e))
  started.add(p)
  void p.finally(() => started.delete(p))
  return true
}
// The step actions started so far, settled (tests, and a shutdown that waits).
export const actionsSettled = async () => { while (started.size) await Promise.allSettled([...started]) }

// A squash merge's or git.land's commit message from the project's template, when it has one.
const messageOf = (p: Project | undefined, task: Task) => {
  const message = commitMessageFor(p?.commitMessage, { ...task, id: shownTaskId(p ? [p] : [], task.id) })
  return message ? { message } : {}
}

// lost: its hold went past its limit; another run of the step may have ended it since.
async function stepActionOf(deps: CoreAdminDeps & { store: PmStore }, task: Task, p: Project, t: Template, by: MergeBy, userSaid: boolean, lost: () => boolean): Promise<Task> {
  const { store } = deps
  const plan = planOf(t, task, p)
  const guards = taskGuards(t, task.type)
  const cur = task.step ?? initialState()
  const step = plan[cur.at]
  const r = by === 'engine' && cur.acting && step?.action
    ? { state: cur, effects: [{ kind: 'action' as const, step: step.id, action: step.action, attempt: cur.tries?.[step.id] ?? 1 }] }
    : onEvent(plan, cur, by === 'engine' ? { kind: 'user', engine: true } : { kind: 'user' }, Date.now())
  if ('refused' in r && r.refused) throw new HerdrError('refused', r.refused)
  let state = r.state
  if (state.approved && !cur.approved) task = await store.logTask({ ...task, step: state }, 'user', `approved the merge${state.approved.commit ? ` at ${state.approved.commit.slice(0, 7)}` : ''}: it merges by itself once the PR is ready`)
  // An approved merge the engine carries out stays the user's: their guard applies.
  const approved = !!state.approved && waitsToMerge(step)
  const act = r.effects.find(e => e.kind === 'action')
  // The base a merge went to, kept on the task: a done task is no longer read by the mechanic.
  let mergedInto: string | undefined
  const fresh = async () => {
    const t = await store.task(task.id) ?? task
    return mergedInto && t.prBase?.base !== mergedInto ? { ...t, prBase: { base: mergedInto } } : t
  }
  if (act?.kind === 'action') {
    // A merge whose tasks to merge after are not done: held, checked again at the engine's next pass (mergeQueue.ts mergeHold).
    const all = task.mergeAfter ? await store.tasks() : []
    const hold = mergeHold(act.action.kind, task, all, state, Date.now(), by)
    if (hold) {
      const wake = mergeAfterWake(task, all)
      if (wake) {
        await wakeCoordinators({ store }, task, wake.why, Date.now())
        task = await store.logTask({ ...task, mech: { ...task.mech, [wake.key]: Date.now() } }, 'engine', wake.why)
      }
      return cur.mergeWait === hold.mergeWait ? store.saveTask({ ...task, step: hold }) : store.logTask({ ...task, step: hold }, 'engine', `${act.step}: held: ${hold.mergeWait}`)
    }
    // Released: the hold's watch is not the merge's own wait for its checks; a held click runs as the user's.
    const heldClick = !!cur.mergeWait && cur.mergeBy === 'user'
    if (cur.mergeWait) state = { ...state, watch: undefined, mergeWait: undefined, mergeBy: undefined }
    // The user merged on their host before a task it merges after was done: accepted, with a warning.
    const early = act.action.kind === 'git.verify-merged' ? mergeWaits(task, all) : []
    await store.saveTask({ ...task, step: state }) // checking, before the action runs
    const run = taskWorker(await store.runs(), task)
    let result: ActionResult = run
      ? await runAction({ store, sh: actionShell(deps, runOn(deps, run)) }, {
          task, shown: shownTaskId([p], task.id), ...messageOf(p, task), step: act.step, attempt: act.attempt, action: act.action, by: approved || heldClick ? 'user' : by, guards, worktree: run.worktree, branch: run.branch,
          pr: linkedMerge(plan, cur), reviewed: reviewedCommit(plan, state), ...(approved && state.approved!.commit ? { approved: state.approved!.commit } : {}),
          halted: async () => !!(await store.task(task.id))?.stopped,
        }).catch((e: Error) => ({ ok: false, error: thrownReason(e) }))
      : { ok: false, error: 'No worktree: the task never started' }
    // Past its time limit, the step was the engine's again: this late result is only said.
    if (lost()) return store.logTask(await fresh(), 'engine', `${act.step}: a run past its time limit ended (${result.ok ? 'done' : result.error ?? 'failed'}): its result is dropped`)
    // A PR opened on a new branch (the old one's PR was merged): the task follows it from now on.
    if (result.ok && run && result.branch && result.branch !== run.branch) {
      for (const r of (await store.runs()).filter(x => x.task === task.id && x.branch === run.branch)) await store.saveRun({ ...r, branch: result.branch })
      await store.saveTask({ ...(await fresh()), branch: result.branch })
      run.branch = result.branch
    }
    if (userSaid && by === 'user' && !result.ok && act.action.kind === 'git.verify-merged')
      result = { ok: true, ...(result.commit ? { commit: result.commit } : {}), note: `verify-merged disagreed: ${(result.error ?? 'no answer').replace(/^verify-merged: /, '')}` }
    if (result.ok && early.length) result = { ...result, note: [result.note, `merged before ${early.join(', ')} ${early.length > 1 ? 'were' : 'was'} done: the merge order (merge after) was not kept`].filter(Boolean).join('. ') }
    const evidence = { ...(result.link ? { link: result.link } : {}), ...(result.commit ? { commit: result.commit } : {}), ...(result.report ? { report: result.report } : {}) }
    const catchUp = result.catchUp && result.commit ? { catchUp: { base: result.catchUp, head: result.commit } } : {}
    const back = onEvent(plan, state, { kind: 'action-result', ok: result.ok, ...(result.later ? { later: true } : {}), ...(result.detail ? { detail: result.detail } : {}), ...(result.error ? { error: result.error } : {}), ...(result.review ? { review: result.review } : {}), ...(result.unapproved ? { unapproved: result.unapproved } : {}), ...catchUp, evidence }, Date.now())
    state = back.state
    mergedInto = result.ok ? result.base : undefined
    // Try again on a failed action: its result in the log, even when it fails the same way.
    if (by === 'user' && cur.yourTurn?.reason === 'action') await store.logTask({ ...(await fresh()), step: state }, 'user', `${act.step}: tried again: ${result.ok ? 'done' : result.error ?? 'failed'}`)
    const log = back.effects.find(e => e.kind === 'log')
    const auto = result.ok && approved && by === 'engine' ? 'merged by itself, as the user approved' : undefined
    // A failed action always says why in the log, not only on the card.
    // A merge's wait past its limit (later, no longer acting) says why too.
    const failed = result.ok || (result.later && state.acting) ? '' : state.yourTurn?.error || result.error || `${act.action.kind} failed`
    const said = [auto, failed, result.note, result.alert].filter(Boolean).join('. ')
    // A press that worked and said nothing else leaves a line of its own, so the log shows who did it
    // (a retry already said so above; a line the step logged, such as a warning, stays last).
    const pressed = by === 'user' && result.ok && cur.yourTurn?.reason !== 'action'
      ? `${act.step}: ${act.action.kind === 'git.land' ? 'landed' : 'done'}${result.commit ? ` ${result.commit.slice(0, 7)}` : ''}${result.base ?? act.action.target ? ` on ${result.base ?? act.action.target}` : ''}, by you`
      : ''
    const saved = log?.kind === 'log' ? await store.logTask({ ...(await fresh()), step: state }, 'engine', log.text)
      : said ? await store.logTask({ ...(await fresh()), step: state }, 'engine', said.startsWith(`${act.step}: `) ? said : `${act.step}: ${said}`)
        : pressed ? await store.logTask({ ...(await fresh()), step: state }, 'user', pressed)
          : await store.saveTask({ ...(await fresh()), step: state })
    // Merged (by the engine, or on the Git host and confirmed): the task's remote branch goes, when safe.
    const merged = result.ok && run && endsMerged(act.action.kind)
    const gone = merged && await dropMergedBranch(actionShell(deps, runOn(deps, run)), {
      worktree: run.worktree, branch: run.branch, guards, bases: [p.base, act.action.target, act.action.base, t.taskTypes[task.type]?.start], on: p.deleteBranch !== false,
    }).catch((e: Error) => `kept the remote branch ${run.branch}: ${e.message}`)
    // The approval dropped: the worker says why, with new screenshots.
    if (result.unapproved && state.lookAgain) await askWhy(deps, p, task, askWhyText(state.lookAgain.why)).catch(() => {})
    return gone ? store.logTask(saved, 'engine', gone) : saved
  }
  return store.saveTask({ ...(await fresh()), step: state })
}

// An approval dropped: the task's worker is asked why, in its terminal, or
// started again with the question when it was released.
export const askWhyText = (why: string) => [
  `The merge dropped the user's approval: ${why}. The user needs to know why before approving again.`,
  'Take new screenshots of the change and upload each with the upload command of your instructions, adding `&reason=` to its URL with one line, URL-encoded:',
  '"Back to review because: <what changed on screen, and why>", naming the other task (such as ABC-12) when a conflict with it caused it. Change no code for this.',
].join('\n')
async function askWhy(deps: CoreAdminDeps & { store: PmStore }, p: Project, task: Task, text: string) {
  const { run, released } = tellTarget(await deps.store.runs(), task, 'worker')
  if (run) return deps.call('terminal.send', { terminal: run.terminal, text: showIds([p], text) }, 30000)
  if (released) await (await import('./pmRelease')).reviveWorker(deps, task.id, 'asked why the approval was dropped', showIds([p], text))
}

// The commit the task's worktree is at, on its machine; undefined when unknown.
export async function worktreeHead(deps: CoreAdminDeps, store: PmStore, task: Task) {
  const run = taskWorker(await store.runs(), task)
  if (!run) return
  const r = await actionShell(deps, runOn(deps, run))('git -C "$1" rev-parse HEAD', [run.worktree]).catch(() => undefined)
  const head = r?.code === 0 ? r.out.trim().split('\n')[0] : ''
  return /^[0-9a-f]{40,64}$/.test(head ?? '') ? head : undefined
}

// After a restart: a merge step still marked running was cut by it. The engine
// runs it again, and runAction asks GitHub where its PR stands first.
export async function resumeMerges(deps: CoreAdminDeps & { store: PmStore }) {
  const { projects, templates, tasks } = await boardRecords(deps.store)
  for (const task of tasks) {
    if (!task.step?.acting || task.step.done || task.stopped || (task.state === 'todo' && task.held)) continue
    const p = projects.find(x => x.key === task.project)
    const step = planOf(templates.get(task.project) ?? null, task, p)[task.step.at]
    if (step?.action?.kind === 'github.merge') startAction(deps, task.id, () => {})
  }
}

// The user's choice on a review the after-N rule handed to them (Tasks to review, the task's sheet):
// any choice, like the coordinator's `task decide` but not limited to its options.
export async function userDecide(store: PmStore, id: unknown, choice: unknown) {
  if (!CHOICES.includes(choice as Choice)) throw new HerdrError('bad_input', `choice: one of ${CHOICES.join(', ')}`)
  return userEvent(store, id, { kind: 'decide', by: 'user', choice: choice as Choice })
}

// The user finishes the task where it stands (Mark done): done, with no step's action run.
// pr: its PR as GitHub says now (pmGhCheck.ts markDone), when it has one.
export const userClose = (store: PmStore, id: unknown, pr?: 'open' | 'merged' | 'closed') => userEvent(store, id, { kind: 'close', ...(pr ? { pr } : {}) })

// The user sends their step (a visual merge) back to the worker, saying what to change.
// shots: screenshots of the task the user points at (the worker's, or their own
// from userShot), each given to the worker as a download with its task's key,
// or its path when the task has no key. origin: the address the user reached wherdr at.
export async function userSendBack(store: PmStore, id: unknown, note: unknown, shots?: unknown, origin = '') {
  if (typeof note !== 'string' || note.length > 2000) throw new HerdrError('bad_input', 'note: what to change, 2000 characters at most')
  const task = await store.task(id)
  const files = Array.isArray(shots) && task ? [...new Set(shots.filter((f): f is string => typeof f === 'string'))].slice(0, 10) : []
  const kept = (await Promise.all(files.map(async f => ((await store.shot(task!.id, f)) ? f : null)))).filter((f): f is string => !!f)
  if (!kept.length || !task) return userEvent(store, id, { kind: 'back', note })
  const machine = task.run ? (await store.runs()).find(r => r.id === task.run)?.machine ?? '' : ''
  const where = (f: string) => (task.shotToken
    ? `curl -fsS -H '${SHOT_TOKEN_HEADER}: ${task.shotToken}' '${wherdrBase(machine, origin)}${shotUrl(task.id, f)}' -o ${f}`
    : store.shotPath(task.id, f))
  // The worker's own shots among them are redone in place (the send-back lists them for replaces=).
  const own = new Set(Object.values(task.step?.shots ?? {}).flat().map(s => s.file))
  return userEvent(store, id, { kind: 'back', note: [note.trim(), '', POINTED_SHOTS, ...kept.map(f => `- ${where(f)}`)].join('\n'), redo: kept.filter(f => own.has(f)) })
}

// A screenshot the user adds to a send-back (POST /api/pm/user-shot): kept with
// the task's screenshots, not as a step's evidence.
export async function userShot(store: PmStore, id: unknown, data: Buffer, ctype: string) {
  const task = await store.task(id)
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  const ext = SHOT_TYPES[ctype]
  if (!ext || !isImage(data, ext)) throw new HerdrError('bad_input', 'A PNG, JPEG or WebP image, matching its Content-Type')
  const file = `${randomUUID().replace(/-/g, '').slice(0, 12)}.${ext}`
  await store.addShot(task.id, file, data, t => t)
  return { file }
}

// why: added to the log (the coordinator's step back: the user's words).
export async function userEvent(store: PmStore, id: unknown, ev: StepEvent, by = 'user', why = '') {
  const { task, p, t } = await store.taskWorkflow(id)
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  if (!t) throw new HerdrError('not_found', 'The project has no template')
  const r = onEvent(planOf(t, task, p), task.step ?? initialState(), ev, Date.now())
  if (r.refused) throw new HerdrError('refused', r.refused)
  // The step sent back answers a reported problem.
  return store.logTask({ ...task, step: r.state, ...(ev.kind === 'back' ? { report: undefined } : {}) }, by, [...r.effects.flatMap(e => (e.kind === 'log' ? [e.text] : [])), ...(why ? [why] : [])].join('; '))
}

const sameKey = (a: string | undefined, b: unknown) =>
  !!a && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

// An agent's screenshot for its current step (POST /api/pm/shot), kept with
// the task's data. `token`: the task's key, written in the agent's instructions file.
// head: reads the task's commit, recorded on a shot of the result; on a step that
// takes no screenshots, new commits since the review let the worker take new ones (addShot).
// replaces: the file of the shot this one redoes (from the user's send-back).
// reason: the worker's "Back to review because: …" after an approval dropped
// (askWhy); its shots then rework the step that took them, since the approval.
export async function uploadShot(store: PmStore, id: unknown, phase: unknown, data: Buffer, ctype: string, token: unknown, head?: (task: Task) => Promise<string | undefined>, reason?: unknown, replaces?: unknown): Promise<Shot> {
  const { task, p, t } = await store.taskWorkflow(id)
  // An unknown task and a wrong key answer the same.
  if (!task || !sameKey(task.shotToken, token)) throw new HerdrError('forbidden', 'Unknown task or wrong screenshot key')
  const ext = SHOT_TYPES[ctype]
  if (!ext || !isImage(data, ext)) throw new HerdrError('bad_input', 'A PNG, JPEG or WebP image, matching its Content-Type')
  if (phase !== 'before' && phase !== 'after') throw new HerdrError('bad_input', 'phase: before or after')
  if (replaces !== undefined && (typeof replaces !== 'string' || !SHOT_FILE_RE.test(replaces))) throw new HerdrError('bad_input', 'replaces: the file of a screenshot of this task')
  const plan = planOf(t, task, p)
  const open = task.step && plan[task.step.at]
  const commit = head && (phase === 'after' || (open && !needsShots(open))) ? await head(task) : undefined
  const now = open && !needsShots(open) ? commit : undefined
  const shot: Shot = { file: `${randomUUID().replace(/-/g, '').slice(0, 12)}.${ext}`, phase, at: Date.now(), ...(phase === 'after' && commit ? { commit } : {}) }
  let kept = shot
  await store.addShot(task.id, shot.file, data, (fresh) => {
    const r = addShot(plan, fresh.step, shot, fresh.step && (reworkSince(plan, fresh.step, now) ?? fresh.step.lookAgain?.since), replaces as string | undefined)
    if ('refused' in r) throw new HerdrError('refused', r.refused)
    const why = typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim().replace(/^back to review because:\s*/i, '').slice(0, 500) : ''
    if (why) r.state.lookAgain = { ...(r.state.lookAgain ?? { why: 'new screenshots since your approval', at: shot.at }), reason: why }
    kept = Object.values(r.state.shots ?? {}).flat().find(s => s.file === shot.file) ?? shot
    const dropped = fresh.step?.approved ? [{ at: shot.at, by: 'engine', text: 'approval dropped: new screenshots, the user looks again before the merge' }] : []
    const said = why ? [{ at: shot.at, by: 'worker', text: `back to review because: ${why}` }] : []
    return { ...fresh, step: r.state, ...(dropped.length || said.length ? { log: [...(fresh.log ?? []), ...dropped, ...said] } : {}) }
  })
  return kept
}

// Each card in Your turn the user snoozed or dismissed carries it (Card.hidden): the lists and counts leave it out.
function hiddenCards(cards: Card[], hidden: ReturnType<typeof readHidden>, now = Date.now()): Card[] {
  if (!Object.keys(hidden).length) return cards
  return cards.map((c) => {
    const h = c.yourTurn && !c.state?.done ? hideOf(hidden, c, now) : undefined
    return h ? { ...c, hidden: h } : c
  })
}

// The user hides an entry of Tasks to review, or shows it again: `until` (a time) snoozes it,
// `dismiss` hides it until something new happens on the task, `show` undoes either. Only the
// entry: the task, its step and its agent are not touched.
export async function reviewHide(store: PmStore, body: { id?: unknown, until?: unknown, dismiss?: unknown, show?: unknown }, now = Date.now()) {
  const id = typeof body.id === 'string' ? body.id : ''
  const task = id ? await store.task(id) : undefined
  if (!task) throw new HerdrError('not_found', `No task ${id || ''}`.trim())
  const card = body.show ? undefined : (await board(store)).cards.find(c => c.id === id)
  if (!body.show && !card?.yourTurn) throw new HerdrError('bad_input', 'Nothing waits for you on this task')
  const until = body.until === undefined ? undefined : snoozeEnd(body.until, now)
  if (body.until !== undefined && until === undefined) throw new HerdrError('bad_input', 'until: a time in the future, within a month')
  if (!body.show && !body.dismiss && until === undefined) throw new HerdrError('bad_input', 'until, dismiss or show')
  const known = new Set((await store.tasks()).map(t => t.id))
  await patchSettings((cur) => {
    const h = readHidden(cur.reviewHidden)
    const next = body.show ? showHidden(h, id) : body.dismiss ? dismiss(h, card!, now) : snooze(h, card!, until!, now)
    return { reviewHidden: writeHidden(next, now, k => known.has(k)) }
  })
}
