// What waits for the user's choice, for the grouped push (one per new batch,
// it opens Tasks to review), the recommended answer first. Pure: the server
// (server/utils/pmDecisions.ts) gathers the cards, tasks, coordinators and wakes.
import type { NotificationEvent } from '../notificationRules'
import { askingAttempts, openAttempts, racing, type AttemptKey } from './attempts'
import type { Card } from './board'
import type { Task, WaitKind } from './run'
import type { Wake } from './wakes'
import { CHOICES, type Advice, type Choice } from './verdict'
import { stoppedText } from './stop'
import { turnText } from './refusal'
import { projectCoordinatorName } from './project'

// agent: a permission, question or login an agent waits on. arbitrate: the
// after-N rule hands a review to the user. proposal: a template change of the
// coordinator. step: a step that ends with the user's button (Merged), or an
// action that failed. overdue: a step over its timeout. coordinator: a wake
// it never acked. stopped: a task stopped by the user or the coordinator.
export const DECISION_GROUPS = ['agent', 'stopped', 'arbitrate', 'proposal', 'step', 'overdue', 'coordinator'] as const
export type DecisionGroup = typeof DECISION_GROUPS[number]

export interface Decision {
  id: string // stable while the same thing waits: the grouped push tells only new ones
  group: DecisionGroup
  project: string
  task?: string
  attempt?: AttemptKey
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

export interface DecisionsInput {
  cards: Card[]
  tasks: Pick<Task, 'id' | 'state' | 'waiting' | 'waitKind' | 'waitAt' | 'stopped' | 'attempts' | 'step'>[]
  coordinators: { project: string, name: string, coordinatorName?: string, proposal?: { at: number, said?: string } }[]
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

export function decisionsOf({ cards, tasks, coordinators, wakes, asks = [], now = Date.now() }: DecisionsInput): Decision[] {
  const out: Decision[] = []
  for (const c of cards) {
    const t = tasks.find(x => x.id === c.id)
    const base = { project: c.project, task: c.id, title: c.title, at: c.state?.since ?? 0, ...(c.terminal ? { terminal: c.terminal } : {}) }
    // Stopped: how to go on is the only thing asked.
    if (t?.stopped) { out.push({ ...base, id: `stopped:${c.id}:${t.stopped.at}`, group: 'stopped', text: stoppedText(t.stopped), at: t.stopped.at }); continue }
    // Each attempt that asks, by itself; and once, that all are over.
    if (t && racing(t)) {
      for (const { key, asks: a } of askingAttempts(t)) if (!heldBack({ waitKind: a!.kind, waitAt: a!.at }, asks.includes(c.project), now))
        out.push({ ...base, id: `agent:${c.id}.${key}:${a!.kind}:${a!.at}`, group: 'agent', attempt: key, kind: a!.kind, text: `Attempt ${key.toUpperCase()} ${a!.text}` })
      if (!openAttempts(t).length) out.push({ ...base, id: `attempts:${c.id}:${t.attempts!.list.map(a => a.run ?? '').join()}`, group: 'step', text: t.waiting?.split('\n')[0] ?? 'Its attempts are over', label: 'Open' })
      continue
    }
    if (t?.state === 'waiting' && t.waitKind && !heldBack(t, asks.includes(c.project), now))
      out.push({ ...base, id: `agent:${c.id}:${t.waitKind}`, group: 'agent', kind: t.waitKind, text: t.waiting?.split('\n')[0] || KIND_TEXT[t.waitKind] })
    const y = c.state?.yourTurn
    if (!y || c.state?.done) continue
    const id = `${y.reason}:${c.id}:${c.step}:${y.badge}`
    if (y.reason === 'rounds' && y.advice) {
      const { options, recommend } = adviceChoices(y.advice)
      out.push({ ...base, id, group: 'arbitrate', text: `${y.badge}: ${y.advice.why}`, options, ...(recommend ? { recommend } : {}) })
    } else if (y.reason === 'timeout') out.push({ ...base, id, group: 'overdue', text: y.badge, ...(c.userLabel ? { label: c.userLabel } : {}) })
    else {
      const text = turnText({ ...c, yourTurn: y.badge }) // none while the agent fixes a refused merge
      if (text) out.push({ ...base, id, group: 'step', text, label: c.userLabel || 'Try again', ...(y.reason === 'action' ? { failed: true as const } : {}) })
    }
  }
  for (const c of coordinators)
    if (c.proposal) out.push({ id: `proposal:${c.project}:${c.proposal.at}`, group: 'proposal', project: c.project, title: projectCoordinatorName(c), text: c.proposal.said ? `After your message: “${c.proposal.said}”` : 'Template change proposed', at: c.proposal.at })
  // A wake that got no answer, unless the coordinator acked a later one.
  for (const c of coordinators) {
    const mine = wakes.filter(w => w.coordinator === c.project).sort((a, b) => a.createdAt - b.createdAt)
    const last = mine.findLast(w => w.ended === 'unanswered')
    if (last && !mine.some(w => w.createdAt > last.createdAt && w.ackedAt))
      out.push({ id: `wake:${last.id}`, group: 'coordinator', project: c.project, title: projectCoordinatorName(c), text: `The coordinator did not answer wake ${last.id}: ${last.reasons[0]?.slice(0, 160) ?? ''}`, at: last.endedAt ?? last.createdAt })
  }
  const rank = (d: Decision) => DECISION_GROUPS.indexOf(d.group)
  return out.sort((a, b) => rank(a) - rank(b) || Number(!!b.recommend) - Number(!!a.recommend) || a.at - b.at)
}

// One push for what is new since the last one; null when nothing is new.
// The same tag replaces the previous push on the phone.
export function decisionsPush(ds: Decision[], told: Set<string>): { title: string, titleFr: string, body: string } | null {
  const fresh = ds.filter(d => !told.has(d.id))
  if (!fresh.length) return null
  const n = ds.length
  return {
    title: n === 1 ? '1 decision waits for you' : `${n} decisions wait for you`,
    titleFr: n === 1 ? '1 décision t’attend' : `${n} décisions t’attendent`,
    body: [...fresh.slice(0, 3).map(d => `${d.task ?? d.project}: ${d.text.slice(0, 80)}`), ...(fresh.length > 3 ? [`+${fresh.length - 3} more`] : [])].join('\n'),
  }
}
