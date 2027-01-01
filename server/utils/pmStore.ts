// Project management storage, in DATA_DIR/projects/ (one engine, on the wherdr
// host): pm.json (the on/off switch and this install's id), projects.json,
// templates/<id>.json, template-log/<id>.json (saved templates, no longer shown),
// workflows/<KEY>.json, workflow-log/<KEY>.json (each project's own copy, what its tasks follow), project-log/<KEY>.json, tasks/<KEY>-<n>.json, runs/<id>.json, receipts/<id>.json,
// shots/<KEY>-<n>/<file> (a task's screenshots),
// coordinators/<KEY>.json (the hash of the coordinator's token, its current turn, its autopilot),
// wakes.jsonl (the coordinators' wake queue, append-only: the last line of an id wins),
// automations/<KEY>.json (the project's automations and where its tasks stood at the last tick),
// incidents.json (why agents were gone, newest last: shared/pm/incident.ts),
// setup-streaks.json (consecutive worktree fallbacks by project generation and machine),
// maps/<WS>.json (a workspace's map: shared/pm/workspaceMap.ts),
// env-trust/<KEY>/<recipe>.json, envs/<id>.json, env-strays.json (approved recipes, environments made, unknown ones: pmEnvTrust.ts, pmEnvironment.ts).
// env-files/<KEY>-<addedAt>/ (what the user puts there for the project's environments: pmEnvLink.ts).
// Atomic writes (temp file + rename), one at a time. Accepted type renames
// additionally use a redo journal and a reader barrier. Switched off, every
// write is refused except turning it back on.
import type { WokenBy } from './pmCoordinatorRest'
import type { SetupInstallWarning, SetupOutcome } from '../../shared/pm/setupFallback'
import type { Pushed } from './pmFinish'
import { namedAgents } from './settings'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { UiCard } from '../../shared/uiActions'
import { allowedMachines, cleanProjectInput, cloneOn, isBranch, isGitBranch, isPaused, machinesOf, preferredMachineOf, isTemplateId, KEY_RE, type PmOverview, type Project, type ProjectUpdate, type TemplateInfo } from '../../shared/pm/project'
import { defaultColor, keyClash, projectOf, renamed, showIds, shownKey, storedTaskId } from '../../shared/pm/projectKey'
import { projectPlace } from '../../shared/pm/places'
import type { RepoVisibility } from '../../shared/pm/visibility'
import { WEIGHTS, checkSetup, defaultWorkflow, isContextError, isWeight, readContext, startOverFrom, validateTemplate, type Guards, type Template, type WorkflowError } from '../../shared/pm/workflow'
import { checkTaskContext } from '../../shared/pm/context'
import { templateChanges, type LogEntry } from '../../shared/pm/templateText'
import { taskPlan, taskPrefsOf, type Run, type Task, type TaskLogEntry } from '../../shared/pm/run'
import { runEnded } from '../../shared/pm/attempts'
import { replan } from '../../shared/pm/steps'
import { renameWorkflowTypes as renamedWorkflow } from '../../shared/pm/workflowNames'
import { afterIds } from '../../shared/pm/advance'
import { parseFiles } from '../../shared/pm/files'
import type { Receipt } from '../../shared/pm/actions'
import { SHOT_FILE_RE } from '../../shared/pm/shots'
import { withMark } from '../../shared/pm/times'
import { HerdrError } from './herdr'
import type { FolderOptions } from '../../shared/pm/newProject'
import type { Elsewhere } from '../../shared/pm/elsewhere'
import { MAIN, sameGuards, type CoordinatorAgent, type NotedTurn, type Proposal, type ProposalAnswer } from '../../shared/pm/coordinator'
import type { Incident } from '../../shared/pm/incident'
import { DEFAULT_RELEASE_IDLE_MIN } from '../../shared/pm/releaseIdle'
import { NEW_AUTOPILOT, type Autopilot, type DayCount, type LastWake, type TaskStatus } from '../../shared/pm/autopilot'
import { readQueue, sinceYesterday, type Wake, type WakeSkip } from '../../shared/pm/wakes'
import type { HealthSent } from '../../shared/pm/health'
import type { Automation, AutomationProposal, Mark } from '../../shared/pm/automations'
import { EXAMPLES } from '../../shared/pm/examples'
import { afterRefusal, subTasks } from '../../shared/pm/feature'
import { parseRefs } from '../../shared/pm/planRefs'
import { eventOf, stateChanges, type TaskStateName } from '../../shared/pm/onState'
import { FEATURE, SHARED_FIELDS, backToWorkspace, effectiveProject, followShared, isSharedField, cleanWorkspaceFields, effectiveProjects, liftShared, needsSink, sinkShared, isWorkspace, memberOverrides, ownWorkflow, workflowOverrides, effectiveWorkflow, sharedSetup, workspaceErrors, workspaceOf, workspaceTaskError, removeRefusal } from '../../shared/pm/workspace'
import type { MapFile } from '../../shared/pm/workspaceMap'
import type { Attempt, Undelivered } from './coordinatorFirst'
import { DATA_DIR } from './env'
import { NotAFolder, inDir, removeIn } from './anchoredDir'
import { writeFileAtomic, writeJsonAtomic } from './atomicWrite'
import type { EnvApproval } from './pmEnvTrust'
import type { EnvRecord, EnvStrays } from './pmEnvironment'
import { MAX_ENVS, envFolder } from '../../shared/pm/environment'
import { createWorkflowRenameTransaction } from './pmWorkflowRenameTransaction'
import { automationTypeReferences, keepRenameProposalState, readRenameBase, recordWorkflowAnswer, renameProposalAnswer, workflowRenameWrites, type WorkflowRenameLog } from './pmWorkflowRenameReferences'

// A project coordinator: the sha256 of its token, its terminal (herdr-core
// address), where its current turn comes from (said: the user's message), the
// project's default agent, the agent its conversation ran with, and a template
// change waiting for the user.
export interface PastTerminal { terminal: string, from?: number, to: number }
export interface CoordinatorRecord {
  // since: when it took its terminal. past: its earlier ones, latest last (an address alone: when is not known). Who sent an agent message (agentSenders.ts).
  // cliHash: Alfred's `wherdr alfred` token (the main coordinator's record only).
  project: string, tokenHash: string, cliHash?: string, terminal?: string, since?: number, past?: (string | PastTerminal)[], turn?: { kind: NotedTurn, at: number, said?: string, look?: true }
  // answers: the last answers to its proposals, oldest first (answered: the one
  // kept before there were several).
  agent?: CoordinatorAgent, ran?: CoordinatorAgent, proposal?: Proposal, answers?: ProposalAnswer[], answered?: ProposalAnswer
  // userAt: the user's last message. seen: each task's status at the last tick; ranAt: the last interval wake.
  // wroteAt: when the user's own last message reached it (userWroteTo); relayedAt: a relay's or a card's. pushed: what was told of its turns (pmFinish.ts).
  wroteAt?: number, relayedAt?: number, pushed?: Pushed
  // For "Stop after … hours idle" (pmCoordinatorRest.ts). visitedAt: when the user last had its conversation open, or set those hours; heardAt: the last message read in it that wherdr did not send.
  visitedAt?: number, heardAt?: number
  userAt?: number, autopilot?: Autopilot, seen?: Record<string, TaskStatus>, ranAt?: number
  atRan?: number // before routines: the last wake at autopilot.at, read as routine 'at''s
  routineRan?: Record<string, number> // each routine's last slot (run or skipped), or when its time was set
  woke?: LastWake // the last wake the engine queued, and where tasks stood then
  quiet?: true // its saved autopilot's old default events dropped, once (quietEvents)
  health?: { at: number, seen: Record<string, TaskStatus>, sent?: HealthSent } // the last scheduled slot's health lines (health.ts): where tasks stood then, the last ones sent
  oneWake?: true // its saved health check interval joined Every, once (oneSchedule)
  skips?: WakeSkip[] // wakes not sent, and why (autopilot show)
  skipped?: DayCount // scheduled wakes skipped that day: nothing to do (or the new work limit reached)
  lookAdded?: DayCount // tasks added that day in the turns of look-for-new-work wakes
  // version: wherdr's when this session started; told: the newer version it was told of.
  version?: string, told?: string
  cards?: UiCard[] // the action buttons it put in its replies (shared/uiActions.ts), newest first
  cardNotes?: string[] // what the user did with its cards while it did not run, said at its next start (cardOutcome.ts)
  elsewhere?: Elsewhere[] // the step buttons and Mark done the user used on its tasks themselves, for ELSEWHERE_MAX_AGE: the cards that ask about those tasks read as answered (answeredElsewhere)
  visits?: { at: number, by: string, what: string }[] // what other coordinators did on its project since its last wake (reach.ts)
  undelivered?: Undelivered
  firstReceipts?: string[] // conversation lines already taken as a first message's receipt, one each (coordinatorFirst.ts)
  firstSent?: Attempt[] // confirmed sends that compete with identical unsure messages for a transcript line
  openTab?: string // Alfred's: the home tab the user had open at their last message (a note scope: all, *group:…, machine:…)
  briefs?: Record<string, number> // Alfred's: when it last ran `brief` for each scope
  wokenBy?: WokenBy // started by a wake while stopped: stops again once at rest (pmCoordinatorRest.ts)
  rested?: { terminal: string, at: number, guessed?: true, idle?: true, unread?: true } // its terminal ended (the user's Stop, or stopped again after a wake): only a wake that came since `at` starts it again. guessed: only seen ended (noteStopped), when is not known. idle: stopped after its hours idle, any later wake starts it. unread: wherdr is stopping it, its end or its last messages not seen yet
  restartResumed?: string // the terminal address whose restart the engine already took the conversation up after (pmCoordinatorResume.ts): never twice for one
}

// A whole-record save from an older copy does not drop the Stop saved meanwhile.
const keepRested = (c: CoordinatorRecord, now: CoordinatorRecord | null): CoordinatorRecord =>
  now?.rested && now.rested.terminal === c.terminal && (c.rested?.terminal !== c.terminal || c.rested!.guessed) ? { ...c, rested: now.rested } : c

const PAST_TERMINALS = 100
const keepPast = (c: CoordinatorRecord, now: CoordinatorRecord | null): CoordinatorRecord => {
  const { since: _, past: __, ...rest } = c
  const same = now?.terminal === c.terminal, at = Date.now()
  const since = c.terminal ? (same ? now?.since : at) : undefined
  const past = now?.terminal && !same
    ? [...(now.past ?? []), { terminal: now.terminal, ...(now.since !== undefined ? { from: now.since } : {}), to: at }].slice(-PAST_TERMINALS)
    : now?.past
  return { ...rest, ...(since !== undefined ? { since } : {}), ...(past ? { past } : {}) }
}

export interface AutomationsFile { automations: Automation[], seen?: Record<string, Mark>, proposals?: AutomationProposal[] }

// The checks the store cannot make itself: the machine, a git folder there
// (or, with plain, any folder). Resolves to the folder's absolute path, and
// whether it is a git repository (a bare path: it is).
export type FolderCheck = (machine: string, folder: string, opts?: FolderOptions) => Promise<string | { path: string, git: boolean }>

async function readJson<T>(file: string): Promise<T | null> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

const writeJsonStored = (file: string, data: unknown) => writeJsonAtomic(file, data, { dirMode: 0o700 })

// A line of a project's log: a task removed (task), or a contributor's PR
// merged on the user's yes (pr, said: the user's own message), by whom and why.
// adopted: a repository a workspace adopted (repo adopt), listed in its next health check.
export interface ProjectLogEntry extends TaskLogEntry { task?: string, pr?: number, said?: string, adopted?: { project: string, repo: string } }

const TASK_ID_RE = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/
const badInput = (errors: { path: string, message: string }[]) =>
  new HerdrError('bad_input', errors.map(e => (e.path ? `${e.path}: ${e.message}` : e.message)).join('; '))

type CheckHomeFolder = (machine: string, folder: string) => Promise<void>

function withMachineSettings(p: Project, ws: Project | undefined, update: ProjectUpdate): Project {
  // Editing inherited machines starts with their effective paths and pauses.
  const { errors, machines, clones, paused } = machinesOf(effectiveProject(p, ws), update)
  if (errors.length) throw badInput(errors)
  const { machines: _m, clones: _c, paused: _p, ...rest } = p
  const fields = { ...(machines ? { machines, clones } : {}), ...(paused ? { paused } : {}) }
  if (!isWorkspace(p)) return { ...rest, ...fields }
  const { machines: _wm, clones: _wc, paused: _wp, ...shared } = rest.shared ?? {}
  return { ...rest, shared: { ...shared, ...fields, ...(machines ? { machines: machines.slice(1) } : {}) } }
}

function preferredFolder(p: Project, machine: string) {
  if (!allowedMachines(p).includes(machine)) throw badInput([{ path: 'preferredMachine', message: 'the machine is not allowed for the project' }])
  if (isPaused(p, machine)) throw badInput([{ path: 'preferredMachine', message: 'the machine is paused for the project' }])
  const folder = cloneOn(p, machine, '~')
  if (!folder) throw badInput([{ path: 'preferredMachine', message: 'no folder is configured for this machine' }])
  return folder
}

function keepConfiguredHome(p: Project, ws: Project | undefined) {
  const home = p.preferredMachine
  if (home === undefined || (home !== p.machine && preferredMachineOf(effectiveProject(p, ws)) === home)) return p
  const { preferredMachine: _, ...rest } = p
  return rest
}

export function createPmStore(dir = path.join(DATA_DIR, 'projects')) {
  const files = {
    pm: path.join(dir, 'pm.json'), projects: path.join(dir, 'projects.json'), templates: path.join(dir, 'templates'), templateLog: path.join(dir, 'template-log'), projectLog: path.join(dir, 'project-log'),
    tasks: path.join(dir, 'tasks'), runs: path.join(dir, 'runs'), receipts: path.join(dir, 'receipts'), shots: path.join(dir, 'shots'),
    workflows: path.join(dir, 'workflows'), workflowLog: path.join(dir, 'workflow-log'),
    coordinators: path.join(dir, 'coordinators'), replies: path.join(dir, 'replies'), wakes: path.join(dir, 'wakes.jsonl'), automations: path.join(dir, 'automations'),
    incidents: path.join(dir, 'incidents.json'), maps: path.join(dir, 'maps'), envTrust: path.join(dir, 'env-trust'), envs: path.join(dir, 'envs'), envStrays: path.join(dir, 'env-strays.json'), envFiles: path.join(dir, 'env-files'),
  }
  const streakFile = path.join(dir, 'setup-streaks.json')
  type Streaks = Record<string, { addedAt: number, machines: SetupInstallWarning[] }>
  // The order of the outcomes since this server started (the ones before it are older): the last share, the misses since.
  const decided = new Map<string, { shared: number, misses: number[] }>()
  const streaks = async (): Promise<Streaks> => await readJson<Streaks>(streakFile) ?? {}
  const renameTransaction = createWorkflowRenameTransaction(dir)
  const read = renameTransaction.read
  // A staged launch can use a plan again after separate writes (worktree
  // setup, instructions, finally the start). Don't rename out from under it.
  const activePlans = new Map<string, number>()
  let queue: Promise<unknown> = Promise.resolve()
  // Told each task's state changes once saved (pmOnState.ts runs the project's command).
  let onStates: ((t: Task, states: TaskStateName[]) => void) | undefined
  let onTrayChange: (() => void) | undefined
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(async () => {
      await renameTransaction.recover()
      return fn()
    })
    queue = run.catch(() => {})
    return run
  }

  const pm = async () => (await readJson<{ enabled?: boolean, install?: string, workflows?: number }>(files.pm)) ?? {}
  const enabled = async () => (await pm()).enabled === true
  const readAll = async <T>(folder: string) => {
    const names = (await fs.readdir(folder).catch(() => [] as string[])).filter(n => n.endsWith('.json')).sort()
    return (await Promise.all(names.map(n => readJson<T>(path.join(folder, n)).catch(() => null)))).filter((x): x is Awaited<T> & {} => !!x)
  }
  // The runs and the tasks, kept in memory: clients and ticks ask for them all
  // the time, and finished runs and archived tasks pile up (hundreds of tasks
  // parsed again on every tick kept a small host's CPU busy and its memory high).
  // Every save is a rename into the folder, which changes the folder's mtime:
  // while it stays the same, nothing is read; when it changes, only the files
  // whose mtime, size or inode changed are read again. Our own writes also mark
  // the folder stale (a rename within the clock's tick may leave its mtime as is).
  // A write during a read leaves that read untrusted. The objects are shared
  // between callers: never change one in place.
  const folders = new Map<string, () => void>()
  function optional<T>(read: Promise<T>, fallback: T, strict: boolean): Promise<T> {
    return read.catch((error: NodeJS.ErrnoException) => {
      if (!strict || error.code === 'ENOENT') return fallback
      throw error
    })
  }
  function cachedFolder<T>(folder: string) {
    type Entry = { mtime: number, size: number, ino: number, value: T }
    let cache: { at: number, files: Map<string, Entry>, list: T[] } | null = null
    let gen = 0
    folders.set(folder, () => { gen++; if (cache) cache.at = -1 })
    return async (strict = false): Promise<T[]> => {
      const g = gen, at = (await optional(fs.stat(folder), null, strict))?.mtimeMs
      if (at === undefined) return []
      if (cache?.at === at) return [...cache.list]
      const names = (await optional(fs.readdir(folder), null, strict))?.filter(n => n.endsWith('.json')).sort()
      if (!names) {
        if (strict) throw new Error('PM folder changed during notification lookup')
        return []
      }
      const old = cache?.files, next = new Map<string, Entry>()
      await Promise.all(names.map(async (n) => {
        const file = path.join(folder, n), s = await optional(fs.stat(file), null, strict)
        if (!s) return
        const was = old?.get(n)
        const value = was && was.mtime === s.mtimeMs && was.size === s.size && was.ino === s.ino ? was.value : await optional(readJson<T>(file), null, strict)
        if (value != null) next.set(n, { mtime: s.mtimeMs, size: s.size, ino: s.ino, value })
      }))
      // A partial non-strict read must not become proof that something is gone.
      const complete = next.size === names.length && g === gen
      if (strict && !complete) throw new Error('PM files changed during notification lookup')
      const list = names.flatMap(n => next.get(n)?.value ?? [])
      cache = { at: complete ? at : -1, files: next, list }
      return [...list]
    }
  }
  const stale = (file: string) => folders.get(path.dirname(file))?.()
  const writeJson = async (file: string, data: unknown) => {
    const folder = path.dirname(file)
    try { await writeJsonStored(file, data) } finally { stale(file) }
    if (file === files.pm || file === files.projects || folder === files.tasks || folder === files.runs
      || folder === files.workflows || folder === files.coordinators) onTrayChange?.()
  }
  const runs = cachedFolder<Run>(files.runs)
  const tasks = cachedFolder<Task>(files.tasks)
  // The project's log: the tasks removed, by whom and why (Alfred's own, under MAIN: what the engine did to it).
  const projectLog = async (key: string) =>
    (key === MAIN || TASK_ID_RE.test(`${key}-1`) ? (await readJson<{ entries?: ProjectLogEntry[] }>(path.join(files.projectLog, `${key}.json`)))?.entries : null) ?? []
  const readProjects = async () => (await readJson<{ projects?: Project[] }>(files.projects))?.projects ?? []
  // A list with a workspace mistake (workspace.ts) is never saved.
  const saveProjects = (list: Project[]) => {
    const errors = workspaceErrors(list)
    if (errors.length) throw badInput(errors.map(message => ({ path: 'workspace', message })))
    return writeJson(files.projects, { v: 1, projects: list })
  }
  const workflowFile = (key: string) => path.join(files.workflows, `${key}.json`)
  const workflowLogFile = (key: string) => path.join(files.workflowLog, `${key}.json`)
  const coordinatorFile = (key: string) => path.join(files.coordinators, `${key}.json`)
  const readCoordinator = (key: string) => readJson<CoordinatorRecord>(coordinatorFile(key))
  // The recipes the user approved: a file each. Its project removed, they go with it.
  const dropEnvApprovals = (key: string) => fs.rm(path.join(files.envTrust, key), { recursive: true, force: true })
  const readLog = async (file: string) => (await readJson<{ entries?: LogEntry[] }>(file))?.entries ?? []
  const appendLog = async (file: string, line: LogEntry) => {
    const before = await readJson<WorkflowRenameLog>(file)
    await writeJson(file, { ...before, v: 1, entries: [...(before?.entries ?? []), line].slice(-200) })
  }
  // Saves a versioned template (library or workflow): each save that changes
  // something is a new version and a line of its log. keep: the version stays
  // (a copy into a project that had no workflow yet).
  async function saveVersioned(file: string, logFile: string, t: Template, old: Template | null, by: string, said = '', note = '') {
    const changes = templateChanges(old, t)
    if (old && !changes.length && !note) return old.version ?? 1
    const version = old ? (old.version ?? 1) + 1 : (note ? t.version || 1 : 1)
    await writeJson(file, { ...t, version })
    await appendLog(logFile, { at: Date.now(), by, version, changes: note ? [note, ...(old ? changes : [])] : changes, ...(said ? { said } : {}) })
    return version
  }
  // A copy of library template `t` becomes project `key`'s workflow.
  async function copyTemplate(key: string, t: Template, by: string) {
    const old = await readJson<Template>(workflowFile(key))
    const version = await saveVersioned(workflowFile(key), workflowLogFile(key), { ...t, id: key.toLowerCase() }, old, by, '', `copied from template ${t.id} v${t.version ?? 1}`)
    return { from: { template: t.id, version: t.version ?? 1 }, version }
  }
  // Once: each project that pointed at a template gets its own copy of it, with
  // the template's version and log (so a waiting proposal still applies).
  // Idempotent; nothing is deleted, the templates stay as the library.
  async function migrate() {
    const cur = await pm()
    if (cur.workflows) return
    const list = await readProjects()
    for (const [i, p] of list.entries()) {
      const { template: id, ...rest } = p as Project & { template?: string }
      if (id === undefined) continue
      const t = isTemplateId(id) ? await readJson<Template>(path.join(files.templates, `${id}.json`)) : null
      if (t && !await readJson(workflowFile(p.key))) {
        const log = await readLog(path.join(files.templateLog, `${id}.json`))
        await writeJson(workflowLogFile(p.key), { v: 1, entries: log })
        await saveVersioned(workflowFile(p.key), workflowLogFile(p.key), { ...t, id: p.key.toLowerCase() }, null, 'wherdr', '', `copied from template ${id} v${t.version ?? 1}`)
      }
      list[i] = t ? { ...rest, from: { template: id, version: t.version ?? 1 } } : rest
    }
    if (!list.length) return // nothing to copy: projects added from now on get a workflow
    await saveProjects(list)
    await writeJson(files.pm, { ...await pm(), v: 1, workflows: 1 })
  }
  // Each project's key is its fixed id already (every reference uses it):
  // the projects without a color get one. Idempotent.
  async function migrateColors() {
    const list = await readProjects()
    if (list.every(p => p.color)) return
    const out: Project[] = []
    for (const p of list) out.push(p.color ? p : { ...p, color: defaultColor([...out, ...list.filter(x => x.color)]) })
    await saveProjects(out)
  }
  // A workspace that kept its working branch (branch name, placement, archive
  // delay, branch kept) on itself: they go into `shared`, where its members read them. Idempotent.
  async function migrateShared() {
    const list = await readProjects()
    const moved = list.filter(needsSink)
    if (!moved.length) return
    await saveProjects(list.map(p => (needsSink(p) ? sinkShared(p) : p)))
    console.warn(`[pm] workspace settings moved into shared, for their members: ${moved.map(p => p.key).join(', ')}`)
  }
  let migrated: Promise<void> | null = null
  // A migration that fails (a workspace error in saveProjects, say) is logged and
  // skipped: the board keeps serving the projects as stored, and tries it again at the next start.
  const tryMigrate = (name: string, run: () => Promise<void>) => run().catch((e) => { console.warn(`[pm] ${name} migration skipped: ${e instanceof Error ? e.message : e}`) })
  // As stored: what writes change. Readers get effective ones (shown below).
  const projects = async () => { await (migrated ??= tryMigrate('workflow', migrate).then(() => tryMigrate('color', migrateColors)).then(() => tryMigrate('workspace', migrateShared))); return readProjects() }
  async function templates(): Promise<TemplateInfo[]> {
    const names = await fs.readdir(files.templates).catch(() => [] as string[])
    const out: TemplateInfo[] = []
    for (const n of names.filter(n => n.endsWith('.json')).sort()) {
      const t = await readJson<Template>(path.join(files.templates, n)).catch(() => null)
      if (t && isTemplateId(t.id) && `${t.id}.json` === n) out.push({ id: t.id, ...(t.version !== undefined ? { version: t.version } : {}) })
    }
    return out
  }
  const wakes = async (keepMs?: number, strict = false) =>
    readQueue((await optional(fs.readFile(files.wakes, 'utf8'), '', strict)).split('\n'), Date.now(), keepMs, strict)
  // In `write` only.
  const appendWakes = async (changed: Wake[]) => {
    if (!changed.length) return
    const text = await fs.readFile(files.wakes, 'utf8').catch(() => '')
    const lines = text.split('\n').filter(Boolean)
    if (lines.length < 500) {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 })
      // A cut append left a line without its newline: the next wake starts
      // on a line of its own, never glued to the cut one (both lost).
      const cut = text && !text.endsWith('\n') ? '\n' : ''
      await fs.appendFile(files.wakes, cut + changed.map(w => JSON.stringify(w) + '\n').join(''), { mode: 0o600 })
    } else {
      const ids = new Set(changed.map(w => w.id))
      const keep = [...readQueue(lines, Date.now(), Date.now() - sinceYesterday(Date.now())).filter(w => !ids.has(w.id)), ...changed]
      await writeFileAtomic(files.wakes, keep.map(w => JSON.stringify(w) + '\n').join(''))
    }
    onTrayChange?.()
  }
  // Every write but the switch goes through here.
  const write = <T>(fn: () => Promise<T>) => serial(async () => {
    if (!await enabled()) throw new HerdrError('pm_off', 'Projects are switched off')
    return fn()
  })
  // A genuinely new current type can reuse a spelling. A stale input may not
  // restore an absent type knowingly retired by an owner-approved rename.
  async function checkRetiredTypes(key: string, types: Iterable<string>, list?: Project[], loaded?: { old: Template | null, current: Template }) {
    const p = (list ??= await projects()).find(x => x.key === key)
    if (!p) return
    const ws = workspaceOf(p, list)
    const own = ws ? (loaded ? loaded.old : await readJson<Template>(workflowFile(key))) : null
    const owner = own ? key : ws?.key ?? key
    const retired = (await readJson<WorkflowRenameLog>(workflowLogFile(owner)))?.retiredTypes
    if (!retired?.length) return
    const requested = [...types].filter(type => retired.includes(type))
    if (!requested.length) return
    const current = loaded?.current ?? own ?? await readJson<Template>(workflowFile(owner))
    const stale = requested.find(type => !Object.hasOwn(current?.taskTypes ?? {}, type))
    if (stale) throw new HerdrError('refused', `Task type ${JSON.stringify(stale)} was renamed: select a current workflow task type`)
  }
  // The task with the marks on disk (a caller's copy may be older) and a new one if its step or turn changed.
  // Its state changes since (onState.ts) are kept on it, and told once it is saved.
  const writeTask = async (t: Task) => {
    const disk = TASK_ID_RE.test(t.id) ? await readJson<Task>(path.join(files.tasks, `${t.id}.json`)) : null
    if (!disk) await checkRetiredTypes(t.project, [t.type])
    // The events seen stay seen, even when a caller's copy is older.
    const ran = disk?.stateRan || t.stateRan ? { stateRan: { ...disk?.stateRan, ...t.stateRan } } : {}
    if (disk?.setupFallback && !t.setupFallback) t = { ...t, setupFallback: disk.setupFallback }
    // Independent requests can overlap on one task. Keep each identity from disk
    // until that request changes or leaves; a later identical request is new.
    const sameAgent = disk?.state === 'waiting' && disk.waitKind === t.waitKind && disk.run === t.run && disk.waiting === t.waiting
      && (disk.question === undefined || t.question === undefined || disk.question === t.question)
    const agent = t.state === 'waiting' && t.waitKind ? sameAgent ? disk.decisionRequests?.agent : randomUUID() : undefined
    const before = disk?.step, after = t.step
    const sameStep = before && after && !before.done && before.at === after.at && before.since === after.since
      && before.yourTurn?.reason === after.yourTurn?.reason && before.yourTurn?.badge === after.yourTurn?.badge
    const step = after?.yourTurn && !after.done ? sameStep ? disk?.decisionRequests?.step : randomUUID() : undefined
    const decisionRequests = agent || step ? { agent, step } : undefined
    // A task's type is immutable outside the rename transaction; normal
    // writers holding its pre-rename copy still save their intended update.
    const now = Date.now(), m = withMark({ ...t, ...ran, type: disk?.type ?? t.type, decisionRequests }, disk?.marks ?? t.marks, now)
    // Waits for you runs again at a new wait only for a project that opted in (onStateChange.repeatWaits): its setting is
    // read only when that would add a wait, so an ordinary write costs nothing extra and the default is once per task.
    // Not for a caller's older copy: the store keeps the disk's marks and only it adds one, so a copy whose marks are not
    // the disk's was taken before a later change (a decision adds a mark) and a wait the owner has decided is not told
    // again. Compared by count and last mark, not by time: two marks in one millisecond are still two.
    const lastMark = (x?: Task) => x?.marks?.at(-1)
    const stale = !!disk?.marks && (t.marks?.length !== disk.marks.length || JSON.stringify(lastMark(t)) !== JSON.stringify(lastMark(disk)))
    const once = stateChanges(disk, m), again = stale ? once : stateChanges(disk, m, true)
    const repeat = !once.includes('waits') && again.includes('waits') && !!projectOf(effectiveProjects(await readProjects()), m.project)?.onStateChange?.repeatWaits
    const states = repeat ? again : once
    const out = states.length ? { ...m, stateRan: { ...m.stateRan, ...Object.fromEntries(states.map(x => [eventOf(x), now])) } } : m
    await writeJson(path.join(files.tasks, `${t.id}.json`), out)
    if (states.length && onStates) setImmediate(() => onStates!(out, states))
    return out
  }
  async function findProject(key: unknown) {
    const list = await projects()
    const i = list.indexOf(projectOf(list, key)!)
    if (i < 0) throw new HerdrError('not_found', 'Unknown project')
    return { list, i }
  }
  // A workflow change moves each started task of the project by its step's id
  // (replan), said in its log. Within the workflow's write.
  // A new task from addTask's input, checked, not saved; pending: those of
  // the same write, not saved yet.
  // A task's own prefs (task add --agent), checked as the workflow's: an agent
  // names a program or a named agent of Settings › Agents. Empty ones dropped.
  async function taskPrefs(raw: unknown): Promise<Task['prefs']> {
    const r = taskPrefsOf(raw, await namedAgents())
    if ('errors' in r) throw badInput(r.errors)
    return r.prefs
  }
  async function newTask(raw: unknown, pending: Task[] = []): Promise<Task> {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '')
    const list = await projects(), p = projectOf(list, o.project)
    if (!p) throw new HerdrError('not_found', 'Unknown project')
    const title = str('title'), type = str('type')
    if (!title || title.length > 200) throw badInput([{ path: 'title', message: '1 to 200 characters' }])
    if (!type) throw badInput([{ path: 'type', message: 'is required' }])
    const refused = workspaceTaskError(p, type)
    if (refused) throw badInput([{ path: 'type', message: refused }])
    await checkRetiredTypes(p.key, [type], list)
    // A removed task's number is never given again.
    const known = [...await tasks(), ...pending]
    const ids = [...known.filter(t => t.project === p.key).map(t => t.id), ...(await projectLog(p.key)).flatMap(e => (e.task ? [e.task] : []))]
    const n = 1 + Math.max(0, ...ids.map(id => Number(id.slice(p.key.length + 1)) || 0))
    const after = afterIds({ after: str('after') }).map(a => storedTaskId(list, a) ?? a).join(',')
    const outside = afterRefusal(p.key, afterIds({ after }), known, list)
    if (outside) throw badInput([{ path: 'after', message: outside }])
    const mergeAfter = afterIds({ after: str('mergeAfter') }).map(a => storedTaskId(list, a) ?? a).join(',')
    const late = afterRefusal(p.key, afterIds({ after: mergeAfter }), known, list)
    if (late) throw badInput([{ path: 'mergeAfter', message: late }])
    // A member's sub-task names a feature of its workspace.
    const feature = str('feature') && (storedTaskId(list, str('feature')) ?? str('feature'))
    if (feature && !known.some(t => t.id === feature && t.kind === 'feature' && !t.closed && t.project === p.workspace)) throw badInput([{ path: 'feature', message: 'an open feature of the project\'s workspace' }])
    const auto = str('auto'), addedBy = str('addedBy').slice(0, 100), planned = parseFiles(o.files), fromBranch = str('fromBranch')
    if (fromBranch && !isGitBranch(fromBranch)) throw badInput([{ path: 'fromBranch', message: 'a branch name' }])
    if (o.weight !== undefined && o.weight !== '' && !isWeight(o.weight)) throw badInput([{ path: 'weight', message: `one of ${WEIGHTS.join(', ')}` }])
    const weight = isWeight(o.weight) ? o.weight : undefined
    // Context folders: only a member's task, naming other members of its workspace.
    const asked = readContext(o.context)
    if (isContextError(asked)) throw badInput([{ path: 'context', message: asked.error }])
    const checked = asked && checkTaskContext(asked, p, list)
    if (checked && 'error' in checked) throw badInput([{ path: 'context', message: checked.error }])
    const origin = (['coordinator', 'automation', 'mission'] as const).find(x => x === o.origin) ?? 'user'
    const refs = parseRefs(o.refs)
    if ('error' in refs) throw badInput([{ path: 'refs', message: refs.error }])
    if (refs.length && !feature) throw badInput([{ path: 'refs', message: 'plan lines of a feature: the task needs a feature' }])
    const prefs = await taskPrefs(o.prefs)
    return { id: `${p.key}-${n}`, project: p.key, title, description: str('description').slice(0, 20000), type, state: 'todo', origin, createdAt: Date.now(), ...(isWorkspace(p) ? { kind: 'feature' as const } : {}), ...(feature ? { feature } : {}), ...(refs.length ? { refs } : {}), ...(after ? { after } : {}), ...(mergeAfter ? { mergeAfter } : {}), ...(auto ? { auto } : {}), ...(addedBy ? { addedBy } : {}), ...(weight ? { weight } : {}), ...(planned.length ? { files: planned } : {}), ...(fromBranch ? { fromBranch } : {}), ...(checked ? { context: checked.context } : {}), ...(prefs ? { prefs } : {}) }
  }

  async function replanTasks(key: string, before: Template, after: Template) {
    const { list, i } = await findProject(key)
    const p = list[i]!
    for (const task of (await tasks()).filter(x => x.project === p.key && x.step)) {
      const old = taskPlan(before, task, p), plan = taskPlan(after, task, p)
      const moved = plan.length ? replan(old, plan, task.step!, Date.now()) : undefined // its type is gone: it stays where it is
      if (!moved) continue
      const text = moved.from === moved.to ? `workflow changed: still at ${moved.to}` : `workflow changed: ${moved.from} is gone, on to ${moved.to}`
      await writeTask({ ...task, step: moved.state, log: [...(task.log ?? []), { at: Date.now(), by: 'engine', text }].slice(-200) })
    }
  }
  // A member's overrides recomputed from its stored form (no change: nothing written).
  async function keepOverrides(i: number, of: (p: Project) => Pick<Project, 'overrides'>, list: Project[]) {
    if (!list[i]!.workspace) return
    const { overrides: old, ...rest } = list[i]!
    const next = of(list[i]!)
    if (JSON.stringify(next.overrides) === JSON.stringify(old)) return
    list[i] = { ...rest, ...next }
    await saveProjects(list)
  }
  async function knownTemplate(id: string) {
    const t = isTemplateId(id) ? await readJson<Template>(path.join(files.templates, `${id}.json`)) : null
    if (!t) throw new HerdrError('not_found', 'Unknown template')
    return t
  }
  // A library template by id, or a built-in example (example:<id>), not saved into the library.
  const sourceOf = async (id: string) => {
    const ex = id.startsWith('example:') ? EXAMPLES.find(e => `example:${e.id}` === id) : undefined
    return ex ? structuredClone(ex) as Template : knownTemplate(id)
  }

  // The public reads and composite readers share the same raw implementations.
  // Only raw methods are passed to a snapshot callback, so it never waits for
  // a nested reader behind a commit that is waiting for the outer reader.
  const readEffectiveProjects = async () => effectiveProjects(await projects())
  async function readTask(id: unknown) {
    const direct = typeof id === 'string' && TASK_ID_RE.test(id) ? await readJson<Task>(path.join(files.tasks, `${id}.json`)) : null
    const stored = direct ? null : storedTaskId(await projects(), id)
    return direct ?? (stored ? readJson<Task>(path.join(files.tasks, `${stored}.json`)) : null)
  }
  async function readWorkflowState(key: string, p: Project | undefined, ws: Project | undefined) {
    const old = await readJson<Template>(workflowFile(key)), shared = ws ? await readJson<Template>(workflowFile(ws.key)) : null
    // With no accepted workflow (its own or its workspace's), the tasks run on the coordinator's own
    // agent: a member's is its workspace's.
    const c = old || shared ? null : await readCoordinator(ws?.key ?? key)
    return { old, shared, current: effectiveWorkflow(key, old, p, ws, shared, c?.ran ?? c?.agent) }
  }
  async function readWorkflow(key: string, list?: Project[]) {
    if (!KEY_RE.test(key)) return null
    list ??= await projects()
    const p = list.find(x => x.key === key)
    return (await readWorkflowState(key, p, p && workspaceOf(p, list))).current
  }
  interface WorkflowEdit {
    list: Project[]
    i: number
    p: Project
    ws: Project | undefined
    old: Template | null
    shared: Template | null
    current: Template
  }
  // The read and save of a workflow edit both happen in the write queue.
  async function workflowEdit(key: unknown): Promise<WorkflowEdit> {
    const { list, i } = await findProject(key)
    const p = list[i]!, ws = workspaceOf(p, list)
    return { list, i, p, ws, ...await readWorkflowState(p.key, p, ws) }
  }
  async function checkedWorkflow(raw: unknown): Promise<Template> {
    const t = raw && typeof raw === 'object' && !Array.isArray(raw) ? ownWorkflow(raw as Template) : raw
    const errors = validateTemplate(t, await namedAgents())
    if (errors.length) throw badInput(errors)
    return t as Template
  }
  // Move started tasks to their steps after each workflow replacement.
  async function replacing<T>({ list, p, old, shared }: WorkflowEdit, next: Template, save: () => Promise<T>): Promise<T> {
    const key = p.key, id = key.toLowerCase()
    const saved = await save()
    // Before the first one, the tasks followed the workspace's or the default workflow.
    await replanTasks(key, old ?? (shared && { ...shared, id }) ?? defaultWorkflow(key), next)
    // A workspace's: the tasks of its members without their own follow it too.
    if (isWorkspace(p)) {
      for (const m of list.filter(x => x.workspace === key)) {
        if (!await readJson(workflowFile(m.key))) await replanTasks(m.key, { ...(old ?? defaultWorkflow(m.key)), id: m.key.toLowerCase() }, { ...next, id: m.key.toLowerCase() })
      }
    }
    return saved
  }
  function writeWorkflow(edit: WorkflowEdit, next: Template, by: string, said = '') {
    const { list, i, p: { key }, ws, old, shared } = edit, id = key.toLowerCase()
    return replacing(edit, next, async () => {
      const version = await saveVersioned(workflowFile(key), workflowLogFile(key), { ...next, id }, old, by, said)
      await keepOverrides(i, p => workflowOverrides(p, ws, next, shared), list)
      return { id, version }
    })
  }
  const readAutomations = async (key: string): Promise<AutomationsFile> =>
    ({ automations: [], ...(KEY_RE.test(key) ? await readJson<AutomationsFile>(path.join(files.automations, `${key}.json`)) : null) })
  // A run that ends settles which of its role is taken up again (attempts.ts), whoever ends it; one that runs is never spare.
  const writeRun = async (r: Run) => {
    const file = (x: Run) => path.join(files.runs, `${x.id}.json`)
    if (r.state !== 'ended') return writeJson(file(r), r.spare ? { ...r, spare: undefined } : r)
    const all = await runs(), ends = all.some(x => x.id === r.id && x.state !== 'ended')
    const task = ends ? await readJson<Task>(path.join(files.tasks, `${r.task}.json`)) : null
    for (const x of task ? runEnded(all, task, r) : [r]) await writeJson(file(x), x)
  }
  const readTaskWorkflow = async (id: unknown) => {
    const task = await readTask(id)
    if (!task) return { task, p: undefined, t: null }
    const list = await projects(), p = list.find(p => p.key === task.project)
    return { task, p: p && effectiveProject(p, workspaceOf(p, list)), t: p ? await readWorkflow(p.key, list) : null }
  }
  const snapshot = {
    enabled, projects: readEffectiveProjects, tasks, runs, task: readTask, workflow: (key: string) => readWorkflow(key),
    automations: readAutomations, coordinator: readCoordinator, wakes,
    savedWorkflow: (key: string) => KEY_RE.test(key) ? readJson<Template>(workflowFile(key)) : Promise.resolve(null),
    workflowLog: (key: string) => KEY_RE.test(key) ? readLog(workflowLogFile(key)) : Promise.resolve([]),
  }
  function planLease(key: string) {
    activePlans.set(key, (activePlans.get(key) ?? 0) + 1)
    return () => {
      const n = activePlans.get(key)!
      if (n === 1) activePlans.delete(key)
      else activePlans.set(key, n - 1)
    }
  }
  const replacedProposal = () => new HerdrError('refused', 'This workflow proposal no longer waits or was replaced')
  const outdatedProposal = () => new HerdrError('refused', 'The workflow changed since this proposal: ask the coordinator to propose again')
  async function prepareRename(key: string, renames: unknown, expected?: { base: number, ref: string }) {
    const { list, i } = await findProject(key), owner = list[i]!
    const saved = await readRenameBase(workflowFile(owner.key))
    if (!saved) {
      if (expected) throw outdatedProposal()
      throw new HerdrError('refused', 'Only a saved workflow can be renamed: propose the change on the project that owns it')
    }
    const { before, baseRef } = saved
    const version = before.version ?? 1
    if (expected && (expected.base !== version || expected.ref !== baseRef)) throw outdatedProposal()
    if (!Number.isSafeInteger(version) || version < 0 || version === Number.MAX_SAFE_INTEGER) throw new HerdrError('refused', 'The saved workflow does not have a usable version')
    const renamed = renamedWorkflow(before, renames)
    if ('error' in renamed) throw new HerdrError('refused', renamed.error)
    const affected = [effectiveProject(owner, workspaceOf(owner, list))]
    if (isWorkspace(owner)) {
      if (Object.hasOwn(renamed.renames, FEATURE) || Object.values(renamed.renames).includes(FEATURE)) {
        throw new HerdrError('refused', `The workspace's reserved ${FEATURE} task type must keep its name`)
      }
      for (const member of list) {
        if (member.workspace === owner.key && !await readJson<Template>(workflowFile(member.key))) affected.push(effectiveProject(member, owner))
      }
    }
    const references = await workflowRenameWrites(files, affected, list, renamed.renames)
    return { ...renamed, before, base: version, baseRef, owner, affected, references }
  }

  const trayReads: PmTrayReads = {
    ...snapshot,
    enabled: async () => {
      const config = await pm()
      if (typeof config.enabled !== 'boolean') throw new Error('Unknown project management state')
      return config.enabled
    },
    tasks: () => tasks(true), runs: () => runs(true), wakes: (keepMs) => wakes(keepMs, true),
  }

  return {
    files,
    // The authoritative reads never use a partial task, run, or wake read as proof.
    // Queue them between writes, beyond the workflow rename reader barrier.
    trayRead: <T>(fn: (store: PmTrayReads) => Promise<T>) => serial(() => fn(trayReads)),
    onTrayChange: (notify: () => void) => { onTrayChange = notify },
    overview: (): Promise<PmOverview> => read(async () => {
      const list = await projects(), all = await streaks()
      const out: PmOverview = { enabled: await enabled(), projects: effectiveProjects(list), templates: await templates() }
      for (const p of out.projects) {
        const entry = all[p.key]
        if (!entry || entry.addedAt !== p.addedAt) continue
        const machines = allowedMachines(p)
        const warnings = entry.machines.filter(x => x.count >= 3 && machines.includes(x.machine))
        if (!warnings.length) continue
        const setup = (await readWorkflow(p.key, list))?.worktree
        if (setup?.command?.trim() && setup.share?.length !== 0) (out.setupInstallWarnings ??= {})[p.key] = warnings
      }
      return out
    }),
    // One outcome per launch, never per command attempt. Serialize the full read/modify/write
    // so simultaneous starts don't lose increments. at: when it was decided (pmDeps.ts), as a slow
    // Setup ends after newer starts: it must not revive a streak that one of them cleared.
    recordSetup: (p: Project, machine: string, reason: SetupOutcome, at: number) => write(async () => {
      if (reason === 'branch-lockfile') return
      const { key, addedAt } = p
      if (!(await readProjects()).some(x => x.key === key && x.addedAt === addedAt)) return
      const all = await streaks(), prev = all[key]
      const machines = prev?.addedAt === addedAt ? prev.machines : []
      const i = machines.findIndex(x => x.machine === machine), was = machines[i]
      const id = JSON.stringify([key, addedAt, machine]), order = decided.get(id) ?? { shared: 0, misses: [] }
      if (at < order.shared) return
      if (reason === 'shared') {
        const since = order.misses.filter(x => x > at)
        decided.set(id, { shared: at, misses: since })
        if (!was) return
        if (since.length) machines[i] = { ...was, count: since.length }
        else machines.splice(i, 1)
      } else {
        const last = order.misses.every(x => x < at)
        decided.set(id, { ...order, misses: [...order.misses, at] })
        machines[was ? i : machines.length] = { machine, reason: was && !last ? was.reason : reason, count: (was?.count ?? 0) + 1 }
      }
      if (machines.length) all[key] = { addedAt, machines }
      else delete all[key]
      await writeJson(streakFile, all)
    }),
    setEnabled: (on: boolean) => serial(async () => writeJson(files.pm, { ...await pm(), v: 1, enabled: on })),
    // Marks the terminals this wherdr starts (wherdr.install), so that two
    // instances on one herdr-core never take each other's.
    install: () => serial(async () => {
      const cur = await pm()
      if (cur.install) return cur.install
      const install = randomUUID().slice(0, 8)
      await writeJson(files.pm, { v: 1, ...cur, install })
      return install
    }),
    enabled: () => read(enabled),
    tasks: () => read(tasks),
    // The projects as stored, for a read that must write nothing: `projects` first runs the migrations, which save files.
    storedProjects: () => read(readProjects),
    // Each member with its workspace's settings in force (effectiveProject).
    projects: () => read(readEffectiveProjects),
    // A task by its id, or by a key the project had or has now (WD-5 finds WHR-5).
    task: (id: unknown) => read(() => readTask(id)),
    taskWorkflow: (id: unknown) => read(() => readTaskWorkflow(id)),
    // Batch planning (board, brief engine passes): collect keys and their
    // task references under one reader lease with a single project read.
    workflowTaskSnapshot: (skipInvalid = false) => read(async () => {
      const list = await projects()
      const [rows, pairs] = await Promise.all([tasks(), Promise.all(list.map(async p => [
        p.key, await readWorkflow(p.key, list).catch((error) => { if (!skipInvalid) throw error; return null }),
      ] as const))])
      return { projects: effectiveProjects(list), tasks: rows, workflows: new Map(pairs) }
    }),
    readWorkflowSnapshot: <T>(fn: (store: typeof snapshot) => Promise<T>) => read(() => fn(snapshot)),
    // The same between two writes, once every one asked for before is done: never a workflow
    // saved whose tasks are not moved yet. Not from within a write.
    settled: <T>(fn: (store: typeof snapshot) => Promise<T>) => serial(() => read(() => fn(snapshot))),
    // Register before leaving the snapshot. A rename refuses rather than
    // waiting on an active launch that may itself be waiting on a store write.
    withWorkflowPlan: async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
      const release = await read(async () => planLease(key))
      try { return await fn() } finally { release() }
    },
    // A project by any of its keys (any case), or undefined.
    project: (key: unknown) => read(async () => projectOf(await readEffectiveProjects(), key)),
    template: (id: string) => (isTemplateId(id) ? readJson<Template>(path.join(files.templates, `${id}.json`)) : Promise.resolve(null)),
    templateLog: async (id: string) => (isTemplateId(id) ? readLog(path.join(files.templateLog, `${id}.json`)) : []),
    // The project's own workflow (a Template), what its tasks follow: the
    // minimal default until the user accepts one. saved: the accepted one only (null: none yet).
    // A member without its own runs its workspace's (effectiveWorkflow).
    workflow: (key: string) => read(() => readWorkflow(key)),
    savedWorkflow: (key: string) => read(() => snapshot.savedWorkflow(key)),
    workflowLog: (key: string) => read(() => snapshot.workflowLog(key)),
    // Preview and acceptance use the same checked name-only derivation. Only
    // the owner answer may publish it, on the reviewed coordinator proposal.
    previewWorkflowTypeRename: (key: string, renames: unknown) => read(async () => {
      const next = await prepareRename(key, renames)
      return { base: next.base, baseRef: next.baseRef, before: next.before, template: next.template, renames: next.renames }
    }),
    renameWorkflowTypes: (key: string, renames: Record<string, string>, { base, by, said = '', proposalId }: { base: number, by: string, said?: string, proposalId: string }) => write(async () => {
      const record = KEY_RE.test(key) ? await readCoordinator(key) : null
      const proposal = record?.proposal
      if (!record || !proposalId || proposal?.id !== proposalId || !proposal.renames) throw replacedProposal()
      if (!proposal.renameBase || proposal.base !== base || !isDeepStrictEqual(proposal.renames, renames)) throw outdatedProposal()
      const next = await prepareRename(key, renames, { base, ref: proposal.renameBase })
      if (next.owner.key !== record.project || JSON.stringify(proposal.template) !== JSON.stringify(next.template)) throw outdatedProposal()
      const active = () => {
        const busy = next.affected.find(p => activePlans.has(p.key))
        if (busy) throw new HerdrError('busy', `${busy.key} is preparing a task or step: answer again when it finishes`)
      }
      const { owner } = next, version = base + 1, at = Date.now()
      const logFile = workflowLogFile(owner.key), log = await readJson<WorkflowRenameLog>(logFile)
      const line = { at, by, version, changes: Object.entries(next.renames).map(([from, to]) => `${from} → ${to}`), ...(said ? { said } : {}) }
      const retiredTypes = [...new Set([...(log?.retiredTypes ?? []), ...Object.keys(next.renames)])]
      try {
        await renameTransaction.commit([
          { file: workflowFile(owner.key), data: { ...next.template, version } },
          ...next.references,
          { file: logFile, data: { ...log, v: 1, entries: [...(log?.entries ?? []), line].slice(-200), retiredTypes } },
          { file: coordinatorFile(owner.key), data: recordWorkflowAnswer(record, renameProposalAnswer(proposal, 'accepted', at)) },
        ], active)
      } finally { folders.get(files.tasks)?.() }
      onTrayChange?.()
      return { id: next.template.id, version }
    }),
    closeWorkflowRenameProposal: (key: string, proposalId: string, outcome: 'refused' | 'outdated: the template changed since, propose again') => write(async () => {
      const record = KEY_RE.test(key) ? await readCoordinator(key) : null
      const proposal = record?.proposal
      if (!record || !proposalId || proposal?.id !== proposalId || !proposal.renames) throw replacedProposal()
      const answer = renameProposalAnswer(proposal, outcome, Date.now())
      await writeJson(coordinatorFile(key), recordWorkflowAnswer(record, answer))
      return answer
    }),
    // by, said: as saveTemplate. Its id is always the project's (lowercased key).
    // A member's first one becomes its own: its tasks followed its workspace's.
    saveWorkflow: (key: unknown, raw: unknown, { by = 'user', said = '', preserveGuards = false, proposal }: { by?: string, said?: string, preserveGuards?: boolean, proposal?: { expected: Proposal, answer: ProposalAnswer } } = {}) => write(async () => {
      const edit = await workflowEdit(key)
      const { p, current, list } = edit, base = current.version ?? 1
      const record = proposal ? await readCoordinator(p.key) : null
      if (proposal) {
        if (!record || proposal.expected.renames || !isDeepStrictEqual(record.proposal, proposal.expected)) throw replacedProposal()
        if (base !== proposal.expected.base) throw outdatedProposal()
      }
      const next = await checkedWorkflow(raw)
      if (preserveGuards) {
        if (next.version !== undefined && next.version !== base) throw new HerdrError('refused', 'The workflow changed since this edit: reload it and try again')
        if (!sameGuards(current, next)) throw new HerdrError('refused', `Guards are saved in ${projectPlace(p.key, 'guards')}, not with the workflow`)
      }
      // An edit based on the current version may deliberately add a spelling
      // back. A stale or unversioned full save may not resurrect it.
      if (next.version !== base) await checkRetiredTypes(p.key, Object.keys(next.taskTypes), list, edit)
      const result = await writeWorkflow(edit, next, by, said)
      if (record && proposal) await writeJson(coordinatorFile(p.key), recordWorkflowAnswer(record, proposal.answer))
      return result
    }),
    // Return the actual before and after so merge retries check the guard
    // change that was saved, not one built on a separate workflow read.
    setWorkflowGuards: (key: unknown, guards: Guards | undefined, by: string) => write(async () => {
      const edit = await workflowEdit(key)
      const { guards: _old, ...rest } = edit.current
      const after = guards ? { ...rest, guards } : rest
      const workflow = await writeWorkflow(edit, await checkedWorkflow(after), by)
      return { workflow, p: effectiveProject(edit.p, edit.ws), before: edit.current, after }
    }),
    runs,
    saveTask: (t: Task) => write(() => writeTask(t)),
    onStateChanges: (fn: typeof onStates) => { onStates = fn },
    // A screenshot of the task: `change` gives the task with it, from the task
    // read in the same write (refused: it throws, nothing is kept).
    addShot: (id: string, file: string, data: Buffer, change: (t: Task) => Task) => write(async () => {
      const task = TASK_ID_RE.test(id) && SHOT_FILE_RE.test(file) ? await readJson<Task>(path.join(files.tasks, `${id}.json`)) : null
      if (!task) throw new HerdrError('not_found', 'Unknown task')
      const next = change(task)
      const folder = path.join(files.shots, id)
      await fs.mkdir(folder, { recursive: true, mode: 0o700 })
      await fs.writeFile(path.join(folder, file), data, { mode: 0o600 })
      return writeTask(next)
    }),
    // Where it is on this machine, for the coordinator to open.
    shotPath: (id: string, file: string) => path.join(files.shots, id, file),
    shot: (id: string, file: string) => (TASK_ID_RE.test(id) && SHOT_FILE_RE.test(file) ? fs.readFile(path.join(files.shots, id, file)).catch(() => null) : Promise.resolve(null)),
    // A change made on the task as it is on disk, in one write (with a log line
    // when given): a caller's older copy never undoes what another wrote since
    // (an engine action that ended meanwhile). null: no such task, or the
    // change gave null (nothing to write on the task as it is now). all: every
    // task as it is now, for a check that must hold at the write (a cycle in after).
    updateTask: (id: string, change: (t: Task, all: () => Promise<Task[]>) => Task | null | Promise<Task | null>, log?: { by: string, text: string }) => write(async () => {
      const task = TASK_ID_RE.test(id) ? await readJson<Task>(path.join(files.tasks, `${id}.json`)) : null
      if (!task) return null
      const next = await change(task, tasks)
      if (!next) return null
      return writeTask(log ? { ...next, log: [...(next.log ?? []), { at: Date.now(), by: log.by, text: showIds(await readProjects(), log.text) }].slice(-200) } : next)
    }),
    // A line of the task's log, saved with the task.
    logTask: (t: Task, by: string, text: string) => write(async () => {
      return writeTask({ ...t, log: [...(t.log ?? []), { at: Date.now(), by, text: showIds(await readProjects(), text) }].slice(-200) })
    }),
    // A task removed for good (never started: nothing else to clean up), and a
    // line of its project's log, since its own log goes with it.
    removeTask: (t: Task, by: string, text: string) => write(async () => {
      const logFile = path.join(files.projectLog, `${t.project}.json`)
      const entries = await projectLog(t.project)
      await writeJson(logFile, { v: 1, entries: [...entries, { at: Date.now(), by, text: showIds(await readProjects(), text), task: t.id }].slice(-500) })
      const file = path.join(files.tasks, `${t.id}.json`)
      await fs.rm(file, { force: true }).finally(() => stale(file))
      onTrayChange?.()
    }),
    projectLog,
    logProject: (key: string, entry: Omit<ProjectLogEntry, 'at'>) => write(async () => {
      if (key !== MAIN && !KEY_RE.test(key)) throw new HerdrError('not_found', 'Unknown project')
      const entries = await projectLog(key)
      await writeJson(path.join(files.projectLog, `${key}.json`), { v: 1, entries: [...entries, { at: Date.now(), ...entry }].slice(-500) })
    }),
    coordinator: (key: string) => read(() => readCoordinator(key)),
    coordinators: () => read(() => readAll<CoordinatorRecord>(files.coordinators)),
    // Alfred (the main coordinator) also runs with projects off: its record is saved then too.
    saveCoordinator: (c: CoordinatorRecord) => (c.project === MAIN ? serial : write)(async () => {
      const now = await readCoordinator(c.project)
      await writeJson(coordinatorFile(c.project), keepPast(keepRested(keepRenameProposalState({ ...c, pushed: now?.pushed, wroteAt: now?.wroteAt, visitedAt: now?.visitedAt, heardAt: now?.heardAt }, now), now), now))
    }),
    // A change of a coordinator's record as it is on disk, in the store's queue: two changes at once both stay.
    // It gets null for a project with no record yet. null back: nothing is saved.
    updateCoordinator: (key: string, change: (c: CoordinatorRecord | null) => CoordinatorRecord | null) => (key === MAIN ? serial : write)(async () => {
      if (key !== MAIN && !KEY_RE.test(key)) throw new HerdrError('not_found', 'Unknown project')
      const now = await readCoordinator(key), changed = change(now && { ...now })
      const next = changed && keepPast(changed, now)
      if (next) await writeJson(coordinatorFile(key), next)
      return next
    }),
    // What the user did on a coordinator's tasks elsewhere than through it (a direct reply to their agent, a step
    // button, Mark done) not said yet (pmReply.ts), in their own
    // file: a whole-record save of the coordinator from an older copy (saveCoordinator) cannot drop them.
    replies: async (key: string) => (await readJson<Elsewhere[]>(path.join(files.replies, `${key}.json`))) ?? [],
    // A change of that list as it is on disk, in the store's queue: entries added and said at once all stay.
    updateReplies: (key: string, change: (list: Elsewhere[]) => Elsewhere[]) => (key === MAIN ? serial : write)(async () => {
      const file = path.join(files.replies, `${key}.json`), next = change((await readJson<Elsewhere[]>(file)) ?? [])
      await writeJson(file, next)
      return next
    }),
    // keepMs: ended wakes as old as this (default a day; the file keeps two).
    wakes: (keepMs?: number) => wakes(keepMs),
    // Appends the changed wakes; the file is rewritten (atomically) once it holds many old lines.
    saveWakes: (changed: Wake[]) => write(() => appendWakes(changed)),
    // A change of one wake as it is on disk, in the store's queue (reasons added meanwhile stay). null back: nothing is saved.
    updateWake: (id: string, change: (w: Wake) => Wake | null) => write(async () => {
      const w = readQueue((await fs.readFile(files.wakes, 'utf8').catch(() => '')).split('\n'), Date.now()).find(x => x.id === id)
      const next = w ? change(w) : null
      if (next) await appendWakes([next])
      return next
    }),
    incidents: async () => (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? [],
    addIncidents: (list: Omit<Incident, 'id'>[]) => write(async () => {
      if (!list.length) return []
      const added = list.map(i => ({ id: randomUUID().slice(0, 8), ...i }))
      const old = (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? []
      await writeJson(files.incidents, { v: 1, incidents: [...old, ...added].slice(-200) })
      return added
    }),
    // A task the incident also holds (its start found the machine out of reach): in its tasks, once.
    // run: an agent it also took (a login incident's next one).
    linkIncident: (id: string, task: string, run?: string) => write(async () => {
      const old = (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? []
      const add = (xs: string[], x?: string) => (x && !xs.includes(x) ? [...xs, x] : xs)
      await writeJson(files.incidents, { v: 1, incidents: old.map(i => (i.id === id ? { ...i, tasks: add(i.tasks, task), runs: add(i.runs, run) } : i)) })
    }),
    // A login incident's login renewed at this time (its credentials file, or the user's word).
    renewIncident: (id: string, at: number) => write(async () => {
      const old = (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? []
      await writeJson(files.incidents, { v: 1, incidents: old.map(i => (i.id === id ? { ...i, renewed: at } : i)) })
    }),
    // Their Incident wake queued: never again.
    toldIncidents: (ids: string[], at: number) => write(async () => {
      const old = (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? []
      await writeJson(files.incidents, { v: 1, incidents: old.map(i => (ids.includes(i.id) ? { ...i, told: at } : i)) })
    }),
    // A restart incident's coordinators the engine took up again.
    resumedIncident: (id: string, key: string) => write(async () => {
      const old = (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? []
      await writeJson(files.incidents, { v: 1, incidents: old.map(i => (i.id === id && !i.resumed?.includes(key) ? { ...i, resumed: [...(i.resumed ?? []), key] } : i)) })
    }),
    automations: (key: string) => read(() => readAutomations(key)),
    // `change` gets the file as it is now, inside the write: no firing is lost to a concurrent save.
    changeAutomations: <T>(key: string, change: (f: AutomationsFile) => { file: AutomationsFile, out: T }) => write(async () => {
      if (!TASK_ID_RE.test(`${key}-1`)) throw new HerdrError('not_found', 'Unknown project')
      const file = path.join(files.automations, `${key}.json`)
      const before = await readAutomations(key), r = change(before)
      const active = automationTypeReferences(before), added = [...automationTypeReferences(r.file)].filter(type => !active.has(type))
      if (added.length) await checkRetiredTypes(key, added)
      await writeJson(file, { v: 1, ...r.file })
      return r.out
    }),
    map: async (key: string): Promise<MapFile> =>
      ({ entries: [], ...(TASK_ID_RE.test(`${key}-1`) ? await readJson<MapFile>(path.join(files.maps, `${key}.json`)) : null) }),
    // `change` gets the map as it is now, inside the write.
    changeMap: (key: string, change: (f: MapFile) => MapFile) => write(async () => {
      if (!TASK_ID_RE.test(`${key}-1`)) throw new HerdrError('not_found', 'Unknown project')
      const file = path.join(files.maps, `${key}.json`)
      const next = change({ entries: [], ...(await readJson<MapFile>(file)) })
      await writeJson(file, next)
      return next
    }),
    saveRun: (r: Run) => write(() => writeRun(r)),
    // A change made on the run as it is on disk, in one write (as updateTask); null: nothing to write.
    updateRun: (id: string, change: (r: Run) => Run | null) => write(async () => {
      const file = path.join(files.runs, `${id}.json`), run = await readJson<Run>(file)
      const next = run && change(run)
      if (next) await writeRun(next)
      return next || run
    }),
    receipt: (id: string) => readJson<Receipt>(path.join(files.receipts, `${id}.json`)),
    saveReceipt: (r: Receipt) => write(() => writeJson(path.join(files.receipts, `${r.id}.json`), r)),

    taskPrefs,
    // { project, title, description?, type, after?, mergeAfter?, feature?, auto?, origin?, addedBy?, prefs? }: a new task, to do (origin: 'user' when unset).
    addTask: (raw: unknown) => write(async () => {
      const task = await newTask(raw)
      await writeJson(path.join(files.tasks, `${task.id}.json`), task)
      return task
    }),
    // A feature's sub-tasks (feature.ts), all added or none: each raw is
    // addTask's, afterIndex naming earlier ones of the same split,
    // mergeAfterIndex any other one; the feature keeps the plan's order.
    splitFeature: (id: string, raws: (Record<string, unknown> & { afterIndex: number[], mergeAfterIndex?: number[] })[], order: string, by: string, file?: string) => write(async () => {
      const all = await tasks(), feature = all.find(t => t.id === id)
      if (feature?.kind !== 'feature' || feature.closed) throw new HerdrError('refused', `${id} is not an open feature`)
      if (subTasks(feature, all).length) throw new HerdrError('refused', `${id} is already split: add a sub-task with task add --feature ${id}`)
      const added: Task[] = [], at = Date.now()
      for (const { afterIndex, mergeAfterIndex: _, ...raw } of raws) {
        const t = await newTask({ ...raw, feature: id, after: [raw.after, ...afterIndex.map(i => added[i]!.id)].filter(Boolean).join(',') }, added)
        added.push({ ...t, log: [{ at, by, text: `added the task, a sub-task of ${id}${t.after ? `, after ${t.after}` : ''}` }] })
      }
      // Merges may follow any sub-task of the split (parsePlan refused a cycle).
      for (const [i, t] of added.entries()) {
        const mergeAfter = [t.mergeAfter, ...(raws[i]!.mergeAfterIndex ?? []).map(j => added[j]!.id)].filter(Boolean).join(',')
        if (mergeAfter) added[i] = { ...t, mergeAfter, log: [...t.log!, { at, by, text: `merges after ${mergeAfter}` }] }
      }
      const split = { ...feature, plan: { order, ...(file ? { file } : {}) }, log: [...(feature.log ?? []), { at, by, text: `split into ${added.map(t => t.id).join(', ')}: ${order}${file ? ` (plan file ${file})` : ''}` }].slice(-200) }
      // A write that fails removes the sub-tasks written before it.
      const written: string[] = []
      try {
        for (const t of added) { const f = path.join(files.tasks, `${t.id}.json`); await writeJson(f, t); written.push(f) }
        await writeJson(path.join(files.tasks, `${id}.json`), split)
      } catch (e) {
        await Promise.all(written.map(f => fs.rm(f, { force: true }).catch(() => {}).finally(() => stale(f))))
        throw e
      }
      return { feature: split, tasks: added }
    }),

    addProject: (raw: unknown, check: FolderCheck, opts?: FolderOptions) => write(async () => {
      const { project, errors } = cleanProjectInput(raw)
      const ws = cleanWorkspaceFields(raw)
      if (!project || ws.errors.length) throw badInput([...errors, ...ws.errors])
      const list = await projects()
      const clash = keyClash(list, project.key)
      if (clash) throw new HerdrError('exists', `Project ${clash.name} already has the key ${project.key}`)
      // A member keeps only its key, name, color, machine, path and workspace: the rest comes from the workspace.
      const { template, ...fields } = project
      const source = template && !ws.fields.workspace ? await sourceOf(template) : null
      const checked = await check(project.machine, project.path, ws.fields.kind ? { ...opts, plain: true } : opts)
      const { path: folder, git } = typeof checked === 'string' ? { path: checked, git: true } : checked
      // A member at its workspace's root (the root's own repository) shares the workspace's folder.
      if (list.some(p => p.machine === project.machine && p.path === folder && !(isWorkspace(p) && p.key === ws.fields.workspace))) throw new HerdrError('exists', 'This folder is already a project')
      // A removed project's workflow and log under the same key are not the new one's.
      await Promise.all([workflowFile(fields.key), workflowLogFile(fields.key)].map(f => fs.rm(f, { force: true })))
      await dropEnvApprovals(fields.key)
      let added: Project = ws.fields.workspace
        ? { key: fields.key, name: fields.name, color: fields.color ?? defaultColor(list, ws.fields.workspace), machine: fields.machine, path: folder, workspace: ws.fields.workspace, addedAt: Date.now() }
        : { ...fields, ...ws.fields, color: fields.color ?? defaultColor(list), path: folder, ...(git && !ws.fields.kind ? {} : { git: false as const }), addedAt: Date.now() }
      if (source) added = { ...added, from: (await copyTemplate(added.key, source, 'user')).from }
      await saveProjects([...list, added])
      if (added.workspace) return added // no coordinator of its own: the workspace's runs it
      // A new project's tasks at once: Auto, from its machines (an existing project keeps its number);
      // quiet: its default events (done, stuck) are not the old ones quietEvents drops.
      const coordinator = path.join(files.coordinators, `${added.key}.json`)
      if (!(await readJson(coordinator))) await writeJson(coordinator, { project: added.key, tokenHash: '', autopilot: NEW_AUTOPILOT, quiet: true } satisfies CoordinatorRecord)
      return added
    }),

    // Replaces the project's workflow with a copy of a library template or an
    // example (example:<id>); '' removes it (its log stays). keepGuards: the
    // project's own guards stay (the template's task types may still add theirs).
    setTemplate: (key: unknown, template: unknown, { keepGuards = false, by = 'user' } = {}) => write(async () => {
      const id = typeof template === 'string' ? template : ''
      if (id && !isTemplateId(id.replace(/^example:/, ''))) throw badInput([{ path: 'template', message: 'invalid template id' }])
      let source = id ? await sourceOf(id) : null
      const edit = await workflowEdit(key), { list, i, ws, old, shared } = edit
      const { from: _old, ...rest } = edit.p
      // No workflow yet: nothing to keep, the template's guards come with it.
      if (source && keepGuards) source = startOverFrom(source, old)
      const next = source ?? (ws ? effectiveWorkflow(rest.key, null, backToWorkspace(rest), ws, shared) : defaultWorkflow(rest.key))
      await replacing(edit, next, async () => {
        if (source) list[i] = { ...rest, from: (await copyTemplate(rest.key, source, by)).from }
        else { await fs.rm(workflowFile(rest.key), { force: true }); list[i] = ws ? backToWorkspace(rest) : rest }
        await saveProjects(list)
      })
      // A member without its own: it follows its workspace's again, said in its log.
      if (!source && old && ws) {
        await writeJson(path.join(files.projectLog, `${rest.key}.json`), { v: 1, entries: [...await projectLog(rest.key), { at: Date.now(), by, text: `its own workflow removed: it follows workspace ${ws.key}'s again` }].slice(-500) })
      }
      return list[i]!
    }),

    // A member back on its workspace's value for one field (followShared); its
    // agents or worktree setup only while it runs the workspace's workflow.
    followWorkspace: (key: unknown, field: unknown) => write(async () => {
      const { list, i } = await findProject(key)
      const ws = workspaceOf(list[i]!, list)
      if (!ws) throw new HerdrError('refused', 'Only a workspace\'s project follows its workspace\'s settings')
      if (!isSharedField(field)) throw badInput([{ path: 'follow', message: 'a shared setting' }])
      if ((field === 'prefs' || field === 'worktree') && await readJson<Template>(workflowFile(list[i]!.key))) throw new HerdrError('refused', `${list[i]!.key} runs its own workflow: follow workspace ${ws.key}'s workflow in its Workflow tab`)
      const followed = followShared(list[i]!, field)
      list[i] = field === 'machines' ? keepConfiguredHome(followed, ws) : followed
      await saveProjects(list)
      return effectiveProject(list[i]!, ws)
    }),

    // Agents and worktree setup go in the current workflow, or in project
    // overrides for a member without its own workflow (never a workflow copy).
    setWorkflowSetup: (key: unknown, setup: Pick<Project, 'prefs' | 'worktree'>) => write(async () => {
      const edit = await workflowEdit(key)
      const { list, i, p, ws, old, shared, current } = edit
      if (!p.workspace || old) {
        const next = { ...current }
        for (const f of ['prefs', 'worktree'] as const) {
          if (!(f in setup)) continue
          // models (per program) is set in the workflow's JSON only: kept.
          const v = f === 'prefs' && current.prefs?.models ? { ...setup.prefs, models: current.prefs.models } : setup[f]
          if (v && Object.keys(v).length) Object.assign(next, { [f]: v })
          else delete next[f]
        }
        await writeWorkflow(edit, await checkedWorkflow(next), 'user')
        return list[i]!
      }
      const errors: WorkflowError[] = []
      checkSetup(setup.worktree, errors)
      if (errors.length) throw badInput(errors)
      const own = new Set(p.overrides ?? []), next = { ...p }
      // The same as its workspace's (or none): back to the workspace's.
      const theirs = sharedSetup(ws, shared)
      for (const f of ['prefs', 'worktree'] as const) {
        if (!(f in setup)) continue
        const v = setup[f], same = v === undefined || !Object.keys(v).length || JSON.stringify(v) === JSON.stringify(theirs[f])
        if (same) { own.delete(f); delete next[f] }
        else { own.add(f); Object.assign(next, { [f]: v }) }
      }
      delete next.overrides
      list[i] = { ...next, ...(own.size ? { overrides: SHARED_FIELDS.filter(x => own.has(x)) } : {}) }
      await saveProjects(list)
      return list[i]!
    }),

    // update: from cleanProjectUpdate (a base of '' goes back to the repository's current branch).
    // A new key: a key no other project has (any case, former keys too); the old one stays an alias.
    async updateProject(key: unknown, update: ProjectUpdate, checkFolder?: CheckHomeFolder) {
      const preferred = update.preferredMachine
      const editingMachines = update.machines !== undefined || update.clones !== undefined || update.paused !== undefined
      const check = preferred === undefined ? undefined : (p: Project) => {
        if (!checkFolder) throw badInput([{ path: 'preferredMachine', message: 'the machine and folder must be checked before saving' }])
        return checkFolder(preferred, preferredFolder(p, preferred))
      }
      if (check) {
        if (!await enabled()) throw new HerdrError('pm_off', 'Projects are switched off')
        const { list, i } = await findProject(key)
        const p = list[i]!, ws = workspaceOf(p, list)
        const configured = editingMachines ? withMachineSettings(p, ws, update) : p
        await check(effectiveProject({ ...configured, ...memberOverrides(configured, update) }, ws))
      }
      return write(async () => {
        const { list, i } = await findProject(key)
        const ws = workspaceOf(list[i]!, list)
        // A workspace's shared fields are worked on as its own, then go back into `shared` (sinkShared).
        const lifted = liftShared(list[i]!)
        const p = editingMachines ? withMachineSettings(lifted, ws, update) : lifted
        const { base: _base, label: _label, aliases: _aliases, branchName: _bn, commitMessage: _cm, onStateChange: _os, deleteBranch: _db, coordinatorName: _cn, reach: _r, releaseIdleMinutes: oldRelease, placement: _s, overrides: _o, instructionsFiles: oldFiles, ...kept } = p
        // 10 minutes is the default: stored only when it differs.
        const releaseIdle = update.releaseIdleMinutes ?? oldRelease
        const keepBranch = (update.deleteBranch ?? p.deleteBranch) === false
        const base = update.base ?? p.base
        // '' goes back to task/{id}.
        const branchName = update.branchName ?? p.branchName
        // '' goes back to the usual commit message.
        const commitMessage = update.commitMessage ?? p.commitMessage
        const onStateChange = update.onStateChange ?? p.onStateChange
        // '' (or the project's own name) goes back to following the project's name.
        const coordinatorName = update.coordinatorName ?? p.coordinatorName
        // Only other projects that exist, never its own.
        const reach = (update.reach ?? p.reach ?? []).filter(r => r.project !== p.key && list.some(x => x.key === r.project))
        const ownName = coordinatorName && coordinatorName !== (update.name ?? p.name) ? { coordinatorName } : {}
        const next = update.key ?? shownKey(p)
        const clash = keyClash(list, next, p.key)
        if (clash) throw new HerdrError('exists', `Project ${clash.name} already has the key ${next}`)
        // Workspace instructions files: a member's own list (null: the workspace's again), a workspace's shared one (null: the default).
        const files = update.instructionsFiles === undefined ? oldFiles : update.instructionsFiles
        const { instructionsFiles: _sf, ...sharedRest } = p.shared ?? {}
        const instr = p.workspace && files ? { instructionsFiles: files }
          : isWorkspace(p) && update.instructionsFiles !== undefined ? { shared: { ...sharedRest, ...(update.instructionsFiles ? { instructionsFiles: update.instructionsFiles } : {}) } } : {}
        // A workspace's commit message template and On state change command are shared with its members.
        const sharedNow = 'shared' in instr ? instr.shared : p.shared
        const { commitMessage: _scm, onStateChange: _sos, ...sharedOther } = sharedNow ?? {}
        const pickShared = <K extends 'commitMessage' | 'onStateChange'>(k: K) => (update[k] === undefined ? (sharedNow?.[k] !== undefined ? { [k]: sharedNow[k] } : {}) : update[k] ? { [k]: update[k] } : {})
        const sharedMessage = isWorkspace(p) && (update.commitMessage !== undefined || update.onStateChange !== undefined)
          ? { shared: { ...sharedOther, ...pickShared('commitMessage'), ...pickShared('onStateChange') } } : {}
        const ownMessage = !isWorkspace(p) ? { ...(commitMessage ? { commitMessage } : {}), ...(onStateChange ? { onStateChange } : {}) } : {}
        const placement = update.placement ?? p.placement
        let saved: Project = { ...kept, ...memberOverrides(p, update), ...renamed(p, next), ...(update.name ? { name: update.name } : {}), ...ownName, ...(base ? { base } : {}), ...(branchName ? { branchName } : {}), ...ownMessage, ...(update.color ? { color: update.color } : {}), ...(placement && placement !== 'strongest' ? { placement } : {}), ...(update.archiveAfter !== undefined ? { archiveAfter: update.archiveAfter } : {}), ...(update.offlineFallback !== undefined ? { offlineFallback: update.offlineFallback } : {}), ...(preferred !== undefined ? { preferredMachine: preferred } : {}), ...(keepBranch ? { deleteBranch: false as const } : {}), ...(releaseIdle !== undefined && releaseIdle !== DEFAULT_RELEASE_IDLE_MIN ? { releaseIdleMinutes: releaseIdle } : {}), ...(reach.length ? { reach } : {}), ...instr, ...sharedMessage }
        if (update.throttlePercent === null) delete saved.throttlePercent
        else if (update.throttlePercent !== undefined) saved.throttlePercent = update.throttlePercent
        // Enabling or shortening the delay applies only to tasks that finish from now on.
        const days = update.rebuildableCleanupAfter
        if (days === 0) delete saved.rebuildableCleanup
        else if (days !== undefined) {
          const old = p.rebuildableCleanup
          const since = old && old.days > 0 && days >= old.days && Number.isFinite(old.since) ? old.since : Date.now()
          saved.rebuildableCleanup = { days, since }
        }
        if (update.stopWoken === null) delete saved.stopWoken
        else if (update.stopWoken !== undefined) saved.stopWoken = update.stopWoken
        // A workspace's root skills: only None is kept (rootSkills: false).
        if (isWorkspace(saved) && update.rootSkills !== undefined) {
          const { rootSkills: _rs, ...others } = saved.shared ?? {}
          saved = { ...saved, shared: { ...others, ...(update.rootSkills ? {} : { rootSkills: false as const }) } }
        }
        saved = sinkShared(saved)
        // Membership, pauses and paths may have changed while the machine was checked.
        if (check) await check(effectiveProject(saved, ws))
        list[i] = keepConfiguredHome(saved, ws)
        if (isWorkspace(saved) && editingMachines) {
          for (const [j, member] of list.entries()) if (member.workspace === saved.key) list[j] = keepConfiguredHome(member, saved)
        }
        await saveProjects(list)
        return list[i]!
      })
    },

    // Its folder became a git repository. A check made while it had no remote
    // ("unknown") goes too, so the repository's visibility is checked; the user's stays.
    markGit: (key: unknown) => write(async () => {
      const { list, i } = await findProject(key)
      const { git, visibility, ...rest } = list[i]!
      if (git !== false || isWorkspace(rest) || rest.workspace) return list[i]!
      list[i] = { ...rest, ...(visibility && (visibility.by === 'user' || visibility.value !== 'unknown') ? { visibility } : {}) }
      await saveProjects(list)
      return list[i]!
    }),

    // A public repository's guardrails: its visibility, checked by wherdr or set by the user.
    setVisibility: (key: unknown, v: RepoVisibility) => write(async () => {
      if (!['public', 'private', 'unknown'].includes(v?.value)) throw badInput([{ path: 'value', message: 'public or private' }])
      const { list, i } = await findProject(key)
      list[i] = { ...list[i]!, visibility: v }
      await saveProjects(list)
      return list[i]!
    }),

    // The working branch ('' clears it). Only new starts use it: a running
    // task's worktree and its planned branches stay as they are.
    setBase: (key: unknown, base: unknown) => write(async () => {
      const b = typeof base === 'string' ? base.trim() : ''
      if (b && !isBranch(b)) throw badInput([{ path: 'base', message: 'invalid branch name' }])
      const { list, i } = await findProject(key)
      const { base: _old, overrides: _o, ...rest } = liftShared(list[i]!)
      list[i] = sinkShared({ ...rest, ...(b ? { base: b } : {}), ...memberOverrides(list[i]!, { base: b }) })
      await saveProjects(list)
      return list[i]!
    }),

    // Refused while it has members or open tasks (removeRefusal).
    removeProject: (key: unknown) => write(async () => {
      const { list, i } = await findProject(key)
      const why = removeRefusal(list[i]!.key, list, await tasks())
      if (why) throw new HerdrError('refused', why)
      const [gone] = list.splice(i, 1)
      // First: cut here, no login stays behind. An env-files that is a link holds nothing of ours: its files were never sent.
      await inDir(files.envFiles, at => removeIn(at, envFolder(gone!))).catch((e) => { if (!(e instanceof NotAFolder)) throw e })
      await saveProjects(list)
      await dropEnvApprovals(gone!.key)
    }),

    // name: a valid recipe's (envRecipe.ts). As it is on disk, null when it cannot be read: pmEnvTrust.ts checks it.
    envApproval: (key: string, name: string) => readJson<EnvApproval>(path.join(files.envTrust, key, `${name}.json`)).catch(() => null),
    envApproved: async (key: string) => (await fs.readdir(path.join(files.envTrust, key)).catch(() => [])).length > 0,
    // project: as it was when the recipe was read. Another one that took its key since gets no approval.
    saveEnvApproval: (project: Pick<Project, 'key' | 'addedAt'>, name: string, a: EnvApproval) => write(async () => {
      const { list, i } = await findProject(project.key)
      if (list[i]!.addedAt !== project.addedAt) throw new HerdrError('changed', 'The project changed since the recipe was shown: nothing was approved')
      await writeJson(path.join(files.envTrust, list[i]!.key, `${name}.json`), { v: 1, ...a })
    }),

    // The environments made by a recipe, an open one's record until it is proven gone (pmEnvironment.ts).
    envs: () => readAll<EnvRecord>(files.envs),
    // Before anything is made. Its recipe's last check, gone, makes room for it.
    openEnv: (r: EnvRecord) => write(async () => {
      const all = await readAll<EnvRecord>(files.envs), mine = all.filter(x => x.project === r.project && x.recipe === r.recipe)
      if ((await fs.readdir(files.envs).catch(() => [])).filter(n => n.endsWith('.json')).length !== all.length) throw new HerdrError('refused', 'The record of an environment cannot be read: no other is made')
      if (all.some(x => x.id === r.id)) throw new HerdrError('refused', 'Try again')
      if (mine.some(x => x.state !== 'gone')) throw new HerdrError('refused', 'This recipe\'s last environment is not gone yet')
      const open = all.filter(x => x.state !== 'gone')
      if (open.length >= MAX_ENVS) throw new HerdrError('refused', `${MAX_ENVS} environments exist already (${open.map(x => `${x.id}, ${x.recipe} of ${x.project}`).join('; ')}): no other is made until one is gone`)
      await writeJson(path.join(files.envs, `${r.id}.json`), r)
      await Promise.all(mine.map(x => fs.rm(path.join(files.envs, `${x.id}.json`), { force: true })))
    }),
    // What lists showed that no record names, by where and by which list. A damaged file throws: it is not empty.
    envStrays: async () => Object.values(await readJson<Record<string, EnvStrays>>(files.envStrays) ?? {}),
    saveEnvStrays: (key: string, s: EnvStrays) => serial(async () => {
      const { [key]: was, ...others } = await readJson<Record<string, EnvStrays>>(files.envStrays) ?? {}
      if (was || s.ids.length) await writeJson(files.envStrays, s.ids.length ? { ...others, [key]: s } : others)
    }),
    // Also with projects switched off: what exists is still removed.
    saveEnv: (r: EnvRecord) => serial(() => writeJson(path.join(files.envs, `${r.id}.json`), r)),

    // replace: the caller opened this template and means to change it. Without
    // it, an id already taken is refused: nothing is overwritten by mistake.
    // by, said: who saved it ('user' by default), and the user's sentence behind a coordinator's edit.
    saveTemplate: (t: unknown, { replace = false, by = 'user', said = '' } = {}) => write(async () => {
      const errors = validateTemplate(t)
      const id = (t as Template | null)?.id
      if (!errors.length && !isTemplateId(id)) errors.push({ path: 'id', message: 'lowercase letters, digits, . _ -' })
      if (errors.length) throw badInput(errors)
      const file = path.join(files.templates, `${id}.json`)
      const old = await readJson<Template>(file)
      if (old && !replace) throw new HerdrError('exists', 'A template already has this id')
      return { id: id!, version: await saveVersioned(file, path.join(files.templateLog, `${id}.json`), t as Template, old, by, said) }
    }),
  }
}

export interface PmTrayReads {
  enabled: () => Promise<boolean>
  tasks: () => Promise<Task[]>
  runs: () => Promise<Run[]>
  projects: () => Promise<Project[]>
  task: (id: unknown) => Promise<Task | null>
  workflow: (key: string) => Promise<Template | null>
  coordinator: (key: string) => Promise<CoordinatorRecord | null>
  wakes: (keepMs?: number) => Promise<Wake[]>
}

export type PmStore = ReturnType<typeof createPmStore>
let store: PmStore | null = null
export const pmStore = () => (store ??= createPmStore())
