// A project coordinator on the server: its token (one per project, scoped to
// it), where its current turn comes from, the `wherdr pm` commands it runs,
// and its role files, written in its own folder on the project's machine.
import { namedAgents } from './settings'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { projectPlace } from '../../shared/pm/places'
import { notesStore, runNotes, type NotesStore } from './notesStore'
import type { WokenBy } from './pmCoordinatorRest'
import { FIRST_REPLY, MAIN, PREF_WORDS, canResume, canRunCoordinator, coordinatorBy, commandList, coordinatorArgs, updateNotice, isCoordinatorProgram, promptAsArg, withFirstMessage, mainRoleFiles, OWN_ROLE_FILES, parseCommand, roleFiles, ROOT_RULE_FILES, isPlainFolder, citedSpecChange, specChangeRefusal, specChangedText, specDiff, tellTarget, stepBackRefusal, stepDoneEvent, templateDiff, templateEditRefusal, type CoordinatorAgent, type CoordinatorProgram, type CoordinatorView, type Proposal, type ProposalAnswer, type ProposalOutcome, type Turn, type NotedTurn, PROPOSAL_ANSWERS, workCounts, workspaceView, type WorkCounts } from '../../shared/pm/coordinator'
import { FEATURE, WORKSPACE_FIRST, coordinatorKey, handledBy, isWorkspace, membersOf, ownWorkflow } from '../../shared/pm/workspace'
import { initialState, onEvent, planSteps, currentStep, durationMs, waitStep } from '../../shared/pm/steps'
import { templateChanges } from '../../shared/pm/templateText'
import { changeSummary, changeTitle, workflowChanges } from '../../shared/pm/workflowChanges'
import { ELSEWHERE_MAX_AGE } from '../../shared/pm/elsewhere'
import { proposalMoot } from '../../shared/pm/proposalMoot'
import { isDefaultWorkflow, validModel, validateTemplate } from '../../shared/pm/workflow'
import { weightOf, weightText, weightsLine } from '../../shared/pm/weight'
import { EXAMPLES } from '../../shared/pm/examples'
import { AUTOPILOT_STARTED, UNCONFIRMED, DEFAULT_AUTOPILOT, LOOK_PER_DAY, USER_ONLY, addRefusal, bump, busyNext, busyQueue, keepsBusy, coordinatorStartRefusal, countFix, limitsLeft, pastLimit, lookAddRefusal, routinesOf, scheduledWake, tellRefusal, today, type Autopilot } from '../../shared/pm/autopilot'
import { ackWakes, sinceYesterday } from '../../shared/pm/wakes'
import { nextWakeAt } from '../../shared/pm/flow'
import { incidentView, isOpen, type Incident } from '../../shared/pm/incident'
import { automationLine, proposalLine, proposeAutomation } from '../../shared/pm/automations'
import type { Template } from '../../shared/pm/workflow'
import { allowedMachines, machineNamed, taskMachine, type Project } from '../../shared/pm/project'
import { projectOf, showIds, shownKey, shownTaskId, storedTaskId } from '../../shared/pm/projectKey'
import { modelRefusal, taskPlan, trustKeys, waitOf, type Task } from '../../shared/pm/run'
import { taskRun } from '../../shared/pm/attempts'
import { isThrottleHold } from '../../shared/pm/throttle'
import { HerdrError } from './herdr'
import { cardNotesMessage, tellCardOutcome } from './cardOutcome'
import { cardNoteOf } from '../../shared/uiActions'
import { answeredTask, clearQuestion } from './pmAnswer'
import { PATH_SETUP, homeOf, launchFailure, machineOn, type CoreAdminDeps } from './coreCreate'
import { startFailure } from './coreInput'
import { attempts, deliverFirst, queuedFirst, startTurn, undeliveredOf, withUnsure } from './coordinatorFirst'
import { settleEnd } from './pmCoordinatorRest'
import { CREATE_SCRIPT, WRITE_SCRIPT, exec, launched, startTask } from './pmLaunch'
import { agyModelCheck, agyTrustKeys } from './agyLaunch'
import { actionShell } from './pmActions'
import { SCRIPT } from '../../shared/pm/actions'
import { PR_FIELDS, prMergeAskRefusal, prMergeRefusal, type ContributorPr } from '../../shared/pm/contributorPr'
import { countedCards, userEvent, userStep } from './pmBoard'
import { ensureVisibility } from './pmVisibility'
import { refreshGit } from './pmFolder'
import { boardOrder, orderTasks } from '../../shared/pm/boardOrder'
import { moveTask } from './pmMove'
import { endAgents, pauseForRoom, removeTask, resumeTask, stopTask } from './pmStop'
import { checkOnGithub } from './pmGhCheck'
import { noteBack } from './pmStall'
import { reviveWorker, startQueuedRevive } from './pmRelease'
import { noteSession } from './pmSession'
import { restartReview } from './pmWatchdog'
import { handFix } from '../../shared/pm/release'
import { releaseIdleText } from '../../shared/pm/releaseIdle'
import { throttleText } from '../../shared/pm/throttle'
import { CHAIN_WAIT, DONE_CMD, afterIds, mergeAfterIds } from '../../shared/pm/advance'
import { checkTaskContext } from '../../shared/pm/context'
import { READ_LINES, lastWords } from './pmRead'
import { READ_COMMANDS, reachRefusal } from '../../shared/pm/reach'
import { agentChangeRefusal, resumeRefusal } from '../../shared/pm/stop'
import { movingText } from '../../shared/pm/move'
import { canTakeUp, deferRefusal } from '../../shared/pm/park'
import { pacedStart, paceGauge, paceLine } from '../../shared/pm/pace'
import { readQuotas } from './quotas'
import { quotaByKey, reviewAccount, reviewQueueLines, runningReviews } from '../../shared/pm/reviewQueue'
import { forgetMemory } from './pmMemory'
import { projectEstimates } from './pmPeaks'
import { usageOf } from './pmUsage'
import { goesTo, holdStart, machineLines, paceOf, pilotOf, placeFor, slotsOf } from './pmPlace'
import { STRATEGY_LABELS } from '../../shared/pm/placement'
import { projectPace } from './pmPace'
import { sameFilesText } from '../../shared/pm/files'
import type { CoordinatorRecord, PmStore } from './pmStore'
import { ALFRED, OWN_FILES, alfredFiles, alfredName, isAlfredProgram, isStartPrompt, startPrompt } from '../../shared/pm/alfred'
import { APP_URL_FILE, DATA_DIR, ENV_APP_URL, HOME } from './env'
import { findDocsDir, readDocs } from './wherdrDocs'
import { projectsDataDir, projectsHome } from '../../bin/lib/userpath.mjs'
import { readV2Projects, type V2Candidate } from './v2Board'
import pkg from '../../package.json'
import { openUi, showUi, uiTargetsList, type UiOpenDeps } from './uiOpen'
import { addAction } from './uiActions'
import { runMap } from './pmMap'
import { adoptRepo } from './pmAdopt'
import { splitFeature } from './pmFeature'
import { readPlanFile } from './pmPlan'
import { openLines, planCloseRefusal } from '../../shared/pm/planRefs'
import { afterRefusal, closeRefusal, featureState } from '../../shared/pm/feature'
import { pmDir } from './pmHome'
import { taskRanOn } from './taskFiles'

// The running build's version (shared/v3Version.ts: package version plus commit),
// so the update notice fires between two builds of one version. Outside Nitro
// (unit tests) there is no runtime config: the package version alone.
function wherdrVersion(): string {
  try { return String(useRuntimeConfig().public.version) } catch { return pkg.version }
}

// A project's incidents (all of them with no project named), oldest first.
// Its own tasks' incidents, and the restarts its coordinator was taken up again after.
const projectIncidents = (list: Incident[], tasks: Task[], key: string) =>
  key ? list.filter(i => i.tasks.some(id => tasks.find(t => t.id === id)?.project === key) || i.resumed?.includes(key)) : list
async function lastOpenIncident(store: PmStore, key: string) {
  const tasks = await store.tasks()
  const open = projectIncidents(await store.incidents(), tasks, key).filter(i => isOpen(i, tasks)).at(-1)
  return open ? incidentView(open, tasks) : null
}

// alfredHome: Alfred's home folder (DATA_DIR/alfred by default).
type Deps = CoreAdminDeps & { store: PmStore, alfredHome?: string, clients?: UiOpenDeps['clients'], notes?: NotesStore, settingsFile?: string, startGapMs?: number }
const homeOfAlfred = (deps: { alfredHome?: string }) => deps.alfredHome ?? path.join(DATA_DIR, 'alfred')
const sha = (s: string) => createHash('sha256').update(s).digest()

// A new token for the project's coordinator; the one before stops working.
export async function issueToken(store: PmStore, key: string) {
  const token = randomBytes(32).toString('hex')
  // Its settings stay (default agent, autopilot, pending change…); its turn,
  // terminal and agent that ran are the old conversation's.
  await store.updateCoordinator(key, (c) => {
    const { turn: _turn, terminal: _terminal, ran: _ran, tokenHash: _hash, ...keep } = c ?? {}
    return { ...keep, project: key, tokenHash: sha(token).toString('hex') }
  })
  return token
}

// The project a token belongs to, or null.
export async function scopeOf(store: PmStore, token: unknown) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null
  const h = sha(token)
  for (const c of await store.coordinators())
    if (/^[0-9a-f]{64}$/.test(c.tokenHash) && timingSafeEqual(Buffer.from(c.tokenHash, 'hex'), h)) return c.project
  return null
}

// Alfred's token for `wherdr alfred` (server/utils/alfredCli.ts): a new one
// in a file of its home (mode 600) at each start, the one before stops working.
export const ALFRED_TOKEN_FILE = '.alfred-token'
export async function issueAlfredToken(store: PmStore, home: string) {
  const token = randomBytes(32).toString('hex'), file = path.join(home, ALFRED_TOKEN_FILE)
  await fs.writeFile(file, `${token}\n`, { mode: 0o600 })
  await fs.chmod(file, 0o600)
  await store.saveCoordinator({ project: MAIN, tokenHash: '', ...(await store.coordinator(MAIN)), cliHash: sha(token).toString('hex') })
}
export async function alfredTokenOk(store: PmStore, token: unknown) {
  const h = (await store.coordinator(MAIN))?.cliHash
  return typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) && /^[0-9a-f]{64}$/.test(h ?? '') && timingSafeEqual(Buffer.from(h!, 'hex'), sha(token))
}

// Called by whatever delivers a message to the coordinator: the user's
// message from the interface (with its text) or an engine wake; relay and
// card (shared/pm/coordinator.ts Turn) are refused by every user-only gate.
// look: a look-for-new-work wake, whose turn counts the tasks it adds.
// The user's message is kept whole (a long one too) for the proposal it may lead to;
// a relay's or a card's, for the log only.
const SAID_MAX = 8000
// tab: the home tab the user has open (Alfred's `groups` and `brief` read it).
export async function noteTurn(store: PmStore, key: string, kind: NotedTurn, said?: string, look = false, tab?: string) {
  const at = Date.now()
  // On the record as it is on disk: a start at the same moment keeps its new terminal.
  const noted = await store.updateCoordinator(key, c => c && { ...c, turn: { kind, at, ...(kind !== 'wake' && said ? { said: said.slice(0, SAID_MAX) } : {}), ...(kind === 'wake' && look ? { look: true as const } : {}) }, ...(kind !== 'wake' ? { userAt: at } : {}), ...(kind === 'relay' || kind === 'card' ? { relayedAt: at } : {}), ...(tab ? { openTab: tab } : {}) })
  if (!noted) throw new HerdrError('not_found', 'No coordinator for this project')
}

const TURN_MS = 3_600_000

// The task as it is, unless a check made at its write refused the change.
const noCycle = (why: string | undefined, t: Task) => { if (why) throw new HerdrError('refused', why); return t }

// The user's message sent from the interface to a terminal: when that
// terminal is a coordinator, its turn now comes from the user. Alfred's too
// with project management off (it then helps the user switch it on).
export async function userMessageTo(store: PmStore, terminal: string | undefined, text: string, tab?: unknown) {
  if (!terminal) return
  const c = (await store.coordinators()).find(x => x.terminal === terminal)
  const open = c?.project === MAIN && typeof tab === 'string' && tab.length <= 200 ? tab : undefined
  if (c && (c.project === MAIN || await store.enabled())) await noteTurn(store, c.project, 'user', text, false, open)
}

// The branch tasks start from, open their PR to and merge into when a step names none.
const workingBranch = (p?: Project) => p?.base || 'not set: tasks start from the repository\'s current branch, and a step without a branch has none'
const planOf = (t: Template, task: Task, p?: Project) => taskPlan(t, task, p)
const summary = (t: Template | null, task: Task, p?: Project) => {
  const step = t ? currentStep(planOf(t, task, p), task.step ?? initialState()) : undefined
  const queued = task.state === 'todo' && (isThrottleHold(task.held) || !!task.startWait || !!task.recovery?.waits)
  return { id: p ? shownTaskId([p], task.id) : task.id, title: task.title, type: task.type, state: task.step?.abandoned ? 'abandoned' : task.step?.done ? 'done' : task.stopped && !queued ? 'stopped' : task.state, ...(task.stopped && !queued ? { stopped: task.stopped } : {}), ...(queued && task.held ? { held: task.held } : {}), step: step?.id, holder: step?.holder, yourTurn: queued ? undefined : task.step?.yourTurn?.badge, tags: task.tags, links: task.links, ...(task.after ? { after: task.after } : {}), ...(task.parked ? { parked: { on: task.parked.on, need: task.parked.need } } : {}), ...(task.mergeAfter ? { mergeAfter: task.mergeAfter } : {}), ...(task.files ? { files: task.files } : {}), ...(task.sameFiles ? { sameFiles: task.sameFiles } : {}), ...(task.plan?.file ? { planFile: task.plan.file } : {}), ...(task.refs ? { refs: task.refs } : {}), ...(task.planTick ? { planTick: task.planTick } : {}) }
}

const queuedByThrottle = (hold: string) => `Queued behind the throttle: ${hold}. It starts by itself once an eligible machine drops below the throttle.`

// The machine a task runs on, by its name; before its first start, none yet.
const machineOf = (task: Task, p: Project | undefined, known: { key: string, label: string }[]) => {
  const on = taskRanOn(task, p)
  return on !== undefined ? known.find(m => m.key === on)?.label ?? on : 'not started: the engine places it at its start (task start --on picks one)'
}

const unb64 = (v: unknown) => (typeof v === 'string' ? Buffer.from(v, 'base64').toString('utf8') : v)

// POST /api/pm/cli: { argv, input? } with the coordinator's token, or
// { argv64, input64 } from the folder's `wherdr` script. A project's token
// acts on its project only (a workspace's: its members too); the main coordinator's on every project.
// The output and a refusal name tasks by their shown key (CMP-9, not CP-9).
type CliBody = { argv?: unknown, input?: unknown, argv64?: unknown, input64?: unknown }
export async function runCommand(deps: Deps, token: unknown, body: CliBody) {
  const visit: { on?: string, by?: string, what?: string } = {}
  try {
    const out = await command(deps, token, body, visit)
    // A write on another project: its coordinator is told at its next wake (pmWakes.ts).
    const other = visit.on ? await deps.store.coordinator(visit.on) : null
    if (other) await deps.store.saveCoordinator({ ...other, visits: [...(other.visits ?? []), { at: Date.now(), by: visit.by!, what: visit.what! }].slice(-20) })
    return showIds(await deps.store.projects(), out)
  }
  catch (e) {
    if (e instanceof Error) e.message = showIds(await deps.store.projects().catch(() => []), e.message)
    throw e
  }
}

// A token's own scope: its project and, for a workspace, each member (members
// have no coordinator of their own: the workspace's runs every command on them).
export const inScope = (projects: Project[], scope: string, project: string) =>
  project === scope || membersOf(scope, projects).some(m => m.key === project)

// The selection identifies the project; the task used for pacing and
// placement must be read after taking the lease, not before a possible rename.
function withTaskStartPlan<T>(store: PmStore, { id, project }: Pick<Task, 'id' | 'project'>, start: (task: Task) => Promise<T>) {
  return store.withWorkflowPlan(project, async () => {
    const task = await store.task(id)
    if (!task) throw new HerdrError('not_found', 'Unknown task')
    return start(task)
  })
}

async function command(deps: Deps, token: unknown, body: CliBody, visit: { on?: string, by?: string, what?: string } = {}) {
  const { store } = deps
  const scope = await scopeOf(store, token)
  if (!scope) throw new HerdrError('forbidden', 'Unknown coordinator token')
  const main = scope === MAIN
  if (Array.isArray(body.argv64)) body = { argv: body.argv64.map(unb64), input: unb64(body.input64) }
  const words = Array.isArray(body.argv) ? body.argv.filter(a => typeof a === 'string' && !a.startsWith('--')) : []
  const userOnly = USER_ONLY[words.slice(0, 2).join(' ')] ?? USER_ONLY[words[0] ?? '']
  if (userOnly) throw new HerdrError('refused', userOnly)
  const cmd = parseCommand(body.argv)
  if ('error' in cmd) throw new HerdrError('bad_input', cmd.error)
  const projects = await store.projects()
  // A project named by any of its keys (WD, or WHR before its rename).
  const named = cmd.project ? projectOf(projects, cmd.project)?.key ?? cmd.project : undefined
  // Another project: only what the user's setting on this project allows (reach.ts).
  const self = projects.find(x => x.key === scope)
  const shown = (k: string) => shownKey(projects.find(x => x.key === k) ?? { key: k })
  // as: the command the reach is checked for (a task's file shown is a read: show).
  const reach = (k: string, as = cmd.name) => {
    // A workspace's coordinator runs every command on its members as on its own project, under
    // the same rules; template edit never takes --project (a member's own workflow is the user's).
    const why = main || inScope(projects, scope, k) ? undefined : reachRefusal(self, k, as, { self: shown(scope), other: shown(k) })
    if (why) throw new HerdrError('refused', why)
  }
  if (named && projects.some(x => x.key === named)) reach(named)
  else if (!main && named && named !== scope) throw new HerdrError('refused', `Your token acts on project ${scope} only`)
  const taskContext = 'task' in cmd ? await store.taskWorkflow(cmd.task) : undefined
  const taskAs = async (id: string, as: typeof cmd.name) => {
    const task = 'task' in cmd && id === cmd.task ? taskContext?.task : await store.task(id)
    if (!task) throw new HerdrError('not_found', 'Unknown task')
    reach(task.project, as)
    return task
  }
  const taskOf = (id: string) => taskAs(id, cmd.name)
  // The command's project: its task's, the one named, or the token's.
  const key = 'task' in cmd ? (await taskOf(cmd.task)).project : named ?? (main ? '' : scope)
  const p = taskContext ? taskContext.p : projects.find(x => x.key === key)
  if (key && !p) throw new HerdrError('not_found', 'Unknown project')
  const t = taskContext ? taskContext.t : p ? await store.workflow(p.key) : null
  const rec = await store.coordinator(scope)
  // A turn the server saw start over an hour ago is not trusted any more.
  const turn: Turn = rec?.turn && Date.now() - rec.turn.at < TURN_MS ? rec.turn.kind : 'none'
  // A task the user asked for, from wherdr or relayed by Alfred: added as theirs.
  const asked = turn === 'user' || turn === 'relay'
  const by = coordinatorBy(scope)
  if (!main && key && !inScope(projects, scope, key) && !READ_COMMANDS.includes(cmd.name)) Object.assign(visit, { on: key, by, what: [cmd.name, 'task' in cmd ? cmd.task : 'title' in cmd ? `"${cmd.title}"` : ''].join(' ').trim() })
  const needProject = () => { if (!p) throw new HerdrError('bad_input', `Name the project: --project <KEY> (${projects.map(shownKey).join(', ')})`); return p }
  // A member: the workflow it runs, its own or its workspace's (never a copy).
  const runsOf = async (x?: Project) => !x?.workspace ? {} : { runs: await store.savedWorkflow(x.key) ? `its own workflow, set by the user (the workspace's guards on top)` : `workspace ${shown(x.workspace)}'s workflow: a change to it reaches ${shown(x.key)}` }
  const needPlan = () => { needProject(); if (!t) throw new HerdrError('not_found', 'The project has no template'); return t }
  // The autopilot that holds the command: the project's own, also for Alfred (which has none);
  // a member's: its workspace's. Another project's tasks: that project's autopilot and limits.
  const pk = key && coordinatorKey(key, projects), held = pk ? handledBy(pk, projects) : projects
  // The tasks the limits count: all those of the autopilot's projects (every task for the main coordinator with no project named).
  const mineOf = async () => (await store.tasks()).filter(x => (main && !key) || held.some(y => y.key === x.project))
  const pilotRec = main || pk !== scope ? (pk ? await store.coordinator(pk) : null) : rec, pilot = pilotRec?.autopilot

  // Alfred has no autopilot: it starts or adds tasks in the user's turns only.
  if (main && turn !== 'user' && (cmd.name === 'task start' || cmd.name === 'task add')) throw new HerdrError('refused', `Alfred runs ${cmd.name} only on a request from the user, sent from wherdr: each project's coordinator runs its own autopilot`)

  switch (cmd.name) {
    case 'help': return { commands: commandList(t) }
    case 'map show': case 'map list': case 'map set': case 'map remove': return runMap(deps, pk ? projects.find(x => x.key === pk) : undefined, projects, cmd)
    case 'repo adopt': {
      const adopted = await adoptRepo(deps, pk ? projects.find(x => x.key === pk) : undefined, projects, cmd, main ? ALFRED : by)
      // Its instructions list the members: written again with the new one.
      await writeRoleFiles(deps, pk).catch(() => {})
      return adopted
    }
    case 'feature add': {
      const ws = projects.find(x => x.key === pk)
      if (!isWorkspace(ws)) throw new HerdrError('bad_input', 'A feature is a workspace\'s: run it from a workspace\'s coordinator, or name one with --project <KEY>')
      const why = addRefusal(pilot, !asked)
      if (why) throw new HerdrError('refused', why)
      const added = await store.addTask({ project: ws!.key, title: cmd.title, type: FEATURE, description: cmd.description ?? '', origin: asked ? 'user' : 'coordinator', addedBy: scope })
      return { task: await store.logTask(added, by, 'added the feature'), next: `Split it into sub-tasks of its repositories: wherdr pm feature split ${added.id} < plan.json` }
    }
    case 'feature split': {
      const why = addRefusal(pilot, turn !== 'user')
      if (why) throw new HerdrError('refused', why)
      const wake = turn !== 'user'
      const split = await splitFeature(deps, p, await taskOf(cmd.task), body.input, { by, origin: wake ? 'coordinator' : 'user', ...(cmd.from ? { from: cmd.from } : {}) }, selected => withTaskStartPlan(store, selected, async (t) => {
        const project = wake ? await store.project(t.project) : undefined
        const pace = project ? await paceOf(store, project, t) : undefined
        const refused = wake ? coordinatorStartRefusal(pilot, t, await mineOf(), await store.runs(), Date.now(), true, { pace: pace?.verdict, holds: await slotsOf(store, held) }) : undefined
        if (refused) throw new Error(refused)
        const placed = await placeFor(deps, t, { waits: pace?.waits })
        if ('hold' in placed && (placed.waitFor !== undefined || wake)) {
          await holdStart(store, t, by, placed.hold, { retry: wake ? undefined : placed.waitFor, wake })
          if (isThrottleHold(placed.hold)) return { held: queuedByThrottle(placed.hold) }
          throw new Error(placed.hold)
        }
        const { on } = goesTo(placed)
        if (on !== undefined) forgetMemory(on)
        await store.logTask(await startTask(deps, t.id, { by, on }), by, 'started the task')
      }))
      if (split.adopted) await writeRoleFiles(deps, pk).catch(() => {})
      return split
    }
    case 'feature close': {
      const all = await store.tasks(), feature = await taskOf(cmd.task), file = feature.plan?.file
      let why = feature.kind === 'feature' ? closeRefusal(feature, all) : `${feature.id} is not a feature`
      // Lines of its plan file still unticked: the user decides (--anyway).
      if (!why && file && !cmd.anyway && p) {
        const read = await readPlanFile(deps, p, file)
        why = 'text' in read ? planCloseRefusal(file, openLines(read.text)) : undefined
      }
      if (why) throw new HerdrError('refused', why)
      return { task: await store.updateTask(feature.id, x => ({ ...x, closed: { at: Date.now(), by, ...(cmd.reason ? { reason: cmd.reason } : {}) } }), { by, text: `closed the feature${cmd.reason ? `: ${cmd.reason}` : ''}${cmd.anyway && file ? ` (--anyway: plan lines of ${file} may be unticked)` : ''}` }) }
    }
    case 'ui targets': return uiTargetsList()
    case 'ui action': return addAction(store, { scope, turn, by: main ? ALFRED : `${shownKey(p ?? { key: scope })} coordinator`, kind: cmd.action, task: await taskOf(cmd.task) })
    case 'ui show': return showUi({ ...deps, clients: deps.clients ?? (() => []) }, { scope, turn, by: main ? ALFRED : `${shownKey(p ?? { key: scope })} coordinator`, ...(cmd.what === 'file' ? { what: cmd.what, path: cmd.path, taskOf: (id: string) => taskAs(storedTaskId(projects, id) ?? id, 'show'), ...(main ? { tasksDir: path.join(os.homedir(), pmDir(), 'tasks') } : {}) } : { what: cmd.what, task: await taskOf(cmd.task) }) })
    case 'ui open': return openUi({ ...deps, clients: deps.clients ?? (() => []) }, { scope, main, raw: cmd.link, turn, by: main ? ALFRED : `${scope} coordinator` })
    case 'notes': return runNotes(deps.notes ?? notesStore(), cmd.notes, body.input, main ? { by: ALFRED } : { by, project: needProject() }, deps.settingsFile, deps.machines())
    case 'list': return store.readWorkflowSnapshot(async (snapshot) => {
      const ts = new Map(await Promise.all(projects.map(async x => [x.key, await snapshot.workflow(x.key)] as const)))
      // Archived tasks only with --archived, newest archived first.
      const all = await snapshot.tasks(), tasks = all.filter(x => (!key || x.project === key) && !!x.archived === !!cmd.archived)
      // A feature's state is derived from its sub-tasks.
      return { tasks: (cmd.archived ? tasks.sort((a, b) => b.archived! - a.archived!) : boardOrder(tasks)).map(x => ({ ...summary(ts.get(x.project) ?? null, x, projects.find(y => y.key === x.project)), ...(x.kind === 'feature' ? { state: featureState(x, all) } : {}), ...(x.feature ? { feature: x.feature } : {}) })) }
    })
    case 'show': { const task = await taskOf(cmd.task); return { task: { ...summary(t, task, p), weight: weightText(weightOf(t, task)), machine: machineOf(task, p, deps.machines()), description: task.description, log: task.log ?? [] }, plan: t ? planOf(t, task, p) : [] } }
    case 'docs': return readDocs(findDocsDir(), cmd.page)
    case 'plan': return { template: t && { id: t.id, version: t.version }, ...await runsOf(p), workingBranch: workingBranch(p), plans: Object.fromEntries(Object.keys(needPlan().taskTypes).map(type => [type, planSteps(t!, { type }, p?.base)])) }
    case 'template show': return {
      template: ownWorkflow(needPlan()),
      // A member's: the workspace's guards on top of its own; without its own file, it runs the workspace's.
      ...(t!.workspaceGuards ? { workspaceGuards: t!.workspaceGuards } : {}),
      ...await runsOf(p),
      ...(main ? {} : rec?.proposal ? { proposal: 'waiting for the user in wherdr', diff: rec.proposal.diff } : answersOf(rec).length ? { lastProposal: answersOf(rec).at(-1)!.outcome } : {}),
    }
    case 'template edit': {
      if (main) throw new HerdrError('refused', 'template edit is the project coordinator\'s or the user\'s: add a task or tell the user')
      let next: Template
      try { next = JSON.parse(String(body.input ?? '')) as Template } catch { throw new HerdrError('bad_input', 'The new template is not valid JSON') }
      // Always the project's own workflow, whatever id the JSON names.
      if (t && next && typeof next === 'object') next = { ...next, id: t.id }
      editRefusal(t, next, turn, key)
      const errors = validateTemplate(next, await namedAgents())
      if (errors.length) throw new HerdrError('bad_input', errors.map(e => `${e.path}: ${e.message}`).join('; '))
      // The user accepts or refuses it in the interface; nothing is saved yet.
      // by: who proposed it; said, saidAt: the user's message it follows.
      const changes = workflowChanges(t && ownWorkflow(t), next)
      const proposal = { template: next, diff: templateDiff(t, next), at: Date.now(), base: t?.version ?? 1, by: main ? 'main' : scope, changes, ...(rec?.turn?.said ? { said: rec.turn.said, saidAt: rec.turn.at } : {}) }
      // One still waiting is replaced: its card says so.
      await saveWorkflowProposal(store, key, proposal)
      return { proposed: true, changes: templateChanges(t, next), diff: proposal.diff, next: 'Its card shows at the end of your reply, where the user accepts or refuses it: do not open the Workflow tab (ui open) for it. template show tells you what they chose' }
    }
    case 'task tag': {
      const task = await taskOf(cmd.task)
      if ((task.tags ?? []).includes(cmd.text)) return { task }
      return { task: await store.logTask({ ...task, tags: [...(task.tags ?? []), cmd.text].slice(-20) }, by, `tag ${cmd.text}`) }
    }
    case 'task link': {
      const task = await taskOf(cmd.task)
      const links = [...(task.links ?? []).filter(l => l.url !== cmd.url), { label: cmd.label, url: cmd.url }].slice(-20)
      return { task: await store.logTask({ ...task, links }, by, `link ${cmd.label} ${cmd.url}`) }
    }
    case 'step done': {
      const task = await taskOf(cmd.task)
      const plan = planOf(needPlan(), task, p)
      const state = task.step ?? initialState()
      const ev = stepDoneEvent(currentStep(plan, state), cmd, turn)
      if ('refused' in ev) throw new HerdrError('refused', ev.refused)
      const step = currentStep(plan, state)!.id
      // The user's words: the same path as the step's button (runs its check).
      // The log keeps the user's own message (the turn's), not the coordinator's quote.
      if (ev.kind === 'user') return { task: await store.logTask(await userStep(deps, task.id, true), by, `${step}: done on the user's message "${(rec?.turn?.said ?? '').slice(0, 500)}"`) }
      const r = onEvent(plan, state, ev, Date.now())
      if (r.refused) throw new HerdrError('refused', r.refused)
      return { task: await store.logTask({ ...task, step: r.state }, by, `${step}: done`) }
    }
    case 'step back': {
      // The sheet's Send back (same event, same screenshot rules), on the user's words.
      const task = await taskOf(cmd.task)
      const why = stepBackRefusal(currentStep(planOf(needPlan(), task, p), task.step ?? initialState()), turn)
      if (why) throw new HerdrError('refused', why)
      return { task: await userEvent(store, task.id, { kind: 'back', note: cmd.text }, by, `on the user's message "${(rec?.turn?.said || cmd.userSaid).slice(0, 500)}"`) }
    }
    case 'step wait': {
      const task = await taskOf(cmd.task)
      const plan = planOf(needPlan(), task, p)
      const r = waitStep(plan, task.step ?? initialState(), cmd.for ? { ms: durationMs(cmd.for) } : { untilUser: true }, Date.now())
      if ('refused' in r) throw new HerdrError('refused', r.refused)
      const step = currentStep(plan, r.state)!.id
      const logged = await store.logTask({ ...task, step: r.state }, by, `${step}: next recheck ${cmd.for ? `in ${cmd.for}` : 'when the user writes or acts on the task'}. ${cmd.reason}`)
      // Its own log line is no news: the backoff does not start over for it.
      const seen = logged.step?.news, at = logged.log?.at(-1)?.at ?? 0
      return { task: seen && at > seen.at ? await store.saveTask({ ...logged, step: { ...logged.step!, news: { ...seen, at } } }) : logged }
    }
    case 'ack': {
      const r = ackWakes(await store.wakes(), scope, cmd.wakes, Date.now())
      if (r.unknown.length) throw new HerdrError('not_found', `No wake ${r.unknown.join(', ')} was delivered to you`)
      await store.saveWakes(r.changed)
      return { acked: cmd.wakes }
    }
    case 'autopilot show': {
      const throttle = !key || isWorkspace(p)
        ? Object.fromEntries((key ? handledBy(key, projects) : projects).map(x => [x.key, throttleText(x.throttlePercent)]))
        : throttleText(p!.throttlePercent)
      const throttleNote = 'throttle: no task of a project starts on a machine at or above its threshold for memory use or load per core. Held tasks wait in To do and start by themselves; only the user changes the throttle.'
      if (main && !key) return { autopilots: Object.fromEntries(await Promise.all(projects.map(async x => [x.key, { on: !!(await store.coordinator(x.key))?.autopilot?.on }]))), throttle, note: `You have no autopilot: each project's coordinator runs its own. Add --project <KEY> for one project's. ${throttleNote}` }
      const ap = pilot ?? DEFAULT_AUTOPILOT
      const mine = await mineOf()
      const now = Date.now()
      const line = async (k: string) => { const pace = await projectPace(store, k, undefined, now, true); return pace ? paceLine(pace, now) : 'unknown: the project has no template or no worker program' }
      const lines = (x: Project) => machineLines(deps, x).catch(() => ['machines unknown'])
      // Keep the board busy: on or off, and what the engine starts next (or why nothing).
      const busy = async (x: Project) => {
        const { ap: xap, all: tasks, held: xs, holds } = await pilotOf(store, projects, x.key)
        const head = busyQueue(tasks)[0], pace = head ? await paceOf(store, xs.find(z => z.key === head.project)!, head, now).catch(() => undefined) : undefined
        const n = busyNext(xap, tasks, await store.runs(), now, { pace: pace?.verdict, holds })
        return { on: keepsBusy(xap), next: 'task' in n ? `${n.task.id} (${n.task.title}), once a machine has room` : n.why }
      }
      // Each reviewer account with reviews running or waiting: its use and its queue.
      const reviews = async () => {
        const q = await readQuotas().catch(() => null), tasks = await store.tasks()
        const lines = reviewQueueLines(tasks, runningReviews(tasks, await store.runs(), r => reviewAccount(q, r.program, r.machine).key), k => quotaByKey(q, k), now)
        return Object.keys(lines).length ? lines : 'none running or waiting'
      }
      const weights = async (x: Project, tpl: Template | null) => ({ estimates: weightsLine(await projectEstimates(store, x.key)), types: Object.fromEntries(Object.keys(tpl?.taskTypes ?? {}).map(type => [type, weightText(weightOf(tpl, { type }))])) })
      return {
        autopilot: ap, routines: routinesOf(ap), lookForWork: !!ap.lookForWork, lastOpenIncident: await lastOpenIncident(store, key),
        workingBranch: key ? workingBranch(p) : Object.fromEntries(projects.map(x => [x.key, workingBranch(x)])),
        releaseIdle: key ? (isWorkspace(p) ? Object.fromEntries(handledBy(key, projects).map(x => [x.key, releaseIdleText(x.releaseIdleMinutes)])) : releaseIdleText(p!.releaseIdleMinutes)) : Object.fromEntries(projects.map(x => [x.key, releaseIdleText(x.releaseIdleMinutes)])),
        throttle,
        placement: key ? STRATEGY_LABELS[p!.placement ?? 'strongest'] : Object.fromEntries(projects.map(x => [x.key, STRATEGY_LABELS[x.placement ?? 'strongest']])),
        pacing: key ? await line(key) : Object.fromEntries(await Promise.all(projects.map(async x => [x.key, await line(x.key)]))),
        machines: key ? await lines(p!) : Object.fromEntries(await Promise.all(projects.map(async x => [x.key, await lines(x)]))),
        keepBusy: key ? await busy(p!) : Object.fromEntries(await Promise.all(projects.map(async x => [x.key, await busy(x)]))),
        reviews: await reviews(),
        weights: key ? await weights(p!, t) : Object.fromEntries(await Promise.all(projects.map(async x => [x.key, weights(x, await store.workflow(x.key))]))),
        // Wakes not sent, newest first: what and why.
        skippedWakes: [...(pilotRec?.skips ?? [])].slice(-20).reverse().map(x => ({ at: new Date(x.at).toISOString(), what: x.what, why: x.why })),
        today: { ...limitsLeft(ap, mine, await store.runs(), now, await slotsOf(store, held)), skippedWakes: today(pilotRec?.skipped, now), ...(ap.lookForWork ? { newWorkAdded: today(pilotRec?.lookAdded, now), newWorkPerDay: ap.lookPerDay ?? LOOK_PER_DAY } : {}) },
        note: `Only the user changes these, in wherdr. releaseIdle: how long a task's idle agents are kept while it waits for the user or in the merge queue before they are ended to free memory (or never). ${throttleNote} routines: at each one's time (when), a wake Routine: <its goal>, with the health lines, within the hours and the pace (off: none). keepBusy: with it on, the engine itself starts the next to-do task in board order (oldest first) while a machine has room, within the limits, hours and pace; next says which, or why none. With nothing to do and lookForWork off, scheduled wakes are skipped, and so are they while nothing you could act on changed since your last wake (no task startable now, no new block, no answer); unless its health lines say something new (or 12 h passed since they were sent); a question you already answered with tell, and an engine wake for a block that is only an offline or paused machine (the incident covers it; the engine resumes the task itself and wakes you if that fails) are skipped too. skippedWakes lists the last ones, what and why; today.skippedWakes counts today's skipped scheduled wakes. Pacing holds automatic work only (wakes, tasks added in wakes, automations): scheduled wakes are skipped and such starts refused while it waits; the user's own starts never are. The engine places each start on one of the project's allowed machines by its placement strategy (Heavy to the strongest: heavy work on the strongest, light and standard work at home when it fits; Balance the load: each task on the machine with most room; Home first: home until it is full; --on picks one); automatic starts wait while no machine has room (memory, cores, its cap of agents, all projects together) and start by themselves once one has. perDay, atOnce and hours hold automatic work only: a start the user asks for goes past them, and still counts in them. perDay null: no daily limit; atOnce null is Auto: as many tasks as the machines take (both the defaults of a new project). Whatever the counts, pacing and machine room still hold automatic work. machines: each allowed machine, its agents at work by weight and by agent name (a named agent of Settings › Agents, else its program), its available hours (automatic starts skip it outside them, heavy work in its last 2 hours) and the heaviest weight it takes now (or why none: offline, away, full…); weights: what placement counts per weight (learned from the measured peaks of the project after 3 runs of that weight, else the default), and the weight each task type gets. lastOpenIncident: the last time agents were gone and why, from facts (wherdr pm incidents lists them all); null when none is open. reviews: each reviewer account with reviews running or waiting, its 5-hour and weekly use, and how many it runs at once; the others wait their turn, oldest first`,
      }
    }
    case 'incidents': {
      const since = cmd.since ?? Date.now() - 7 * 86_400_000, tasks = await store.tasks()
      const list = projectIncidents(await store.incidents(), tasks, key).filter(i => i.at >= since).reverse()
      return { incidents: list.map(i => incidentView(i, tasks)), note: 'The cause comes from facts the engine read (herdr-core\'s machines and terminals, the account\'s limit data); unknown means they did not decide. Tell the user this cause, never a guess' }
    }
    case 'automation list': {
      const f = await store.automations(needProject().key)
      return { automations: f.automations.map(automationLine), proposals: (f.proposals ?? []).map(proposalLine), note: 'Propose a new one, a change or a removal with automation propose, in a turn of the user: they accept or refuse it. Only the user switches one on or off' }
    }
    case 'automation propose': {
      if (turn !== 'user') throw new HerdrError('refused', 'automation propose runs only in a turn that comes from the user: tell them what you would propose')
      const k = needProject().key
      let raw: unknown
      if (!cmd.remove) try { raw = JSON.parse(String(body.input ?? '')) } catch { throw new HerdrError('bad_input', 'The automation is not valid JSON (on stdin)') }
      const proposal = await store.changeAutomations(k, (f) => {
        const r = proposeAutomation(f, { ...cmd, raw, types: Object.keys(t?.taskTypes ?? {}) }, { project: k, by: main ? 'main' : scope, said: rec?.turn?.said, now: Date.now() })
        if ('error' in r) throw new HerdrError('bad_input', r.error)
        return { file: { ...f, proposals: r.proposals }, out: r.proposal }
      })
      return { proposed: proposal, next: `The user accepts or refuses it from a card in your reply or in ${projectPlace(k, 'automations', true)}; automation list tells you what they chose` }
    }
    case 'automation show': {
      const a = (await store.automations(needProject().key)).automations.find(x => x.id === cmd.id)
      if (!a) throw new HerdrError('not_found', 'Unknown automation')
      return { automation: a }
    }
    case 'tell': {
      const task = await taskOf(cmd.task)
      const specWhy = cmd.spec ? specChangeRefusal(turn) : undefined
      if (specWhy) throw new HerdrError('refused', specWhy)
      const preview = cmd.text.slice(0, 300)
      // --spec: the message is also a spec note, for the reviewer's next round.
      const specNotes = (x: Task, at: number) => [...(x.specNotes ?? []), { at, by, text: cmd.text }]
      const noted = (x: Task) => (cmd.spec ? store.logTask({ ...x, specNotes: specNotes(x, Date.now()) }, by, `spec change: ${preview}`) : x)
      const holder = t && !task.step?.done ? currentStep(planOf(t, task, p), task.step ?? initialState())?.holder : undefined
      const { role, run, released, review } = tellTarget(await store.runs(), task, holder, cmd.to, !!cmd.fix, !task.cleanup?.done)
      // A failed step action handed over with a fix: the worker reports it done, then the engine tries it again.
      const fixesAction = !!(cmd.fix && t && handFix(planOf(t, task, p), task.step, cmd.fix, Date.now()))
      const said = `From the ${main ? 'main' : inScope(projects, scope, key) ? 'project' : `${shown(scope)} project`} coordinator: ${cmd.text}${fixesAction ? `\n\nWhen done: ${DONE_CMD}` : ''}`
      const wake = turn !== 'user', fix = cmd.fix && { autopilot: rec?.autopilot, main }
      // A wake's fix counts against the step's; the log keeps its kind and reason.
      const fixed = (x: Task) => (cmd.fix && wake ? { ...x, fixes: countFix(task) } : x)
      const fixNote = cmd.fix ? ` (fix ${cmd.fix}: ${cmd.reason})` : ''
      // A failed step action handed over with a fix: off Your turn while the agent fixes it, then tried again.
      const fixHandoff = (x: Task, at: number) => {
        if (!cmd.fix || !t) return
        const plan = planOf(t, x, p), step = handFix(plan, x.step, cmd.fix, at)
        if (step) return { step, text: `${currentStep(plan, step)?.id ?? 'step'}: the agent is fixing it, then it is tried again` }
      }
      const handed = async (x: Task) => {
        const fix = fixHandoff(x, Date.now())
        return fix ? store.logTask({ ...x, step: fix.step }, by, fix.text) : x
      }
      if (released) {
        const why = tellRefusal(task, wake, fix)
        if (why) throw new HerdrError('refused', why)
        const started = await reviveWorker(deps, task.id, cmd.fix ? `a fix of the coordinator: ${cmd.reason}` : 'a message of the coordinator', said)
        if (started?.state === 'todo' && started.startWait?.kind === 'revive' && started.held) {
          // Another request may have joined or started the revive since it was queued.
          const saved = await store.updateTask(task.id, (current) => {
            const at = Date.now()
            const sameStep = current.step?.at === task.step?.at && current.step?.since === task.step?.since
              && !current.step?.done && current.stopped?.at === task.stopped?.at
            const handoff = sameStep ? fixHandoff(current, at) : undefined
            const log = [...(current.log ?? [])]
            const addLog = (text: string) => log.push({ at, by, text: showIds(projects, text) })
            addLog(`queued for the worker${fixNote}: ${preview}`)
            if (handoff) addLog(handoff.text)
            if (cmd.spec) addLog(`spec change: ${preview}`)
            return {
              ...current,
              ...(cmd.fix && wake && sameStep ? { fixes: countFix(current) } : {}),
              ...(handoff ? { step: handoff.step } : {}),
              ...(cmd.spec ? { specNotes: specNotes(current, at) } : {}),
              log: log.length > 200 ? log.slice(-200) : log,
            }
          })
          if (!saved) throw new HerdrError('not_found', 'Unknown task')
          const held = saved.state === 'todo' && saved.startWait?.kind === 'revive' ? saved.held : undefined
          return { task: saved, ...(held ? { held: isThrottleHold(held) ? queuedByThrottle(held) : held } : {}) }
        }
        if (started?.state !== 'working') throw new HerdrError('refused', 'The task\'s worker could not start again now (short on memory?): try again later')
        const told = await noted(await handed(await store.logTask(fixed(started), by, `told the worker, started again${fixNote}: ${preview}`)))
        return { task: t ? await noteBack(store, told, planOf(t, told, p), by, `the ${by} told the worker`) : told, sentTo: 'worker (started again with your message)' }
      }
      // A reviewer not running at its step, with a fix: the review starts again (the message logged; the new reviewer reads its review file).
      if (review) {
        const why = tellRefusal(task, wake, fix)
        if (why) throw new HerdrError('refused', why)
        const restarted = await restartReview(deps, task.id, by, `the reviewer was not running: the review starts again${fixNote}: ${preview}`)
        const told = await noted(cmd.fix && wake ? await store.saveTask(fixed(restarted)) : restarted)
        return { task: t ? await noteBack(store, told, planOf(t, told, p), by, `the ${by} restarted the review`) : told, sentTo: 'reviewer (the review starts again; your message is in the task\'s log, not sent to it)' }
      }
      if (!run?.terminal) throw new HerdrError('not_found', `The task's ${role} is not running${cmd.to ? '' : ` (--to ${role === 'worker' ? 'reviewer' : 'worker'} picks the other agent)`}`)
      // What the agent waits for now, from its terminal: a permission prompt is never typed into.
      const live = waitOf(await deps.call<Parameters<typeof waitOf>[0]>('terminal.get', { terminal: run.terminal }, 3000).catch(() => null))
      const why = tellRefusal({ ...task, state: live ? 'waiting' : task.state, waitKind: live ?? task.waitKind }, wake, fix)
      if (why) throw new HerdrError('refused', why)
      await deps.call('terminal.send', { terminal: run.terminal, text: said }, 30000)
      // Its question answered: its label goes, the task leaves Your turn at once (pmAnswer.ts).
      if (live === 'question' || task.waitKind === 'question') await clearQuestion(deps, run.terminal)
      const saved = await noted(await handed(await store.logTask(fixed(answeredTask(task)), by, `told the ${role}${fixNote}: ${preview}`)))
      return { task: t ? await noteBack(store, saved, planOf(t, saved, p), by, `the ${by} told the ${role}`) : saved, sentTo: role }
    }
    case 'read': {
      const task = await taskOf(cmd.task)
      // The agent tell reaches (or the one asked), its latest run, ended or not.
      const runs = await store.runs()
      const holder = t && !task.step?.done ? currentStep(planOf(t, task, p), task.step ?? initialState())?.holder : undefined
      const { role } = tellTarget(runs, task, holder, cmd.to)
      const run = taskRun(runs.filter(r => r.terminal), task, role)
      if (!run) throw new HerdrError('not_found', `The task has no ${role} yet`)
      const said = await lastWords(deps, run.terminal!, cmd.lines ?? READ_LINES)
      if (!said) throw new HerdrError('unreachable', `Nothing to read from the task's ${run.role}: its conversation and its terminal are out of reach`)
      return { task: p ? shownTaskId([p], task.id) : task.id, agent: run.role, running: run.state !== 'ended', ...(task.state === 'waiting' && task.waitKind ? { waits: task.waitKind } : {}), ...said }
    }
    case 'task start': return withTaskStartPlan(store, await taskOf(cmd.task), async (task) => {
      if (task.kind === 'feature') throw new HerdrError('refused', `${task.id} is a feature: it runs no agent, start its sub-tasks`)
      const p = await store.project(task.project)
      if (!p) throw new HerdrError('not_found', 'Unknown project')
      // --on: a machine the project allows, for a task never started (a started one stays on its own).
      const named = cmd.on === undefined ? undefined : machineNamed(p, deps.machines(), cmd.on)
      const placed = named && ('refused' in named ? named : taskMachine(task, p, named.machine))
      if (placed && 'refused' in placed) throw new HerdrError('refused', placed.refused)
      const wake = turn !== 'user', who = { who: 'coordinator' as const, wake }, now = Date.now()
      const resumeWhy = task.stopped && resumeRefusal(task, 'continue', who, undefined)
      if (resumeWhy) throw new HerdrError('refused', resumeWhy)
      const limits = async () => ({ mine: await mineOf(), runs: await store.runs(), holds: await slotsOf(store, held) })
      // The user's start goes past the autopilot's limits, and says so.
      const userLimits = wake ? undefined : await limits()
      const past = userLimits && pastLimit(pilot, userLimits.mine, userLimits.runs, now, userLimits.holds)
      // A queued revive was already authorized; a retry is not a fresh start.
      const revived = await startQueuedRevive(deps, task)
      if (revived) {
        if (revived.state === 'working') return { task: await store.logTask(revived, by, 'started the task (its worker again, with the request queued for it)'), ...(past ? { note: `started; ${past}` } : {}) }
        return { task: revived, held: revived.held && isThrottleHold(revived.held) ? queuedByThrottle(revived.held) : revived.held ?? revived.waiting ?? 'It starts by itself once there is room' }
      }
      const pace = pacedStart(task, wake ? 'wake' : 'user') ? await paceOf(store, p, task, now) : undefined
      const { mine, runs, holds } = userLimits ?? await limits()
      const why = coordinatorStartRefusal(pilot, task, mine, runs, now, wake, { pace: pace?.verdict, holds })
      if (why) throw new HerdrError('refused', why)
      const requested = placed?.machine
      const placement = await placeFor(deps, task, { asked: requested, waits: pace?.waits })
      // The user's turn may force ordinary room, but not an offline or throttle hold.
      if ('hold' in placement && (placement.waitFor !== undefined || (wake && !task.stopped))) {
        const held = await holdStart(store, task, by, placement.hold, { asked: requested, retry: wake ? undefined : placement.waitFor, wake })
        return { task: held, held: isThrottleHold(placement.hold) ? queuedByThrottle(placement.hold) : `${placement.hold}. ${placement.waitFor !== undefined ? 'It starts by itself when an eligible machine is available' : 'It starts by itself once there is room'}` }
      }
      const { on, short } = goesTo(placement)
      // Started in a wake: the autopilot's own task, which it may stop in a wake.
      if (wake && !task.autopilot) await store.saveTask({ ...(await store.task(task.id) ?? task), autopilot: true })
      const said = { ...(short ? { memory: `${short}: started anyway, as the user asked` } : {}), ...(past ? { note: `started; ${past}` } : {}) }
      if (task.stopped) return { task: await resumeTask(deps, task.id, 'continue', who, by, true), ...said }
      if (on !== undefined) forgetMemory(on)
      const started = await startTask(deps, task.id, { by, on, startOn: requested })
      if (started.sameFiles) return { task: started, held: `${sameFilesText(started.sameFiles)}: it starts by itself once that task no longer touches them` }
      return { task: await store.logTask(started, by, started.state === 'working' ? (!wake ? 'started the task' : await launched(store, started) ? AUTOPILOT_STARTED.wake : UNCONFIRMED) : `could not start the task: ${started.waiting ?? ''}`), ...said }
    })
    case 'task edit': case 'task note': {
      if (cmd.name === 'task edit' && cmd.after !== undefined) {
        const task = await taskOf(cmd.task), ids = afterIds({ after: cmd.after }).map(a => storedTaskId(projects, a) ?? a)
        if (turn !== 'user' && !pilot?.on) throw new HerdrError('refused', 'In a wake, after is changed only with the autopilot on')
        // A started task parks behind those tasks, as a worker's blocked:on does: it goes on in its
        // conversation once they are done. Only a stopped one at its worker's step (deferRefusal).
        const park = (task.step?.started || task.state === 'working') && !task.parked
        const holder = park && t && task.step ? currentStep(planOf(t, task, p), task.step)?.holder : undefined
        const why = (park ? deferRefusal(task, holder, turn !== 'user') ?? (ids.length ? undefined : 'Name the tasks it waits for') : undefined) ?? afterRefusal(task.project, ids, await store.tasks(), projects, task.id)
        if (why) throw new HerdrError('refused', why)
        // No longer held by its chain: to do again, where the engine looks at it.
        // Checked again at the write: another edit may have closed a cycle meanwhile.
        const saved = await store.updateTask(task.id, async (x, all) => ({ ...noCycle(afterRefusal(x.project, ids, await all(), projects, x.id), x), after: ids.join(',') || undefined, ...(x.state === 'waiting' && x.waiting?.includes(CHAIN_WAIT) ? { state: 'todo' as const, waiting: undefined } : {}), ...(park ? { state: 'working' as const, waiting: undefined, waitKind: undefined, stopped: undefined, parked: { on: ids[0]!, need: cmd.reason, at: Date.now(), before: afterIds(x).filter(a => !ids.includes(a)) } } : {}) }), { by, text: `${park ? 'parked: ' : ''}starts after ${ids.join(', ') || 'no task'} (${cmd.reason})` })
        // A conversation that cannot be taken up again stays; the others end, to free their machine.
        if (park && saved) {
          const live = await Promise.all((await store.runs()).filter(r => r.task === saved.id && r.state !== 'ended').map(r => noteSession(deps, r)))
          if (live.length && live.every(r => r.role !== 'worker' || canTakeUp(r))) await endAgents(deps, saved, 'released', ' while the task is parked')
        }
        if (cmd.title === undefined && cmd.description === undefined && cmd.mergeAfter === undefined && cmd.context === undefined && !cmd.prefs) return { task: saved }
      }
      if (cmd.name === 'task edit' && cmd.mergeAfter !== undefined) {
        const task = await taskOf(cmd.task), ids = mergeAfterIds({ mergeAfter: cmd.mergeAfter }).map(a => storedTaskId(projects, a) ?? a)
        if (turn !== 'user' && !pilot?.on) throw new HerdrError('refused', 'In a wake, merge after is changed only with the autopilot on')
        const why = task.step?.done ? `${task.id} is done` : afterRefusal(task.project, ids, await store.tasks(), projects, task.id, 'mergeAfter')
        if (why) throw new HerdrError('refused', why)
        const saved = await store.updateTask(task.id, async (x, all) => ({ ...noCycle(afterRefusal(x.project, ids, await all(), projects, x.id, 'mergeAfter'), x), mergeAfter: ids.join(',') || undefined }), { by, text: `merges after ${ids.join(', ') || 'no task'} (${cmd.reason})` })
        if (cmd.title === undefined && cmd.description === undefined && cmd.context === undefined && !cmd.prefs) return { task: saved }
      }
      if (cmd.name === 'task edit' && cmd.context !== undefined) {
        const task = await taskOf(cmd.task)
        if (turn !== 'user' && !pilot?.on) throw new HerdrError('refused', 'In a wake, context folders are changed only with the autopilot on')
        if (task.step?.done) throw new HerdrError('refused', `${task.id} is done`)
        const checked = cmd.context === null ? { context: undefined } : checkTaskContext(cmd.context, projects.find(x => x.key === task.project)!, projects)
        if ('error' in checked) throw new HerdrError('refused', checked.error)
        const said = checked.context === undefined ? 'its task type\'s' : checked.context === 'all' ? 'all other members' : checked.context.join(', ') || 'none'
        const saved = await store.updateTask(task.id, x => ({ ...x, context: checked.context }), { by, text: `context folders: ${said}, from its next start (${cmd.reason})` })
        if (cmd.title === undefined && cmd.description === undefined && !cmd.prefs) return { task: saved }
      }
      if (cmd.name === 'task edit' && cmd.prefs) {
        const task = await taskOf(cmd.task), asked = cmd.prefs
        if (turn !== 'user' && !pilot?.on) throw new HerdrError('refused', 'In a wake, the agents are changed only with the autopilot on')
        // A started one, only stopped at its worker's step: its next start runs the new agent in a new conversation.
        const started = !!(task.step?.started || task.state === 'working' || task.run)
        const holder = started && t && task.step ? currentStep(planOf(t, task, p), task.step)?.holder : undefined
        const why = started ? agentChangeRefusal(task, holder) : undefined
        if (why) throw new HerdrError('refused', why)
        // Checked as task add's; "" puts back the workflow's.
        const prefs = await store.taskPrefs({ ...task.prefs, ...asked })
        const misfit = t ? modelRefusal(t, { type: task.type, prefs }, await namedAgents()) : undefined
        if (misfit) throw new HerdrError('refused', misfit)
        const said = Object.entries(asked).map(([k, v]) => `${PREF_WORDS[k as keyof typeof asked]}: ${v || 'the workflow\'s'}`).join(', ')
        const saved = await store.updateTask(task.id, x => ({ ...x, prefs }), { by, text: `agents: ${said}${started ? ', from its next start, in a new conversation' : ''} (${cmd.reason})` })
        if (cmd.title === undefined && cmd.description === undefined) return { task: saved }
      }
      const why = specChangeRefusal(turn)
      if (why) throw new HerdrError('refused', why)
      const { id } = await taskOf(cmd.task)
      // Apply the spec on the task as it is now, including any dependency
      // changes (and their audit entries) saved earlier in this command.
      const saved = await store.updateTask(id, (task) => {
        const at = Date.now()
        const next = cmd.name === 'task edit'
          ? { ...task, title: cmd.title ?? task.title, description: cmd.description ?? task.description }
          : { ...task, specNotes: [...(task.specNotes ?? []), { at, by, text: cmd.text }] }
        const text = cmd.name === 'task edit'
          ? `edited the spec (${cmd.reason}):\n${specDiff(task, next)}`
          : `spec change: ${cmd.text.slice(0, 300)}`
        return { ...next, log: [...(task.log ?? []), { at, by, text: showIds(projects, text) }].slice(-200) }
      })
      if (!saved) throw new HerdrError('not_found', 'Unknown task')
      // Its running agents read it at once; the next ones get it in their instructions.
      const what = cmd.name === 'task note' ? cmd.text
        : [cmd.title !== undefined && `its title is now "${cmd.title}".`, cmd.description !== undefined && `its description is now:\n\n${cmd.description}`].filter(Boolean).join('\n')
      const told: string[] = []
      for (const r of (await store.runs()).filter(r => r.task === id && r.state !== 'ended' && r.terminal)) {
        await deps.call('terminal.send', { terminal: r.terminal, text: showIds(projects, specChangedText(what)) }, 30000).then(() => told.push(r.role), () => {})
      }
      return { task: saved, told }
    }
    case 'task check': return checkOnGithub(deps, (await taskOf(cmd.task)).id, by)
    case 'task stop': {
      const task = await taskOf(cmd.task)
      if (cmd.forRoom) return { task: await pauseForRoom(deps, task.id, cmd.reason, by), paused: 'it goes on by itself once its machine has room' }
      return { task: await stopTask(deps, task.id, { who: 'coordinator', wake: turn !== 'user' }, cmd.reason, by) }
    }
    case 'task move': {
      const task = await taskOf(cmd.task), to = machineNamed(needProject(), deps.machines(), cmd.to)
      if ('refused' in to) throw new HerdrError('refused', to.refused)
      const { task: moving, move } = await moveTask(deps, task.id, to.machine, { by, why: cmd.reason, ...(turn !== 'user' ? { wake: { autopilot: pilot } } : {}) })
      return {
        task: moving,
        moving: `${movingText(move)}: its log says how it ends; if a step fails, it goes on on ${move.fromLabel}`,
        conversation: move.fresh ? `stays on ${move.fromLabel} (${move.fresh}): the agent starts fresh there, with a handover note` : 'goes with it: the agent goes on there in the same conversation',
      }
    }
    case 'task remove': {
      const task = await taskOf(cmd.task)
      return removeTask(deps, task.id, { who: 'coordinator', wake: turn !== 'user' }, cmd.reason, by)
    }
    case 'task order': {
      if (turn !== 'user' && !pilot?.on) throw new HerdrError('refused', 'In a wake, the board is ordered only with the autopilot on')
      const picked = await Promise.all(cmd.tasks.map(taskOf))
      const mine = (await store.tasks()).filter(x => x.project === key)
      const r = orderTasks(mine, picked.map(x => x.id))
      if ('refused' in r) throw new HerdrError('refused', r.refused)
      // Read again: the engine may have moved it since.
      for (const x of picked) await store.saveTask({ ...(await store.task(x.id)) ?? x, order: r.order[x.id] })
      await store.logProject(key, { by, text: `put first on the board, in this order: ${cmd.tasks.join(', ')}`, ...(rec?.turn?.said ? { said: rec.turn.said } : {}) })
      return { ordered: cmd.tasks, tasks: boardOrder(await store.tasks()).filter(x => x.project === key && !x.step?.done).map(x => x.id) }
    }
    case 'task add': {
      const look = turn === 'wake' && !!rec?.turn?.look
      // Another project's: its own new-work limit and count hold too, beside the acting coordinator's.
      const cross = !main && pk !== scope && pilotRec ? pilotRec : undefined
      const why = addRefusal(pilot, !asked) ?? (look ? lookAddRefusal(pilot, today((cross ?? rec)?.lookAdded, Date.now())) ?? (cross ? lookAddRefusal(rec?.autopilot, today(rec?.lookAdded, Date.now())) : undefined) : undefined)
      if (why) throw new HerdrError('refused', why)
      if (!Object.hasOwn(needPlan().taskTypes, cmd.type)) throw new HerdrError('bad_input', `No task type "${cmd.type}": ${Object.keys(t!.taskTypes).join(', ')}`)
      // Added in the user's turn (or relayed by Alfred): their request, never held by the pace.
      // The task's own prefs, else its type's and the workflow's: a misfit there is refused here too, not only at its start.
      const misfit = modelRefusal(needPlan(), { type: cmd.type, ...(cmd.prefs ? { prefs: cmd.prefs } : {}) }, await namedAgents())
      if (misfit) throw new HerdrError('refused', misfit)
      if (cmd.refs?.length && !(await store.task(storedTaskId(projects, cmd.feature!) ?? cmd.feature!))?.plan?.file) throw new HerdrError('bad_input', `--refs: ${cmd.feature} has no plan file: name it when the feature is split ("plan": "<the path of its tasks.md>")`)
      const added = await store.addTask({ project: key, title: cmd.title, type: cmd.type, description: cmd.description ?? '', after: cmd.after ?? '', ...(cmd.mergeAfter ? { mergeAfter: cmd.mergeAfter } : {}), files: cmd.files ?? [], ...(cmd.feature ? { feature: cmd.feature } : {}), ...(cmd.refs?.length ? { refs: cmd.refs } : {}), ...(cmd.weight ? { weight: cmd.weight } : {}), ...(cmd.fromBranch ? { fromBranch: cmd.fromBranch } : {}), ...(cmd.context ? { context: cmd.context } : {}), ...(cmd.prefs ? { prefs: cmd.prefs } : {}), origin: asked ? 'user' : 'coordinator', addedBy: scope })
      const task = !asked ? { ...added, autopilot: true as const } : added
      if (look) await store.saveCoordinator({ ...rec!, lookAdded: bump(rec!.lookAdded, Date.now()) })
      if (look && cross) { const c = (await store.coordinator(cross.project))!; await store.saveCoordinator({ ...c, lookAdded: bump(c.lookAdded, Date.now()) }) }
      return { task: await store.logTask(task, by, `added the task${cmd.after ? `, after ${cmd.after}` : ''}${cmd.mergeAfter ? `, merging after ${cmd.mergeAfter}` : ''}`) }
    }
    case 'pr merge': {
      if (main) throw new HerdrError('refused', 'pr merge is the project coordinator\'s')
      const proj = needProject()
      if (proj.git === false) throw new HerdrError('refused', 'The project has no git repository')
      const base = { guards: t?.guards, turn, userSaid: cmd.userSaid }
      // No GitHub call in a wake or with the guard off.
      const ask = prMergeAskRefusal(base)
      if (ask) throw new HerdrError('refused', ask)
      const taskLinks = (await store.tasks()).flatMap(x => [...(x.links ?? []).map(l => l.url), ...(x.branch ? [x.branch] : [])])
      const sh = actionShell(deps, machineOn(deps, proj.machine).on)
      const view = await sh(`cd "$1" || exit 1; gh pr view "$2" --json ${PR_FIELDS}`, [proj.path, String(cmd.pr)])
      let pr: ContributorPr | null = null
      if (view.code === 0) try { pr = JSON.parse(view.out.trim().split('\n').find(l => l.startsWith('{')) ?? '') as ContributorPr } catch { throw new HerdrError('failed', 'Unreadable PR details') }
      else if (!/could not resolve|not found/i.test(view.out)) throw new HerdrError('failed', `gh pr view: ${view.out.trim().split('\n').pop() ?? ''}`)
      const why = prMergeRefusal({ ...base, pr, taskLinks })
      if (why) throw new HerdrError('refused', why)
      const m = await sh(SCRIPT.merge, [proj.path, pr!.url, pr!.headRefOid, cmd.method ?? ''])
      if (m.code !== 0) throw new HerdrError('failed', `gh pr merge: ${m.out.trim().split('\n').pop() ?? ''}`)
      await store.logProject(proj.key, { by, pr: pr!.number, text: `merged contributor PR #${pr!.number} into ${pr!.baseRefName}${cmd.method ? ` (${cmd.method})` : ''} on the user's yes: "${cmd.userSaid}"`, ...(rec?.turn?.said ? { said: rec.turn.said } : {}) })
      return { merged: pr!.url, into: pr!.baseRefName }
    }
    case 'report back': case 'report close': {
      const task = await taskOf(cmd.task)
      if (!task.report) throw new HerdrError('refused', 'No open report on this task: the user withdrew it, or it is closed')
      if (cmd.name === 'report back') return { task: await userEvent(store, task.id, { kind: 'back', note: cmd.text }, by) }
      return { task: await store.logTask({ ...task, report: undefined }, by, `closed the reported problem: ${cmd.text.slice(0, 300)}`) }
    }
    case 'task decide': {
      const task = await taskOf(cmd.task), now = Date.now()
      // A pass the engine does not offer: only on a spec change its reason cites.
      const y = task.step?.yourTurn, onSpec = cmd.choice === 'pass' && y?.reason === 'rounds' && !y.advice?.options.includes('pass')
      const cited = onSpec ? citedSpecChange(task, cmd.reason) : undefined
      if (cited && 'refused' in cited) throw new HerdrError('refused', cited.refused)
      const plan = planOf(needPlan(), task, p), state = task.step ?? initialState(), step = currentStep(plan, state)?.id ?? ''
      const r = onEvent(plan, state, { kind: 'decide', by: 'coordinator', choice: cmd.choice, note: cmd.reason, ...(cited ? { spec: true as const } : {}) }, now)
      if (r.refused) throw new HerdrError('refused', r.refused)
      const line = r.effects.flatMap(e => (e.kind === 'log' ? [e.text] : [])).join('; ')
      const next = { ...task, step: r.state }
      return { task: await store.logTask(next, by, line), effects: r.effects.filter(e => e.kind !== 'log'),
        ...(cited ? { tellUser: `In your next message, tell the user you passed ${step} of ${task.id} on the spec change of ${new Date(cited.at).toISOString().slice(0, 10)}: ${cmd.reason}` } : {}) }
    }
  }
}

// Why the coordinator may not change the template to `next`; the same checks
// when the user accepts it later, against the template as it is then.
function editRefusal(t: Template | null, next: Template, turn: Turn, key?: string) {
  const why = templateEditRefusal(t, next, turn, key)
  if (why) throw new HerdrError('refused', why)
}

// What became of a proposal; summary: its own changes (an older proposal,
// without them, against the workflow as it is now).
function answerOf(p: Proposal, outcome: ProposalOutcome, by: string, t?: Template | null): ProposalAnswer {
  const c = p.changes ?? workflowChanges(t ?? null, p.template)
  return { outcome, at: Date.now(), by, proposedAt: p.at, ...(p.id ? { proposalId: p.id } : {}), summary: changeSummary(c), title: changeTitle(c) }
}
const answersOf = (rec?: CoordinatorRecord | null) => rec?.answers ?? (rec?.answered ? [rec.answered] : [])
// The record with one more answer, the oldest dropped past PROPOSAL_ANSWERS.
function withAnswer<R extends CoordinatorRecord>(rec: R, a?: ProposalAnswer | false): R {
  if (!a) return rec
  const { answered: _old, ...rest } = rec
  return { ...rest, answers: [...answersOf(rec), a].slice(-PROPOSAL_ANSWERS) } as R
}

// Install the proposal and mark the one actually displaced, not a snapshot
// that may have been answered while the next proposal was being prepared.
export async function saveWorkflowProposal(store: PmStore, key: string, proposal: Proposal) {
  let replaced: Proposal | undefined
  await store.updateCoordinator(key, (current) => {
    replaced = current?.proposal
    if (proposal.renames && replaced && !replaced.renames)
      throw new HerdrError('refused', 'Another workflow proposal is waiting: answer it before proposing task type renames')
    const record = current ?? { project: key, tokenHash: '' }
    const answer = replaced && (proposal.by !== 'main' || proposal.renames || replaced.renames)
      ? answerOf(replaced, 'replaced', replaced.by === 'main' ? ALFRED : coordinatorBy(key))
      : undefined
    return { ...withAnswer(record, answer), proposal }
  })
  return replaced
}

// The user's answer to the coordinator's template change. Accepted: saved,
// written to the workflow's log (by the coordinator, with the user's sentence),
// and the coordinator's role files refreshed.
export async function answerProposal(deps: Deps, key: unknown, accept: unknown, proposalId?: unknown) {
  const { store } = deps
  const rec = typeof key === 'string' ? await store.coordinator(key) : null
  if (!rec?.proposal) throw new HerdrError('not_found', 'No template change waits for you')
  const { proposal } = rec
  const replaced = 'This workflow proposal no longer waits for you: review the current proposal'
  if (proposalId !== proposal.id) throw new HerdrError('refused', replaced)
  if (proposal.id !== undefined || proposal.renames !== undefined || proposal.renameBase !== undefined) {
    if (typeof proposal.id !== 'string' || !proposal.id || !proposal.renames) throw new HerdrError('refused', 'Invalid workflow rename proposal')
    if (typeof accept !== 'boolean') throw new HerdrError('bad_input', 'accept must be true or false')
    if (!accept) {
      await store.closeWorkflowRenameProposal(rec.project, proposal.id, 'refused')
      return { accepted: false }
    }
    await store.renameWorkflowTypes(rec.project, proposal.renames, {
      base: proposal.base, proposalId: proposal.id, by: coordinatorBy(proposal.by === 'main' ? MAIN : rec.project), said: proposal.said,
    })
    if (rec.terminal) await writeRoleFiles(deps, rec.project, { generatedOnly: true }).catch(() => {})
    return { accepted: true }
  }
  const p = (await store.projects()).find(x => x.key === rec.project)
  const t = p ? await store.workflow(p.key) : null
  // The proposer learns the answer in its conversation (cardOutcome.ts).
  const tell = async (a: ProposalAnswer) => {
    const { outcome } = a
    const what = `${a.title}${a.summary?.length ? ` (${a.summary.join('; ')})` : ''}`
    const said = outcome === 'accepted' ? 'Applied' : outcome === 'refused' ? 'Cancelled' : 'Not applied'
    await tellCardOutcome(deps, proposal.by === 'main' ? MAIN : rec.project, `${said}: ${what}${said === 'Not applied' ? `: ${outcome}` : ''}`).catch(() => {})
  }
  const done = async (outcome: ProposalOutcome) => {
    const a = answerOf(proposal, outcome, 'user', t)
    await store.updateCoordinator(rec.project, (current) => {
      if (!current || !isDeepStrictEqual(current.proposal, proposal)) throw new HerdrError('refused', replaced)
      const { proposal: _proposal, ...rest } = current
      return withAnswer(rest, a)
    })
    await tell(a)
  }
  if (accept !== true) { await done('refused'); return { accepted: false } }
  // Its diff was made against that version: saved over a newer one, it would
  // undo a change the user made since.
  if ((t?.version ?? 1) !== proposal.base) {
    await done('outdated: the template changed since, propose again')
    throw new HerdrError('refused', 'The template changed since this proposal: ask the coordinator to propose again')
  }
  // The project's own workflow (a proposal made before workflows names the template it was copied from).
  const next = t ? { ...proposal.template, id: t.id } : proposal.template
  editRefusal(t, next, 'user', rec.project)
  const a = answerOf(proposal, 'accepted', 'user', t)
  await store.saveWorkflow(rec.project, next, {
    by: coordinatorBy(proposal.by === 'main' ? MAIN : rec.project), said: proposal.said, proposal: { expected: proposal, answer: a },
  })
  await tell(a)
  await writeRoleFiles(deps, rec.project).catch(() => {})
  return { accepted: true }
}

// A program and, for a harness that accepts one, its chosen model.
const agentOf = (v: { program?: unknown, model?: unknown }): CoordinatorAgent | null => (isCoordinatorProgram(v.program)
  ? { program: v.program, ...(typeof v.model === 'string' && validModel(v.program, v.model) && (v.program === 'claude' || v.program === 'codex' || v.program === 'omp' || v.program === 'agy') ? { model: v.model } : {}) }
  : null)
const BAD_AGENT = 'program: an agent that can coordinate (claude, codex, omp…)'
const BAD_PROJECT_AGENT = 'program: claude, codex or omp (Antigravity is available in Restart with…; other programs do not have the required repository guard)'
const BAD_AGY_MODEL = 'model: enter the exact Antigravity model ID from agy models'
// No agent chosen yet: Claude, as before (the client sends the user's first agent).
const FALLBACK: CoordinatorAgent = { program: 'claude' }

// A project's key, or the main coordinator's.
export const isCoordinatorKey = async (store: PmStore, key: unknown) =>
  key === MAIN || (typeof key === 'string' && (await store.projects()).some(p => p.key === key))

// The project's default coordinator agent, changed in one gesture.
export async function setCoordinatorAgent(store: PmStore, key: unknown, agent: { program?: unknown, model?: unknown }) {
  if (agent.program === 'agy') throw new HerdrError('bad_input', key === MAIN ? BAD_AGENT : 'Select Antigravity in Restart with…')
  const a = agentOf(agent)
  if (!a) throw new HerdrError('bad_input', BAD_AGENT)
  if (typeof key === 'string' && !canRunCoordinator(a.program, key)) throw new HerdrError('bad_input', BAD_PROJECT_AGENT)
  if (typeof key !== 'string' || !(await isCoordinatorKey(store, key))) throw new HerdrError('not_found', 'Unknown project')
  await store.saveCoordinator({ project: key, tokenHash: '', ...(await store.coordinator(key)), agent: a })
  return { agent: a }
}

// Asleep: its scheduled wakes are skipped, nothing to do or the new work limit of today reached.
function asleepOf(ap: Autopilot, tasks: Task[], c: CoordinatorRecord | null | undefined, now: number) {
  const k = ap.on ? scheduledWake(ap, tasks, c?.woke ?? {}, c?.userAt, today(c?.lookAdded, now)) : 'send'
  return k === 'idle' || k === 'limit' ? { asleep: k } : {}
}

// The autopilot's own starts since `since`, oldest first, from the task log (written
// once the worker runs): Keep the board busy's, a wake's, and a task held by a
// wake for room that the engine started once there was some. Never the user's.
const autopilotStart = (t: Task, text: string) =>
  text.startsWith(AUTOPILOT_STARTED.busy) || text === AUTOPILOT_STARTED.wake || (text === AUTOPILOT_STARTED.room && !!t.autopilot)
function startsSince(projects: Project[], tasks: Task[], since: number) {
  return tasks.flatMap(t => (t.log ?? []).filter(e => e.at >= since && autopilotStart(t, e.text)).map(e => ({ task: shownTaskId(projects, t.id), title: t.title, at: e.at })))
    .sort((a, b) => a.at - b.at)
}

const workOf = (w: WorkCounts) => (w.working || w.waiting.length ? { work: w } : {})
// Each project's coordinator: who answers, the agent of its kept conversation, its pending change.
export async function coordinatorsView(store: PmStore): Promise<CoordinatorView[]> {
  if (!(await store.enabled())) return []
  const now = Date.now(), [tasks, runs] = [await store.tasks(), await store.runs()]
  const projects = await store.projects(), holds = await slotsOf(store, projects)
  const cards = await countedCards(store, projects, tasks)
  // The timeline's start: yesterday's local midnight.
  const since = sinceYesterday(now), wakes = await store.wakes(now - since)
  // The automation proposals, for the card in the conversation of the one that made them.
  const byOf = (k: string) => (k === MAIN ? 'main' : k)
  const autoProps = (await Promise.all(projects.map(async x => (await store.automations(x.key)).proposals ?? []))).flat()
  // The main coordinator first; it has no autopilot (each project's coordinator runs its own).
  // A workspace's member has none: its workspace's coordinator handles its tasks.
  const own = projects.filter(p => coordinatorKey(p.key, projects) === p.key)
  return Promise.all([{ key: MAIN, name: await readAlfredName({}) }, ...own].map(async (p) => {
    const c = await store.coordinator(p.key)
    const current = c?.proposal ? await store.workflow(p.key) : null
    const changes = c?.proposal ? c.proposal.changes ?? workflowChanges(current, c.proposal.template) : undefined
    const moot = c?.proposal && !c.proposal.renames && p.key !== MAIN ? proposalMoot(c.proposal, current, await store.workflowLog(p.key), answersOf(c), p.key) : undefined
    const elsewhere = (c?.elsewhere ?? []).filter(e => now - e.at <= ELSEWHERE_MAX_AGE)
    const held = handledBy(p.key, projects), autopilot = c?.autopilot ?? DEFAULT_AUTOPILOT, mine = tasks.filter(t => held.some(x => x.key === t.project))
    const next = nextWakeAt(c?.autopilot, c?.ranAt, { ...(c?.atRan ? { at: c.atRan } : {}), ...c?.routineRan }, now)
    const paused = 'paused' in p ? p.paused ?? [] : []
    const usage = p.key === MAIN ? undefined : usageOf(projects, p.key, now)
    const busy = paused.filter(m => runs.some(r => r.state !== 'ended' && r.machine === m && mine.some(t => t.id === r.task)))
    return {
      ...(p.key === MAIN
        ? { main: true }
        : {
            autopilot, limits: limitsLeft(autopilot, mine, runs, now, holds),
            ...asleepOf(autopilot, mine, c, now), skippedToday: today(c?.skipped, now),
            ...(c?.woke?.at ? { wokeAt: c.woke.at } : {}),
            ...(next ? { nextWake: next } : {}),
            wakes: wakes.filter(w => w.coordinator === p.key && w.createdAt >= since).sort((a, b) => b.createdAt - a.createdAt),
            skips: (c?.skips ?? []).filter(x => x.at >= since), started: startsSince(projects, mine, since),
            ...await projectPace(store, p.key, undefined, now).then(s => (s ? { pace: paceGauge(s, now) } : {}), () => ({})),
          }),
      project: p.key, name: p.name, ...('coordinatorName' in p && p.coordinatorName ? { coordinatorName: p.coordinatorName } : {}), ...('machine' in p ? { machines: allowedMachines(p) } : {}), ...(paused.length ? { paused } : {}), ...(busy.length ? { busy } : {}), ...('git' in p && p.git === false ? { git: false as const } : {}), ...(c?.agent ? { agent: agentOf(c.agent) ?? FALLBACK } : {}), ...('from' in p && p.from ? { template: p.from.template } : {}),
      ...(c?.ran ? { ran: agentOf(c.ran) ?? FALLBACK } : {}), ...(c?.terminal ? { terminal: c.terminal } : {}),
      ...(c?.terminal && c.rested?.idle && c.rested.terminal === c.terminal ? { idleStopped: true as const } : {}),
      ...(c?.undelivered && !c.undelivered.queued ? { undelivered: { why: c.undelivered.why, at: c.undelivered.at, ...(c.undelivered.unsure && !c.undelivered.texts.length ? { unsure: true as const } : {}) } } : {}),
      ...(c?.proposal ? { proposal: { diff: c.proposal.diff, at: c.proposal.at, changes, template: c.proposal.template, by: c.proposal.by ?? (p.key === MAIN ? 'main' : p.key), ...(c.proposal.said ? { said: c.proposal.said } : {}), ...(c.proposal.saidAt ? { saidAt: c.proposal.saidAt } : {}), ...(c.proposal.renames ? { id: c.proposal.id, renames: c.proposal.renames } : {}) } } : {}),
      ...('label' in p && p.label ? { label: p.label } : {}), ...('color' in p && p.color ? { color: p.color } : {}),
      ...(answersOf(c).length ? { answers: answersOf(c) } : {}),
      ...(moot ? { proposalElsewhere: moot } : {}),
      ...(elsewhere.length ? { elsewhere } : {}),
      ...(usage ? { usage } : {}),
      ...('kind' in p && isWorkspace(p) ? { workspace: workspaceView(p, projects, tasks, cards) } : {}),
      ...(p.key === MAIN || ('kind' in p && isWorkspace(p)) ? {} : workOf(workCounts(mine, cards))),
      ...(autoProps.some(x => x.by === byOf(p.key)) ? { automationProposals: autoProps.filter(x => x.by === byOf(p.key)) } : {}),
    }
  }))
}

// The role files (and the `wherdr` script) in the coordinator's own folder,
// ~/.wherdr/pm/coordinators/<KEY> (pmHome.ts) on the project's machine; never ~/.claude
// or ~/.codex.
// The main coordinator's: Alfred's home (writeAlfredHome).
// generatedOnly: refresh an existing coordinator without changing project
// visibility or creating its personal files.
export async function writeRoleFiles(deps: Deps, key: string, { generatedOnly = false } = {}) {
  const { store } = deps
  if (key === MAIN) return { p: undefined, local: true, on: undefined, ...await writeAlfredHome(deps) }
  const projects = await store.projects()
  const found = projects.find(x => x.key === key)
  const p = found && (generatedOnly ? found : await ensureVisibility(deps, (await refreshGit(deps, found)).project))
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  const t = p ? await store.workflow(p.key) : null
  const { m, on } = machineOn(deps, p.machine)
  const home = await homeOf(deps, on)
  if (!home) throw new HerdrError('core', 'Home folder not found on the project\'s machine')
  const folder = `${home}/${pmDir()}/coordinators/${key}`
  // A workspace: its members' folders (rewritten at each start, so an adopted member is
  // covered from the next one) and the root's own instructions, read on its machine.
  const ws = isWorkspace(p) ? {
    members: membersOf(key, projects).map(x => ({ key: shownKey(x), path: x.path })),
    rules: (await Promise.all(ROOT_RULE_FILES.map(async file => {
      const r = await exec(deps, on, '[ -f "$1" ] && cat "$1"', [`${p.path.replace(/\/$/, '')}/${file}`])
      return r.code === 0 && r.out ? { file, text: r.out } : undefined
    }))).filter(r => !!r),
  } : {}
  for (const [file, text] of Object.entries(roleFiles(p, t, EXAMPLES, m.local ? docsDir() : undefined, k => { const x = projects.find(y => y.key === k); return x && shownKey(x) }, ws)))
    if ((await exec(deps, on, WRITE_SCRIPT, [`${folder}/${file}`], text)).code !== 0) throw new HerdrError('core', `Could not write ${file}`)
  if (!generatedOnly) {
    for (const [file, text] of Object.entries(OWN_ROLE_FILES))
      if ((await exec(deps, on, CREATE_SCRIPT, [`${folder}/${file}`], text)).code !== 0) throw new HerdrError('core', `Could not create ${file}`)
  }
  await exec(deps, on, 'chmod 755 "$1"', [`${folder}/bin/wherdr`])
  return { p, local: !!m.local, on, folder, first: false, v2: false, none: false }
}

// Lines added to the end of a project coordinator's memory.md, on the
// project's machine (created first when missing, with a line break before them).
const APPEND_SCRIPT = 'mkdir -p "$(dirname "$1")" && { [ -e "$1" ] || printf \'%s\' "$2" > "$1"; } && { [ -z "$(tail -c 1 "$1")" ] || echo >> "$1"; } && cat >> "$1"'
export async function appendCoordinatorMemory(deps: Deps, key: string, lines: string[]) {
  const p = (await deps.store.projects()).find(x => x.key === key)
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  const { on } = machineOn(deps, p.machine)
  const home = await homeOf(deps, on)
  if (!home) throw new HerdrError('core', 'Home folder not found on the project\'s machine')
  const file = `${home}/${pmDir()}/coordinators/${key}/memory.md`
  if ((await exec(deps, on, APPEND_SCRIPT, [file, OWN_ROLE_FILES['memory.md']!], `${lines.join('\n')}\n`)).code !== 0) throw new HerdrError('core', 'Could not write memory.md')
  return { file, added: lines.length }
}

// wherdr's docs on its own machine: the running build's, so an update brings new ones.
const docsDir = () => findDocsDir()

// At wherdr's start (an update included): every running coordinator's role
// files rewritten, Alfred's home too. Nothing else: no message, no wake; each
// one learns of an update on its next command (takeUpdateNotice).
export async function rewriteRoleFiles(deps: Deps) {
  for (const c of await deps.store.coordinators())
    if (c.terminal) await writeRoleFiles(deps, c.project).catch(() => {})
}

// The line the coordinator's next command starts with, once, when wherdr was
// updated since its session started; then it counts as told.
export async function takeUpdateNotice(store: PmStore, key: string | null) {
  const rec = key ? await store.coordinator(key) : null
  const line = updateNotice(rec, wherdrVersion())
  if (line) await store.saveCoordinator({ ...rec!, told: wherdrVersion() })
  return line
}

const alfredAgent = (program: unknown): CoordinatorAgent | null => (isAlfredProgram(program) ? { program } : null)
const readAlfredName = (deps: { alfredHome?: string }) => fs.readFile(path.join(homeOfAlfred(deps), 'identity.md'), 'utf8').then(alfredName, () => alfredName(''))

// The v2 projects, read now from herdr-projects' board on this machine (read
// only): HERDR_PROJECTS_HOME and HERDR_PROJECTS_DATA_DIR, as herdr-projects finds them.
export async function v2Projects(store: PmStore, hpDir?: string): Promise<V2Candidate[]> {
  return readV2Projects(hpDir ?? projectsHome(process.env, HOME), await store.projects(), undefined, hpDir ? undefined : projectsDataDir(process.env, HOME))
}

// Alfred's home, on wherdr's own machine: wherdr's files rewritten at each
// start (an update ships new ones), its own files created once.
// first: identity.md was just created, so this is its very first start.
// v2: the user comes from wherdr v2: its herdr-projects board has projects.
export async function writeAlfredHome(deps: Deps) {
  const folder = homeOfAlfred(deps)
  const projects = await deps.store.projects()
  const docs = docsDir()
  const main = mainRoleFiles(projects)
  const v2 = (await v2Projects(deps.store)).length > 0
  const files = { ...main, ...alfredFiles({ home: folder, version: wherdrVersion(), docs, address: coordinatorUrls(new URL('http://127.0.0.1')), pm: await deps.store.enabled(), projects, v2 }, main['AGENTS.md']!.split('\n')) }
  for (const [file, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(folder, file)), { recursive: true, mode: 0o700 })
    await fs.writeFile(path.join(folder, file), text, { mode: 0o600 })
  }
  await fs.chmod(path.join(folder, 'bin/wherdr'), 0o755)
  let first = false
  for (const [file, text] of Object.entries(OWN_FILES)) {
    try { await fs.writeFile(path.join(folder, file), text, { flag: 'wx', mode: 0o600 }); if (file === 'identity.md') first = true }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  }
  return { folder, first, v2, none: !projects.length }
}

// The sidebar's Alfred row: its name (identity.md), the program the user chose
// (none yet: the sheet asks before its first start), the one running, and its conversation.
// withV2: also the number of wherdr v2 projects not set up in v3 yet (Home says so).
export async function alfredView(deps: { store: PmStore, alfredHome?: string, herdrProjects?: string }, withV2 = false) {
  const c = await deps.store.coordinator(MAIN)
  const made = withV2 ? await deps.store.projects() : []
  const v2 = withV2 ? (await v2Projects(deps.store, deps.herdrProjects).catch(() => [])).filter(x => !made.some(p => p.path === x.path || p.name === x.name)).length : 0
  return { name: await readAlfredName(deps), ...(isAlfredProgram(c?.agent?.program) ? { program: c.agent.program } : {}), ...(isAlfredProgram(c?.ran?.program) ? { ran: c.ran.program } : {}), ...(c?.terminal ? { terminal: c.terminal } : {}), ...(v2 ? { v2 } : {}) }
}

// Where the coordinator reaches wherdr: loopback on the wherdr host; from
// another machine, wherdr's published (tailnet) address.
export interface CoordinatorUrls { local: string, remote?: string }
const LOOPBACK = /^(localhost|127\.|\[::1\])/
// here: the address the request came to (used when wherdr has no published one).
// The port this server listens on, as Nitro's node server picks it: 3000
// when nothing sets it (.output/server/index.mjs started directly; the
// wherdr command and npm start always set PORT).
export const serverPort = (env: NodeJS.ProcessEnv = process.env) => env.NITRO_PORT || env.PORT || '3000'
export function coordinatorUrls(here: URL): CoordinatorUrls {
  const port = serverPort()
  let published = ''
  try { published = JSON.parse(fsSync.readFileSync(APP_URL_FILE, 'utf8'))?.url || '' } catch {}
  const remote = published || ENV_APP_URL || (LOOPBACK.test(here.hostname) ? '' : here.origin)
  return { local: `http://127.0.0.1:${port}`, ...(remote ? { remote: remote.replace(/\/$/, '') } : {}) }
}

// omp's newest session file of a folder, on the machine that runs it (omp keeps them in a folder named
// after the working folder, as transcripts.ts does); none: the folder has no conversation.
const OMP_LAST_SESSION = 'f="$1"; case "$f" in "$HOME"/*) n="-${f#"$HOME"/}";; *) n="--${f#/}--";; esac; n=$(printf %s "$n" | tr "/\\\\:" "---"); ls -t "$HOME/.omp/agent/sessions/$n"/*.jsonl 2>/dev/null | head -n 1'

// When a project coordinator starts: its files, a new token, how to start it.
export async function prepareCoordinator(deps: Deps, key: string, program: CoordinatorProgram, urls: CoordinatorUrls, resumeAsked = false, model?: string) {
  const { p, local, on, folder, first, v2, none } = await writeRoleFiles(deps, key)
  const url = local ? urls.local : urls.remote
  if (!url) throw new HerdrError('unreachable', 'The project\'s machine cannot reach this wherdr: publish it on your tailnet first (Settings › Phone)')
  // Antigravity activates its token only once the new terminal has started.
  const token = program === 'agy' ? randomBytes(32).toString('hex') : await issueToken(deps.store, key)
  if (key === MAIN) await issueAlfredToken(deps.store, folder!)
  let session: string | undefined
  if (resumeAsked && program === 'omp') session = (await exec(deps, on, OMP_LAST_SESSION, [folder])).out || undefined
  // omp with no session file yet (stuck before its first reply): a new conversation, so a restart still unblocks it.
  const resume = resumeAsked && (program !== 'omp' || !!session)
  // Alfred starts with its greeting (startPrompt); a resumed conversation had it already.
  const prompt = key === MAIN && !resume ? [startPrompt(first, await readAlfredName(deps), v2, none)] : []
  return { on, folder, resume, argv: coordinatorArgs(program, folder, p?.path, isPlainFolder(p), session ?? resume, model), prompt, env: { WHERDR_PM_TOKEN: token, WHERDR_URL: url, DISABLE_AUTOUPDATER: '1' } }
}

// Starts the coordinator in its folder, with its model (else its harness's default), token in its environment,
// its folder's bin/ (the `wherdr` script) first in its PATH.
// first: messages it gets once ready, after its own start prompt.
// resume: its last conversation again (after its machine restarted, say), with
// the agent that ran it, instead of a new one.
// woken: a wake starts it, so it stops again after it (pmCoordinatorRest.ts).
// user: `first` is the user's own message.
// check: run once no other start of it is under way; it throws to give this one up.
type StartAgent = { program?: unknown, model?: unknown, resume?: unknown }
type Woken = Omit<WokenBy, 'terminal' | 'userAt'>
export const startCoordinator = (deps: Deps, key: unknown, agent: StartAgent, urls: CoordinatorUrls, first: string[] = [], woken?: Woken, user = false, check?: () => Promise<void>) =>
  launchAlone(key, async () => { await check?.(); return launchCoordinator(deps, key, agent, urls, first, woken, user) })

// One start of a coordinator at a time, the user's and a wake's: the next one reads what the one before left.
const launching = new Map<unknown, Promise<unknown>>()
export const isStarting = (key: string) => launching.has(key)
export const launchSettled = async (key: string) => { await launching.get(key)?.catch(() => {}) }
export async function launchAlone<T>(key: unknown, run: () => Promise<T>): Promise<T> {
  const mine = (launching.get(key) ?? Promise.resolve()).catch(() => {}).then(run)
  launching.set(key, mine)
  try { return await mine }
  finally { if (launching.get(key) === mine) launching.delete(key) }
}

// In launchAlone only. A start that fails before its terminal is on the record leaves the conversation
// before it as it was (issueToken dropped it): the next try takes it up again.
export async function launchCoordinator(deps: Deps, key: unknown, agent: StartAgent, urls: CoordinatorUrls, first: string[], woken?: Woken, user = false) {
  if (typeof key !== 'string') throw new HerdrError('not_found', 'Unknown project')
  // Its stop's last read, still to do, would go with the record this start replaces.
  if (agent.resume === true) await settleEnd(deps, key)
  const was = await deps.store.coordinator(key)
  try { return await launch(deps, key, agent, urls, first, woken, user) }
  catch (e) {
    if (was?.terminal) await deps.store.updateCoordinator(key, f => (f && !f.terminal ? { ...f, terminal: was.terminal, ran: was.ran, tokenHash: was.tokenHash, turn: f.turn ?? was.turn } : null)).catch(() => {})
    throw e
  }
}

async function launch(deps: Deps, key: string, agent: StartAgent, urls: CoordinatorUrls, first: string[], woken?: Woken, user = false) {
  const projects = await deps.store.projects()
  const ws = coordinatorKey(key, projects)
  if (ws !== key) throw new HerdrError('refused', `${key} is a member of workspace ${ws}, whose coordinator handles its tasks: it has none of its own`)
  const before = await deps.store.coordinator(key)
  const resumeAsked = agent.resume === true
  if (resumeAsked && !before?.ran) throw new HerdrError('bad_input', 'No conversation to resume: start a new one')
  // No agent given: the project's default. Alfred: a program only, with its own default model.
  const a = resumeAsked ? agentOf(before!.ran!) : key === MAIN ? alfredAgent(agent.program ?? before?.agent?.program)
    : agentOf(agent.program === undefined ? before?.agent ?? FALLBACK : agent)
  if (!a) throw new HerdrError('bad_input', BAD_AGENT)
  if (!canRunCoordinator(a.program, key)) throw new HerdrError('bad_input', BAD_PROJECT_AGENT)
  const { program } = a
  if (resumeAsked && !canResume(program)) throw new HerdrError('bad_input', 'Only a Claude, Codex or omp conversation can be resumed: start a new one')
  const p = projects.find(x => x.key === key)
  const agy = program === 'agy'
  if (agy) {
    if (!a.model) throw new HerdrError('bad_input', BAD_AGY_MODEL)
    if (!p) throw new HerdrError('not_found', 'Unknown project')
    // The catalogue is the project's machine and account's. Check it before
    // rewriting role files, making a terminal or changing the current record.
    const { on } = machineOn(deps, p.machine)
    const checked = await exec(deps, on, `${PATH_SETUP}; ${agyModelCheck(a.model)}`, [], undefined, 10)
    if (checked.code !== 0) throw new HerdrError('core', checked.err || checked.out || 'Could not check Antigravity models on the project’s machine')
  }
  const c = await prepareCoordinator(deps, key, program, urls, resumeAsked, a.model)
  const { resume } = c
  // What the user applied on its cards while it did not run, said once (a resume too).
  const notes = cardNotesMessage(before)
  // Its very first start on a git project with no accepted workflow: its first reply proposes one.
  const git = key !== MAIN && (await deps.store.project(key))?.git !== false // read again: this start may have found git
  // A new workspace's: its first reply offers to build the map.
  const fresh = !resume && !before?.ran
  const proposes = fresh && isWorkspace(p) ? [WORKSPACE_FIRST]
    : git && fresh && isDefaultWorkflow(await deps.store.workflow(key)) ? [FIRST_REPLY] : []
  // First messages its last session never got (coordinatorFirst.ts): given again, once.
  // Alfred's start prompt is made anew at each start: an old one is not given again.
  // One it may have got stays on the record, never given again: only such a prompt of Alfred's, alone, is dropped.
  const lost = undeliveredOf(before), notGiven = (x: string) => !first.includes(x) && !proposes.includes(x)
  const pending = c.prompt.length ? [] : (lost?.texts ?? []).filter(notGiven)
  const stillUnsure = (u = lost) => attempts(u).filter(({ text: x }) => !(c.prompt.length && isStartPrompt(x) && !x.includes('\n\n')))
  const prompt = [...c.prompt, ...first, ...proposes, ...pending, ...notes]
  const startProposal = (x: string) => x === FIRST_REPLY || x === WORKSPACE_FIRST
  const fromUser = user || [...proposes, ...pending].some(startProposal) || (pending.length > 0 && !!lost?.user)
  // A resumed Codex reads a word after `resume --last` as a session: its messages are typed.
  const asArg = promptAsArg(program, key) && !resume
  // Codex takes one [PROMPT] argument: its messages go as one.
  const argv = asArg && prompt.length ? withFirstMessage(program, c.argv, prompt.join('\n\n')) : c.argv
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  // One start at a time (coordinatorFirst.ts): the one before is up first.
  const up = await startTurn(deps)
  const ranAt = Date.now()
  let address: string
  try {
    address = (await deps.call<{ address: string }>('terminal.run', {
      cwd: c.folder, ...(c.on ? { on: c.on } : {}), no_parent: true, wait: false, env: c.env,
      labels: { 'wherdr.install': await deps.store.install(), 'wherdr.coordinator': key },
      line: `${PATH_SETUP}; export PATH=${quote(`${c.folder}/bin`)}:"$PATH"; exec ${argv.map(quote).join(' ')}`,
    }, 30000)).address
    // Only trust the coordinator's own folder, not a project it can read.
    void answerOwnTrust(deps, address, c.folder, agy).catch(() => {})
    if (agy) {
      const failed = await launchFailure(deps, address, deps.launchWatchMs ?? 2000, true)
      if (failed) throw new HerdrError('core', `Antigravity stopped right after starting (exit code ${failed.code}). Last output:\n${failed.lines || '(none)'}`)
    }
  } catch (e) { up(); startFailure(e) }
  // Alfred and Antigravity keep the agent the user picked on a successful start.
  // version: what this session knows (takeUpdateNotice tells it of an update).
  // Typed messages stay queued on its record until each is sent (a restart delivers the rest).
  const queued = !asArg && prompt.length ? queuedFirst(prompt, fromUser) : undefined
  await deps.store.updateCoordinator(key, (current) => {
    const { told: _told, cardNotes, undelivered: _lost, wokenBy: _woken, rested: _rested, ...rec } = current ?? { project: key, tokenHash: '' } as CoordinatorRecord
    // Noted since this start read them: said later (tellKeptNotes).
    const kept = cardNotes?.filter(x => !before?.cardNotes?.includes(x))
    // As it is now: one a check found meanwhile stays cleared.
    const now = undeliveredOf(current), undelivered = withUnsure(queued, stillUnsure(now), now)
    return {
      ...rec, terminal: address, ran: a, version: wherdrVersion(), ...(kept?.length ? { cardNotes: kept } : {}),
      ...(agy ? { tokenHash: sha(c.env.WHERDR_PM_TOKEN).toString('hex'), turn: undefined } : {}),
      ...(key === MAIN || agy ? { agent: a } : {}),
      ...(undelivered ? { undelivered } : {}),
      // userAt as before this start: the user who wrote meanwhile keeps it up.
      ...(woken ? { wokenBy: { ...woken, terminal: address, ...(before?.userAt !== undefined ? { userAt: before.userAt } : {}) } } : {}),
    }
  })
  // Its turn follows the user's clicks (the new token cleared it): it may propose the next card.
  // Its first reply's workflow proposal follows the user's start. A replayed message
  // keeps no more than it can show it came with (WHR-512): the start's own proposal,
  // the user's; card notes, a card's; anything else (a relay, a report), a relay's.
  const said = [...proposes, ...pending, ...notes]
  const kind = [...proposes, ...pending].some(startProposal) ? 'user' : pending.every(x => cardNoteOf(x) !== null) ? 'card' : 'relay'
  if (said.length) {
    const came = (await deps.store.coordinator(key))?.userAt !== before?.userAt
    await noteTurn(deps.store, key, kind, said.join('\n\n'))
    // That turn is the start's own, not the user coming to it.
    if (woken && !came) await deps.store.updateCoordinator(key, f => (f?.wokenBy?.terminal === address ? { ...f, wokenBy: { ...f.wokenBy, userAt: f.userAt } } : null))
  }
  // Typed one after another once the program is ready (in the background: it may wait
  // on a dialog), each outcome logged; saved first, so that a failure stays on its record.
  // The start queue (startTurn) moves on once its session is up.
  // A fresh Claude, Codex or omp has them on its command line: watched until its session is up.
  void deliverFirst(deps, key, address, prompt, up, asArg, fromUser, ranAt).catch(() => up())
  // This conversation replaces the one before (another agent's, or ended).
  if (before?.terminal && before.terminal !== address) await deps.call('terminal.kill', { terminal: before.terminal }, 15000).catch(() => {})
  return { terminal: address, folder: c.folder }
}

// The folder trust dialog on the coordinator's own folder, which wherdr made:
// answered once, so a first start does not stop on it.
// Watches until the agent is ready or gone, at most readyWatchMs (30 s).
export async function answerOwnTrust(deps: CoreAdminDeps, address: string, folder: string, agy = false) {
  const end = Date.now() + (deps.readyWatchMs ?? 30_000)
  while (Date.now() < end) {
    const t = await deps.call<{ state?: string, status?: string | { state?: string } | null }>('terminal.get', { terminal: address }, 3000).catch(() => null)
    const state = typeof t?.status === 'string' ? t.status : t?.status?.state
    if (!t?.state || t.state === 'finished' || state === 'idle' || state === 'working') return false
    if (!agy || state === 'blocked') {
      const screen = String((await deps.call<{ text?: string }>('terminal.read', { terminal: address, lines: agy ? 0 : 30 }, 3000).catch(() => null))?.text || '')
      const keys = agy ? agyTrustKeys(screen, folder) : trustKeys(screen, folder)
      if (keys) return deps.call('terminal.keys', { terminal: address, keys }, 10000).then(() => true)
    }
    await new Promise(r => setTimeout(r, deps.pollMs ?? 500))
  }
  return false
}
