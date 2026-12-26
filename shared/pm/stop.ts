// Stopping a task and taking it up again. A stop ends the agent that holds the
// step and keeps the worktree, the branch and the work; the task waits for
// the user, with who stopped it and why. Pure: server/utils/pmStop.ts ends the
// agents and saves the task.
import type { Task } from './run'
import { afterIds, dueText, mergeAfterIds } from './advance'
import { movingRefusal } from './move'
import { racingRefusal } from './attempts'
import type { PlannedStep, StepState } from './steps'

export interface Stopped { by: string, why: string, at: number }

// continue: the current step's agent again, same worktree, with a handover
// note. as-is: on to the next step (the review). archive: the task ends, its
// worktree removed, its branch kept.
export const RESUMES = ['continue', 'as-is', 'archive'] as const
export type Resume = typeof RESUMES[number]

// Who asks: the user, or the coordinator in a turn of the user or in a wake.
export type Stopper = { who: 'user' } | { who: 'coordinator', wake: boolean }

// The autopilot's own tasks: started or added by the coordinator in a wake.
const autopilots = (t: Task) => !!t.autopilot

// Why the task may not be stopped now, or undefined. In a wake, the
// coordinator stops only its autopilot's own tasks.
export function stopRefusal(task: Task, by: Stopper): string | undefined {
  if (task.step?.done) return `${task.id} is done`
  const moving = movingRefusal(task)
  if (moving) return moving
  if (task.stopped) return `${task.id} is already stopped`
  if (task.state === 'todo' || !task.step?.started) return `${task.id} has not started`
  if (by.who === 'coordinator' && by.wake && !autopilots(task)) return `In a wake, you stop only the tasks your autopilot started: ${task.id} is the user's`
}

export const stoppedText = (s: Stopped) => `Stopped by ${s.by}: ${s.why}`

// The task once stopped: waiting for the user, on no agent's question.
export const stoppedTask = (task: Task, s: Stopped): Task =>
  ({ ...task, state: 'waiting', waiting: stoppedText(s), waitKind: undefined, stopped: s })

// The step of an archived task: done, no longer acting nor waiting for the user.
export const archivedStep = (s: StepState): StepState =>
  ({ ...s, done: true, abandoned: true, noChange: undefined, acting: undefined, yourTurn: undefined })

// A done task still marked as the user's turn (archived before archivedStep):
// the same task without it, or undefined when there is nothing to repair.
export const doneTurnRepair = (task: Task): Task | undefined =>
  task.step?.done && (task.step.yourTurn || task.step.acting || task.state === 'waiting')
    ? { ...task, state: task.state === 'waiting' ? 'working' : task.state, waiting: undefined, waitKind: undefined, step: { ...task.step, acting: undefined, yourTurn: undefined } }
    : undefined

// A stored step missing its proofs or rounds maps (an incomplete record): the
// same task with them empty, or undefined when there is nothing to repair.
export const stepShapeRepair = (task: Task): Task | undefined =>
  task.step && (!task.step.proofs || !task.step.rounds)
    ? { ...task, step: { ...task.step, proofs: task.step.proofs ?? {}, rounds: task.step.rounds ?? {} } }
    : undefined

// Why the task may not be taken up that way, or undefined. The coordinator
// only continues (its `task start`), and in a wake only its autopilot's tasks.
export function resumeRefusal(task: Task, how: Resume, by: Stopper, step: PlannedStep | undefined): string | undefined {
  const moving = movingRefusal(task) ?? (how === 'archive' ? undefined : racingRefusal(task))
  if (moving) return moving
  // Paused for room (park.ts): continued now, past its machine's cap.
  if (!task.stopped) return task.parked?.room && how === 'continue' ? undefined : `${task.id} is not stopped`
  if (!RESUMES.includes(how)) return `How to go on: ${RESUMES.join(', ')}`
  if (by.who === 'coordinator' && how !== 'continue') return 'Taking a stopped task as it is, or archiving it, is the user\'s'
  if (by.who === 'coordinator' && by.wake && (!autopilots(task) || task.stopped.by === 'the user')) return `${task.id} was stopped by ${task.stopped.by}: going on is the user's call`
  if (how === 'as-is' && !step?.ends) return 'This step has no end to skip'
}

// task edit --agent/--model on a started task: only one stopped at its worker's
// step (its next start runs the new agent, in a new conversation), never while it works.
export function agentChangeRefusal(task: Task, holder: string | undefined): string | undefined {
  if (task.step?.done) return `${task.id} is done`
  const moving = movingRefusal(task)
  if (moving) return moving
  if (task.state === 'working' || !task.stopped) return `${task.id} has started and is not stopped: stop it first, then change its agents`
  if (holder !== 'worker') return `${task.id} is stopped at a step its worker does not hold: its agents change only at the worker's step`
}

// The note a continued worker reads first: why it stopped, where the work is,
// and what its step asks now (a send-back's findings, or the step's text).
// earlier: the agent that left it (another one now when the task's agents changed).
export function handoverText(task: Task, plan: PlannedStep[], branch: string, earlier?: { program: string, model: string }): string {
  const s = task.step!, st = task.stopped!
  const due = dueText(plan, { ...s, told: undefined, yourTurn: undefined })
  const log = (task.log ?? []).slice(-5).map(e => `- ${new Date(e.at).toISOString().slice(0, 16)} ${e.by}: ${e.text.split('\n')[0]!.slice(0, 200)}`)
  return [
    '## Handover', '',
    `An earlier agent${earlier ? ` (${earlier.program}, ${earlier.model})` : ''} worked on this task and was stopped by ${st.by}: ${st.why}`,
    ...(earlier ? ['Its conversation is not yours to take up: what it did is in the worktree and the task\'s log.'] : []),
    'Its work is in this worktree as it left it: read `git status` and '
    + `\`git log $(git config branch.${branch}.wherdrstart)..HEAD\` before you change anything.`, '',
    ...(log.length ? ['The task\'s last log lines:', ...log, ''] : []),
    ...(due?.holder === 'worker' ? [`Your step now (${plan[s.at]!.id}):`, '', due.text.replace(/\n\nWhen done: .*$/s, ''), ''] : []),
  ].join('\n')
}

// The first message of a stopped worker's conversation, taken up again: its instructions
// file was written again, with its step now and any spec change since.
export const continueText = (task: Pick<Task, 'stopped'>, instructions: string) =>
  `This task was stopped by ${task.stopped!.by}: ${task.stopped!.why}\nIt goes on now. Read ${instructions} again (what your step asks now, and any change since), check git status, then go on where you left it.`

// The first message of an ended worker's conversation, taken up again for a step or a message:
// the handover note is in its instructions file, with its step now.
export const revivedText = (why: string, instructions: string) =>
  `Your agent had ended, and the engine started it again: ${why}. Read the Handover section at the end of ${instructions} (where the work stands, and what your step asks now when it is yours) and check git status.`

// Not started: no step, no agent ever ran, and no worktree yet (its machine is
// recorded once its worktree is made), so no branch either. Only such a task can
// be removed; a started one is stopped, then archived. A start that failed before
// that (waiting, its error shown) leaves it so: it may be removed or started again.
export const notStarted = (task: Task, runs: { task: string }[]) =>
  task.state !== 'working' && task.machine === undefined && !task.run && !task.step?.started && !task.stopped && !runs.some(r => r.task === task.id)

// Why the task may not be removed, or undefined. In a wake, the coordinator
// removes only a task its autopilot added. A task others wait for (after) is
// refused, naming them: their chain is the user's or the coordinator's to fix first.
export function removeRefusal(task: Task, runs: { task: string }[], tasks: Task[], by: Stopper): string | undefined {
  if (!notStarted(task, runs)) return `${task.id} has started: stop it, then archive it`
  if (by.who === 'coordinator' && by.wake && !autopilots(task)) return `In a wake, you remove only the tasks your autopilot added: ${task.id} is the user's`
  const waiting = tasks.filter(t => t.id !== task.id && !t.step?.done && [...afterIds(t), ...mergeAfterIds(t)].includes(task.id))
  if (waiting.length) return `${waiting.map(t => t.id).join(', ')} wait${waiting.length > 1 ? '' : 's'} for ${task.id} (after): remove ${waiting.length > 1 ? 'them' : 'it'} first`
}
