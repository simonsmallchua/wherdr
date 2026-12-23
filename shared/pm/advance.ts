// After an agent's turn: what its end signal (its wherdr.report label) means
// for the step engine, what the engine tells the agent that holds the current
// step, and when a chained task starts or waits. Pure: server/utils/pmAdvance.ts
// reads the terminals and files, and carries the result out.
import type { Evidence } from './workflow'
import { LABEL, specText, type Run, type Task } from './run'
import { parseFindings, reviewText, sendBackText } from './verdict'
import { rereviewText } from './steps'
import { publicReviewSection } from './visibility'
import { earlierCommit, needsShots } from './shots'
import { recovering } from './incident'
import type { PlannedStep, StepEvent, StepState } from './steps'
import { blockedOnLine } from './park'
import { noChangeLine, noChangeReview, type NoChangeClaim } from './noChange'
import { needsHumanLine } from './needsHuman'
import { repliedAnswered } from './elsewhere'

// The agent's own end signal, typed in its terminal (hc sets HC_TERMINAL_ID).
export const DONE_CMD = `hc label "$HC_TERMINAL_ID" ${LABEL.report}=done`
const ASK_CMD = `hc label "$HC_TERMINAL_ID" ${LABEL.report}=blocked:question`

// The files of a task's run, beside its instructions file.
export const runFiles = (instructions: string) => {
  const dir = instructions.replace(/\/[^/]+$/, '')
  return { note: `${dir}/report.md`, before: `${dir}/report.before.md`, review: `${dir}/review.md`, verdict: `${dir}/verdict.json`, files: `${dir}/files.txt` }
}

// The report file holds one section per round: what the worker is told each time it gets a step back.
export const appendLine = (note: string) =>
  `Your report: keep ${note} as it is and add this round's section at its end, under its own heading (a link the step asks for goes on its first line).`

// A report file after a round, against its copy from before the round: the
// whole report, and the round's own section (this step's proofs come from it
// alone, an earlier link proves nothing). A worker that rewrote the file: the
// earlier report goes back on top (rewrote), never lost.
export function roundNote(note: string, before: string): { whole: string, fresh: string, rewrote?: true } {
  if (!before || note === before) return { whole: note || before, fresh: before ? '' : note }
  if (note.startsWith(before)) return { whole: note, fresh: note.slice(before.length).trim() }
  return { whole: note ? `${before}\n\n${note}` : before, fresh: note, rewrote: true }
}

// How a worker ends its step: the last section of its instructions file.
// noChange: its step may end with nothing to change.
export const doneSection = (note: string, noChange = false) => [
  '## When you are done', '',
  `Commit your work, write your closing note to ${note} (a link the step asks for goes on its first line; if the file already holds a report, keep it and add yours at its end, under its own heading), then run:`, '',
  `    ${DONE_CMD}`, '',
  ...(noChange ? [noChangeLine(), ''] : []),
  `If you need the user's answer to go on, ask in your last message, then run \`${ASK_CMD}\`.`, '',
  blockedOnLine(), '',
  needsHumanLine(), '',
]

// The reviewer's instructions file: the task, what to review, the workspace's
// instructions files and the context folders (ws: wsFilesSection, contextSection), how to answer.
export function reviewFile(task: Pick<Task, 'id' | 'title' | 'description' | 'specNotes'>, run: Pick<Run, 'worktree' | 'branch'>, text: string, verdict: string, publicRepo = false, ws: string[] = []) {
  return [
    `# Review of ${task.id}: ${task.title}`, '', specText(task), '',
    `The work is on branch ${run.branch}, in ${run.worktree}. Its changes: \`git diff $(git config branch.${run.branch}.wherdrstart)..HEAD\`.`,
    'Read and run what you need, but change nothing: no edit, no commit, no push.', '',
    '## Instructions', '', text, '',
    ...ws,
    ...(publicRepo ? publicReviewSection() : []),
    '## When you are done', '',
    `Write the verdict JSON (only the {"findings":[…]} object) to ${verdict}, then run:`, '', `    ${DONE_CMD}`, '',
  ].join('\n')
}

// What the engine read after a signal: the task's commit, the size of its
// diff, the worker's note (this round's section; whole: the report file with
// the earlier rounds, rewrote: to write back, roundNote) and the reviewer's verdict file.
// dirty: tracked files have uncommitted changes (git status --porcelain --untracked-files=no; a stray untracked file never blocks). branch: the worktree's checked-out one; work: its own commits and files since its fork from the base (Task.work).
export interface SignalRead { head?: string, diffLines?: number, note: string, whole?: string, rewrote?: true, verdict: string, branch?: string, work?: Work, dirty?: true }
export const READ_SEP = '--wherdr-read--'
export type Work = NonNullable<Task['work']>
export function parseRead(out: string, sep: string): SignalRead {
  // The engine trims the script's output: a clean worktree leaves the last separator with no newline after it.
  // sep is drawn at random for each read, so no file's content (a report's stray line) can split the sections.
  const [head = '', lines = '', note = '', verdict = '', branch = '', commits = '', numstat = '', before = '', status = ''] = out.split(new RegExp(`${sep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\n|$)`))
  const n = Number.parseInt(lines, 10)
  const files = numstat.split('\n').map(l => l.split('\t')).filter(c => c.length >= 3)
    .map(([a, d, ...p]) => ({ path: p.join('\t'), add: Number(a) || 0, del: Number(d) || 0 })).slice(0, 200)
  const r = roundNote(note.trim(), before.trim())
  return { ...(head.trim() ? { head: head.trim() } : {}), ...(Number.isFinite(n) ? { diffLines: n } : {}), note: r.fresh, ...(r.whole !== r.fresh ? { whole: r.whole } : {}), ...(r.rewrote ? { rewrote: r.rewrote } : {}), verdict: verdict.trim(), ...(branch.trim() ? { branch: branch.trim() } : {}),
    ...(commits.trim() ? { work: { commits: commits.trim(), files } } : {}), ...(status.trim() ? { dirty: true as const } : {}) }
}

// What the task keeps of an accepted report or verdict: its commits and files
// (with those a verdict read), and a worker's report as it arrived (Comments):
// every accepted one, an empty one too, so each keeps its own "done" line.
// Either closes the mark of the user's direct reply (Task.replied, pmReply.ts), which says what answered it.
export function signalKept(task: Task, step: string, ev: { kind: string }, read: SignalRead): Partial<Task> {
  const reviewed = ev.kind === 'verdict' ? read.work?.commits : task.work?.reviewed
  const report = ev.kind === 'report' ? [...(task.workReports ?? []), { step, text: read.note.slice(0, 8000) }].slice(-20) : undefined
  return { ...(read.work ? { work: { ...read.work, ...(reviewed ? { reviewed } : {}) } } : {}), ...(report ? { workReports: report } : {}), replied: repliedAnswered(task, ev.kind === 'verdict' ? 'verdict' : 'report') }
}

// The note gives the proofs a report needs: itself (the whole report file), and its first link
// (without the sentence's closing punctuation: 'PR: <url>.').
export function proofsOf(r: SignalRead): Partial<Record<Evidence, string>> {
  const link = /https?:\/\/[^\s)>\]]+/.exec(r.note)?.[0].replace(/[.,;:!?'"]+$/, '')
  return { ...(r.note ? { report: r.whole ?? r.note, 'proposed-tasks': r.note } : {}), ...(link ? { link } : {}), ...(r.head ? { commit: r.head } : {}) }
}

// The findings a worker's note contests: a line "Contested: id-1, id-2".
export const disputesOf = (note: string) =>
  [...new Set([...note.matchAll(/^[ \t]*contested:[ \t]*(.+)$/gim)].flatMap(m => m[1]!.split(/[,\s]+/).map(id => id.replace(/^[`'"]+|[`'".;]+$/g, '')).filter(Boolean)))]

// A run's "done" → the engine's event for the current step; what to fix, told
// to the agent (a verdict that does not parse); or nothing (not its step).
// noChange: the worker said there is nothing to change, instead of done.
export function signalEvent(step: PlannedStep | undefined, role: Run['role'], r: SignalRead, noChange?: NoChangeClaim): StepEvent | { fix: string } | undefined {
  if (!step || step.holder !== role) return
  if (role === 'worker' && step.ends === 'report' && r.dirty && !noChange) return { fix: `Commit your work, then run ${DONE_CMD} again` }
  if (role === 'worker' && step.ends === 'report') {
    const disputes = disputesOf(r.note)
    return { kind: 'report', from: 'worker', evidence: proofsOf(r), ...(disputes.length ? { disputes } : {}), ...(noChange ? { noChange: { ...noChange, ...(r.dirty ? { dirty: true as const } : {}) } } : {}) }
  }
  if (role !== 'reviewer' || step.ends !== 'verdict') return
  const findings = parseFindings(r.verdict || '(empty)')
  if ('error' in findings) return { fix: `${findings.error}: write {"findings":[…]} to the verdict file, then run ${DONE_CMD}` }
  return { kind: 'verdict', from: 'reviewer', findings, ...(r.diffLines !== undefined ? { diffLines: r.diffLines } : {}), ...(r.head ? { head: r.head } : {}) }
}

// The reviewer of a visual task gets the worker's screenshots of the result
// (file and the commit each shows) and flags a screen the spec or the user's
// note asks for that has none at the final commit.
export function shotsForReview(plan: PlannedStep[], s: StepState) {
  const work = plan.slice(0, s.at).findLast(p => p.holder === 'worker' && needsShots(p))
  if (!work) return ''
  const shots = s.shots?.[work.id]?.filter(x => x.phase === 'after') ?? [], head = s.shotsHead?.[work.id]
  const list = shots.map(x => `- ${x.file}: ${x.commit ? x.commit.slice(0, 7) : 'commit unknown'}${earlierCommit(x, head) ? ' (earlier commit)' : ''}`)
  return [`Screenshots of the result${head ? ` (final commit ${head.slice(0, 7)})` : ''}:`, ...(list.length ? list : ['- none']),
    'If the spec or the user\'s note asks for a screen that has no screenshot at the final commit, report it as a major finding.'].join('\n')
}

// What the agent that holds the current step is told, once per step start
// (`told`): undefined when nothing is due. The worker's first step is in its
// instructions file; a send-back gives what to fix, not the step again.
export function dueText(plan: PlannedStep[], s: StepState | undefined): { holder: 'worker' | 'reviewer', text: string } | undefined {
  const step = s?.started && !s.done ? plan[s.at] : undefined
  if (!step || s!.told === s!.since || (step.holder !== 'worker' && step.holder !== 'reviewer') || s!.yourTurn) return
  if (step.holder === 'reviewer') return { holder: 'reviewer', text: [s!.noChange && noChangeReview(s!.noChange), s!.rereview ? rereviewText(s!.rereview) : reviewText(step.text, s!.reviews?.[step.id]?.at(-1)), s!.noChange ? '' : shotsForReview(plan, s!)].filter(Boolean).join('\n\n') }
  const back = s!.backFrom ? s!.reviews?.[s!.backFrom]?.at(-1) : undefined
  const text = s!.fix ?? (back ? sendBackText(s!.backFrom!, back.findings) : step.text)
  return { holder: 'worker', text: [text, `When done: ${DONE_CMD}`, ...(step.allowNoChange ? [noChangeLine()] : [])].join('\n\n') }
}

// An engine action the advance pass runs at once. A merge the engine may do
// waits for its PR's checks (pmMechanic's merge move); a guarded one runs so
// its guard refuses it and hands it to the user's step. A watched pipeline is
// polled once its next poll is due, and so is a merge waiting for its checks
// or for GitHub to show a push (the user's approved merge too).
export const runsNow = (step: PlannedStep | undefined, s: StepState | undefined, now = Date.now()) =>
  !!step && !!s?.acting && (step.ends === 'action' || (!!s.watch && !!step.action)) && !(step.action?.kind === 'github.merge' && !step.guarded && !s.watch) && !(s.watch && s.watch.next > now)

// The tasks a task waits for: `after: A-1,A-2`.
export const afterIds = (t: Pick<Task, 'after'>) => (t.after ?? '').split(',').map(s => s.trim()).filter(Boolean)
// The tasks a task merges after: `mergeAfter: A-1,A-2` (mergeQueue.ts).
export const mergeAfterIds = (t: Pick<Task, 'mergeAfter'>) => afterIds({ after: t.mergeAfter })

// What every chain wait says: the engine knows which waits are its own.
export const CHAIN_WAIT = 'which this task starts after'

// Where a chained task stands: 'go' once all its tasks are done (merged, or
// their report finished); a reason to wait for the user when one failed or
// stopped; resumes: one the engine resumes after an incident (recovery.ts),
// waited for quietly; undefined while they still run. projects: the keys that
// exist; an open task of a project removed since waits for the user too.
export function chainState(task: Task, tasks: Task[], projects?: { key: string }[]): 'go' | { wait: string } | { resumes: string } | undefined {
  let open = false, resumes: string | undefined
  for (const id of afterIds(task)) {
    const t = tasks.find(x => x.id === id)
    if (!t) return { wait: `${id}, ${CHAIN_WAIT}, does not exist` }
    if (t.step?.abandoned) return { wait: `${id}, ${CHAIN_WAIT}, was abandoned` }
    if (t.step?.done) continue
    if (projects && !projects.some(p => p.key === t.project)) return { wait: `${id}, ${CHAIN_WAIT}, belongs to project ${t.project}, which was removed` }
    if (recovering(t)) { resumes ??= id; continue }
    // Stopped: waiting, not on an agent's question but on a failure.
    if (t.state === 'waiting' && !t.waitKind) return { wait: `${id}, ${CHAIN_WAIT}, stopped: ${t.waiting?.split('\n')[0] ?? ''}` }
    open = true
  }
  return resumes ? { resumes } : open ? undefined : 'go'
}
