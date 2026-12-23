// A worker that finds nothing to change says so with its wherdr.report label
// (`no-change: <why>`) instead of `done`, when its step or task type allows it
// ("allowNoChange": true). What follows its step is skipped, reviews apart: a
// reviewer checks the claim, and its send-back returns to the worker as usual.
// The task then ends in Done with that reason. Pure: steps.ts moves the task,
// server/utils/pmAdvance.ts reads the branch.
import { LABEL } from './run'
import type { Step } from './workflow'

// reason: the worker's one sentence; at: when it said it.
export interface NoChange { reason: string, at: number }
// What the worker claims. ahead: the commits its branch has over its base, when
// they could be counted; dirty: tracked files have uncommitted changes.
export interface NoChangeClaim { reason: string, ahead?: number, dirty?: true }

const PREFIX = 'no-change'
// A function: run.ts and this file import each other (steps.ts).
export const noChangeCmd = () => `hc label "$HC_TERMINAL_ID" "${LABEL.report}=${PREFIX}: <one sentence: why nothing needs to change>"`
// The line of the worker's instructions that says how, on a step that allows it.
export const noChangeLine = () =>
  `If you find that nothing needs to change (already done, no longer needed), commit nothing, put your evidence in your closing note and run this instead: \`${noChangeCmd()}\`. The task ends without a PR or a merge.`

export const isNoChange = (label: string | undefined) => !!label && /^no-change(?::|$)/.test(label)
// The reason given, on one line; undefined: none.
export const parseNoChange = (label: string) => label.slice(PREFIX.length + 1).replace(/\s+/g, ' ').trim().slice(0, 500) || undefined

// Why the claim is refused, as the worker is told; undefined: it stands.
export function noChangeRefusal(step: Pick<Step, 'id' | 'allowNoChange'>, c: NoChangeClaim): string | undefined {
  if (!step.allowNoChange) return `Refused: step "${step.id}" may not end with nothing to change (its workflow does not set allowNoChange). Do the step, or ask the user.`
  if (c.dirty) return 'Refused: you have uncommitted changes, so there is something to change. Commit them and report done, or undo them.'
  if (c.ahead === undefined) return 'Refused: your branch could not be compared with its base, so "nothing to change" cannot be checked. Try again, or report done.'
  if (c.ahead) return `Refused: your branch has ${c.ahead} commit${c.ahead > 1 ? 's' : ''} ahead of its base, so there is something to change. Report done, or remove ${c.ahead > 1 ? 'them' : 'it'} first if the work is not needed.`
}

// After a no-change report only the reviews still run.
export const skippedByNoChange = (s: Pick<Step, 'ends'>) => s.ends !== 'verdict'

// The task's log line and its card's status.
export const noChangeText = (n: Pick<NoChange, 'reason'>) => `nothing to change: ${n.reason}`

// What the reviewer is told: there is a claim to check, no diff.
export const noChangeReview = (n: NoChange) =>
  `The worker changed nothing and says why: "${n.reason}". There is no diff and no PR to review: check that claim against the task and the code (its evidence is in report.md, beside this file). If it holds, pass. If something does need to change, report it as a major finding with its proof: the task goes back to the worker.`
