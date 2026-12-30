// What waits for the user's choice, the recommended answer first. The server
// (server/utils/pmDecisions.ts) gathers the cards, tasks, coordinators and wakes.
import { notificationCopy } from '../notificationCopy'
import type { NotificationEvent } from '../notificationRules'
import type { Card } from './board'
import type { Task, WaitKind } from './run'
import { outstandingWake, type Wake } from './wakes'
import { CHOICES, type Advice, type Choice } from './verdict'
import { stoppedText } from './stop'
import { turnText } from './refusal'
import { projectCoordinatorName } from './project'
import { waitsToMerge } from './steps'

// agent: a permission, question or login an agent waits on. arbitrate: the
// after-N rule hands a review to the user. proposal: a template change of the
// coordinator. step: a step that ends with the user's button (Merged), or an
// action that failed. overdue: a step over its timeout. coordinator: a wake
// it never acked. stopped: a task stopped by the user or the coordinator.
export const DECISION_GROUPS = ['agent', 'stopped', 'arbitrate', 'proposal', 'step', 'overdue', 'coordinator'] as const
export type DecisionGroup = typeof DECISION_GROUPS[number]

export interface Decision {
  id: string
  request?: string // persisted identity when the same kind of request can recur
  group: DecisionGroup
  project: string
  task?: string
  title: string // the task's title, or the project's name
  text: string // what is asked
  kind?: WaitKind
  terminal?: string // the agent to answer in
  options?: Choice[] // arbitrate: recommended first
  recommend?: Choice
  label?: string // step, or an overdue step that waits for the user: its button
  failed?: true // step: an action that failed
  at: number
}
// The notification type of each (shared/notificationRules.ts).
export const decisionEvent = (d: Pick<Decision, 'group' | 'failed'>): NotificationEvent =>
  d.group === 'agent' || d.group === 'proposal' ? 'ask' : d.group === 'arbitrate' || (d.group === 'step' && !d.failed) ? 'review' : 'stuck'

// No display text in a key: renames and reformatting do not change the request.
export const decisionOccurrence = (d: Pick<Decision, 'id' | 'at' | 'request'>) => JSON.stringify([d.id, d.request ?? d.at])

const proposalIdentity = (project: string, at: number) => ({ id: `proposal:${project}:${at}`, at })
type WakeIdentity = Pick<Wake, 'id' | 'endedAt' | 'createdAt'>
const wakeIdentity = (w: WakeIdentity) => ({ id: `wake:${w.id}`, at: w.endedAt ?? w.createdAt })
export const proposalDecisionOccurrence = (project: string, at: number) => decisionOccurrence(proposalIdentity(project, at))
export const wakeDecisionOccurrence = (w: WakeIdentity) => decisionOccurrence(wakeIdentity(w))

type DecisionTask = Pick<Task, 'id' | 'state' | 'waiting' | 'waitKind' | 'waitAt' | 'stopped' | 'archived' | 'decisionRequests'>

export interface DecisionsInput {
  cards: Card[]
  tasks: DecisionTask[]
  coordinators: { project: string, name: string, coordinatorName?: string, proposal?: { at: number, summary?: string } }[]
  wakes: Wake[]
  asks?: string[] // the projects whose coordinator is woken for an agent's question (its autopilot on, running, in its hours)
  now?: number
}

// An agent's wait shows only once it needs the user: a permission (always
// theirs) once it has lasted HOLD.permission, so one that goes by itself never
// alerts; a question its coordinator is woken for once that coordinator has
// not answered it in HOLD.question (an answer clears the wait). The coordinator's
// own view (pm list, its wake) shows every wait at once.
export const HOLD = { permission: 20_000, question: 3 * 60_000 } as const
const heldBack = (t: Pick<Task, 'waitKind' | 'waitAt'>, woken: boolean, now: number) =>
  t.waitKind === 'permission' || (t.waitKind === 'question' && woken) ? now - (t.waitAt ?? 0) < HOLD[t.waitKind] : false

// The tasks whose agent's wait is held back now: it is told later, or goes by itself.
export const heldWaits = ({ cards, tasks, asks = [], now = Date.now() }: DecisionsInput): Card[] => cards.filter((c) => {
  const t = tasks.find(x => x.id === c.id)
  return t?.state === 'waiting' && !t.stopped && !!t.waitKind && heldBack(t, asks.includes(c.project), now)
})

// The choices offered on an advice, recommended first: the coordinator's
// options when it has some, else any choice (the user may choose any).
export function adviceChoices(a: Advice): { options: Choice[], recommend?: Choice } {
  const options = a.options.length ? [...a.options] : [...CHOICES]
  const recommend = (options as string[]).includes(a.outcome) ? a.outcome as Choice : a.options.length === 1 ? a.options[0] : undefined
  return recommend ? { options: [recommend, ...options.filter(o => o !== recommend)], recommend } : { options }
}

const KIND_TEXT: Record<WaitKind, string> = { permission: 'Asks for a permission', question: 'Asks a question', auth: 'Needs its login again' }

export function taskDecisions(c: Card, t?: DecisionTask): Decision[] {
  if (t?.archived !== undefined || c.state?.done) return []
  const base = { project: c.project, task: c.id, title: c.title, at: c.state?.since ?? 0, ...(c.terminal ? { terminal: c.terminal } : {}) }
  // Stopped: how to go on is the only thing asked.
  if (t?.stopped) return [{ ...base, id: `stopped:${c.id}`, group: 'stopped', text: stoppedText(t.stopped), at: t.stopped.at }]
  const out: Decision[] = []
  if (t?.state === 'waiting' && t.waitKind)
    out.push({ ...base, id: `agent:${c.id}:${t.waitKind}`, request: t.decisionRequests?.agent, group: 'agent', kind: t.waitKind, text: t.waiting?.split('\n')[0] || KIND_TEXT[t.waitKind] })
  const y = c.state?.yourTurn
  if (!y) return out
  const step = { ...base, id: `${y.reason}:${c.id}:${c.step}`, request: t?.decisionRequests?.step }
  if (y.reason === 'rounds' && y.advice) {
    const { options, recommend } = adviceChoices(y.advice)
    out.push({ ...step, group: 'arbitrate', text: `${y.badge}: ${y.advice.why}`, options, ...(recommend ? { recommend } : {}) })
  } else if (y.reason === 'timeout') out.push({ ...step, group: 'overdue', text: y.badge, ...(c.userLabel ? { label: c.userLabel } : {}) })
  else {
    const text = turnText({ ...c, yourTurn: y.badge }) // none while the agent fixes a refused merge
    if (text) out.push({ ...step, group: 'step', text, label: c.userLabel || 'Try again', ...(y.reason === 'action' ? { failed: true as const } : {}) })
  }
  return out
}

export function decisionsOf({ cards, tasks, coordinators, wakes, asks = [], now = Date.now() }: DecisionsInput, includeHeld = false): Decision[] {
  const byTask = new Map(tasks.map(t => [t.id, t]))
  const out = cards.flatMap((c) => {
    const task = byTask.get(c.id)
    const items = taskDecisions(c, task)
    return !includeHeld && task && items[0]?.group === 'agent' && heldBack(task, asks.includes(c.project), now) ? items.slice(1) : items
  })
  for (const c of coordinators)
    if (c.proposal) out.push({ ...proposalIdentity(c.project, c.proposal.at), group: 'proposal', project: c.project, title: projectCoordinatorName(c), text: c.proposal.summary || 'Workflow change proposed' })
  for (const c of coordinators) {
    const last = outstandingWake(wakes, c.project)
    if (last)
      out.push({ ...wakeIdentity(last), group: 'coordinator', project: c.project, title: projectCoordinatorName(c), text: `The coordinator did not answer wake ${last.id}: ${last.reasons[0]?.slice(0, 160) ?? ''}` })
  }
  const rank = (d: Decision) => DECISION_GROUPS.indexOf(d.group)
  return out.sort((a, b) => rank(a) - rank(b) || Number(!!b.recommend) - Number(!!a.recommend) || a.at - b.at)
}

// Count copy is only for silently reconciling already-issued grouped alerts.
export function decisionPushTitle(count: number, lang: 'en' | 'fr'): string {
  if (lang === 'fr') return count === 1 ? '1 décision t’attend' : `${count} décisions t’attendent`
  return count === 1 ? '1 decision waits for you' : `${count} decisions wait for you`
}

export function decisionPush(d: Decision, card?: Card) {
  const subject = d.task ? card?.shown || d.task : d.title
  const step = card?.state ? card.plan[card.state.at] : undefined
  const turn = card?.state?.yourTurn
  const stepName = card?.step?.replace(/[-_]/g, ' ').replace(/^./, first => first.toUpperCase())
  switch (d.group) {
    case 'agent': {
      if (d.kind === 'permission') {
        // This base only has the core's textual Bash/Shell command, not the
        // structured #1410 prompt. Never substitute an arbitrary status line.
        const command = /^approve (?:bash|shell):\s*(.+)$/i.exec(d.text)?.[1]
        return notificationCopy('permission', subject, command, d.title)
      }
      if (d.kind === 'auth') return notificationCopy('login', subject, undefined, d.title)
      const waiting = d.text.replace(/^(?:The agent )?asks a question:\s*/i, '')
      const full = card?.asks?.full
      return notificationCopy('ask', subject, full && waiting.includes('?') ? `${full}\n${waiting}` : full || waiting, d.title)
    }
    case 'proposal': return notificationCopy('proposal', subject, undefined, d.text)
    case 'arbitrate': return notificationCopy('arbitrate', subject, undefined, turn?.advice?.why ?? d.text)
    case 'stopped': return notificationCopy('stopped', subject, undefined, d.text)
    case 'overdue': {
      const action = stepName ?? step?.badge
      return notificationCopy('overdue', subject, action ? `${action} is taking too long` : undefined, d.title)
    }
    case 'coordinator': return notificationCopy('unanswered', subject, undefined, d.text)
    case 'step': {
      const merge = waitsToMerge(step) || step?.action?.kind === 'git.verify-merged' || /^(?:I )?merge(?:d)?(?: it)?$/i.test(d.label ?? '')
      if (d.failed) {
        const action = merge ? 'Merge' : stepName || (d.label === 'Try again' ? undefined : d.label)
        return notificationCopy('failed', subject, action ? `${action} failed, try again?` : undefined, turn?.error ?? d.text)
      }
      if (card?.state?.lookAgain) return notificationCopy('review', subject, 'Review new screenshots', d.title)
      const screenshots = /screenshots/i.test(d.text) ||
        (merge && Object.values(card?.state?.shots ?? {}).some(shots => shots.some(s => s.phase === 'after')))
      return notificationCopy('review', subject, screenshots ? 'Review screenshots' : merge ? 'Ready to merge' : d.label, d.title)
    }
  }
}
