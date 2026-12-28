// What waits for the user's choice, and one grouped push every 30 s for what is
// new among it (server/plugins/pm.ts), instead of one per item. A tap opens Tasks to review.
import { createHash } from 'node:crypto'
import { decisionEvent, decisionsOf, decisionsPush, heldWaits, type Decision, type DecisionsInput } from '../../shared/pm/decisions'
import type { Project } from '../../shared/pm/project'
import type { TraySummary } from '../../shared/pushTray'
import { decisionBoard } from './pmBoard'
import type { PmStore, PmTrayReads } from './pmStore'
import { dueFinishes, handedOver, resetTold, stillAsked } from './pmFinish'
import { pushSend } from './push'
import type { NotificationEvent } from '../../shared/notificationRules'
import { projectNotificationAllowed } from './notificationRules'
import { showIds } from '../../shared/pm/projectKey'
import { REVIEW_LINK } from '../../shared/appLinks'
import { coordinatorKey } from '../../shared/pm/workspace'
import { inHours } from '../../shared/pm/autopilot'

async function waiting(store: PmTrayReads, now = Date.now()) {
  if (!(await store.enabled())) return null
  const [{ cards, tasks, projects }, wakes] = await Promise.all([decisionBoard(store), store.wakes()])
  const records = new Map(await Promise.all(projects.map(async p => [p.key, await store.coordinator(p.key)] as const)))
  const coordinators = projects.map(p => {
    const c = records.get(p.key)
    return { project: p.key, name: p.name, ...(p.coordinatorName ? { coordinatorName: p.coordinatorName } : {}), ...(c?.proposal ? { proposal: { at: c.proposal.at, ...(c.proposal.said ? { said: c.proposal.said } : {}) } } : {}) }
  })
  // A question wakes the task's coordinator (its workspace's), with autopilot on, running, in its hours.
  const asks: string[] = [], at = new Date(now)
  for (const p of projects) {
    const c = records.get(coordinatorKey(p.key, projects)), ap = c?.autopilot
    if (ap?.on && c?.terminal && inHours(ap.hours, at)) asks.push(p.key)
  }
  return { projects, input: { cards, tasks, coordinators, wakes, asks, now } satisfies DecisionsInput }
}

export async function decisions(store: PmStore) {
  const snapshot = await store.readWorkflowSnapshot(waiting)
  return snapshot ? decisionsOf(snapshot.input) : []
}

// Include display changes and stored identities. Transport blinds the
// fingerprint per subscription before exposing it.
export function decisionSummary(items: Decision[]) {
  return { count: items.length, revision: createHash('sha256').update(JSON.stringify(items)).digest('base64url') }
}

function displayed(items: Decision[], projects: Project[]) {
  const formatted = showIds(projects, items)
  return formatted === items ? items : formatted.map((d, i) => ({ ...d, id: items[i]!.id }))
}

type Allow = (project: string, event: NotificationEvent) => Promise<boolean>
async function allowedDecisions(items: Decision[], allow: Allow) {
  const allowed = new Map<string, boolean>(), shown: Decision[] = []
  for (const d of items) {
    const event = decisionEvent(d), key = `${event} ${d.project}`
    let ok = allowed.get(key)
    if (ok === undefined) { ok = await allow(d.project, event); allowed.set(key, ok) }
    if (ok) shown.push(d)
  }
  return shown
}

export async function trayDecisions(store: PmTrayReads) {
  const snapshot = await waiting(store)
  if (!snapshot) return []
  const shown = await allowedDecisions(decisionsOf(snapshot.input), (project, event) => projectNotificationAllowed(project, event, true))
  return displayed(shown, snapshot.projects)
}

// What was pushed already; null until the first tick, which only notes what
// waits (a restart does not push the same decisions again).
let told: Set<string> | null = null
// Among them, those a push named (a type may have been switched off, or on, since).
let pushed = new Set<string>()
type Notify = (p: { title: string, titleFr: string, body: string }, badge: number, summary: TraySummary) => Promise<unknown>
const pushNotify: Notify = (p, badge, summary) => pushSend({ ...p, tag: 'pm-decisions', url: `/${REVIEW_LINK}`, badge, source: { kind: 'decisions' }, summary })

// allow: whether a project may notify of this type (a type switched off, a mute…): what it may not is left out of the push.
export async function decisionsTick(store: PmStore, notify: Notify = pushNotify, allow: Allow = projectNotificationAllowed, now = Date.now()) {
  const snapshot = await store.readWorkflowSnapshot(read => waiting(read, now)), ds = snapshot ? decisionsOf(snapshot.input) : []
  const shown = await allowedDecisions(ds, (project, event) => allow(project, event).catch(() => false))
  // Told by a push of their own: a coordinator not answering (pmWakes.ts), a task that needs a person (pmNeedsHuman.ts).
  // Read the latest person alerts, which can be sent while the decisions are being filtered.
  const person = new Set((await store.tasks()).filter(t => t.needsHuman?.told).map(t => t.id))
  const own = new Set(ds.filter(d => d.group === 'coordinator' || (d.group === 'agent' && person.has(d.task!))).map(d => d.id))
  const p = told && decisionsPush(shown, new Set([...told, ...own]))
  // The first look takes what waits as told before the restart.
  const fresh = shown.filter(d => !told?.has(d.id) && !own.has(d.id))
  told = new Set(ds.map(d => d.id))
  // A push that reached no device told nothing.
  const sent = !p || await notify(showIds(snapshot!.projects, p), shown.length, decisionSummary(displayed(shown, snapshot!.projects))).catch(() => 0) !== 0
  if (!sent) fresh.length = 0
  pushed = new Set([...[...pushed].filter(id => told!.has(id)), ...fresh.map(d => d.id)])
  for (const d of fresh) if (d.task && d.group !== 'agent' && d.group !== 'overdue') handedOver(d.task, now)
  const by = ds.filter(d => pushed.has(d.id))
  stillAsked(new Set(by.flatMap(d => d.group === 'agent' ? d.task! : [])))
  // Told now, its agent's finish goes, even once the user has answered; to be told later, the finish waits to know.
  // Whatever the switches say now: they count once it shows.
  const later = new Set(snapshot ? heldWaits(snapshot.input).map(c => c.id) : [])
  for (const f of dueFinishes(now, new Set([...person, ...by.flatMap(d => d.task ?? [])]), later)) await f.send().catch(() => {})
  return p
}
export const resetDecisionsTold = () => { told = null; pushed = new Set(); resetTold() }
