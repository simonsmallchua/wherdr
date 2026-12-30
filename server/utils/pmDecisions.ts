// What waits for the user's choice, with one push for each new occurrence.
import { createHash } from 'node:crypto'
import { decisionEvent, decisionOccurrence, decisionPush, decisionsOf, heldWaits, type Decision, type DecisionsInput } from '../../shared/pm/decisions'
import type { Project } from '../../shared/pm/project'
import type { TraySummary } from '../../shared/pushTray'
import { decisionBoard } from './pmBoard'
import type { PmStore, PmTrayReads } from './pmStore'
import { dueFinishes, handedOver, resetTold, stillAsked } from './pmFinish'
import { pushSend, type PushPayload } from './push'
import type { NotificationEvent } from '../../shared/notificationRules'
import { projectNotificationAllowed } from './notificationRules'
import { showIds } from '../../shared/pm/projectKey'
import { boardLink, projectLink } from '../../shared/appLinks'
import { coordinatorKey } from '../../shared/pm/workspace'
import { inHours } from '../../shared/pm/autopilot'
import { changeHeadline } from '../../shared/pm/workflowChanges'

async function waiting(store: PmTrayReads, now = Date.now()) {
  if (!(await store.enabled())) return null
  const [{ cards, tasks, projects }, wakes] = await Promise.all([decisionBoard(store), store.wakes()])
  const records = new Map(await Promise.all(projects.map(async p => [p.key, await store.coordinator(p.key)] as const)))
  const coordinators = projects.map(p => {
    const proposal = records.get(p.key)?.proposal
    return { project: p.key, name: p.name, ...(p.coordinatorName ? { coordinatorName: p.coordinatorName } : {}), ...(proposal ? { proposal: { at: proposal.at, summary: proposal.changes ? changeHeadline(proposal.changes) : undefined } } : {}) }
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

export interface DecisionSummary extends TraySummary { members: string[] }

// Include display changes and stored identities. Transport blinds the
// fingerprint and members per subscription before exposing them.
export function decisionSummary(items: Decision[]): DecisionSummary {
  return { count: items.length, revision: createHash('sha256').update(JSON.stringify(items)).digest('base64url'), members: items.map(decisionOccurrence) }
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

// Every decision not settled yet. The delivery gate and holds affect whether to
// send, not whether a delivered occurrence is still waiting for the user.
// Projects switched off: which are open is not known, never none.
async function openDecisions(store: PmTrayReads) {
  const snapshot = await waiting(store)
  if (!snapshot) throw new Error('Projects are switched off')
  return { projects: snapshot.projects, items: decisionsOf(snapshot.input, true) }
}

export async function trayDecisions(store: PmTrayReads) {
  const { projects, items } = await openDecisions(store)
  return displayed(items, projects)
}

export async function trayDecisionOccurrences(store: PmTrayReads) {
  return new Set((await openDecisions(store)).items.map(decisionOccurrence))
}

// What was pushed already; null until the first tick, which only notes what
// waits (a restart does not push the same decisions again).
let told: Set<string> | null = null
// Among them, those a push reached (a type may have been switched off, or on, since).
let pushed = new Set<string>()
type Notify = (payload: PushPayload) => Promise<unknown>

// allow: whether a project may notify of this type (a type switched off, a mute…): what it may not is left out of the push.
export async function decisionsTick(store: PmStore, notify: Notify = pushSend, allow: Allow = projectNotificationAllowed, now = Date.now()) {
  const snapshot = await store.readWorkflowSnapshot(read => waiting(read, now))
  const later = new Set(snapshot ? heldWaits(snapshot.input).map(c => c.id) : [])
  const all = snapshot ? decisionsOf(snapshot.input, true) : []
  const ds = later.size ? all.filter(d => d.group !== 'agent' || !d.task || !later.has(d.task)) : all
  const shown = await allowedDecisions(ds, (project, event) => allow(project, event).catch(() => false))
  // Told by a push of their own: a coordinator not answering (pmWakes.ts), a task that needs a person (pmNeedsHuman.ts).
  // Read the latest person alerts, which can be sent while the decisions are being filtered.
  const person = new Set((await store.tasks()).filter(t => t.needsHuman?.told).map(t => t.id))
  const previous = told
  if (snapshot) {
    // The first look takes what already shows as told before the restart.
    // A hold imposed later must not re-arm the same still-pending alert.
    told = new Set(ds.map(decisionOccurrence))
    if (previous && later.size) for (const d of all) {
      const key = decisionOccurrence(d)
      if (previous.has(key)) told.add(key)
    }
    for (const key of pushed) if (!told.has(key)) pushed.delete(key)
  } else told ??= new Set()
  if (previous && snapshot) {
    const fresh = shown.filter(d => d.group !== 'coordinator' && !(d.group === 'agent' && d.task && person.has(d.task))
      && !previous.has(decisionOccurrence(d)))
    const cards = fresh.some(d => d.task) ? new Map(snapshot.input.cards.map(c => [c.id, c])) : undefined
    for (const d of fresh) {
      const key = decisionOccurrence(d)
      const copy = showIds(snapshot.projects, decisionPush(d, d.task ? cards?.get(d.task) : undefined))
      const url = d.task ? boardLink({ task: d.task }) : `${projectLink(d.project, 'workflow')}&review=1`
      const sent = await notify({ ...copy, tag: 'pm-decision', url: `/${url}`, badge: shown.length, source: { kind: 'decision', key } }).catch(() => 0)
      if (sent === 0) continue
      pushed.add(key)
      if (d.task && d.group !== 'agent' && d.group !== 'overdue') handedOver(d.task, now)
    }
  }
  const by = all.filter(d => pushed.has(decisionOccurrence(d)))
  stillAsked(new Set(by.flatMap(d => d.group === 'agent' ? d.task! : [])))
  // Told now, its agent's finish goes, even once the user has answered; to be told later, the finish waits to know.
  // Whatever the switches say now: they count once it shows.
  for (const f of dueFinishes(now, new Set([...person, ...by.flatMap(d => d.task ?? [])]), later)) await f.send().catch(() => {})
}
export const resetDecisionsTold = () => { told = null; pushed = new Set(); resetTold() }
