// The project coordinator: the `wherdr pm` commands its token allows, the
// rights checked on each, and the role files written in its own folder. Pure:
// the server (server/utils/pmCoordinator.ts) reads and writes.
import { isGitBranch, type Project } from './project'
import { resolveAgent } from './namedAgents'
import { reachLines } from './reach'
import { WEIGHTS, isDefaultWorkflow, isWeight, isContextError, parseContext, validModel, type ContextSpec, type Holder, type Prefs, type Template, type Weight } from './workflow'
import { SPEC_RULE, type Run, type Task } from './run'
import { ATTEMPTS, taskRun, type AttemptKey } from './attempts'
import { wasReleased } from './release'
import { CODEX_NO_UPDATE } from '../codexLaunch'
import pkg from '../../package.json'

type AgentRole = Run['role']
import type { WorkflowChanges } from './workflowChanges'
import type { ProjectColor } from './projectKey'
import { needsPerson, waitsOnYou, type Card } from './board'
import { FIXES_PER_STEP, FIX_KINDS, FIX_TEXT, MOVES_PER_STEP, taskStatus, type Autopilot, type FixKind, type limitsLeft } from './autopilot'
import type { Wake, WakeSkip } from './wakes'
import type { PaceGauge } from './pace'
import type { AutomationProposal } from './automations'
import type { Elsewhere } from './elsewhere'
import { CAUSE_RULE } from './incidentWake'
import { CHOICES, type Choice } from './verdict'
import { currentStep, onEvent, planSteps, type PlannedStep, type StepEvent, type StepState } from './steps'
import { PUBLIC_RULE, isPublic } from './visibility'
import { appLinkList } from '../appLinks'
import { uiOpenArgs } from '../uiOpen'
import { isUiAction, type UiAction } from '../uiActions'
import { uiShowArgs, type UiShowCommand } from '../uiShow'
import { uiTargetList } from '../uiTargets'
import { uiGuide } from './uiGuide'
import { projectPlace } from './places'
import { parseFiles } from './files'
import { NOTES_COMMANDS, NOTES_RULE, parseNotes, type NotesCommand } from '../notes'
import { MERGE_METHODS, contributorPrsLine, type MergeMethod } from './contributorPr'
import { MAP_COMMANDS, parseMap, type MapCommand } from './workspaceMap'
import { REPO_COMMANDS, parseRepo, type RepoCommand } from './workspaceAdopt'
import { FEATURE_COMMANDS, parseFeature, type FeatureCommand } from './feature'
import { parseRefs } from './planRefs'

// The agent of a coordinator: the project's default, and the one its kept
// conversation ran with (changing it starts a new conversation, never a
// resume of another program's session). model: passed to Claude, Codex, omp or
// Antigravity at its start. Antigravity always starts with an exact model ID.
export interface CoordinatorAgent { program: CoordinatorProgram, model?: string }
// Harnesses that read AGENTS.md, or have their own file that imports it
// (ROLE_POINTERS). Antigravity is only for project coordinators.
export const COORDINATOR_PROGRAMS = ['claude', 'codex', 'omp', 'pi', 'opencode', 'kimi', 'gemini', 'qwen', 'copilot', 'amp', 'droid', 'agy'] as const
export type CoordinatorProgram = typeof COORDINATOR_PROGRAMS[number]
export const isCoordinatorProgram = (v: unknown): v is CoordinatorProgram => COORDINATOR_PROGRAMS.includes(v as CoordinatorProgram)
// A project coordinator must not change its repository. Claude and Codex
// are eligible defaults. omp is an opt-in limited by its tool list (the shell
// can write, as with Claude's Edit deny). Antigravity is an explicit restart
// choice with its own session guard. The others start bare, so they run Alfred
// (its own home, no repository) but not a project coordinator.
export const GUARDED_PROGRAMS = ['claude', 'codex'] as const satisfies readonly CoordinatorProgram[]
export const TOOL_GUARDED_PROGRAMS = ['omp'] as const satisfies readonly CoordinatorProgram[]
export const canRunCoordinator = (program: unknown, key: string): program is CoordinatorProgram =>
  key === MAIN ? program !== 'agy' && isCoordinatorProgram(program)
    : program === 'agy' || (GUARDED_PROGRAMS as readonly unknown[]).includes(program) || (TOOL_GUARDED_PROGRAMS as readonly unknown[]).includes(program)
// The program a project coordinator starts with when nobody chose one: the first
// of the offered programs (the user's order) that wherdr itself guards, and only
// when none is offered, the first tool-guarded one. Never Antigravity.
export function defaultProjectProgram(offered: readonly string[]): CoordinatorProgram | undefined {
  const among = (list: readonly CoordinatorProgram[]) => offered.find((p): p is CoordinatorProgram => (list as readonly string[]).includes(p))
  return among(GUARDED_PROGRAMS) ?? among(TOOL_GUARDED_PROGRAMS)
}
// Each harness's own instructions file, pointing to AGENTS.md.
export const ROLE_POINTERS: Record<string, string> = { 'CLAUDE.md': '@AGENTS.md\n', 'GEMINI.md': '@AGENTS.md\n', 'QWEN.md': '@AGENTS.md\n' }

// A coordinator's memory (Alfred's too): its own file, created when missing and
// never overwritten, so it outlives restarts and a change of program.
export const MEMORY_CAP = 4000
export const MEMORY_FILE = `# Memory\n\n<!-- The user's decisions and preferences, and what you learn about their setup, one fact per line. Under ${MEMORY_CAP} characters. -->\n`
export const OWN_ROLE_FILES: Record<string, string> = { 'memory.md': MEMORY_FILE }
// The main coordinator: one for all projects, kept under this reserved key
// (never a project key: those start with a letter).
export const MAIN = '_main'
// How a coordinator signs the task log (key: its project, or MAIN).
export const coordinatorBy = (key: string) => (key === MAIN ? 'main coordinator' : `coordinator ${key}`)
export const sameAgent = (a?: CoordinatorAgent, b?: CoordinatorAgent) => !!a && !!b && a.program === b.program

// A template change the coordinator proposed: the user accepts or refuses it
// in the interface; only an accepted one is saved and goes to the project's workflow log.
// base: the template version its diff was made against.
// by: who proposed it, the project's key or 'main' (Alfred); said, saidAt:
// the user's message it follows and when they sent it.
// changes: what it changes, from the template it was made against to the one it
// proposes (a change made before it never shows in it).
// id and renames: an explicit name-only migration. The owner must answer
// that exact proposal, even if another one replaces it against the same base.
// renameBase: the stored workflow's server-only identity, even across recreation.
export interface Proposal { template: Template, diff: string, at: number, base: number, by?: string, said?: string, saidAt?: number, changes?: WorkflowChanges, id?: string, renames?: Record<string, string>, renameBase?: string }
// What became of one, for the coordinator's `template show`; replaced: the
// coordinator proposed another before the user answered.
export type ProposalOutcome = 'accepted' | 'refused' | 'replaced' | 'outdated: the template changed since, propose again'
// An answer, kept for its card in the coordinator's conversation:
// proposedAt places it, summary says what that proposal changed, title what it did (changeTitle).
export interface ProposalAnswer { outcome: ProposalOutcome, at: number, by?: string, proposedAt?: number, proposalId?: string, summary?: string[], title?: string }
// The last answers kept, oldest first.
export const PROPOSAL_ANSWERS = 10

// GET /api/pm/coordinators: one per project.
export interface CoordinatorView {
  // main: the main coordinator (project is MAIN).
  // agent: the default the user set for it, if any (else the first of their agents).
  // git: false: a folder without git, its coordinator works in it (no template needed).
  // name: the project's; coordinatorName: the one the user gave its coordinator (projectCoordinatorName).
  // label, color: the project's shown key and its badge's color.
  // machines: the project's allowed machines, home first (none for the main coordinator);
  // paused: those paused for it; busy: the paused ones where one of its tasks still runs.
  project: string, machines?: string[], paused?: string[], busy?: string[], name: string, coordinatorName?: string, label?: string, color?: ProjectColor, main?: boolean, git?: false, agent?: CoordinatorAgent, template?: string, ran?: CoordinatorAgent, terminal?: string
  // Never started, but a wake may start it (pmCoordinatorRest.ts).
  startable?: boolean
  // undelivered: its first message never reached its session, and why (Send again).
  undelivered?: { why: string, at: number }
  // proposal: the change waiting for the user, as a person reads it too (template: the
  // workflow it proposes, drawn with its changes); answers: the last ones, oldest first.
  proposal?: Omit<Proposal, 'template' | 'base' | 'renameBase'> & { template?: Template }, answers?: ProposalAnswer[]
  // The automation changes it proposed (`automation propose`), waiting or answered.
  automationProposals?: AutomationProposal[]
  // What the user did on its tasks elsewhere than through it (a step button, Mark done), newest last, for the cards that
  // ask about those tasks; proposalElsewhere: its pending proposal is moot, where it was dealt with (proposalMoot.ts).
  elsewhere?: Elsewhere[], proposalElsewhere?: string
  // Its autopilot, what is left of today's limits, and its latest wakes (newest first).
  autopilot?: Autopilot, limits?: ReturnType<typeof limitsLeft>, wakes?: Wake[]
  // Nothing to do: its scheduled wakes are skipped (asleep), since its last wake.
  asleep?: 'idle' | 'limit', wokeAt?: number, skippedToday?: number
  // When its autopilot wakes next (interval or fixed times), if on.
  nextWake?: number
  // Since yesterday's midnight, for the Autopilot tab's timeline: the wakes not sent and
  // why, the tasks started (first worker run); and the worker's account pace.
  skips?: WakeSkip[], started?: { task: string, title: string, at: number }[], pace?: PaceGauge
  // A workspace's coordinator (workspace.ts): its tab group, its members and their tasks at work or waiting for the user.
  workspace?: WorkspaceView
  // Any other project's coordinator: its tasks at work or waiting for the user, when any.
  work?: WorkCounts
}
// Tasks at work (stalled ones too), and the ids of those waiting for the user; needsPerson: those of them
// that keep waiting while their agent works (needsPerson in board.ts), when any.
// A parked task (park.ts) runs no agent: it is not working.
export interface WorkCounts { working: number, waiting: string[], needsPerson?: string[] }
export interface WorkspaceView extends WorkCounts { group?: string, members: ({ key: string, name: string, label?: string, color?: ProjectColor } & WorkCounts)[] }

// Waiting: the cards the board's Tasks to review lists (waitsOnYou: snoozed and dismissed ones are not counted).
// Working: tasks at work, not already counted as waiting.
export const workCounts = (tasks: Task[], cards: Card[]): WorkCounts => {
  const waits = new Set(cards.filter(c => waitsOnYou(c)).map(c => c.id))
  const waiting = tasks.filter(t => waits.has(t.id)).map(t => t.id)
  const person = new Set(cards.filter(c => waits.has(c.id) && needsPerson(c)).map(c => c.id)), urgent = waiting.filter(id => person.has(id))
  return { working: tasks.filter(t => !t.parked && !waits.has(t.id) && ['working', 'stalled'].includes(taskStatus(t))).length, waiting, ...(urgent.length ? { needsPerson: urgent } : {}) }
}

// The counts as the client sees them: a waiting task whose agent works (`working`, from the live panes)
// counts as working until it is idle again, unless it needs a person. Same rule as Tasks to review (waitsOnYou).
export const liveCounts = (c: WorkCounts, working: (id: string) => boolean): WorkCounts => {
  const waiting = c.waiting.filter(id => !working(id) || !!c.needsPerson?.includes(id))
  return { working: c.working + c.waiting.length - waiting.length, waiting }
}

// The sidebar's workspace row: its members (in the order they were added), each
// with its own counts, and the total: theirs plus the workspace's own tasks (its features).
export function workspaceView(ws: Pick<Project, 'key' | 'group'>, projects: Project[], tasks: Task[], cards: Card[]): WorkspaceView {
  const members = projects.filter(p => p.workspace === ws.key)
  return {
    ...(ws.group ? { group: ws.group } : {}),
    members: members.map(m => ({ key: m.key, name: m.name, ...(m.label ? { label: m.label } : {}), ...(m.color ? { color: m.color } : {}), ...workCounts(tasks.filter(t => t.project === m.key), cards) })),
    ...workCounts(tasks.filter(t => t.project === ws.key || members.some(m => m.key === t.project)), cards),
  }
}

// Where the coordinator's current turn comes from: a message the user sent
// from the interface, an engine wake, or nothing known (refused like a wake).
// relay: Alfred's `tell` in its own user turn: the user's request reaches the
// coordinator, never the user's yes (every user-only gate refuses it; it may
// add the task asked for). card: the user's click on one of its cards (Cancel
// too): it may propose the next card, nothing more.
export type Turn = 'user' | 'wake' | 'relay' | 'card' | 'none'
export type NotedTurn = Exclude<Turn, 'none'>
// A card is proposed in a turn of the user, or right after their click on the last one.
export const cardTurn = (t: Turn) => t === 'user' || t === 'card'

export type Command =
  | { name: 'help' } | { name: 'docs', page?: string } | { name: 'list', archived?: true } | { name: 'plan' } | { name: 'template show' } | { name: 'autopilot show' }
  | { name: 'automation list' } | { name: 'incidents', since?: number }
  | { name: 'show', task: string }
  | { name: 'template edit' } // the new template comes as the call's input (JSON)
  | { name: 'task tag', task: string, text: string }
  | { name: 'task link', task: string, url: string, label: string }
  | { name: 'step done', task: string, userSaid?: string, link?: string }
  | { name: 'step back', task: string, text: string, userSaid: string }
  | { name: 'step wait', task: string, for?: string, untilUser?: true, reason: string }
  | { name: 'task decide', task: string, choice: Choice, reason: string }
  | { name: 'ack', wakes: string[] } | { name: 'automation show', id: string }
  | { name: 'automation propose', id?: string, remove?: true } // a new or changed one comes as the call's input (JSON)
  | { name: 'tell', task: string, text: string, attempt?: AttemptKey, to?: AgentRole, fix?: FixKind, reason?: string, spec?: true }
  | { name: 'task edit', task: string, title?: string, description?: string, after?: string, mergeAfter?: string, context?: ContextSpec | null, prefs?: TaskAgentPrefs, reason: string } // context: null puts back its task type's; prefs: '' puts back the workflow's
  | { name: 'task note', task: string, text: string }
  | { name: 'read', task: string, attempt?: AttemptKey, to?: AgentRole, lines?: number }
  | { name: 'task start', task: string, on?: string, attempts?: number, with?: TaskAgentPrefs[], attempt?: AttemptKey } // with: each attempt's agent and model; attempt: a failed one to start again
  | { name: 'task check', task: string }
  | { name: 'task stop', task: string, reason: string, forRoom?: true, attempt?: AttemptKey }
  | { name: 'task move', task: string, to: string, reason: string }
  | { name: 'task remove', task: string, reason: string }
  | { name: 'task order', task: string, tasks: string[] } // task: the first, for its project
  | { name: 'task add', title: string, type: string, after?: string, mergeAfter?: string, description?: string, weight?: Weight, files?: string[], fromBranch?: string, feature?: string, refs?: string[], context?: ContextSpec, prefs?: TaskAgentPrefs }
  | { name: 'pr merge', pr: number, userSaid: string, method?: MergeMethod }
  | { name: 'report back' | 'report close', task: string, text: string }
  // Show a place beside the coordinator's conversation (shared/uiOpen.ts).
  | { name: 'ui open', link: string }
  | { name: 'ui targets' }
  | { name: 'notes', notes: NotesCommand } // the notes whiteboard (shared/notes.ts): every scope
  // A button in the reply that only the user's click runs (shared/uiActions.ts).
  | { name: 'ui action', action: UiAction, task: string }
  // A file of its folder or a task's screenshots beside it (shared/uiShow.ts).
  | UiShowCommand
  | MapCommand // a workspace's map (shared/pm/workspaceMap.ts)
  | RepoCommand // a workspace adopting a repository (shared/pm/workspaceAdopt.ts)
  | FeatureCommand // a workspace's features (shared/pm/feature.ts)

// One table for the parser, the skill and the role file.
export const COMMANDS: { usage: string, does: string }[] = [
  { usage: 'list [--archived] [--project <KEY>]', does: 'the project\'s tasks, their step and what waits for the user; archived tasks (done, off the board) only with --archived' },
  { usage: 'show <task>', does: 'one task, its weight, the machine it runs on, its plan and its log' },
  { usage: 'plan [--project <KEY>]', does: 'the resolved plan of each task type' },
  { usage: 'template show [--project <KEY>]', does: 'the workflow the project runs (JSON): its own, a minimal default (version 0) until the user accepts one; a workspace\'s member without one of its own runs the workspace\'s, and the answer says so (runs). Never a copy: a change to the workspace\'s workflow reaches every member that runs it' },
  { usage: 'template edit < template.json', does: 'propose a new workflow for the project; only in a turn that comes from the user, guards unchanged (unless the project has no accepted workflow yet); the user accepts or refuses its diff in wherdr' },
  { usage: 'task tag <task> <text>', does: 'a short tag on the card (a ticket key, a client)' },
  { usage: 'task link <task> <url> --label <label>', does: 'a link on the card (PR, ticket, pipeline)' },
  { usage: 'step done <task> [--link <url>]', does: 'end the task\'s current step when you hold it (holder: coordinator)' },
  { usage: 'step wait <task> (--for <duration> | --until-user) --reason "<one sentence>"', does: 'when a recheck of a step you hold finds nothing new, postpone the next one: --for sets it (30m, 2h, up to 1d), --until-user stops rechecks until the user writes to you or acts on the task. Without it, each recheck with no news doubles the next interval, up to 1h; any news on the task starts it over. Written to the task\'s log' },
  { usage: 'step done <task> --user-said "<their words>"', does: 'end a step that waits for the user, with the user\'s own words; only in a turn that comes from the user' },
  { usage: 'step back <task> "<what to change>" --user-said "<their words>"', does: 'send a step that waits for the user (a visual merge in Tasks to review) back to the worker, as the sheet\'s Send back does: the approval drops, the worker gets what to change and redoes the screenshots it touches, and the task leaves Tasks to review until its next review is done; only in a turn that comes from the user' },
  { usage: 'task decide <task> <choice> --reason "<one sentence>"', does: 'after N send-backs, pick one of the engine\'s options. Also pass when each remaining finding contradicts a spec change recorded on the task (task edit, task note, tell --spec), the reason citing it (its date YYYY-MM-DD or its words); never before a merge only the user may do nor on a critical finding with proof. Written to the task\'s log: tell the user in your next message' },
  { usage: 'ack <wake> [<wake>…]', does: 'say you handled a wake (each wake ends with its id); unacked, it comes back once, then the user is told' },
  { usage: 'autopilot show', does: 'your autopilot\'s goal, hours, whether it looks for new work (and how many tasks those wakes may still add today), the scheduled wakes skipped today (nothing to do, or ahead of the pace), what is left of today\'s limits, the pacing of your worker\'s account (go, or what automatic work waits for), how long its idle agents are kept before they are released (releaseIdle), the project\'s start throttle (throttle: off or the cap on memory use and load per core; only the user changes it), each machine the project allows (online or offline, its available hours, memory, cores and load, its agents at work by weight and by agent name, the heaviest weight it takes now or why none) the weights (what each counts, the weight of each task type) and the last open incident (why agents were gone, see incidents)' },
  { usage: 'incidents [--since 2h|3d|<ISO date>] [--project <KEY>]', does: 'why agents were gone, as the engine diagnosed it from facts (machine offline or unreachable, herdr-core or wherdr restarted, agent killed or crashed, out of memory, account limit, or unknown): when, the machine, the cause, the facts it used, the tasks and agents hit, open until those tasks run again; newest first, the last 7 days by default. Tell the user this cause, never a guess' },
  { usage: 'automation list', does: 'the project\'s automations: on or off, schedule or event, last firing' },
  { usage: 'automation show <automation>', does: 'one automation, its prompt and its last firings' },
  { usage: 'automation propose [<automation>] [--remove] < automation.json', does: 'propose a new automation (no id), a change to one (its id) or its removal (--remove, no input); only in a turn that comes from the user. The JSON: {"name", "prompt" (the task\'s description), "type"? (a task type, else the first), "schedule" (every 2h, daily 09:00, mon,thu 09:00 or a cron) or "event" (added, approval, review-failed, failed, needs-you, merged) with "filter"? (a title glob: docs*)}. The user accepts or refuses it from a card in your reply and in the project\'s Automations tab; an accepted new one starts switched on, and the user alone switches one on or off' },
  { usage: 'task start <task> [--on <machine> | --attempt <a-d> | --attempts <2-4> [--with <agent[:model]>,<agent[:model]>]]', does: 'start a task to do, or one stopped on a failure again, or continue a stopped one (in a wake, only twice); in a turn of the user at any time, past the autopilot\'s limits and hours (the output says when: "started; past the autopilot\'s limit of 3 at once"; the start still counts in them), in a wake only with the autopilot on, within its limits and hours; a task with "after" waits until those tasks are done (the engine then starts it itself). --on picks one of the machines the project allows, by its name, for a task never started (default: the project\'s own); it is refused while that machine is not ready, with what fails there; while it is offline the task goes to another allowed machine that fits, else waits for it. A started task always goes back to its own machine. A start held by the project\'s throttle returns "queued behind the throttle", even in a turn of the user: leave it in To do, and the engine starts it by itself. --attempts starts that many workers on one task never started, side by side from one commit, each in its own worktree and branch; --with names each one\'s agent (default: the task\'s own for all). Only when the user asks for it, in their turn, for a task type whose workflow allows it ("attempts": the most it takes). One without room starts later by itself. --attempt starts one failed attempt again on the work it left, only in a turn of the user. This wherdr cannot choose an attempt yet: once all are over the task waits for the user' },
  { usage: 'task check <task>', does: 'read the task\'s PR on GitHub now, for a task at its merge step or archived with a PR: merged, its merge step ends as merged and the task goes on; open, why it waits; closed without a merge, said (the user may archive it). At any time, when the user asks to unblock a task' },
  { usage: 'task stop <task> [--for-room [--attempt a|b|c|d]] --reason "<one sentence>"', does: 'end the task\'s agent; its worktree, branch and work stay, and it waits for the user (or your `task start` to continue it): a stop lands in the user\'s Tasks to review, so never use it to defer work ("do X after Y": `task edit X --after Y` instead); in a turn of the user at any time, in a wake only a task your autopilot started. --for-room only frees its machine, for any task at its worker\'s step whose worker is a Claude or omp agent (its conversation is taken up again; omp once it has replied), in a turn of the user or a wake: the task is paused (its card says it waits for room), it asks the user nothing, and the engine continues it in the same worktree and conversation once that machine has room, before any new task starts there, in board order. Of a task with several attempts it pauses one: a finished one whose agent still runs first, else the one --attempt names, else the last started; without --for-room, every attempt stops' },
  { usage: 'task move <task> --to <machine> --reason "<one sentence>"', does: `move a started task to another machine the project allows, by its name, as the user's “Move to…” in its sheet does: that machine is checked first (refused while it is not ready, nothing touched), then its agent ends, its uncommitted work is committed (WIP) and pushed, and it goes on there, in its conversation for a Claude or omp worker (the answer says when the agent starts fresh with a handover note instead). Files git ignores (.env…) stay behind, named in its log; if a step fails, it goes on where it was. Only at its worker's step. In a turn of the user at any time; in a wake only with the autopilot on, a task at work that waits for nobody, at most ${MOVES_PER_STEP} times per task and step. Written to the task's log with your name and the reason. The engine itself never moves a started task` },
  { usage: 'task remove <task> --reason "<one sentence>"', does: 'remove a task never started (a duplicate, one no longer needed) from the board; refused while other tasks wait for it (after); written to the project\'s log; in a turn of the user at any time, in a wake only a task your autopilot added' },
  { usage: 'task order <task> [<task>…]', does: 'put these tasks first in their column (To do, Your turn…), in this order; the others keep their order after them. Keep the board busy starts to-do tasks in board order, and the merge queue takes approved merges in it. A done task is refused. In a turn of the user at any time, in a wake only with the autopilot on; written to the project\'s log' },
  { usage: 'task edit <task> [--title "<text>"] [--description "<text>"] [--after <task>,<task>] [--merge-after <task>,<task>] [--context <member>,<member>|all|none] [--agent <agent>] [--model <model>] [--review-agent <agent>] [--review-model <model>] --reason "<one sentence>"', does: 'change the task\'s title or description when the user changes direction; only in a turn that comes from the user. Written to the task\'s log with the reason and a short diff; its running agent is told at once, and the worker and the reviewer read the new spec from their next step or round. --after alone changes the tasks it starts after ("" for none), for a task not started yet: tasks of its project or workspace, never a cycle; in a wake only with the autopilot on. On a started task stopped at its worker\'s step, --after (at least one task) parks it: it leaves the user\'s lists, waits for those tasks and goes on in the same conversation once they are done; refused for a working task, one waiting on an agent\'s question or a permission, one stopped at another step (the review), and, in a wake, one the user stopped. --merge-after alone changes the tasks its PR merges after ("" for none), for a task not done yet, under the same rules. --context alone changes the read-only context folders its agents get from their next start ("" puts back its task type\'s; none, all or members: see task add), for a task not done yet, under the same rules as --after. --agent, --model, --review-agent and --review-model alone change the agent or the model of its worker or its reviewer (see task add; "" puts back the workflow\'s), for a task not started yet or one stopped at its worker\'s step, refused while it works: a stopped one\'s next start (task start) runs the new agent in the same worktree, in a new conversation, told that the earlier agent\'s work is there' },
  { usage: 'task note <task> "<text>"', does: `add a dated spec change to the task, under its description; only in a turn that comes from the user. The worker\'s and the reviewer\'s instructions give every note, newest last, with the rule "${SPEC_RULE}"; its running agent is told at once` },
  { usage: 'task add "<title>" --type <type> [--after <task>,<task>] [--merge-after <task>,<task>] [--description "<text>"] [--weight light|standard|heavy] [--files <path>,<path>] [--from-branch <branch>] [--feature <feature> [--refs T010,T011]] [--context <member>,<member>|all|none] [--agent <agent>] [--model <model>] [--review-agent <agent>] [--review-model <model>] [--project <KEY>]', does: 'add a task to do; in a turn of the user at any time, in a wake only with the autopilot on; with --after, the engine starts it once those tasks are done. --weight says what it needs of a machine (light: docs, a study; standard: tests and typecheck; heavy: a build, e2e, screenshots); left out, it comes from its task type and steps (show gives it). --files: the files or folders it will change, so that its start waits behind a started task that touches them. --from-branch: an existing branch its worker continues (a v2 task\'s), when the remote still has it at its start; else it starts from the base. --feature: a sub-task of one of the workspace\'s features (--after may then name tasks of its other projects). --refs: the plan lines (T010, T011 of the feature\'s tasks.md) it covers, for a feature split with a plan file; wherdr ticks them once the task is done. --merge-after: its PR merges only once those tasks are done (their whole workflow); it waits out of line in the merge queue meanwhile. --context: read-only snapshots, at their base branch, of other members of the task\'s workspace, which its worker and reviewer may read ("cite path:line"): member keys (PAY,WEB), all (every other member) or none (none, whatever its task type says); only for a member project of a workspace; a member without a clone on the task\'s machine is skipped. --agent, --review-agent: the agent of its worker, of its reviewer: claude, codex, omp or a named agent of Settings › Agents (omp-api); it wins over its task type\'s and the project\'s prefs, and an unknown name is refused. Its model is the workflow\'s for that program (prefs.models.codex when the workflow\'s model was set for another program), or --model, --review-model; a model of another program\'s family (sonnet for codex) is refused' },
  { usage: 'report back <task> "<what to fix>"', does: 'on a problem the user reported: send their step back to the worker with precise fixes, and close the report' },
  { usage: 'report close <task> "<what you did>"', does: 'close a problem the user reported once handled (you told the agent, added a follow-up task, or it is fine); the merge it blocked is free again' },
  { usage: 'tell <task> "<text>" [--attempt a|b|c|d] [--to worker|reviewer] [--spec] [--fix base|ci|machine|stall --reason "<one sentence>"]', does: `a message to one of the task\'s agents: the one that holds its current step, else (a step held by nobody or by you: pr, merge, a user step) its worker; --to picks it. The answer says which agent got it. A task with several attempts needs --attempt: it reaches that one only, and is refused without it. --spec also records it as a spec note (task note), so that the reviewer reviews against it; only in a turn that comes from the user. In a wake, only to answer its question, or with --fix to unblock a mechanical block (${FIX_KINDS.map(k => `${k}: ${FIX_TEXT[k]}`).join('; ')}): a worker that was let go or has ended starts again with your message, a reviewer not running at the review step starts the review again; with the autopilot on, a task of your project, at most ${FIXES_PER_STEP} times per task and step, written to its log with the reason; past that, tell the user. A permission request is always the user\'s` },
  { usage: 'read <task> [--attempt a|b|c|d] [--to worker|reviewer] [--lines N]', does: 'of a task with several attempts, --attempt names the one (refused without it); what the task\'s agent last said (its question, its answer to your tell), on whichever machine it runs: the last message of its conversation, else the bottom of its screen; the agent tell reaches by default, --to picks it; --lines 1 to 200 (default 40)' },
  { usage: 'ui open \'<in-app link>\' | --target <id> [--project <KEY>]', does: 'show one of your project\'s places (its board, a task, its sheet) or a global Settings section (or one setting of it highlighted: --target) in the user\'s open wherdr, beside your conversation (a card on a phone), quoted; only in a turn that comes from the user, only to the wherdr the user is on now (the answer says which: phone or computer). It changes nothing' },
  { usage: 'ui targets', does: 'the settings ui open --target can highlight: id and where it is' },
  { usage: 'ui action resume|step|open <task>', does: 'a button in your reply that the user clicks: resume (continue a stopped task), step (the button of the step that waits for the user: "Merge", "Approve screenshots"), open (its sheet); only in a turn that comes from the user. Only their click runs it, through the task sheet\'s own action, and only if the task still waits the same way; end your reply with the block the answer gives, and never say it is done before the card shows it' },
  { usage: 'ui show file <path> | shots <task>', does: 'show a file of your folder (a path relative to it) or of one of your project\'s tasks\' folders (its report, screenshots, mockups: ABC-24/mockups/page.html, or its absolute path under the pm tasks folder; never with ..) (an .html page runs as a page only under 256 KB (larger: its start as text), self-contained only: inline its CSS, scripts and images, https CDN links load, files next to it do not), or a task\'s screenshots (before and after side by side, toggled on a phone; a task with none: the images of its folder\'s shots/ as a gallery, e.g. a study\'s ABC-24/shots/*.png), beside your conversation (a card on a phone); only in a turn that comes from the user. It only shows: for the user\'s approval, add ui action step <task>; end your reply with the block the answer gives' },
  { usage: 'help', does: 'this list: the commands of the wherdr that runs now' },
  { usage: 'docs [<page>[#<section>]]', does: 'the docs of the wherdr that runs now, from any machine: alone, the index (llms.txt); with a page (workspaces.md), that page; with a section (workspaces.md#shared-workflow, the anchor of the index\'s link), only that section. Read-only, in a wake too; a long page is cut: ask for a section' },
  ...MAP_COMMANDS,
  ...REPO_COMMANDS,
  ...FEATURE_COMMANDS,
  { usage: 'pr merge <number> --user-said "<their words>" [--method squash|merge|rebase] [--project <KEY>]', does: 'merge an outside contributor\'s open PR, green and mergeable, after the user\'s yes; only in a turn of the user, never a board task\'s PR; written to the project\'s log; --project: a workspace\'s member' },
]
// Listed only where the project's guard allows it.
const GUARDED_COMMAND = 'pr merge'

const AGENT_ROLES: AgentRole[] = ['worker', 'reviewer']
// Which of a task's agents `tell` reaches: --to, else the holder of its current
// step when that is an agent, else its worker (a step held by nobody or by the
// coordinator: pr, merge, a user step; the latest agent there is often the
// reviewer, who has nothing to change). run: its run of that role (taskRun), if
// still running; released: a worker the engine let go while the task waited
// for the user (release.ts), started again with the message.
// fix: a mechanical fix also starts again, at any step, a worker that ended
// however it ended (a crash, a machine problem, a stop), as long as its
// worktree is there (worktree false: removed); and a reviewer not running at
// its step (review: the review starts again, pmWatchdog.ts).
export function tellTarget(runs: Run[], task: Pick<Task, 'id' | 'run'>, holder: Holder | undefined, to?: AgentRole, fix = false, worktree = true) {
  const role = to ?? (holder === 'reviewer' ? 'reviewer' : 'worker')
  const last = taskRun(runs, task, role)
  const run = last?.state !== 'ended' && last?.terminal ? last : undefined
  return { role, run, released: !run && role === 'worker' && !!last && (wasReleased(last) || (fix && worktree)), review: !run && role === 'reviewer' && fix && holder === 'reviewer' }
}

const TASK_RE = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/
const KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/
// The main coordinator names the project with --project <KEY>; a task names its own.
const PROJECT_VERBS = ['list', 'plan', 'template show', 'autopilot show', 'incidents', 'automation list', 'automation show', 'automation propose', 'task add', 'map show', 'map list', 'map set', 'map remove', 'repo adopt', 'feature add', 'pr merge']
// template edit --project: a member's own workflow is the user's (docs/workspaces.md).
const MEMBER_WORKFLOW_EDIT = 'template edit changes your own project\'s workflow only, never another project\'s or a member\'s (no --project): a member\'s own workflow is the user\'s, set in its Workflow tab. To change what members run, propose a change to the workspace\'s workflow (template edit, no --project): every member without its own runs it'
const URL_RE = /^https?:\/\/\S{1,2000}$/

// argv after `wherdr pm` → a command, or the reason it is not one.
export function parseCommand(argv: unknown): (Command & { project?: string }) | { error: string } {
  const r = parseWords(argv)
  if ('error' in r || !Array.isArray(argv)) return r
  const i = argv.indexOf('--project'), project = i >= 0 ? String(argv[i + 1] ?? '') : undefined
  // ui open: --project is already in the target's link.
  if (project === undefined || r.name === 'ui open') return r
  if (r.name === 'template edit') return { error: MEMBER_WORKFLOW_EDIT }
  if (!PROJECT_VERBS.includes(r.name)) return { error: `--project is for ${PROJECT_VERBS.join(', ')}` }
  return KEY_RE.test(project) ? { ...r, project } : { error: '--project is a project key: 2 to 10 letters or digits' }
}

// "2h", "3d", "30m" before now, or a date.
export function sinceTime(v: string, now: number): number | null {
  const m = /^(\d{1,4})([mhd])$/.exec(v.trim())
  if (m) return now - Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 'm' | 'h' | 'd']
  const t = /^\d{4}-\d{2}-\d{2}/.test(v) ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : null
}

function parseWords(argv: unknown): Command | { error: string } {
  if (!Array.isArray(argv) || !argv.every(a => typeof a === 'string')) return { error: 'argv must be a list of words' }
  const words: string[] = [], flags: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (!a.startsWith('--')) { words.push(a); continue }
    if (a === '--spec' || a === '--archived' || a === '--remove' || a === '--until-user' || a === '--refresh' || a === '--for-room' || a === '--anyway') { flags[a.slice(2)] = 'yes'; continue } // the options without a value
    const v = argv[i + 1] as string | undefined
    if (v === undefined) return { error: `${a} needs a value` }
    if ((a === '--attempt' || a === '--to') && flags[a.slice(2)] !== undefined) return { error: `Give ${a} only once` }
    flags[a.slice(2)] = v
    i++
  }
  const [w0, w1, w2, w3, ...rest] = words
  if (w0 === 'notes') {
    const notes = parseNotes(words.slice(1), flags)
    return 'error' in notes ? notes : { name: 'notes', notes }
  }
  const verb = [w0, w1].join(' '), task = w2 ?? ''
  const usage = (u: string) => ({ error: `usage: wherdr pm ${COMMANDS.find(c => c.usage.startsWith(u))!.usage}` })
  const known = (...k: string[]) => Object.keys(flags).find(f => !k.includes(f))
  const extra = known('project', ...({ 'tell': ['attempt', 'to', 'fix', 'reason', 'spec'], 'task edit': ['title', 'description', 'after', 'merge-after', 'context', 'agent', 'model', 'review-agent', 'review-model', 'reason'], 'read': ['attempt', 'to', 'lines'], 'pr merge': ['user-said', 'method'], 'task link': ['label'], 'step done': ['user-said', 'link'], 'step back': ['user-said'], 'step wait': ['for', 'until-user', 'reason'], 'task decide': ['reason'], 'task stop': ['attempt', 'reason', 'for-room'], 'task move': ['to', 'reason'], 'task remove': ['reason'], 'task add': ['type', 'after', 'merge-after', 'description', 'weight', 'files', 'from-branch', 'feature', 'refs', 'context', 'agent', 'model', 'review-agent', 'review-model'], 'feature add': ['description'], 'feature split': ['from'], 'feature close': ['reason', 'anyway'], 'task start': ['on', 'attempt', 'attempts', 'with'], 'list': ['archived'], 'automation propose': ['remove'], 'incidents': ['since'], 'ui open': ['target'], 'map set': ['does', 'talks', 'used-by'], 'map list': ['refresh'] }[w0 === 'tell' || w0 === 'read' || w0 === 'incidents' || w0 === 'list' ? w0 : verb] ?? []))
  if (extra) return { error: `unknown option --${extra}` }
  const letter = flags.attempt?.trim().toLowerCase() as AttemptKey | undefined, attempt = letter === undefined ? {} : { attempt: letter }
  if (letter !== undefined && !ATTEMPTS.includes(letter)) return { error: `--attempt is one of ${ATTEMPTS.join(', ')}` }
  if (letter && flags.to === 'reviewer') return { error: 'An attempt has no reviewer: leave out --to reviewer' }
  if (w0 === 'map') return parseMap(words.slice(1), flags)
  if (w0 === 'repo') return parseRepo(words.slice(1))
  if (w0 === 'feature') return parseFeature(words.slice(1), flags)
  if (w0 === 'ack') return words.length > 1 && words.slice(1).every(w => /^[0-9a-f]{8}$/.test(w)) ? { name: 'ack', wakes: words.slice(1) } : usage('ack')
  if (w0 === 'incidents') {
    if (w1) return { error: `unexpected argument: ${w1}` }
    if (flags.since === undefined) return { name: w0 }
    const since = sinceTime(flags.since, Date.now())
    return since === null ? { error: '--since is a duration (30m, 2h, 3d) or a date (2026-01-31)' } : { name: w0, since }
  }
  if (verb === 'autopilot show' || verb === 'automation list') return w2 ? { error: `unexpected argument: ${w2}` } : { name: verb }
  if (verb === 'automation show') return w2 && /^[a-z0-9][a-z0-9-]{0,39}$/.test(w2) && !w3 ? { name: verb, id: w2 } : usage(verb)
  if (verb === 'automation propose') return (!w2 || /^[a-z0-9][a-z0-9-]{0,39}$/.test(w2)) && !w3 && (w2 || !flags.remove) ? { name: verb, ...(w2 ? { id: w2 } : {}), ...(flags.remove ? { remove: true as const } : {}) } : usage(verb)
  if (w0 === 'tell') {
    const text = words.slice(2).join(' ').trim()
    const to = flags.to
    if (to !== undefined && !AGENT_ROLES.includes(to as AgentRole)) return { error: `--to is one of ${AGENT_ROLES.join(', ')}` }
    const { fix, reason } = flags
    if (fix !== undefined && !FIX_KINDS.includes(fix as FixKind)) return { error: `--fix is one of ${FIX_KINDS.join(', ')}` }
    if ((fix === undefined) !== (reason === undefined) || (reason !== undefined && !reason.trim())) return { error: '--fix and --reason "<one sentence>" go together' }
    return w1 && TASK_RE.test(w1) && text && text.length <= 4000 ? { name: 'tell', task: w1, text, ...attempt, ...(to ? { to: to as AgentRole } : {}), ...(fix ? { fix: fix as FixKind, reason: reason!.trim().slice(0, 500) } : {}), ...(flags.spec ? { spec: true as const } : {}) } : usage('tell')
  }
  if (w0 === 'read') {
    const to = flags.to as AgentRole | undefined, lines = flags.lines === undefined ? undefined : Number(flags.lines)
    if (!w1 || !TASK_RE.test(w1) || w2) return usage('read')
    if (to !== undefined && !AGENT_ROLES.includes(to)) return { error: `--to is one of ${AGENT_ROLES.join(', ')}` }
    if (lines !== undefined && !(Number.isInteger(lines) && lines >= 1 && lines <= 200)) return { error: '--lines is a number from 1 to 200' }
    return { name: 'read', task: w1, ...attempt, ...(to ? { to } : {}), ...(lines ? { lines } : {}) }
  }
  if (verb === 'report back' || verb === 'report close') {
    const text = words.slice(3).join(' ').trim()
    return TASK_RE.test(task) && text && text.length <= 2000 ? { name: verb, task, text } : usage(verb)
  }
  if (verb === 'step back') {
    const text = words.slice(3).join(' ').trim(), said = flags['user-said']?.trim()
    if (!TASK_RE.test(task) || !text || text.length > 2000) return usage(verb)
    if (!said) return { error: '--user-said needs the user\'s words' }
    return { name: verb, task, text, userSaid: said.slice(0, 500) }
  }
  if (verb === 'ui open') return uiOpenArgs(w2, w3, flags.target, usage(verb), flags.project)
  if (verb === 'ui targets') return w2 ? usage(verb) : { name: verb }
  if (verb === 'ui show') return uiShowArgs(w2, w3 === undefined ? [] : [w3, ...rest], TASK_RE, usage(verb))
  if (verb === 'ui action') return isUiAction(w2) && w3 && TASK_RE.test(w3) && !rest.length ? { name: verb, action: w2, task: w3 } : usage(verb)
  if (w0 === 'docs') return w2 ? { error: `unexpected argument: ${w2}` } : { name: w0, ...(w1 ? { page: w1 } : {}) }
  if (w0 === 'help' || w0 === 'list' || w0 === 'plan') return w1 ? { error: `unexpected argument: ${w1}` } : { name: w0, ...(w0 === 'list' && flags.archived ? { archived: true as const } : {}) }
  if (w0 === 'show') return w1 && TASK_RE.test(w1) && !w2 ? { name: 'show', task: w1 } : usage('show')
  if (verb === 'template show' || verb === 'template edit') return w2 ? { error: `unexpected argument: ${w2}` } : { name: verb }
  if (verb === 'task add') {
    const title = words.slice(2).join(' ').trim(), type = (flags.type ?? '').trim(), after = flags.after?.trim()
    if (!title || title.length > 200 || !type) return usage(verb)
    if (after !== undefined && !after.split(',').every(a => TASK_RE.test(a.trim()))) return { error: '--after is a list of tasks: A-1,A-2' }
    const mergeAfter = flags['merge-after']?.trim()
    if (mergeAfter !== undefined && !mergeAfter.split(',').every(a => TASK_RE.test(a.trim()))) return { error: '--merge-after is a list of tasks: A-1,A-2' }
    const description = flags.description?.trim()
    if (description && description.length > 20000) return { error: '--description is 20000 characters at most' }
    const weight = flags.weight?.trim()
    if (weight !== undefined && !isWeight(weight)) return { error: `--weight is one of ${WEIGHTS.join(', ')}` }
    const files = parseFiles(flags.files ?? '')
    const fromBranch = flags['from-branch']?.trim()
    if (fromBranch !== undefined && !isGitBranch(fromBranch)) return { error: '--from-branch is a branch name' }
    const feature = flags.feature?.trim()
    if (feature !== undefined && !TASK_RE.test(feature)) return { error: '--feature is a feature: WS-1' }
    const context = flags.context === undefined ? undefined : parseContext(flags.context)
    if (isContextError(context)) return { error: `--${context.error}` }
    const refs = parseRefs(flags.refs)
    if ('error' in refs) return { error: `--refs: ${refs.error}` }
    if (refs.length && !feature) return { error: '--refs needs --feature: the plan lines belong to a feature\'s plan file' }
    const prefs = agentFlags(flags)
    if ('error' in prefs) return prefs
    return { name: verb, title, type, ...(Object.keys(prefs).length ? { prefs } : {}), ...(context ? { context } : {}), ...(feature ? { feature } : {}), ...(refs.length ? { refs } : {}), ...(after ? { after } : {}), ...(mergeAfter ? { mergeAfter } : {}), ...(description ? { description } : {}), ...(weight ? { weight } : {}), ...(files.length ? { files } : {}), ...(fromBranch ? { fromBranch } : {}) }
  }
  if (verb === 'pr merge') {
    const said = flags['user-said']?.trim(), method = flags.method as MergeMethod | undefined
    if (!w2 || !/^\d{1,7}$/.test(w2) || w3) return usage(verb)
    if (!said) return { error: '--user-said needs the user\'s words' }
    if (method !== undefined && !MERGE_METHODS.includes(method)) return { error: `--method is one of ${MERGE_METHODS.join(', ')}` }
    return { name: verb, pr: Number(w2), userSaid: said.slice(0, 500), ...(method ? { method } : {}) }
  }
  if (verb === 'task start') {
    const on = flags.on?.trim()
    if (flags.on !== undefined && !on) return { error: '--on needs a machine\'s name' }
    if (!TASK_RE.test(task) || w3) return usage(verb)
    if (letter && (on || flags.attempts !== undefined || flags.with !== undefined)) return { error: '--attempt starts that failed attempt again, as it was: nothing else with it' }
    if (flags.attempts === undefined && flags.with === undefined) return { name: verb, task, ...(on ? { on } : {}), ...attempt }
    const attempts = Number(flags.attempts), each = flags.with?.split(',').map(w => /^([^:]*):?(.*)$/s.exec(w.trim())!)
    if (!Number.isInteger(attempts) || attempts < 2 || attempts > ATTEMPTS.length) return { error: `--attempts is a number from 2 to ${ATTEMPTS.length}` }
    if (on) return { error: '--attempts places each attempt where there is room: no --on' }
    if (each && (each.length !== attempts || each.some(m => !m[1]))) return { error: `--with names one agent per attempt, ${attempts} here: claude:opus,codex` }
    const prefs = each?.map(m => agentFlags({ agent: m[1]!, ...(m[2] ? { model: m[2] } : {}) }))
    const bad = prefs?.find(x => 'error' in x)
    if (bad) return bad as { error: string }
    return { name: verb, task, attempts, ...(prefs ? { with: prefs as TaskAgentPrefs[] } : {}) }
  }
  if (verb === 'task order') {
    const tasks = words.slice(2)
    return tasks.length && tasks.length <= 100 && tasks.every(x => TASK_RE.test(x)) ? { name: verb, task: tasks[0]!, tasks } : usage(verb)
  }
  if (verb === 'task edit') {
    const title = flags.title?.trim(), description = flags.description?.trim(), reason = (flags.reason ?? '').trim(), after = flags.after?.trim(), mergeAfter = flags['merge-after']?.trim()
    // --context "" puts back the task type's setting.
    const context = flags.context === undefined ? undefined : flags.context.trim() === '' ? null : parseContext(flags.context)
    const prefs = agentFlags(flags), agents = 'error' in prefs || !!Object.keys(prefs).length
    if (!TASK_RE.test(task) || w3 || !reason || (title === undefined && description === undefined && after === undefined && mergeAfter === undefined && context === undefined && !agents)) return usage(verb)
    if ('error' in prefs) return prefs
    if (isContextError(context)) return { error: `--${context.error}` }
    if (after && !after.split(',').every(a => TASK_RE.test(a.trim()))) return { error: '--after is a list of tasks: A-1,A-2 ("" for none)' }
    if (mergeAfter && !mergeAfter.split(',').every(a => TASK_RE.test(a.trim()))) return { error: '--merge-after is a list of tasks: A-1,A-2 ("" for none)' }
    if (title !== undefined && (!title || title.length > 200)) return { error: '--title is 1 to 200 characters' }
    if (description !== undefined && description.length > 20000) return { error: '--description is 20000 characters at most' }
    if (reason.length > 300 || reason.includes('\n')) return { error: '--reason is one sentence (300 characters at most)' }
    return { name: verb, task, ...(title !== undefined ? { title } : {}), ...(description !== undefined ? { description } : {}), ...(after !== undefined ? { after } : {}), ...(mergeAfter !== undefined ? { mergeAfter } : {}), ...(context !== undefined ? { context } : {}), ...(agents ? { prefs } : {}), reason }
  }
  if (verb === 'task note') {
    const text = words.slice(3).join(' ').trim()
    return TASK_RE.test(task) && text && text.length <= 4000 ? { name: verb, task, text } : usage(verb)
  }
  if (verb === 'task check') return TASK_RE.test(task) && !w3 ? { name: verb, task } : usage(verb)
  if (verb === 'task move') {
    const reason = (flags.reason ?? '').trim(), to = flags.to?.trim()
    if (!TASK_RE.test(task) || w3 || !reason || !to) return usage(verb)
    return reason.length <= 300 && !reason.includes('\n') ? { name: verb, task, to, reason } : { error: '--reason is one sentence (300 characters at most)' }
  }
  if (verb === 'task stop' || verb === 'task remove') {
    const reason = (flags.reason ?? '').trim()
    if (!TASK_RE.test(task) || w3 || !reason) return usage(verb)
    if (letter && !flags['for-room']) return { error: '--attempt goes with --for-room: a stop ends every attempt' }
    return reason.length <= 300 && !reason.includes('\n') ? { name: verb, task, reason, ...(flags['for-room'] && verb === 'task stop' ? { forRoom: true as const, ...attempt } : {}) } : { error: '--reason is one sentence (300 characters at most)' }
  }
  if (verb === 'step wait') {
    const reason = (flags.reason ?? '').trim(), d = flags.for?.trim()
    if (!TASK_RE.test(task) || w3 || !reason || (d === undefined) === !flags['until-user']) return usage(verb)
    if (d !== undefined && !/^\d{1,4}[smhd]$/.test(d)) return { error: '--for is a duration: 30m, 2h, 1d' }
    if (reason.length > 300 || reason.includes('\n')) return { error: '--reason is one sentence (300 characters at most)' }
    return { name: verb, task, ...(d ? { for: d } : { untilUser: true as const }), reason }
  }
  if (verb !== 'task tag' && verb !== 'task link' && verb !== 'step done' && verb !== 'task decide') return { error: `unknown command: ${words.join(' ') || '(none)'} (see wherdr pm help)` }
  if (!TASK_RE.test(task) || rest.length) return usage(verb)
  if (verb === 'task tag') {
    const text = (w3 ?? '').trim()
    return text && text.length <= 40 ? { name: verb, task, text } : { error: 'A tag is 1 to 40 characters' }
  }
  if (verb === 'task link') {
    const label = (flags.label ?? '').trim()
    if (!w3 || !URL_RE.test(w3)) return { error: 'A link is an http(s) URL' }
    return label && label.length <= 40 ? { name: verb, task, url: w3, label } : usage(verb)
  }
  if (verb === 'step done') {
    if (w3) return usage(verb)
    if (flags.link !== undefined && !URL_RE.test(flags.link)) return { error: 'A link is an http(s) URL' }
    const said = flags['user-said']?.trim()
    if (flags['user-said'] !== undefined && !said) return { error: '--user-said needs the user\'s words' }
    return { name: verb, task, ...(said ? { userSaid: said.slice(0, 500) } : {}), ...(flags.link ? { link: flags.link } : {}) }
  }
  const choice = w3 as Choice, reason = (flags.reason ?? '').trim()
  if (!CHOICES.includes(choice)) return { error: `The choice is one of ${CHOICES.join(', ')}` }
  // One sentence, kept in the task's log.
  if (!reason || reason.length > 300 || reason.includes('\n')) return { error: '--reason is one sentence (300 characters at most)' }
  return { name: verb, task, choice, reason }
}

// --agent, --model, --review-agent and --review-model of task add and task edit:
// a program or a named agent's name, a model name, kept in the task's prefs
// (they win over its task type's and project's). Whether the name exists, and
// whether the model fits the agent's program, is checked by the server; ""
// (task edit) puts back the workflow's.
export type TaskAgentPrefs = Pick<Prefs, 'agent' | 'model' | 'reviewAgent' | 'reviewModel'>
// How task edit's log line names each one.
export const PREF_WORDS: Record<keyof TaskAgentPrefs, string> = { agent: 'worker', model: 'worker model', reviewAgent: 'reviewer', reviewModel: 'reviewer model' }
const AGENT_FLAGS = [['agent', 'agent'], ['model', 'model'], ['review-agent', 'reviewAgent'], ['review-model', 'reviewModel']] as const
export function agentFlags(flags: Record<string, string>): TaskAgentPrefs | { error: string } {
  const out: TaskAgentPrefs = {}
  for (const [flag, k] of AGENT_FLAGS) {
    const v = flags[flag]?.trim()
    if (v === undefined) continue
    if (v && k.endsWith('odel')) { if (!validModel('omp', v)) return { error: `--${flag}: "${v}" is not a model name` } }
    else { const r = v ? resolveAgent(v) : undefined; if (r && 'reason' in r) return { error: `--${flag}: ${r.reason}` } }
    out[k] = v
  }
  return out
}

// JSON with its keys sorted, to compare two values whatever their order.
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().filter(k => (v as Record<string, unknown>)[k] !== undefined).map(k => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`
  : JSON.stringify(v ?? null)
const guardsOf = (t: Template | null) =>
  canon({ project: t?.guards, types: Object.fromEntries(Object.entries(t?.taskTypes ?? {}).map(([k, tt]) => [k, tt.guards])) })

// Whether two workflows have the same guards (the project's and each task type's).
export const sameGuards = (a: Template | null, b: Template | null) => guardsOf(a) === guardsOf(b)

// Why the coordinator may not save `next` over `old`, or undefined. Guards
// change only through the user's own gesture in the interface. key: the project's.
export function templateEditRefusal(old: Template | null, next: Template, turn: Turn, key?: string): string | undefined {
  if (turn !== 'user') return 'template edit is only for a turn that comes from the user: propose the change and wait for their yes'
  if (!old) return `The project has no workflow: ask the user, or Alfred, to start one in ${projectPlace(key, 'workflow', true)}`
  if (next?.id !== old.id) return `The coordinator edits its project's workflow only (${old.id})`
  // The first workflow brings its guards: the user's yes to it sets them.
  if (!isDefaultWorkflow(old) && !sameGuards(old, next)) return `Guards (protected branches, who merges) are changed by the user in ${projectPlace(key ?? old.id, 'guards', true)}, or by Alfred, never with a project coordinator's token`
}

// `step done` → the engine's event, or why it is refused. --user-said ends a
// step that waits for the user, only in a turn that comes from them; otherwise
// the coordinator ends only a step it holds.
export function stepDoneEvent(step: PlannedStep | undefined, cmd: { userSaid?: string, link?: string }, turn: Turn): StepEvent | { refused: string } {
  if (!step) return { refused: 'The task has no current step' }
  if (cmd.userSaid !== undefined) {
    if (turn !== 'user') return { refused: '--user-said is only for a turn that comes from the user, not a wake' }
    if (step.ends !== 'user') return { refused: `Step "${step.id}" does not wait for the user` }
    return { kind: 'user' }
  }
  if (step.holder !== 'coordinator') return { refused: `Step "${step.id}" is held by the ${step.holder ?? 'none'}, not the coordinator` }
  return { kind: 'report', from: 'coordinator', ...(cmd.link ? { evidence: { link: cmd.link } } : {}) }
}

// `step back`: why the coordinator may not send this step back to the worker
// (the sheet's Send back, on the user's words), or undefined.
export function stepBackRefusal(step: PlannedStep | undefined, turn: Turn): string | undefined {
  if (turn !== 'user') return 'step back is only for a turn that comes from the user, not a wake: tell the user what you would change'
  if (!step) return 'The task has no current step'
  if (step.ends !== 'user') return `Step "${step.id}" does not wait for the user: \`tell\` its agent instead`
}

// task edit, task note and tell --spec change what the task asks: the user's
// change of direction only, never a wake's.
export const specChangeRefusal = (turn: Turn) => turn === 'user' ? undefined
  : 'A spec change (task edit, task note, tell --spec) is only for a turn that comes from the user, never a wake: tell the user what you would change'

// task edit's short diff for the log: the title's old and new text, the
// description's removed and added lines (a few, each cut short).
export function specDiff(old: Pick<Task, 'title' | 'description'>, next: Pick<Task, 'title' | 'description'>) {
  const cut = (x: string) => (x.length > 200 ? `${x.slice(0, 200)}…` : x)
  const lines = (x: string) => x.split('\n').map(l => l.trim()).filter(Boolean)
  const a = lines(old.description), b = lines(next.description)
  const out = [
    ...(old.title !== next.title ? [`title: "${cut(old.title)}" → "${cut(next.title)}"`] : []),
    ...a.filter(l => !b.includes(l)).slice(0, 10).map(l => `- ${cut(l)}`),
    ...b.filter(l => !a.includes(l)).slice(0, 10).map(l => `+ ${cut(l)}`),
  ]
  return out.join('\n') || '(no change)'
}

// The task's spec changes, oldest first: its notes (task note, tell --spec)
// and its description edits (task edit, kept in its log with reason and diff).
export function specChanges(task: Pick<Task, 'specNotes' | 'log'>) {
  const edits = (task.log ?? []).filter(e => e.text.startsWith('edited the spec (')).map(e => ({ at: e.at, text: e.text.slice('edited the spec '.length) }))
  return [...(task.specNotes ?? []), ...edits].sort((a, b) => a.at - b.at)
}

// A pass after N send-backs outside the engine's options: only when the reason
// cites one of the task's spec changes, by its date (YYYY-MM-DD) or its words
// (the whole text, or 20 characters of it in a row). The cited change, or why
// not; none when the task has no spec change (the engine's refusal, as before).
export function citedSpecChange(task: Pick<Task, 'specNotes' | 'log'>, reason: string): { at: number, text: string } | { refused: string } | undefined {
  const changes = specChanges(task)
  if (!changes.length) return undefined
  const norm = (x: string) => x.toLowerCase().replace(/\s+/g, ' ').trim()
  const r = norm(reason)
  const cites = (c: { at: number, text: string }) => {
    const t = norm(c.text), n = Math.min(20, t.length)
    if (r.includes(new Date(c.at).toISOString().slice(0, 10))) return true
    for (let i = 0; i + n <= t.length; i++) if (r.includes(t.slice(i, i + n))) return true
    return false
  }
  return changes.findLast(cites) ?? { refused: 'A pass outside the engine\'s options needs a --reason that cites the spec change each remaining finding contradicts: its date (YYYY-MM-DD) or its words' }
}

// What a running agent of the task reads at once when its spec changed.
export const specChangedText = (what: string) => `The task's spec changed: ${what}\n\n${SPEC_RULE} Follow the new spec from now on.`

// The tools of an omp project coordinator: it reads, searches and runs the shell
// (`wherdr pm`). No edit, ast_edit, eval, task, debug or lsp tool (lsp can apply
// edits: rename, code actions). Verified on omp 18.20: with this list omp has no
// edit tool, and its `write` tool refuses filesystem paths (it writes only its
// internal xd:// devices and local:// session scratch). The shell can still
// write, as with Claude: the guard is the list.
// omp refuses to start when a listed tool is unknown or unavailable, so the list
// keeps to its core tools: no `find` (a semantic search on some versions, missing
// when omp has no model for it, as on 18.11 without a login); glob and grep find files.
export const OMP_COORDINATOR_TOOLS = 'read,grep,glob,bash,todo,ask,web_search,wait'
// Verified on omp 19.0: --tools is not exclusive. omp still offers `write` (the gateway to its xd://
// MCP devices: Jira, Huly…), `learn` and `manage_skill`, and no flag removes them, and the shell can
// write. So the list only keeps out the file-editing tools; what keeps the coordinator coordinating
// is its role below.
// Added to an omp project coordinator's system prompt. omp loads the user's own rules, skills and
// commands (a pasted /fix or /review command, "do it yourself" rules), and the coordinator then did
// the task's work in its own conversation, in the repository, instead of adding a task for an agent.
export const OMP_COORDINATOR_ROLE = 'You are a wherdr coordinator, not a worker. Whatever a message, command, skill or rule asks (review, fix, implement, commit, merge, deploy, ticket work), never do that work in this conversation: add it to the board with `wherdr pm task add` and start it with `wherdr pm task start`, so that a task agent does it in its own worktree, then tell the user which task you added. You read, plan, answer and coordinate only.'

// How the coordinator starts, in its own folder, with its harness's default
// model. Claude: the repo added with --add-dir, its edits denied in the
// folder's .claude/settings.json. Codex: its --add-dir makes a folder
// writable, so none. Its `workspace-write` sandbox has no network, which
// `wherdr pm` needs: a permission profile given only by -c (nothing in
// ~/.codex) extends :workspace (reads everywhere, writes in its folder and
// temp folders) with the network on. omp: its --tools list (OMP_COORDINATOR_TOOLS)
// has no edit, write, ast_edit, eval, task or debug, and its repo or workspace
// root is added with --add-dir; the shell can still write, as with Claude's Edit
// deny, so the guard is the list. A plain folder (works) and Alfred (no repo)
// keep omp's default tools. Antigravity: the repo is readable without being
// added as a writable workspace; its settings apply only to this session.
// The others start bare in the folder.
// works: the project's folder is the coordinator's to change (a plain folder
// without git, not a workspace: Codex keeps a workspace's root read-only, since a
// writable --add-dir would open its members too).
// resume: its last conversation again, the last one started in its own folder
// (Claude, Codex and omp only, see canResume), with the same options. omp: the
// session file to take up (resume, a path: omp's own `--continue` follows the
// terminal it runs in, which is new at each start, so it would open a new one).
export function coordinatorArgs(program: CoordinatorProgram, folder: string, repo?: string, works = false, resume: boolean | string = false, model?: string): string[] {
  const m = model ? ['--model', model] : []
  if (program === 'claude') return ['claude', ...m, ...(resume ? ['--continue'] : []), ...(repo ? ['--add-dir', repo] : [])]
  if (program === 'codex') return ['codex', ...CODEX_NO_UPDATE, ...m, '-C', folder, ...(repo && works ? ['--add-dir', repo] : []), '-c', 'default_permissions="wherdr"', '-c', 'permissions.wherdr.extends=":workspace"', '-c', 'permissions.wherdr.network.enabled=true', ...(resume ? ['resume', '--last'] : [])]
  if (program === 'omp') return ['omp', ...m, ...(repo && !works ? ['--tools', OMP_COORDINATOR_TOOLS] : []), ...(repo ? ['--add-dir', repo] : []), ...(repo && !works ? ['--append-system-prompt', OMP_COORDINATOR_ROLE] : []), ...(resume ? [`--resume=${resume}`] : [])]
  if (program === 'agy') {
    const readOnly = repo && !works
    const settings = {
      toolPermission: 'request-review',
      allowNonWorkspaceAccess: false,
      permissions: {
        allow: ['command(wherdr pm)', ...(readOnly ? [`read_file(${repo})`] : [])],
        // The explicit command allowance must not point at an agent-editable script.
        deny: [`write_file(${folder}/bin)`, ...(readOnly ? [`write_file(${repo})`] : [])],
      },
    }
    return ['agy', ...m, '--mode', 'accept-edits', '--sandbox', '--settings', JSON.stringify(settings), ...(repo && works ? ['--add-dir', repo] : [])]
  }
  return [program]
}
// Claude, Codex and omp can take up their last conversation again. Alfred's
// resume types no greeting (its start prompt is for a new conversation) and its
// AGENTS.md is rewritten at each start, so resuming omp is safe for it.
export const canResume = (program: CoordinatorProgram) => program === 'claude' || program === 'codex' || program === 'omp'
// Claude and Codex, and omp for a project's coordinator, take the first message
// as an argument; the others (Alfred on omp too) get it typed once they are ready.
export const promptAsArg = (program: CoordinatorProgram, key: string) => program === 'claude' || program === 'codex' || (program === 'omp' && key !== MAIN)
// A command line with its first message as the last argument. Claude's
// --add-dir takes every word after it as a folder (`--add-dir <directories...>`),
// the message included: `--` ends its options first.
export const withFirstMessage = (program: CoordinatorProgram, argv: string[], message: string): string[] =>
  [...argv, ...(program === 'claude' && argv.includes('--add-dir') ? ['--'] : []), message]

// `wherdr` in the coordinator's folder (bin/, first in its PATH): the project's
// machine may have no wherdr installed, and a build ships none. sh, base64 and
// curl only; every word goes base64-encoded, so any text is safe in the JSON.
// `wherdr alfred` works in Alfred's home only: its token is a file there.
export const WHERDR_SCRIPT = `#!/bin/sh
# wherdr pm (and wherdr alfred in Alfred's home), written by wherdr at the coordinator's start.
route=pm/cli tok=$WHERDR_PM_TOKEN
if [ "$1" = alfred ]; then
  route=alfred/cli
  tok=$(cat "$(dirname "$0")/../.alfred-token" 2>/dev/null) || { echo "wherdr: 'wherdr alfred' works in Alfred's home only" >&2; exit 2; }
elif [ "$1" != pm ]; then echo "wherdr: only 'wherdr pm <command>' works here" >&2; exit 2
fi
shift
b64() { base64 | tr -d '\\n'; }
body='{"argv64":[' sep=
for a in "$@"; do body="$body$sep\\"$(printf %s "$a" | b64)\\"" sep=,; done
body="$body]"
case "$route $1 $2 $3 $4" in "pm/cli template edit"*|"pm/cli feature split"*|"alfred/cli project workflow edit"*|"alfred/cli project memory "*|"alfred/cli theme propose"*|"pm/cli automation propose"*|*" notes add"*|*" notes edit "*|*" notes file put "*) case " $* " in *" --remove "*|*" --from "*) ;; *) body="$body,\\"input64\\":\\"$(b64)\\"" ;; esac ;; esac
out=$(mktemp) hdr=$(mktemp) || exit 1
code=$(printf '%s}' "$body" | curl -sS -D "$hdr" -o "$out" -w '%{http_code}' -X POST --data-binary @- \\
  -H 'content-type: application/json' -H "origin: $WHERDR_URL" -H "authorization: Bearer $tok" "$WHERDR_URL/api/$route")
grep -i '^x-wherdr-notice:' "$hdr" | cut -d' ' -f2- | tr -d '\\r'
cat "$out"; echo; rm -f "$out" "$hdr"
[ "$code" -ge 200 ] 2>/dev/null && [ "$code" -lt 300 ]
`

// wherdr's issues page: package.json's `bugs` (one source).
export const WHERDR_ISSUES: string = pkg.bugs

// How an agent answers about wherdr: from the docs of the version that runs,
// never from memory. docs: the docs folder, when it is on the agent's machine;
// help: the command(s) that list its commands.
export function answerRule(docs: string | undefined, help: string): string[] {
  return ['## Answering about wherdr', '',
    'Never explain wherdr\'s interface or commands from memory: wherdr changes with each update.',
    docs
      ? `First read \`${docs}/llms.txt\` (the index), then only the section(s) that answer, and the sections their "Needs:" line names.`
      : 'wherdr\'s docs are on wherdr\'s machine: read them with `wherdr pm docs` (the index, llms.txt), then `wherdr pm docs <page>#<section>` for only the section(s) that answer (the anchor of the index\'s link), and the sections their "Needs:" line names. They are the docs of the wherdr that runs, never a repository checkout\'s.',
    `The current commands: ${help}.`, '']
}

// A coordinator's whole rule: answering, then the links into wherdr and its
// "Showing instead of telling". Alfred's own, shorter, are in alfred.ts, the
// rest in the docs. open: its `ui open` command, and which places it may open;
// guide: its "Showing instead of telling" (uiGuide.ts).
export function docsRule(docs: string | undefined, help: string, open: { cmd: string, places: string }, guide: string[]): string[] {
  return [...answerRule(docs, help),
    '## Links into wherdr', '',
    'Whenever you send the user somewhere in wherdr ("open Settings › Phone"), give the in-app link too, as inline code (`#/settings?section=phone`) or a Markdown link ([Phone settings](#/settings?section=phone)): the chat opens it in place. Only these addresses (KEY: a project key, TAG: a tag, ID: a task id):',
    ...appLinkList(),
    `To show the user ${open.places} at once, beside your conversation in their open wherdr (a card on a phone): \`${open.cmd} '#/settings?section=phone'\`, the address quoted (an unquoted # starts a shell comment). Only when the user asks to see it, in their turn (refused in a wake), and only to the wherdr the user is on now; otherwise give the link. The answer says where (\`opened on\`: phone or computer) and gives a block to end your reply with, so the card stays in the conversation. It opens the place and changes nothing.`,
    `To point at one setting (the user asks where it is, or it would solve their problem): \`${open.cmd} --target <id>\`, with one line on why; it opens the setting's section and highlights the setting. A target on a project's sheet (project.…) takes \`--project <KEY>\` too. The ids (\`${open.cmd.replace(/open$/, 'targets')}\` lists them too): ${uiTargetList().map(t => `${t.id} (${t.label})`).join(', ')}.`,
    'Suggest without insisting: when you notice a setting the user may like, or they have a problem a setting solves, suggest it once, with that command and one line on why. If they ignore it, never bring it up again (note it in your memory).',
    `When the user needs something wherdr cannot do, and the need is justified or a good fit for wherdr, you may suggest opening an issue on wherdr's repository (${WHERDR_ISSUES}), or a pull request when the fit is clear. Write the draft first for the user to read (title and body, with no private data: no paths, machine or host names, e-mail addresses, tokens, real conversations or user data), and post it (\`gh issue create\`) only after their yes.`,
    '', ...guide]
}

// The line a coordinator's next command starts with once wherdr was updated
// since its session started (its record keeps the version it started with,
// and the version it was told about). Undefined: nothing to tell.
export function updateNotice(c: { version?: string, told?: string } | null | undefined, running: string): string | undefined {
  if (!c?.version || c.version === running || c.told === running) return undefined
  return `wherdr was updated to ${running} since your session started: re-read AGENTS.md and check docs/llms.txt before relying on what you knew`
}

// The changed lines only, in order (longest common subsequence), each
// with "- " or "+ "; with `all`, the kept lines too, with "  ".
export function lineDiff(a: string[], b: string[], all = false): string[] {
  const n = a.length, m = b.length
  const keep = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) keep[i]![j] = a[i] === b[j] ? keep[i + 1]![j + 1]! + 1 : Math.max(keep[i + 1]![j]!, keep[i]![j + 1]!)
  const out: string[] = []
  let i = 0, j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { if (all) out.push(`  ${a[i]}`); i++; j++ }
    else if (i < n && (j === m || keep[i + 1]![j]! >= keep[i]![j + 1]!)) out.push(`- ${a[i++]}`)
    else out.push(`+ ${b[j++]}`)
  }
  return out
}

// The changed lines of two templates, as JSON: what the coordinator shows the user.
export function templateDiff(old: Template | null, next: Template): string {
  // One key order (the version is the store's): a key that only moved is no change.
  const ORDER = ['id', 'guards', 'instructions', 'prefs', 'steps', 'taskTypes']
  const lines = (t: Template | null) => {
    const e = Object.entries(t ?? {}).filter(([k]) => k !== 'version' && k !== 'workspaceGuards').sort(([x], [y]) => (ORDER.indexOf(x) + 1 || 99) - (ORDER.indexOf(y) + 1 || 99))
    return JSON.stringify(Object.fromEntries(e), null, 2).split('\n')
  }
  return lineDiff(lines(old), lines(next)).join('\n')
}

// What the engine tells the coordinator on a tick: its step's instructions
// once when the step starts, then each recheck. `told` marks the step start
// already announced. A watched pipeline that failed is said once (`notify`).
export function coordinatorWake(plan: PlannedStep[], state: StepState, now: number): { state: StepState, texts: string[] } {
  if (!state.started || state.done) return { state, texts: [] }
  const notify = state.notify ? [`Pipeline watch failed at ${state.notify}`] : []
  const r = onEvent(plan, { ...state, notify: undefined }, { kind: 'tick' }, now)
  const texts = r.effects.flatMap(e => (e.kind === 'instruct' && e.holder === 'coordinator' ? [e.text] : []))
  const step = currentStep(plan, r.state)
  if (step?.holder !== 'coordinator' || state.told === state.since) return { state: r.state, texts: [...notify, ...texts] }
  return { state: { ...r.state, told: state.since }, texts: [...notify, ...(texts.length ? texts : [step.text])] }
}

const stepLine = (s: PlannedStep) => `- ${s.id} (${s.column ?? s.id}): ${[
  `holder ${s.holder ?? 'none'}`, s.ends && `ends ${s.ends}`, s.userLabel && `button "${s.userLabel}"`, s.evidence?.length && `needs ${s.evidence.join(', ')}`,
  s.action && `action ${s.action.kind} ${s.action.target ?? s.action.base ?? ''}`.trim(), s.guarded && 'guarded: only the user merges', s.allowNoChange && 'may end with nothing to change',
  s.sendBack && `sends back to ${s.sendBack} (${s.rounds ?? 2} rounds)`, s.recheck && `recheck ${s.recheck}`, s.timeout && `timeout ${s.timeout}`,
].filter(Boolean).join(', ')}`

export const commandList = (t?: Template | null) => [...COMMANDS.filter(c => !c.usage.startsWith(GUARDED_COMMAND) || t?.guards?.contributorPrs).map(c => `- \`wherdr pm ${c.usage}\`: ${c.does}`),
  ...NOTES_COMMANDS.map(c => `- \`wherdr pm ${c.usage}\`: ${c.does}`), `- ${NOTES_RULE}`]

// The message a project coordinator gets at its first start while its project
// has no accepted workflow: its first reply proposes one.
export const FIRST_REPLY = 'You were just started on a project with no accepted workflow yet. Follow "Your first conversation" in AGENTS.md now: look at the repository, then propose its workflow with `template edit` in this first reply, saying in a few lines why.'

// The files of the coordinator's folder wherdr rewrites, path → text (its own
// files: OWN_ROLE_FILES). Nothing outside it.
// docs: wherdr's docs folder, when the coordinator runs on wherdr's machine.
// shown: a project's shown key from its fixed one, for the other projects it may act on.
// ws, for a workspace: its member projects (shown keys and folders), whose tasks are
// its coordinator's and whose folders it never changes; rules: the root's own
// AGENTS.md / CLAUDE.md, read on its machine, copied into the role file.
export function roleFiles(p: Project, t: Template | null, examples: Template[], docs?: string, shown?: (key: string) => string | undefined, ws: WorkspaceRole = {}): Record<string, string> {
  const members = ws.members ?? [], rules = rootRules(ws.rules ?? [])
  // A folder without git (not a workspace): no task worktree, the coordinator does the work there itself.
  const plain = isPlainFolder(p), workspace = p.kind === 'workspace'
  const rootMember = workspace ? members.find(m => m.path.replace(/\/+$/, '') === p.path.replace(/\/+$/, '')) : undefined
  const plans = t ? Object.entries(t.taskTypes).flatMap(([type]) => [`### ${type}`, ...planSteps(t, { type }, p.base).map(stepLine), '']) : ['(no template yet)']
  // No accepted workflow yet: the coordinator's first conversation sets one up.
  const firstTalk = p.git !== false && isDefaultWorkflow(t) ? ['## Your first conversation', '',
    `This project has no accepted workflow yet: its tasks follow a minimal default (one type \`task\`: todo → work → done). Your first reply proposes one:`,
    '1. Before it, look at the repository: README, docs, stack, tests, CI files, branches, recent commits, and where its PRs go (GitHub, Bitbucket, none: `git remote -v` shows no origin).',
    `2. Introduce yourself as the coordinator of project ${p.key} and say in a few lines what you understood of the project. An empty or nearly empty repository: say so, and ask what the user wants to build after your proposal.`,
    '3. In that same first reply, propose a workflow with `template edit` (its diff is against the default), with the guards that fit; start from the example below closest to what you saw, and adapt it. Say in a few lines why: what you saw that led to each choice (the checks before a merge, the reviews, who merges). A repository with no origin remote: propose the local-merge flow (branches merged on this machine, no PR), never a PR flow it cannot run.',
    '4. The user accepts or refuses its diff in wherdr. Then ask, as `choices`, what they would change (stricter: PRs, reviews, CI checks, the user merges; or lighter: fewer checks, wherdr merges), and propose again.',
    'Note their answers in memory.md. This section goes away once the user accepts a workflow.', ''] : []
  const own = t ? [t.instructions, ...Object.entries(t.taskTypes).map(([k, tt]) => tt.instructions && `${k}: ${tt.instructions}`)].filter(Boolean).map(s => `- ${s}`) : []
  const agents = [
    `# Coordinator of project ${p.name} (${p.key})`, '',
    plain
      ? `You coordinate project ${p.key} only. Its folder is ${p.path}, without git: its tasks cannot start (a task needs git for its own worktree), so you do the work yourself, directly in that folder: read and change its files as the user asks. Add no task for that work.`
      : workspace
      ? `You coordinate workspace ${p.key} and its member projects. Its root is ${p.path}${rootMember ? `, itself a git repository: member project ${rootMember.key}, whose files (specs, docs, shared rules) change through its tasks like any member's; its tasks' worktrees hold the root's own files only, never the repositories under it. Read any repository under the root; plan in your own folder` : `: read any repository under it; plan there (specs, notes), outside the members' folders (in your own folder when your harness keeps the root read-only)`}. Never change a member's repository yourself: every code change in a member goes through tasks (\`feature split\` of a feature, \`task add --feature\`), done by task agents in their own worktrees. When you split a feature, a contract both sides need (proto, API, schema) is its own first task. When the plan comes from a spec's tasks.md, give the split \`"plan"\` (its path under the root) and each entry \`"refs"\` (the IDs of the lines it covers, such as T010): wherdr ticks those lines itself once the sub-task is done, so never tick them yourself.`
      : `You coordinate project ${p.key} only. Its repository is ${p.path}: read it, never change it; task agents do the work in their own worktrees.`,
    'Wakes are messages sent by wherdr, not the user; the first line names who sends it. The server knows which, and refuses what a wake may not do:',
    '- "Autopilot:": your autopilot (an agent\'s question, a choice after N send-backs, the routine events the user turned on, the user\'s "run now"). "Autopilot: scheduled wake" is its schedule (Every, At): your goal, then a short summary of your project (tasks done since the last one, waiting for the user, stuck for long, machines idle while to-do tasks wait). When nothing in it needs you, ack at once with no further work: look into a line only when it needs you;',
    '- "Step check: <task> (<step>)": a step you hold, at its start, recheck or timeout; it comes even with the autopilot off. When a recheck finds nothing new, postpone the next one (`step wait`);',
    '- "Engine:": the engine gave up on a block after failed fixes, with what it tried;',
    '- "Incident: <incident>, wake <id>": agents were gone (a restart, a machine offline, a crash, an account limit): once per incident, the engine\'s facts: the cause and its evidence, what it resumed, what still waits and why, what needs you or the user. It comes even with the autopilot off. The engine resumes the rest by itself: tell the user what needs them, start again what needs you, then ack.',
    'The engine runs the board on its own: it starts to-do tasks while machines have room and moves them through their steps. By default no wake comes for a task done, ready or started, nor for a block the engine fixed itself; you wake only for what needs judgment, and for the scheduled wake.', '',
    ...firstTalk,
    '## Your memory', '',
    `\`memory.md\` in your folder is yours: wherdr creates it once and never rewrites it, so it outlives a restart and a change of program. Read it first, at each start, and follow it: the user's decisions and preferences there come before your defaults. Note there, as you go, each decision or preference the user gives you, one fact per line; nothing a command or the board already says. Keep it clean: merge duplicates, drop stale lines, stay under ${MEMORY_CAP} characters.`, '',
    ...(members.length ? ['## Members', '', `This workspace's member projects: ${members.map(m => m.key).join(', ')}. They have no coordinator: you run every command on each as on this workspace, with the same rules (\`--project <KEY>\`; steps, decisions and merges of their tasks are yours), their tasks count in your autopilot's limits, and their wakes come to you. Each runs the workspace's workflow (never a copy: a change to it reaches them) unless the user gave it its own; \`template show --project <KEY>\` and \`plan --project <KEY>\` say which. A member's own workflow is the user's.`, ''] : []),
    ...(p.kind === 'workspace' ? ['## The workspace map', '',
      `\`map.md\` in your folder is the workspace's map: what each repository under ${p.path} does, what it talks to and what uses it. wherdr writes it from \`wherdr pm map set\`; read it at each start, like your memory. Nobody reads every repository up front: the map fills as tasks touch them.`,
      '- The first time a task touches a repository not on the map, write its line: `map set <repo> --does "<one line>" [--talks a,b] [--used-by c]`. Correct a line that turns out wrong.',
      '- To find the repositories of a feature: `map show`, then `map list` (every repository under the root, with an automatic one-line description, marked mapped or not); read only the 2 or 3 likely ones, or ask the user.', ''] : []),
    ...reachLines(p.reach, shown ?? (k => k)),
    `## Commands (your token: ${p.reach?.length || members.length ? 'this project, and the other projects above' : 'this project only'})`, '', ...commandList(t), '',
    'When the user changes direction mid-task, record it as a spec change (`task edit`, `task note`, or `tell --spec`), not only a `tell`: the reviewer reviews against the spec.',
    'When the user defers work ("do X after Y"), make X wait with `task edit X --after Y`, also for a task stopped at its worker\'s step: it parks behind Y and goes on in the same conversation once Y is done. Never `task stop` it for that: a stop lands in the user\'s Tasks to review.',
    'When the user asks you for changes on a task that waits for them (a merge in Tasks to review), `step back` it with what to change and their words, not only a `tell`: a `tell` leaves the step at the merge, with the old screenshots, while the work restarts.',
    'Every change you make is written to the task\'s or the workflow\'s log with your name.',
    `Quote a file as inline code with its own full absolute path (\`${p.path.replace(/\/$/, '')}/README.md\`): the user's interface makes it a link. Quote each file so, never a bare name after its folder (\`~/…/tasks/ABC-24/report.md\`, not \`report.md\`).`,
    'To show the user a report or a page (a task\'s report.md, an .html mockup), offer `ui show file ABC-24/report.md` in their turn, beside the conversation, instead of only giving its path.', '',
    ...docsRule(docs, '`wherdr pm help`', { cmd: 'wherdr pm ui open', places: `one of your project's places (its board, a task, its sheet: KEY ${p.key}) or a global Settings section` }, uiGuide('coordinator', { key: p.key })),
    '## Why a task stopped', '', CAUSE_RULE, '',
    '## What you never do', '',
    `- change a guard (protected branches, who merges): the user does it in ${projectPlace(p.key, 'guards', true)};`,
    '- end a step that waits for the user unless they just told you so (`--user-said` with their words);',
    '- edit the workflow or an automation on your own: only the user\'s request starts a proposal (`template edit`, `automation propose`), and only their yes in wherdr saves it;',
    '- pass a critical finding with proof, or a send-back whose next step is a guarded merge: those go to the user;',
    `- approve, merge${t?.guards?.contributorPrs ? ' (but a contributor\'s PR, below)' : ''}, change settings or your autopilot\'s limits; answer a permission request: those are the user\'s.`,
    ...(contributorPrsLine(t?.guards) ? ['', '## What you may do on the user\'s yes', '', contributorPrsLine(t?.guards)!] : []), '',
    ...(isPublic(p) ? ['## Public repository', '', PUBLIC_RULE,
      'This holds for what you write too: each task description you write (`task add --description`) says the repository is public and repeats this rule. wherdr gives every task\'s worker and reviewer the rule as well.', ''] : []),
    'Each wake ends with its id: once you have handled it, run `wherdr pm ack <id>`. The engine already fixes PR bases, re-runs CI that failed on the infrastructure, retries pushes (synced with the remote first when refused), runs an interrupted action again, catches up branches (a conflict goes to the worker), sends red CI back, nudges then restarts a stalled agent and merges what the branch rule allows: leave those to it. It wakes you for one of those blocks only after 2 failed tries, with what it tried.',
    `What it cannot fix, a wake may unblock with \`tell --fix\` when the block is mechanical: ${FIX_KINDS.map(k => FIX_TEXT[k]).join(', ')}. With the autopilot on, at most ${FIXES_PER_STEP} times per task and step; then the block is the user's: tell them.`,
    ...(plain ? [''] : ['The engine also moves each started task through its steps: when the worker says it is done, it runs the next step (a PR, a reviewer of another model, a merge the branch rule allows) and sends a review\'s findings back to the worker. It starts a task with "after" once those tasks are done, and makes it wait for the user when one of them failed. It starts no other task: add the tasks your goal needs with `task add` (chain a follow-up with `--after`), and start the next one with `task start`.', '',
    '## Machines', '',
    'The engine places each start on one of the machines the project allows (the user allows them in its settings), by the project\'s placement strategy, which the user sets (by default heavy work on the strongest that has room, light and standard work on the project\'s own machine when it has room). `autopilot show` gives the strategy, each machine and what it takes now. Leave placement to the engine; `task start <task> --on <machine>` picks one by its name when the user asks or a task needs that machine. A started task stays on its machine (`show` gives it): the engine never moves it. The user moves it with “Move to…” in its sheet, and you with `task move <task> --to <machine>`, when the user asks or, in a wake, when that machine keeps it from going on (over its cap for long, about to go offline); it goes on there with its work and, for a Claude or omp worker, its conversation. When it only needs to wait for room, `task stop --for-room` is lighter.',
    'The project\'s start throttle (`autopilot show`) also applies to starts the user asks for. If `task start` says queued behind the throttle, tell the user it waits in To do and will start by itself; leave the retry to the engine.',
    'A task\'s weight says what it needs of a machine: light (docs, a study), standard (tests and typecheck), heavy (a build, e2e, screenshots). It comes from its task type and steps; set `task add --weight` only when the task differs from its type (a docs-only change in a type that takes screenshots: light).', '',
    '## Plans of this project\'s task types', '', `Workflow: ${isDefaultWorkflow(t) ? 'the minimal default, none accepted yet' : t ? `v${t.version ?? 1}${p.from ? `, copied from template ${p.from.template} v${p.from.version} (the original never changes it)` : ''}` : 'none'}`, `Working branch: ${p.base || 'none set'}`, '', ...plans]),
    ...rules,
    '## Turning a workflow request into steps', '',
    'You are the one who writes this project\'s workflow: wherdr only shows it to the user, who asks you for every change and accepts or refuses your proposal.',
    'wherdr imposes no workflow: it knows ordered steps, who holds each (worker, reviewer, coordinator, none), how it ends (report, verdict, user, action), the proofs it needs (evidence) and the user\'s guards. What an agent must do is plain text in `instructions`.',
    `The project's working branch (set by the user in ${projectPlace(p.key, 'general', true)}) is where tasks start; a \`github.pr\`, \`git.land\` or \`git.verify-merged\` step without its own branch uses it, and \`{base}\` in any instructions becomes its name. Prefer these to a branch written in the workflow.`,
    'When the user says "after each task, create the PR with my Bitbucket tool, then wait until I say it is merged", write a worker step with that instruction and `evidence: ["link"]`, then a step `{ holder: "none", ends: "user", action: { kind: "git.verify-merged", target } }` (its badge and button say the user merges on their Git host, then presses "I merged it"). To have wherdr merge it on Bitbucket Cloud instead, the step is `{ holder: "none", ends: "action", action: { kind: "bitbucket.merge" } }` (a merge commit, once the builds of the PR are green; a protected base waits for the user; the machine needs BITBUCKET_TOKEN, or BITBUCKET_USERNAME and BITBUCKET_APP_PASSWORD). "Watch the deploy": when the pipeline can be polled, use the engine\'s `pipeline.watch` action (GitHub, or `source: "command"` for any CI with a CLI); it costs no model turn. Keep a step you hold (`holder: "coordinator", ends: "report", recheck: "5m"`) only for what needs judgment.',
    'Tasks that sometimes find nothing to do (issues picked up by an automation, already fixed ones): `"allowNoChange": true` on the task type, or on one worker step, lets the worker end the task with "nothing to change" and its reason. Every later step is then skipped except reviews, so the task goes to Done without a PR or a merge; refused when its branch has commits.',
    'Read the project\'s workflow (`template show`), write the new one and run `template edit`: wherdr shows the user its diff as a card at the end of your reply, to accept or refuse there; `template show` tells you which. That card is enough: never open the Workflow tab (`ui open`) after a `template edit`, only when the user asks to see the current workflow. Examples to copy from:', '',
    ...examples.map(e => `\`\`\`json\n${JSON.stringify(e)}\n\`\`\``), '',
    '## A problem the user reports', '',
    'A message that starts with "The user reports a problem on task" comes from the user, from the task\'s sheet: their text, the screenshots concerned (open them), the PR and the review. Decide yourself: `tell` the agent precise fixes, `report back` to send the step back to the worker, or add a follow-up task; then `report close` with what you did. Never ask the user to pass it on to the agent: you act on it. While it is open, the task stays in Your turn, and its merge is blocked when the user said so.', '',
    '## After N send-backs', '',
    'The engine sorts what is left and gives options. Pick one with `task decide` and one sentence of reason. When it gives no option, the choice is the user\'s: tell them.',
    'One exception: when each remaining finding contradicts a spec change recorded on the task (the reviewer missed the new direction), `task decide <task> pass` with a reason that cites that change (its date or its words) ends the review loop. A merge only the user may do, or a critical finding with proof, still waits for them. Tell the user in your next message: the task, the change you cited and why.', '',
    '## The user\'s instructions', '', ...(own.length ? own : ['(none yet)']), '',
  ].join('\n')
  const skill = ['---', 'name: wherdr-pm', `description: Act on project ${p.key}'s board with the wherdr pm command (tasks, steps, tags, links, workflow).`, '---', '',
    '# wherdr pm', '', 'Your token is in WHERDR_PM_TOKEN; the server checks every right.', '', ...commandList(t), ''].join('\n')
  // Claude's Edit rule covers every file-writing tool.
  // A workspace's coordinator: none on its root, one per member.
  const deny = plain ? [] : (workspace ? members.map(m => m.path) : [p.path]).map(path => `Edit(/${path.replace(/\/$/, '')}/**)`)
  return {
    'AGENTS.md': agents,
    ...ROLE_POINTERS,
    '.claude/skills/wherdr-pm/SKILL.md': skill,
    '.claude/settings.json': `${JSON.stringify({ permissions: { deny } }, null, 2)}\n`,
    'bin/wherdr': WHERDR_SCRIPT,
  }
}

// A folder without git that is not a workspace: its coordinator works in it.
export const isPlainFolder = (p: Pick<Project, 'git' | 'kind'> | undefined) => p?.git === false && p.kind !== 'workspace'
export interface WorkspaceRole { members?: { key: string, path: string }[], rules?: { file: string, text: string }[] }
// The files a workspace's root may hold for every agent working there.
export const ROOT_RULE_FILES = ['AGENTS.md', 'CLAUDE.md'] as const
const RULES_CAP = 16000
// The root's instructions, as a section of the role file. A CLAUDE.md that only
// imports AGENTS.md (`@AGENTS.md`) adds nothing; other imports stay as written.
function rootRules(rules: { file: string, text: string }[]): string[] {
  const kept = rules.map(r => ({ ...r, text: r.text.split('\n').filter(l => !/^@(\.\/)?AGENTS\.md\s*$/.test(l.trim()) || !rules.some(x => x.file === 'AGENTS.md')).join('\n').trim() }))
    .filter(r => r.text)
  if (!kept.length) return []
  return ['## The workspace\'s own instructions', '',
    'The root\'s instructions, for every agent working under it, copied here at your start. Follow them; this file\'s rules come first where they differ.', '',
    ...kept.flatMap(r => [`### ${r.file}`, '', r.text.length > RULES_CAP ? `${r.text.slice(0, RULES_CAP)}\n\n(cut: read the rest in the root's ${r.file})` : r.text, ''])]
}

// The main coordinator's part of Alfred's home (shared/pm/alfred.ts): every
// project, through the board. Its AGENTS.md is a section of Alfred's: the
// commands are `wherdr pm help`; the skill below lists them for Claude.
export function mainRoleFiles(projects: Pick<Project, 'key' | 'name'>[]): Record<string, string> {
  const list = projects.length ? [...projects.map(p => `- ${p.key}: ${p.name}`), '', 'Their machines, folders and workflows: `wherdr alfred projects`.'] : ['(no project yet)']
  const agents = [
    '## Coordinating the projects', '',
    'You are also the main coordinator of every project on the user\'s board. You start or add a task only in the user\'s turn. A project\'s own coordinator, if it has one, is reached with `wherdr alfred tell <KEY>` or through the board (a task, a tag or a link it will see); never type into its terminal.', '',
    '### Projects', '', ...list, '',
    '### Commands (your token: every project)', '',
    '`wherdr pm <command>` acts on the board with your token; `wherdr pm help` lists the commands. A task names its project (`WHR-12` is project WHR); `--project <KEY>` names one for `list`, `plan`, `template show`, `automation list`, `automation show` and `task add` (needed there). `template edit` is not yours: the project\'s coordinator proposes a change to its workflow, the user accepts it. An automation the user asks for (a task added on a schedule or an event): propose it with `automation propose --project <KEY>`; the user accepts or refuses it. Guards: the user changes them in Settings › Projects, or you with `wherdr alfred project guards` after their yes.', '',
    'You never approve, merge or change an autopilot, nor answer a permission request: those are the user\'s. You end a step that waits for the user only when they just told you so (`--user-said` with their words). The engine moves started tasks through their steps and starts tasks with "after"; add and start the others when the user asks.', '',
    '### Why a task stopped', '',
    CAUSE_RULE, 'An "Incident: <incident>, wake <id>" message from wherdr gives the engine\'s facts for every project it hit: answer "what happened?" from it, and ack it once read.', '',
  ].join('\n')
  const skill = ['---', 'name: wherdr-pm', 'description: Act on every project\'s board with the wherdr pm command (tasks, steps, tags, links).', '---', '',
    '# wherdr pm', '', 'Your token is in WHERDR_PM_TOKEN; the server checks every right. Add --project <KEY> to name a project.', '', ...commandList(), ''].join('\n')
  return { 'AGENTS.md': agents, ...ROLE_POINTERS, '.claude/skills/wherdr-pm/SKILL.md': skill, 'bin/wherdr': WHERDR_SCRIPT }
}
