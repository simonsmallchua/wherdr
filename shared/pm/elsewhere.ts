// What the user did on a task elsewhere than through its coordinators (server/utils/pmReply.ts): answered its
// agent directly, from its conversation ('reply'), pressed its step's button ('step') or marked it done ('done').
// Kept per coordinator (and Alfred), in its own file apart from its record (pmStore.ts updateReplies),
// until a wake has said it: each entry has its own id, and a
// wake removes only the ids it sent (pmWakes.ts), so one recorded during a wake, or cut by the
// wake's cap, waits for the next one. A step or a done stays too in the record's `elsewhere`, for the
// cards that ask about that task (answeredElsewhere); a reply never answers one.
import type { AttemptKey } from './attempts'

export type ElsewhereWhat = 'reply' | 'step' | 'done'
export interface Elsewhere {
  id: string, task: string, shown: string, at: number, what: ElsewhereWhat
  role?: 'worker' | 'reviewer', said?: string // a reply: the agent it went to and what it said
  attempt?: AttemptKey // a reply: to the agent of that attempt
  woken?: true // a reply the task's coordinator got in its own Reply wake: no ordinary wake says it again, the next one drops it
}
// Intended caps: a coordinator hears at most the last 50 entries of the last 7 days; older ones stay in the task's log only.
export const ELSEWHERE_KEPT = 50
export const ELSEWHERE_MAX_AGE = 7 * 24 * 3_600_000

// The list with `e` added, the oldest ones past the cap and those past the age dropped.
export function recordElsewhere(list: Elsewhere[], e: Elsewhere, now: number): Elsewhere[] {
  return [...list, e].filter(x => now - x.at <= ELSEWHERE_MAX_AGE).slice(-ELSEWHERE_KEPT)
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const mentions = (text: string, id: string) => !!id && new RegExp(`(?<![\\w-])${esc(id)}(?![\\w-])`).test(text)

// The step button or Mark done entry about a task the card's message names (its shown or stored id, a
// whole word, case kept) that came after the message; the newest one. A reply to the task's agent never
// answers a card: only the user's own pick or message in the card's chat does.
export function answeredElsewhere(list: readonly Elsewhere[], card: { text: string, at: number }): Elsewhere | undefined {
  return list.findLast(e => e.what !== 'reply' && e.at > card.at && (mentions(card.text, e.shown) || mentions(card.text, e.task)))
}

// What a coordinator's next wake says of an entry (hhmm: its time, in UTC).
export function noticeText(e: Elsewhere, hhmm: string): string {
  if (e.what === 'step') return `User acted on ${e.shown}'s step themselves at ${hhmm} UTC`
  if (e.what === 'done') return `User marked ${e.shown} done at ${hhmm} UTC`
  return `User replied directly to ${e.shown}'s ${e.attempt ? `attempt ${e.attempt.toUpperCase()}` : e.role} at ${hhmm} UTC: ${e.said}`
}

// The reply shown on the task until its agent reports, gives a verdict or asks a question: the engine then
// closes the mark, saying which (answered: signalKept in advance.ts, pmMechanic.ts), and the coordinator
// hears the agent's answer in a Reply wake that drops it (pmReply.ts answerWake).
export type Answered = 'report' | 'verdict' | 'question'
export interface RepliedMark { at: number, role: 'worker' | 'reviewer', said: string, answered?: Answered }
export const repliedOpen = (t: { replied?: RepliedMark }): Pick<RepliedMark, 'at' | 'role' | 'said'> | undefined =>
  t.replied && !t.replied.answered ? { at: t.replied.at, role: t.replied.role, said: t.replied.said } : undefined
// The mark closed by the agent's answer (the first one: a mark already closed keeps its own).
export const repliedAnswered = (t: { replied?: RepliedMark }, answered: Answered): RepliedMark | undefined =>
  t.replied && !t.replied.answered ? { ...t.replied, answered } : t.replied
