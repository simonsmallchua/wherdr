// The Incident wake (WHR-187): once the engine's resumes after an incident
// settle, the coordinators get one wake with its facts: the cause and its
// evidence, what was resumed, what still waits and why, what needs someone.
// Pure: server/utils/pmRecovery.ts sends it, once per incident.
import { afterIds } from './advance'
import { racing } from './attempts'
import { CAUSE_TEXT, attemptWaits, escalated, recovering, type Incident } from './incident'
import type { Task, WaitKind } from './run'

// The rule every coordinator and Alfred follow before explaining a stop.
export const CAUSE_RULE = 'Never state a cause you did not read. Before you explain why a task stopped or agents are gone, run `wherdr pm incidents`, `wherdr pm autopilot show` and `wherdr pm read <task>`; if those facts do not decide, say the cause is unknown and what you checked.'

// The same incident is told within this time of being recorded, or never (an old one, before an update).
export const TELL_WITHIN_MS = 60 * 60_000

const WAIT_TEXT: Record<WaitKind, string> = { question: 'a question for the user', permission: 'a permission request', auth: 'a sign-in' }
const iso = (t: number) => new Date(t).toISOString()
const list = (xs: string[]) => xs.join('; ')

// Why a task of the incident still waits for the engine.
function waitWhy(t: Task, i: Incident, tasks: Task[]): string {
  const before = afterIds(t).filter(id => tasks.some(x => x.id === id && recovering(x)))
  if (before.length) return `waits for ${before.join(', ')} to resume first`
  if (t.held) return t.held
  if (t.recovery!.cause === 'offline') return `${t.recovery!.label} still offline`
  if (t.recovery!.cause === 'login') return `the login: /login once on ${t.recovery!.label}, then the engine restarts it`
  if (t.recovery!.cause === 'limit') {
    const until = i.evidence.find(e => e.startsWith(`${t.id} `))?.match(/resets at (\S+)/)?.[1]
    return `the account's limit${until ? ` until ${until}` : ', until its reading says it reset'}`
  }
  return 'its turn to resume'
}

// The wake's lines for one coordinator: the tasks of the projects it handles, or every one (projects undefined: Alfred).
export function incidentReasons(i: Incident, tasks: Task[], projects?: string[]): string[] {
  const mine = i.tasks.map(id => tasks.find(t => t.id === id)).filter((t): t is Task => !!t && (!projects || projects.includes(t.project)))
  const resumed: string[] = [], waits: string[] = [], you: string[] = [], user: string[] = [], done: string[] = []
  for (const t of mine) {
    if (t.step?.done) done.push(t.id)
    else if (racing(t)) for (const a of t.stopped ? [] : t.attempts!.list) {
      const who = `${t.id} attempt ${a.key.toUpperCase()}`
      if (attemptWaits(i, a)) waits.push(`${who} (${a.why ?? 'its turn to start'})`)
      else if (a.back?.id === i.id) resumed.push(who)
      else if (a.state === 'failed' && a.run && i.runs.includes(a.run)) user.push(`${who} (failed: ${a.why ?? 'its agent ended'})`)
    }
    else if (recovering(t) && t.recovery!.incident === i.id) waits.push(`${t.id} (${waitWhy(t, i, tasks)})`)
    else if (escalated(t)) you.push(`${t.id} (stopped again right after the engine resumed it: start it again once the cause is fixed, or tell the user)`)
    else if (t.state === 'waiting' && t.waitKind) user.push(`${t.id} (${WAIT_TEXT[t.waitKind]})`)
    else if (t.step?.yourTurn) user.push(`${t.id} (${t.step.yourTurn.badge})`)
    else if (t.state === 'waiting') user.push(`${t.id} (${t.waiting ?? 'waits'})`)
    else if (t.run && !i.runs.includes(t.run)) resumed.push(t.id)
    else waits.push(`${t.id} (${t.waiting ?? t.state})`)
  }
  return [
    `Incident ${i.id} on ${i.label} at ${iso(i.at)}: ${CAUSE_TEXT[i.cause]}. Evidence (read by the engine): ${list(i.evidence.slice(0, 6))}${i.evidence.length > 6 ? `; and ${i.evidence.length - 6} more (wherdr pm incidents)` : ''}.`,
    `Resumed: ${resumed.length ? resumed.join(', ') : 'none'}.`,
    ...(waits.length ? [`Still waits (the engine resumes it by itself): ${list(waits)}.`] : []),
    ...(you.length ? [`Needs you: ${list(you)}.`] : []),
    ...(user.length ? [`Needs the user: ${list(user)}.`] : []),
    ...(done.length ? [`Done meanwhile: ${done.join(', ')}.`] : []),
    `Tell the user this cause, as the engine found it, never another: ${CAUSE_RULE}`,
  ]
}

// The attempts' own pass has not looked at the agent this incident took yet (pmAttemptStart.ts): told after it did.
export const attemptsUnseen = (i: Incident, tasks: Task[]) =>
  tasks.some(t => i.tasks.includes(t.id) && racing(t) && !t.stopped && t.attempts!.list.some(a => (a.state === 'working' || a.state === 'asks') && !a.away && !!a.run && i.runs.includes(a.run)))

// Incidents to tell now: not told yet, recent, and no resume of theirs still under way (busy: in this tick).
export const toTell = (incidents: Incident[], busy: Set<string>, now: number) =>
  incidents.filter(i => !i.told && !busy.has(i.id) && now - i.at < TELL_WITHIN_MS)
