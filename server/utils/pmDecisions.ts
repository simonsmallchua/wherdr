// What waits for the user's choice, and one grouped push every 30 s for what is
// new among it (server/plugins/pm.ts), instead of one per item. A tap opens Tasks to review.
import { decisionEvent, decisionsOf, decisionsPush, heldWaits, type DecisionsInput } from '../../shared/pm/decisions'
import { board } from './pmBoard'
import type { PmStore } from './pmStore'
import { dueFinishes, handedOver, resetTold, stillAsked } from './pmFinish'
import { pushSend } from './push'
import type { NotificationEvent } from '../../shared/notificationRules'
import { projectNotificationAllowed } from './notificationRules'
import { showIds } from '../../shared/pm/projectKey'
import { REVIEW_LINK } from '../../shared/appLinks'
import { coordinatorKey } from '../../shared/pm/workspace'
import { inHours } from '../../shared/pm/autopilot'

export const decisions = async (store: PmStore) => decisionsOf(await waiting(store))
async function waiting(store: PmStore, now = Date.now()): Promise<DecisionsInput> {
  if (!(await store.enabled())) return { cards: [], tasks: [], coordinators: [], wakes: [] }
  const [b, tasks, wakes, projects] = [await board(store), await store.tasks(), await store.wakes(), await store.projects()]
  const coordinators = await Promise.all(projects.map(async (p) => {
    const c = await store.coordinator(p.key)
    return { project: p.key, name: p.name, ...(p.coordinatorName ? { coordinatorName: p.coordinatorName } : {}), ...(c?.proposal ? { proposal: { at: c.proposal.at, ...(c.proposal.said ? { said: c.proposal.said } : {}) } } : {}) }
  }))
  // Who is woken for a question: a task's coordinator (its workspace's) with its autopilot on, running, in its hours (pmWakes.ts).
  const asks: string[] = []
  for (const p of projects) {
    const c = await store.coordinator(coordinatorKey(p.key, projects)), ap = c?.autopilot
    if (ap?.on && c?.terminal && inHours(ap.hours, new Date(now))) asks.push(p.key)
  }
  return { cards: b.cards, tasks, coordinators, wakes, asks, now }
}

// What was pushed already; null until the first tick, which only notes what
// waits (a restart does not push the same decisions again).
let told: Set<string> | null = null
// Among them, those a push named (a type may have been switched off, or on, since).
let pushed = new Set<string>()
type Notify = (p: { title: string, titleFr: string, body: string }, badge: number) => Promise<unknown>
const pushNotify: Notify = (p, badge) => pushSend({ ...p, tag: 'pm-decisions', url: `/${REVIEW_LINK}`, badge })

// allow: whether a project may notify of this type (a type switched off, a mute…): what it may not is left out of the push.
export async function decisionsTick(store: PmStore, notify: Notify = pushNotify, allow: (project: string, event: NotificationEvent) => Promise<boolean> = projectNotificationAllowed, now = Date.now()) {
  const input = await waiting(store, now), ds = decisionsOf(input)
  const ok = new Map<string, boolean>()
  const key = (d: typeof ds[number]) => `${decisionEvent(d)} ${d.project}`
  for (const d of ds) if (!ok.has(key(d))) ok.set(key(d), await allow(d.project, decisionEvent(d)).catch(() => false))
  const shown = ds.filter(d => ok.get(key(d)))
  // Told by a push of their own: a coordinator not answering (pmWakes.ts), a task that needs a person (pmNeedsHuman.ts).
  // The task only mirrors the earliest need. Each attempt can have reached a device independently.
  const person = new Set<string>()
  for (const t of await store.tasks()) {
    if (t.attempts) {
      for (const a of t.attempts.list) if (a.needsHuman?.told) person.add(`${t.id}.${a.key}`)
    } else if (t.needsHuman?.told) person.add(t.id)
  }
  const own = new Set(ds.filter(d => d.group === 'coordinator' || (d.group === 'agent' && person.has(d.attempt ? `${d.task}.${d.attempt}` : d.task!))).map(d => d.id))
  const p = told && decisionsPush(shown, new Set([...told, ...own]))
  // The first look takes what waits as told before the restart.
  const fresh = shown.filter(d => !told?.has(d.id) && !own.has(d.id))
  told = new Set(ds.map(d => d.id))
  // A push that reached no device told nothing.
  const sent = !p || await notify(showIds(await store.projects(), p), shown.length).catch(() => 0) !== 0
  if (!sent) fresh.length = 0
  pushed = new Set([...[...pushed].filter(id => told!.has(id)), ...fresh.map(d => d.id)])
  for (const d of fresh) if (d.task && d.group !== 'agent' && d.group !== 'overdue') handedOver(d.task, now)
  const by = ds.filter(d => pushed.has(d.id))
  stillAsked(new Set(by.flatMap(d => d.group === 'agent' ? d.task! : [])))
  // Told now, its agent's finish goes, even once the user has answered; to be told later, the finish waits to know.
  // Whatever the switches say now: they count once it shows.
  const later = new Set(heldWaits(input).map(c => c.id))
  for (const f of dueFinishes(now, new Set([...person, ...by.flatMap(d => d.task ?? [])]), later)) await f.send().catch(() => {})
  return p
}
export const resetDecisionsTold = () => { told = null; pushed = new Set(); resetTold() }
