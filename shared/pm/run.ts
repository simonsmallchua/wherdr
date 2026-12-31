// Tasks and the agent runs that work on them. A run's terminal carries
// wherdr.* labels on herdr-core, so the engine finds it again after a restart.
import type { NeedsHuman } from './needsHuman'
import type { Project } from './project'
import { checkPrefs, modelMisfit, modelProgram, programName, reviewerCheck, validModel, type ContextSpec, type Program, type TextPref, type WorkflowError, type Prefs, type Step, type Template, type Weight } from './workflow'
import { commandWords, resolveAgent, type AgentRef, type NamedAgent } from './namedAgents'
import type { ContextFolder } from './context'
import { DEFAULT_ROUNDS, fillBase, planSteps, type PlannedStep, type StepState } from './steps'
import { needsShots, shotMode } from './shots'
import type { Stopped } from './stop'
import type { Move } from './move'
import type { Report } from './report'
import type { TaskTldr } from './summary'
import type { WorkReport } from './history'
import type { Mark } from './times'
import type { Sentinel } from './sentinel'
import { isPublic, publicWorkerSection } from './visibility'
import { CODEX_NO_UPDATE } from '../codexLaunch'
import type { Recovery } from './incident'
import type { Parked } from './park'
import { uiGuide } from './uiGuide'
import type { StateEvent } from './onState'
import type { RepliedMark } from './elsewhere'
import type { ReleaseIdle } from './releaseIdle'
import type { SetupFallbackReason } from './setupFallback'
import type { LiveReviewEvidence, PrWaitEvidence } from './agentWaiting'

// Who made a task: the user (the board, their turn), the coordinator in a
// wake, an automation, a mission.
export type TaskOrigin = 'user' | 'coordinator' | 'automation' | 'mission'

// The agent and its turn that asked a question.
export interface WaitOn { terminal: string, turn: number }

export interface Task {
  id: string // <project key>-<n>
  setupFallback?: SetupFallbackReason
  project: string
  title: string
  description: string
  type: string // a task type of the project's template
  state: 'todo' | 'working' | 'waiting'
  waiting?: string // why it waits for the user
  needsHuman?: NeedsHuman // its worker cannot go on without a person (needsHuman.ts): a push now and again, its own list
  waitKind?: 'question' | 'permission' | 'auth' // what it waits for
  waitAt?: number // when the engine saw that wait: Tasks to review holds a young one back (decisions.ts)
  waitOn?: WaitOn // where that question was asked
  decisionRequests?: { agent?: string, step?: string } // notice identity of each current user request
  answered?: number // when a coordinator's tell answered its question; cleared once the agent's question is gone (no second wake: autopilot.ts)
  mech?: Record<string, number> // the engine's mechanical moves made (key → when): never twice
  stateRan?: Partial<Record<StateEvent, number>> // the state changes seen (onState.ts), each once: when
  ci?: { head: string, red: boolean, running?: true } // its PR's CI at the task's commit, as the engine last read it
  prWait?: PrWaitEvidence // bounded observation from the existing PR read
  liveReview?: LiveReviewEvidence // the current reviewer last seen working
  prBase?: { base: string, commits?: number } // its PR's base and commit count, as the engine last read them: kept once done
  queue?: number // its place in its project's merge queue (mergeQueue.ts), 1: merging now
  queueOut?: string // why it stepped out of the queue's line (a conflict, its checks, its agent's work)
  order?: number // its place on the board, set by the coordinator's `task order` (boardOrder.ts): lower first
  idle?: number // since when the agent holding its step sits idle, its report still due (blocked.ts)
  noModel?: { role: 'worker' | 'reviewer', run: string, at?: number, said: string, told?: true } // its agent of that role (that run) had no model, at that step: being started again once, or (told) handed to the user (watchdog.ts)
  stall?: { cause: string, reason: string, since: number } // its stall as the engine last saw it (blocked.ts)
  stalls?: Record<string, { since: number, nudged?: number, restarted?: number, handled?: number, back?: number }> // each cause seen: when it began, its one nudge, restart and hand-over, when its agent went back to work
  selfFix?: { step: string, block: string, tried: string[], at: number, woke?: number } // the engine's tries on a block in this step (selfFix.ts)
  fixes?: { step: string, n: number } // mechanical fixes the coordinator's wakes made in this step (tell --fix)
  run?: string // the current run
  weight?: Weight // light, standard or heavy, set by the user or the coordinator (weight.ts); else from its type
  machine?: string // where its first start put it, or its last move: it goes back there (none, once started: its project's machine)
  move?: Move // it is moving to another machine (move.ts), or its last move failed
  moves?: { step: string, n: number } // moves the coordinator's wakes made in this step (task move)
  step?: StepState // where the step engine has it
  base?: string // the project's working branch when it started ('' none): a later change leaves it alone
  branch?: string // its branch, named at its first start (branchName.ts), or the one its worker said it pushed
  branchStart?: string // the branch its worktree was made on (none: task/<id>)
  fromBranch?: string // a branch to continue (a v2 task's): its first start takes it when the remote still has it, else starts from the base
  prefs?: Prefs
  tags?: string[] // short texts, shown on the card
  links?: { label: string, url: string }[] // the PR, the ticket…
  shotToken?: string // the agent's key for POST /api/pm/shot (never sent to the browser)
  log?: TaskLogEntry[] // who changed what, newest last
  specNotes?: SpecNote[] // spec changes added after its description (task note, tell --spec), newest last
  wsFiles?: { names: string[], hash: string, worker?: string } // the workspace instructions files its agents got last (WS_FILES_SCRIPT); worker: the hash its worker got
  marks?: Mark[] // when its step or turn changed, added by the store (times.ts)
  after?: string // tasks of the same project or workspace, comma-separated: this one starts once they are done
  parked?: Parked // its worker said it is blocked on another task or repository (park.ts): no agent, no stall, until that is done
  mergeAfter?: string // tasks of the same project or workspace, comma-separated: its PR merges once they are done (mergeQueue.ts)
  kind?: 'feature' // a workspace's task: it runs no agent (feature.ts)
  feature?: string // the feature this sub-task of a member belongs to (its <WS-n>)
  plan?: { order: string, file?: string } // a feature's split: the coordinator's one-line reason for its order; file: its plan file (a spec's tasks.md) under the workspace's root, whose lines its sub-tasks' refs name (planRefs.ts)
  refs?: string[] // a sub-task's plan lines (IDs such as T010 in its feature's plan file): ticked once it is done
  planTick?: { at: number, ticked?: string[], skipped?: string } // its refs written to the plan file (pmPlan.ts): when, which lines, or why not (kept: never tried twice)
  planTries?: { n: number, first: number, at: number, why?: string, offline?: true } // the write-back waiting on something that passes (a lock, a merge or rebase under way, a file changed meanwhile): its tries so far, bounded; offline: its machine is unreachable, said once
  closed?: { at: number, by: string, reason?: string } // a feature its coordinator closed: done
  stopped?: Stopped // who stopped it and why (stop.ts): it waits for the user
  autopilot?: true // started or added by the coordinator in a wake: its autopilot's own
  auto?: string // the automation that added it
  origin?: TaskOrigin // who made it: only automatic work is held by the pace (pace.ts)
  addedBy?: string // who added it: 'user', 'automation', or a coordinator's key (MAIN for the main one)
  held?: string // a queued start waits for room or an eligible machine; the engine tries it again
  startOn?: string // an explicit machine requested for a deferred first start, not yet pinned
  machineWait?: string // a machine hold for an already authorized start (startHeld, startChained)
  startWait?: StartWait // which scheduler or restart request owns a start queued by the throttle
  handoffWait?: number // the step visit (its `since`) whose correction worker waits for room or was refused, or whose text its agent may not have got: a restart or the watchdog never clears why
  refusal?: { since: number, text: string } // what the agent of that step visit is being told is missing, kept until it is sent: why the task waits after a restart in between
  sentinel?: Sentinel // the liveness sentinel's tries at its current step (sentinel.ts)
  reviewWait?: string // the reviewer account its review waits on, in that account's queue (reviewQueue.ts)
  files?: string[] // the files or folders it plans to change (files.ts)
  context?: ContextSpec // read-only context folders of the workspace's other members for its agents (context.ts); wins over its task type's
  changed?: string[] // what it changed since its branch started, as the engine last read it
  sameFiles?: string // the started task its start waits behind: same files (files.ts)
  cleanup?: { done?: true, skipped?: string } // its worktree removed, or why it stays (cleanup.ts)
  report?: Report // a problem the user reported, open until the coordinator acts (report.ts)
  // Its own commits since its fork from the base (author time and subject, so a
  // rebase or a merge of the base keeps it) and the files they change, read at each report or verdict.
  // reviewed: the commits a verdict last read (a later report on the same ones changes nothing).
  work?: { commits: string, files: { path: string, add: number, del: number }[], reviewed?: string }
  workReports?: WorkReport[] // the worker's reports, each as it arrived, newest last (history.ts)
  tldr?: TaskTldr // a cheap model's few lines for the user to decide, per significant change (summary.ts)
  tldrHeld?: true // a new one waits for the pace of the Claude account
  question?: string // its agent's last message while it waits on a question, whole (Markdown)
  questionTldr?: TaskTldr // that question in a few plain lines, per question (summary.ts)
  replied?: RepliedMark // the user answered its agent from its conversation (pmReply.ts): its sheet says so until the engine accepts the agent's report, verdict or question, which close it (answered), and its coordinator's Reply wake says what the agent answered; never moves the task
  recovery?: Recovery // its agent gone with an incident: the engine resumes it (recovery.ts)
  archived?: number // when the engine archived it, done for its project's delay: off the board (archive.ts)
  unarchived?: number // when the user brought it back to Done: its delay runs again from then
  createdAt: number
}

export type StartWait =
  | { kind: 'busy' }
  | { kind: 'manual', anyway?: true }
  | { kind: 'revive', why: string, message?: string, stopped: string, resume?: string, parked?: true, automatic?: true } // automatic: nobody asked for it, it also waits for the pace
  | { kind: 'reviewer', out?: string }

// A queued restart or review is never downgraded to a plain start.
// Only a new request supplies a message; a retry uses the saved request.
export function mergeStartWait(was: StartWait | undefined, next: StartWait | undefined): StartWait | undefined {
  if (was?.kind === 'revive' && next?.kind === 'revive') {
    const message = was.message && next.message ? `${was.message}\n\n${next.message}` : was.message ?? next.message
    const resume = (next.parked ? next.resume : undefined) ?? was.resume ?? next.resume
    const why = was.why === next.why || `; ${was.why}; `.includes(`; ${next.why}; `) ? was.why : `${was.why}; ${next.why}`
    return { kind: 'revive', why, stopped: was.parked && !next.parked ? was.stopped : next.stopped,
      ...(message ? { message } : {}), ...(resume !== undefined ? { resume } : {}), ...(was.parked || next.parked ? { parked: true as const } : {}), ...(was.automatic && next.automatic ? { automatic: true as const } : {}) }
  }
  if (was?.kind === 'reviewer' && next?.kind === 'reviewer') {
    const out = next.out ?? was.out
    return { kind: 'reviewer', ...(out ? { out } : {}) }
  }
  if ((was?.kind === 'revive' || was?.kind === 'reviewer') && next?.kind !== 'revive' && next?.kind !== 'reviewer') return was
  return next
}

// A task as the browser gets it: the agent's screenshot key and pending start instructions stay on the server.
export const publicTask = ({ shotToken: _, startWait: _startWait, ...t }: Task): Task => t

// A PR's address without what follows its number (/files, a slash, an anchor), to compare two.
export const prUrl = (u: string) => /^(.*\/pull\/\d+)(?:[/?#].*)?$/.exec(u)?.[1]
// Of a branch's PRs, the one the task links (another may be open on the same branch).
export const linkedPr = <P extends { url: string }>(prs: P[], link: string | undefined) => (link ? prs.find(x => prUrl(x.url) === link) : undefined)
// A task's PR, when a step or its worker linked one (a worker's report, the PR step's proof): the last linked.
export const prLink = (t: Pick<Task, 'links' | 'step'>) =>
  [...(t.links ?? []).map(l => l.url), ...Object.values(t.step?.proofs ?? {}).map(p => p?.link ?? '')].map(prUrl).filter(Boolean).at(-1)

// The task's PR as its steps recorded it: the one its github.pr step opened,
// else the last PR a step gave as its proof (its worker opened it).
const opensPr = (p: PlannedStep) => p.action?.kind === 'github.pr'
export const taskPr = (plan: PlannedStep[], s: Pick<StepState, 'proofs'> | undefined) =>
  plan.filter(opensPr).map(p => s?.proofs[p.id]?.link).findLast(l => !!l)
  ?? plan.map(p => prUrl(s?.proofs[p.id]?.link ?? '')).findLast(l => !!l)
// At a github.merge step no github.pr step comes before: the PR a step linked, which that step merges.
export const linkedMerge = (plan: PlannedStep[], s: Pick<StepState, 'at' | 'proofs'>) =>
  plan[s.at]?.action?.kind === 'github.merge' && !plan.slice(0, s.at).some(opensPr) ? taskPr(plan.slice(0, s.at), s) : undefined
// The engine follows its PR: an earlier step opened it, or it is at the merge of a linked one.
export const followsPr = (plan: PlannedStep[], s: Pick<StepState, 'at' | 'proofs'>) => plan.slice(0, s.at).some(opensPr) || !!linkedMerge(plan, s)

export interface TaskLogEntry { at: number, by: string, text: string }
export type SpecNote = TaskLogEntry

// The rule the worker and the reviewer follow when the spec changed.
export const SPEC_RULE = 'The latest note overrides the description where they disagree.'
// The task's description, then its spec changes, newest last, as the worker's
// and the reviewer's instructions give them.
export function specText(task: Pick<Task, 'description' | 'specNotes'>) {
  const notes = task.specNotes ?? []
  return [task.description.trim() || '(no description)', ...(notes.length
    ? ['', '## Spec changes', '', SPEC_RULE, '', ...notes.map(n => `- Spec change (${new Date(n.at).toISOString().slice(0, 10)}): ${n.text}`)]
    : [])].join('\n')
}

export interface Run {
  id: string
  task: string
  role: 'worker' | 'reviewer'
  program: string // the engine's worker or reviewer program
  agent?: string // the named agent (Settings › Agents) that started it
  model: string // pinned at launch
  machine: string // herdr-core machine key, '' = the wherdr host
  worktree: string
  branch: string
  instructions: string // file the agent reads first
  terminal?: string // herdr-core address, once started
  attempt: number // 1, or 2 after an agent that exited at once
  state: 'starting' | 'running' | 'ended'
  endedBy?: 'exit' | 'lost' | 'stopped' | 'released' // released: idle while its task waited for the user (release.ts)
  startedAt: number
  endedAt?: number // when the engine released it (release.ts)
  idleLimit?: ReleaseIdle // the limit it was released at (release.ts); absent: the default 10 minutes
  peakMb?: number // the most its worktree's processes took, sampled each tick (peaks.ts)
  session?: string // its conversation, which a resume takes up again: Claude's id, pinned at launch, then as Claude says it (/clear, /resume); omp's session file on its machine, once known (pmSession.ts); Codex's id, once found
  asked?: string // what this start was to do first (reviveWorker's message): said again if no model read it (watchdog.ts)
  noModel?: true // it started, but had no model to answer it: ended by the watchdog
  ending?: true // it had no model and its kill was sent: until its end is confirmed, no other agent starts for it (watchdog.ts)
  gone?: true // it never started, or was seen ended: no terminal of it is looked for any more
  recoveredIncident?: string // the last interruption resolved without replacing this run
  spare?: true // ended while another of its role was the task's: that one is taken up again, never this one (attempts.ts)
  sessionSure?: true // Claude itself said, at the last look, that it is in that conversation (pmSession.ts)
  codexPrompt?: true // its first message contains this run's unique correlation marker
  correction?: CorrectionRound // the automatic send-back whose handoff this run received
  unparks?: number // the pause (parked.at) a correction's start ends, once that start is confirmed
  context?: ContextFolder[] // the read-only context folders it was given (context.ts): cleanup keeps them while its task is not done
}

export interface CorrectionRound { review: string, round: number, since: number, model: string }
export const sameCorrection = (a: CorrectionRound | undefined, b: CorrectionRound) =>
  !!a && a.review === b.review && a.round === b.round && a.since === b.since && a.model === b.model

// Explicit choices send back only beyond the verdict's automatic round limit.
export function correctionRound(plan: PlannedStep[], s: StepState | undefined): CorrectionRound | undefined {
  if (!s?.started || s.done || s.yourTurn || s.agent || s.fix || !s.backFrom || s.since === undefined) return
  const review = plan.findIndex(p => p.id === s.backFrom)
  const step = plan[review], target = plan[s.at], round = s.rounds[s.backFrom] ?? 0
  if (review <= s.at || step?.holder !== 'reviewer' || step.ends !== 'verdict' || !step.correctionModel
    || target?.holder !== 'worker' || target.ends !== 'report' || step.sendBack !== target.id
    || round < 3 || round > (step.rounds ?? DEFAULT_ROUNDS) || !s.reviews?.[step.id]?.length) return
  return { review: step.id, round, since: s.since, model: step.correctionModel }
}

export const LABEL = { install: 'wherdr.install', task: 'wherdr.task', run: 'wherdr.run', role: 'wherdr.role', report: 'wherdr.report' } as const

export type WaitKind = NonNullable<Task['waitKind']>
// What a running agent waits for: its wherdr.report label (blocked:<kind>),
// else herdr-core's 'blocked' status, a tool's permission prompt.
export function waitOf(t: { labels?: Record<string, string>, status?: string | { state?: string } | null } | null | undefined): WaitKind | undefined {
  const m = /^blocked:(question|permission|auth)$/.exec(t?.labels?.[LABEL.report] ?? '')
  if (m) return m[1] as WaitKind
  const s = typeof t?.status === 'string' ? t.status : t?.status?.state
  if (s === 'blocked') return 'permission'
}
// The folder trust dialog (Claude's or Codex's) on a folder wherdr made itself
// (a task's worktree, a coordinator's or Alfred's folder): the keys that pick
// its "trust" option from where the cursor is, then confirm; none for any other screen.
const TRUST_OPTION = /^\s*(?:[❯›>]\s*)?(?:\d+\.\s+)?(Yes, I trust this folder|Yes, proceed|Yes, continue|Trust and continue|No, exit|No, quit|Back to\b)/
export function trustKeys(screen: string, folder: string): string[] | undefined {
  // The folder exactly: alone on its line (Claude, Codex's folder access) or
  // Codex's "You are in <folder>"; never a longer path, nor one with spaces ending in it.
  const named = screen.split('\n').some(l => { const t = l.trim(); return t === folder || /^[>›]?\s*You are in$/.test(t.slice(0, -folder.length).trimEnd()) && t.endsWith(` ${folder}`) })
  if (!/trust/i.test(screen) || !named) return undefined
  const options = screen.split('\n').filter(l => TRUST_OPTION.test(l))
  const yes = options.findIndex(l => !/^(No|Back)\b/.test(TRUST_OPTION.exec(l)![1]!))
  if (yes < 0 || options.length < 2) return undefined
  const at = Math.max(0, options.findIndex(l => /^\s*[❯›>]/.test(l)))
  return [...Array<string>(Math.abs(yes - at)).fill(yes > at ? 'down' : 'up'), 'enter']
}
// An agent that stopped because it is not logged in.
// A running agent stopped on its login prompt (Claude's /login, Codex's sign in again): the account's login expired.
export const isLoginPrompt = (text: string) => /please run \/login|login reached its time limit|oauth token has expired|log out and sign in again/i.test(text)
// A running agent that refused its model at start, and sits at its prompt: the model it names, else ''.
// Codex: "The 'sonnet' model is not supported when using Codex with a ChatGPT account." or "model list doesn't include";
// Claude: "There's an issue with the selected model (x). It may not exist or you may not have access to it.";
// omp: 'Model "x" not found'. undefined: no refusal.
export function refusedModelOf(text: string): string | undefined {
  const m = /The '([^']+)' model is not supported|issue with the selected model \(([^)]+)\)|\bModel "([^"]+)" not found|(model list doesn't include)/i.exec(text)
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : undefined
}
export const isAuthFailure = (text: string) => /not logged in|log ?in again|please (run )?\/?login|authenticat|unauthori[sz]ed|invalid api key|\b401\b/i.test(text)
export { programName } from './workflow'

export const runLabels = (install: string, run: Run) =>
  ({ [LABEL.install]: install, [LABEL.task]: run.task, [LABEL.run]: run.id, [LABEL.role]: run.role })

// Where a task works on its machine, under that machine's home.
// pm: the pm folder under the home (server/utils/pmHome.ts).
export const taskPaths = (home: string, id: string, branch = `task/${id}`, pm = '.wherdr/pm') => ({
  worktree: `${home}/${pm}/worktrees/${id}`,
  instructions: `${home}/${pm}/tasks/${id}/instructions.md`,
  branch,
})

// A task's agents keep their temporary files in its worktree, not in the
// machine's /tmp (often small, in memory, and shared by every agent): ignored
// by git, removed with the worktree, kept when the agents are released.
export const TMP_DIR = '.wherdr-tmp'
// link: the folder's short name (shortTmp), for sockets made under TMPDIR.
// CLAUDE_CODE_TMPDIR keeps the real one: it marks the task's processes (procs.ts).
export const agentEnv = (worktree: string, link: string) => {
  const tmp = `${worktree}/${TMP_DIR}`
  return { DISABLE_AUTOUPDATER: '1', TMPDIR: link, CLAUDE_CODE_TMPDIR: tmp, NODE_COMPILE_CACHE: tmp }
}
// The programs that ask before writing outside their worktree judge the link by
// its own path: it is one more folder they may use (dirArgs).
export const tmpDirs = (program: string, link: string) => (program === 'claude' ? [link] : [])
// Below this, the machine's /tmp would make the agent's shell commands fail.
export const MIN_TMP_FREE_KB = 500 * 1024
// The temp folder script's output: the KB free in /tmp. Unknown: no refusal.
export function tmpRefusal(out: string) {
  const kb = Number(out.trim().split('\n').pop())
  if (!out.trim() || !Number.isFinite(kb) || kb >= MIN_TMP_FREE_KB) return undefined
  return `/tmp on the task's machine has only ${Math.floor(kb / 1024)} MB free (needs ${MIN_TMP_FREE_KB / 1024} MB): free some space, then start the task again`
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
// The shell line that starts the agent: model pinned, first message points at the file.
// session: Claude's conversation id, new (--session-id), or taken up again
// (--resume) with `resume` as its first message; Codex's only taken up again
// (`resume <id>`: its id is never pinned at launch, codexSessionScript finds it);
// omp's too, by its session file. --resume, never omp's --restore: that one takes
// no first message, and runs a cut-off turn's tool calls again by itself.
// then: said after the instructions, in the same first message.
// dirs: read-only context folders (context.ts) the agent may read (see dirArgs).
// agent: a program, or a named agent (Settings › Agents): its command and fixed
// options first, then the program's usual arguments.
// session.resume: the conversation taken up again with that first message,
// or (true) with none, costing no model turn until the user writes.
// extra: options after the program's own (Claude's --settings for its resume reporter, programResume.ts).
export function agentLine(agent: string | AgentRef, model: string, instructions: string, session?: { id: string, resume?: string | true }, then?: string, dirs: string[] = [], extra: string[] = []) {
  const { program, command } = typeof agent === 'string' ? { program: agent, command: undefined } : agent
  const own = program === 'claude' && session ? (session.resume ? ['--resume', session.id] : ['--session-id', session.id])
    : program === 'codex' && session?.resume ? ['resume', session.id]
      : program === 'omp' && session?.resume ? [`--resume=${session.id}`] : []
  const first = !session?.resume || !own.length ? [`Read ${instructions} and follow it.${then ? ` ${then}` : ''}`] : session.resume === true ? [] : [session.resume]
  const [exe, ...options] = command ? commandWords(command) : [program]
  return ['exec', exe!, ...options, ...(program === 'codex' ? CODEX_NO_UPDATE : []), ...dirArgs(program, dirs), ...extra, '--model', model, ...own, ...(program === 'agy' ? ['--prompt-interactive'] : []), ...first].map((s, i) => (i < 2 ? s : quote(s))).join(' ')
}

// How a program gets access to folders beside its worktree: the one place that
// knows each program. Claude: one --add-dir per folder, each followed by an
// option (the flag takes a list: a word after it would be read as a folder, the
// first message included); omp and agy: --add-dir is repeatable. Codex: its
// sandbox already reads everywhere, and --add-dir would make the folder writable.
export function dirArgs(program: string, dirs: string[]): string[] {
  return program === 'claude' || program === 'omp' || program === 'agy' ? dirs.flatMap(d => ['--add-dir', d]) : []
}

// A task's working branch: the one it started with, else its project's now.
export const taskBase = (task: Pick<Task, 'base'>, p?: Pick<Project, 'base'>) =>
  realBase(task.base !== undefined ? task.base : p?.base)
// A branch name, never a placeholder ({base} unresolved: none, the repository's current branch).
const realBase = (b?: string) => (b && !b.includes('{') ? b : undefined)

// The branch a task type's workflow opens its PR to or merges into (github.pr
// base, git.land or git.verify-merged target), when a step names one.
export function workflowBase(t: Template | null | undefined, type: string): string | undefined {
  for (const s of t ? typeSteps(t, type) : []) {
    const a = s.action
    const b = a?.kind === 'github.pr' ? a.base : a?.kind === 'git.land' || a?.kind === 'git.verify-merged' ? a.target : undefined
    if (realBase(b)) return b
  }
}

// Where a task's branch starts and what its files are compared to: its working
// branch (taskBase), else, with no working branch set, its workflow's PR base;
// else undefined (origin's default branch). `fromWorkflow` says the base came from the workflow.
export function startBase(t: Template | null | undefined, task: Pick<Task, 'base' | 'type'>, p?: Pick<Project, 'base'>): { base?: string, fromWorkflow?: true } {
  const own = taskBase(task, p)
  if (own) return { base: own }
  const wf = workflowBase(t, task.type)
  return wf ? { base: wf, fromWorkflow: true } : {}
}

// The project log line when a base comes from the workflow (once per project and branch).
export const workflowBaseNote = (base: string) => `no working branch set: using ${base} from the workflow`
// The task log line when the workspace's working branch is not in a member's repository.
export const missingBaseNote = (base: string, current: string) => `${base} not found in this repository: using ${current || 'its current branch'}`

// Why a task whose type starts from another branch waits at its first start: that branch is not there (why ''), or could not be fetched.
export const startMissing = (start: string, why: string) => why
  ? `Could not fetch branch \`${start}\`, which this task type starts from: ${why}`
  : `Branch \`${start}\`, which this task type starts from, is not on the remote (nor in the clone, without one): push it, then start the task again`

// A task's planned steps, with its working branch.
export const taskPlan = (t: Template, task: Pick<Task, 'type' | 'prefs' | 'base'>, p?: Pick<Project, 'base'>) =>
  planSteps(t, { type: task.type, ...(task.prefs ? { prefs: task.prefs } : {}) }, taskBase(task, p))

export const typeSteps = (t: Template, type: string): Step[] =>
  (t.taskTypes[type]?.steps ?? []).map(s => (typeof s === 'string' ? t.steps?.[s] : s)).filter((s): s is Step => !!s)

// The worker's model for `program`: the nearest level's model, unless the agent
// it was set for (that level's, or a broader one's) is another program: then
// prefs.models[program], nearest level first, when one is set.
function workerModel(levels: (Prefs | undefined)[], program: string, named: readonly NamedAgent[]): string {
  const at = Math.max(0, levels.findIndex(p => p?.model))
  const model = levels[at]?.model ?? ''
  const agent = levels.slice(at).find(p => p?.agent)?.agent
  const ref = agent ? resolveAgent(agent, named) : undefined
  const setFor = ref && 'program' in ref ? ref.program : modelProgram(model)
  const other = levels.find(p => p?.models?.[program as Program])?.models?.[program as Program]
  return !other || !setFor || setFor === program ? model : other
}

// Program and model of the worker: the nearest level wins (task, task type,
// template). Returns the reason when the task cannot start (misfit: a model of
// another program's family, refused at task add and task edit too).
// named: the named agents (Settings › Agents) a pref may name; agent and
// command then say which one and how to start it.
export function workerPlan(t: Template, task: Pick<Task, 'type' | 'prefs'>, named: readonly NamedAgent[] = []): AgentRef & { model: string } | { reason: string, misfit?: true } {
  const tt = t.taskTypes[task.type]
  if (!tt) return { reason: `The template has no task type "${task.type}"` }
  if (!typeSteps(t, task.type).some(s => s.holder === 'worker')) return { reason: `Task type "${task.type}" has no worker step` }
  const agent = prefOf(t, task, 'agent')
  if (!agent) return { reason: 'No agent set: add prefs.agent to the template' }
  const ref = resolveAgent(agent, named)
  if (!('program' in ref)) return { reason: 'reason' in ref ? ref.reason : agent }
  const model = workerModel([task.prefs, tt.prefs, t.prefs], ref.program, named)
  if (!validModel(ref.program, model)) return { reason: model ? `Invalid model "${model}"` : 'No model set: add prefs.model to the template (the model is always pinned)' }
  const misfit = modelMisfit(ref.program, model, `--model or prefs.models.${ref.program}`)
  if (misfit) return { reason: misfit, misfit: true }
  return { ...ref, model }
}

// The same agent: program, named agent and model. omp's conversation is only taken up again by the one it was with.
type Who = { program?: string, agent?: string, model?: string }
export const sameAgent = (a: Who, b: Who) => a.program === b.program && a.agent === b.agent && a.model === b.model

// Why a task's prefs give its worker or its reviewer a model of another
// program's family (task add, task edit), or undefined.
export function modelRefusal(t: Template, task: Pick<Task, 'type' | 'prefs'>, named: readonly NamedAgent[] = []): string | undefined {
  for (const p of [workerPlan(t, task, named), reviewerPlan(t, task, undefined, named)]) if ('misfit' in p) return p.reason
}

// Program and model of the reviewer: reviewAgent and reviewModel, nearest
// level first. The reviewer is of another model than the worker, unless the
// template says reviewModel "same": a fresh session of the worker's model.
// out: why the review agent cannot take this review now (its account at its
// limit). With reviewFallbackAgent and reviewFallbackModel set, the fallback
// takes it (`switched` says why); without, nothing changes.
export function reviewerPlan(t: Template, task: Pick<Task, 'type' | 'prefs'>, out?: string, named: readonly NamedAgent[] = []): AgentRef & { model: string, switched?: string } | { reason: string, misfit?: true } {
  const worker = workerPlan(t, task, named)
  if ('reason' in worker) return worker
  if (!typeSteps(t, task.type).some(s => s.holder === 'reviewer')) return { reason: `Task type "${task.type}" has no reviewer step` }
  const pick = (k: TextPref) => prefOf(t, task, k)
  const main = reviewerCheck(worker, pick('reviewAgent') || worker.agent || worker.program, pick('reviewModel'), 'reviewModel', named)
  const agent = pick('reviewFallbackAgent'), model = pick('reviewFallbackModel')
  if (!out || (!agent && !model) || 'reason' in main) return main
  if (!agent || !model) return { reason: 'reviewFallbackAgent and reviewFallbackModel go together' }
  const fallback = reviewerCheck(worker, agent, model, 'reviewFallbackModel', named)
  return 'reason' in fallback ? fallback : { ...fallback, switched: out }
}

// The named agents a task's worker and reviewer use: the machine it runs on needs them.
export function taskAgents(t: Template, task: Task, named: readonly NamedAgent[]): string[] {
  return [workerPlan(t, task, named), reviewerPlan(t, task, undefined, named)].flatMap(p => ('agent' in p && p.agent ? [p.agent] : []))
}

// A task's own prefs (task add --agent), checked as the workflow's: an agent
// names a program or a named agent of Settings › Agents. Empty ones dropped.
export function taskPrefsOf(raw: unknown, named: readonly NamedAgent[]): { prefs?: Prefs } | { errors: WorkflowError[] } {
  const errors: WorkflowError[] = []
  const kept = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).flatMap(([k, v]) => (v === '' || (typeof v === 'string' && !v.trim()) ? [] : [[k, typeof v === 'string' ? v.trim() : v]]))) : raw
  checkPrefs(kept, 'prefs', errors, named)
  if (errors.length) return { errors }
  return kept && Object.keys(kept).length ? { prefs: kept as Prefs } : {}
}

// A pref of a task: the nearest level that sets it (task, task type, template).
export const prefOf = (t: Template, task: Pick<Task, 'type' | 'prefs'>, k: TextPref) =>
  task.prefs?.[k] || t.taskTypes[task.type]?.prefs?.[k] || t.prefs?.[k] || ''

// Why the review agent cannot take a review: its account at its limit until `until` (local time).
export const quotaOut = (program: string, until: number) => `${programName(program)} out of quota until ${new Date(until).toTimeString().slice(0, 5)}`

// The last reviewer start in a task's log, when the fallback took it: why, and by whom.
export function reviewSwitch(log: { text: string }[]) {
  const last = [...log].reverse().find(e => /^review: (started the reviewer|.+, reviewed by )/.test(e.text))
  return last && !last.text.startsWith('review: started') ? last.text.slice('review: '.length) : undefined
}

// The worker's step that asks for screenshots, if any.
export const shotStep = (t: Template, type: string) => typeSteps(t, type).find(s => s.holder === 'worker' && needsShots(s))

// How the worker gives its screenshots: one ready command per image, to wherdr
// at `base`, with the task's key (no browser, no passkey session needed).
export function shotsSection(step: Step, task: Pick<Task, 'id'>, shots: { base: string, token: string }) {
  const both = shotMode(step) === 'before-after'
  const url = (phase: string) => `${shots.base.replace(/\/+$/, '')}/api/pm/shot?task=${task.id}&phase=${phase}`
  const cmd = (phase: string) => `curl -fsS -X POST -H 'Content-Type: image/png' -H 'X-Wherdr-Shot-Token: ${shots.token}' --data-binary @shot.png '${url(phase)}'`
  return [
    '## Screenshots', '',
    both
      ? 'Step "' + step.id + '" needs screenshots before and after your change: take the before ones first, on the unchanged code, then the same screens after.'
      : 'Step "' + step.id + '" needs screenshots of the result.',
    'Take the screenshots of the result last, once the code is finished and committed (after your last fix and the merge of the base branch): each one records the commit it shows, and one taken before your last commit is marked as from an earlier commit.',
    'After a send-back or new commits, retake only the screens your new commits change. To redo one screenshot, add `&replaces=<its file>` to its upload: it takes that one\'s place, the others stay shown.',
    'Upload each one (PNG, JPEG or WebP, 10 MB max; set Content-Type to match) with:', '',
    ...(both ? ['    ' + cmd('before')] : []), '    ' + cmd('after'), '',
  ]
}

// The workspace instructions files (workspace.ts workspaceInstructions), read
// at the root: each one found after a marker line with its path, each missing one named.
export const WS_FILES_SCRIPT = 'root=$1; max=$2; shift 2; for f do if [ -f "$root/$f" ]; then printf "%s\\n" "--wherdr-file-- $f"; head -c "$max" "$root/$f"; printf "\\n"; else printf "%s\\n" "--wherdr-missing-- $f"; fi; done'
export interface WsFiles { files: { path: string, text: string }[], log: string[] }
// first: the default list, where only the first file found counts and a missing one is no news.
export function parseWsFiles(out: string, cap: number, first = false): WsFiles {
  const r: WsFiles = { files: [], log: [] }
  for (const part of out.split(/^(?=--wherdr-(?:file|missing)-- )/m)) {
    const m = /^--wherdr-(file|missing)-- ([^\n]*)\n?([\s\S]*)$/.exec(part)
    if (!m || (first && r.files.length)) continue
    const [, kind, path, body] = m as unknown as [string, string, string, string]
    if (kind === 'missing') { if (!first) r.log.push(`Workspace instructions: ${path} not found at the workspace's root, skipped`); continue }
    const cut = body.length > cap
    if (cut) r.log.push(`Workspace instructions: ${path} is longer than ${cap} characters, cut there`)
    r.files.push({ path, text: (cut ? body.slice(0, cap) : body).trim() })
  }
  return r
}
// Each file under a heading naming it, after the workflow's own instructions.
export const wsFilesSection = (files: WsFiles['files']) => files.flatMap(f => [`## Workspace instructions (${f.path})`, '', f.text || '(empty)', ''])

// The instructions file: the task, then every level's instructions, broadest
// first, then the workspace's instructions files and the context folders (ws), then how to upload screenshots when a worker step asks for them, then
// a public repository's rule (leakCheck: its own check, see ownLeakCheck). plan: the path of its
// feature's plan file, when the task names lines of it (refs).
// at: the worker step they are for, when it is not the type's first one.
export function instructionsText(p: Project, t: Template, task: Task, run: Pick<Run, 'worktree' | 'branch'>, shots?: { base: string, token: string }, leakCheck?: string, ws: string[] = [], plan?: string, at?: string) {
  const steps = typeSteps(t, task.type)
  const step = steps.find(s => s.holder === 'worker' && s.id === at) ?? steps.find(s => s.holder === 'worker')
  const engineOpensPr = steps.some(s => s.action?.kind === 'github.pr')
  const workerLink = steps.findIndex(s => s.holder === 'worker' && s.evidence?.includes('link'))
  const mergesLinkedPr = workerLink >= 0 && steps.some((s, i) => i > workerLink && s.action?.kind === 'github.merge')
  const parts = [t.instructions, t.taskTypes[task.type]?.instructions, step?.instructions].map(s => s?.trim()).filter(Boolean).map(s => fillBase(s!, taskBase(task, p)))
  const visual = shotStep(t, task.type)
  return [
    `# ${task.id}: ${task.title}`, '', specText(task), '',
    ...(plan && task.refs?.length ? [`Plan lines: ${task.refs.join(', ')} in ${plan}`, `These lines of the workspace's plan file are the part of the plan this task covers. wherdr ticks them itself once the task is done: never edit that file.`, ''] : []),
    '## Instructions', '', ...(parts.length ? parts : ['(none)']), '',
    ...ws,
    '## GitHub PR monitoring', '',
    engineOpensPr
      ? 'In this workflow, wherdr opens the PR and tracks its checks. Report your work when done so Open PR can proceed; do not wait for CI at that step.'
      : mergesLinkedPr
        ? 'Open the PR, give its link as proof and report. wherdr follows the linked PR at the merge step, waits for its checks and sends CI failures back to you.'
        : 'wherdr does not monitor PR checks in this workflow. If you open a GitHub PR and no monitor is available, hand off to the workflow or the user for updates. If there is no PR, start no monitor.',
    'For any worker-side monitoring, reuse an existing PR monitor and act on its reports. Follow OMP PR Monitor rules when they apply; do not add a second watcher. Never use `gh pr checks --watch`, sleep loops or scheduled polling. One-off diagnostics such as `gh pr checks` and `gh run view --log-failed` are fine.',
    'Address CI failures and review feedback when reported. This does not replace required checks, review or merge guards.', '',
    ...(visual && shots ? shotsSection(visual, task, shots) : []),
    ...uiGuide('task', { key: p.key }),
    ...(isPublic(p) ? publicWorkerSection(leakCheck) : []),
    `You work in ${run.worktree} on branch ${run.branch} of project ${p.name}. If you push your work to another branch, add a line \`Branch: <its name>\` to your note: the engine then follows that branch.`, '',
  ].join('\n')
}

export interface LabelledTerminal {
  address: string
  labels?: Record<string, string>
  state?: string
  reason?: string | null
  status?: string | { state?: string, msg?: string } | null
  turn?: number
}
export type Found = { run: Run, terminal: string, state: 'running' } | { run: Run, state: 'exit' | 'lost' }

// After a restart: each unfinished run finds its terminal by its labels. A run
// still 'starting' may have started before the restart: its labels tell.
export function reconcile(runs: Run[], terminals: LabelledTerminal[], install: string): Found[] {
  return runs.filter(r => r.state !== 'ended').map((run): Found => {
    const t = terminals.find(x => x.labels?.[LABEL.install] === install && x.labels?.[LABEL.run] === run.id)
    if (!t) return { run, state: 'lost' }
    return t.state === 'finished' ? { run, state: 'exit' } : { run, terminal: t.address, state: 'running' }
  })
}

// While wherdr runs: a run still 'starting' this long after its start was never
// confirmed (terminal.run timed out or herdr-core dropped). Found by its labels,
// it goes on; else it is lost (its task's watchdog starts the agent again).
export const STARTING_MS = 60_000
export const staleStarts = (runs: Run[], terminals: LabelledTerminal[], install: string, now: number) =>
  reconcile(runs.filter(r => r.state === 'starting' && now - r.startedAt > STARTING_MS), terminals, install)

// Two live agents of one role on a task (two starts that raced): the one the
// engine tracks stays (the task's run, else its newest unended run), the others end.
export function duplicateAgents(terminals: LabelledTerminal[], runs: Run[], tasks: Pick<Task, 'id' | 'run'>[], install: string) {
  const groups = new Map<string, LabelledTerminal[]>()
  for (const x of terminals) {
    const l = x.labels
    if (x.state === 'finished' || l?.[LABEL.install] !== install || !l[LABEL.task] || !l[LABEL.role]) continue
    const k = `${l[LABEL.task]}\u0000${l[LABEL.role]}`
    groups.set(k, [...(groups.get(k) ?? []), x])
  }
  return [...groups.values()].filter(g => g.length > 1).map(g => {
    const task = g[0]!.labels![LABEL.task]!, role = g[0]!.labels![LABEL.role]! as Run['role']
    const tracked = tasks.find(t => t.id === task)?.run
    const rank = (x: LabelledTerminal) => {
      const id = x.labels![LABEL.run]
      if (id === tracked) return Infinity
      return runs.find(r => r.id === id && r.state !== 'ended')?.startedAt ?? -1
    }
    const keep = g.reduce((a, b) => (rank(b) > rank(a) ? b : a))
    return { task, role, keep, end: g.filter(x => x !== keep) }
  })
}
