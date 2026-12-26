// What an agent that ended its turn tells the user (state.ts notifyCorePane): one
// notification type (shared/notificationRules.ts), or nothing.
import { askedLines } from '../../shared/askedLines'
import type { NotificationEvent } from '../../shared/notificationRules'
import { racing } from '../../shared/pm/attempts'
import { needsHumanOpen } from '../../shared/pm/needsHuman'
import { LABEL } from '../../shared/pm/run'
import type { PmStore } from './pmStore'

// On a coordinator's record. turn: the user's message (wroteAt) whose answer was told.
// asks: the questions told since the user, or Alfred or a card for them (relayedAt), last wrote.
export interface Pushed { turn?: number, relayedAt?: number, asks: string[] }
// or: what it counts as for someone who switched `event` off. task: its task's agent.
// asks: the questions it is the first to tell.
export interface Finish { event: NotificationEvent, or?: NotificationEvent, task?: string, asks?: string[] }

// The user's message reached this terminal (or may have): a coordinator's next finish answers it.
// Apart from its turn (noteTurn), which is noted before the send, for what the user allows.
export async function userWroteTo(store: Pick<PmStore, 'coordinators' | 'updateCoordinator'>, terminal: string | undefined, at = Date.now()) {
  const c = terminal && (await store.coordinators()).find(x => x.terminal === terminal)
  if (c) await store.updateCoordinator(c.project, f => f?.terminal === terminal ? { ...f, wroteAt: at } : null)
}

type Store = Pick<PmStore, 'coordinators' | 'updateCoordinator' | 'task'>
// said: the agent's last message.
export async function finishOf(store: Store, address: string, labels: Record<string, string> | undefined, said: () => Promise<string>): Promise<Finish | null> {
  const id = labels?.[LABEL.task]
  if (id) {
    const t = await store.task(id).catch(() => null)
    // An attempt that said something: the engine tells what it is, by its letter, and once when all are over (decisions.ts).
    if (t && racing(t) && (labels[LABEL.report] || t.attempts!.list.find(a => a.run === labels[LABEL.run])?.state !== 'working')) return null
    // It ended its turn on a need the user was already told of, and that still waits.
    if (t && (needsHumanOpen(t)?.told || (t.state === 'waiting' && t.waitKind && asked.has(id)))) return null
    return { event: t?.auto ? 'scheduled' : 'task-finished', task: id }
  }
  const c = (await store.coordinators().catch(() => [])).find(x => x.terminal === address)
  let finish: Finish | null = { event: 'finished' }
  if (!c) return finish
  const questions = askedLines(await said().catch(() => ''))
  await store.updateCoordinator(c.project, (f) => {
    if (!f) return null
    const open = f.pushed && f.pushed.turn === f.wroteAt && f.pushed.relayedAt === f.relayedAt ? f.pushed.asks : []
    const fresh = questions.filter(q => !open.includes(q))
    // One answer per message of the user: a turn that ends later was started by wherdr or another agent.
    const kind = f.wroteAt !== f.pushed?.turn ? 'finished' : 'scheduled'
    finish = fresh.length ? { event: 'ask', or: kind, asks: fresh } : questions.length && kind === 'scheduled' ? null : { event: kind }
    return { ...f, pushed: { turn: f.wroteAt, relayedAt: f.relayedAt, asks: [...open, ...fresh].slice(-20) } }
  }).catch(() => {}) // projects switched off: nothing is saved
  return finish
}

// Questions no push told after all (switched off, muted, no device reached): told when it repeats them.
export const asksNotTold = async (store: Pick<PmStore, 'coordinators' | 'updateCoordinator'>, terminal: string, asks: string[]) => {
  const c = (await store.coordinators()).find(x => x.terminal === terminal)
  if (c) await store.updateCoordinator(c.project, f => f?.pushed ? { ...f, pushed: { ...f.pushed, asks: f.pushed.asks.filter(q => !asks.includes(q)) } } : null)
}

// The finish of a task's agent, held until the engine has read its report (a pass
// every minute): a task that then waits for the user says it itself, in one push
// (pmDecisions.ts). told: tasks told already, whose finish goes. later: those whose
// question is left to its coordinator, whose finish stays held until it is told or answered.
export const FINISH_HOLD_MS = 90_000
let held: { task: string, at: number, send: () => Promise<unknown> }[] = []
// What the user was told, for a finish that comes after it (the agent's last words, the settle):
// handed: when a task was last told as handed over (a review, a stop); the finish of a turn begun
// before is that hand-over's, answered or not. asked: the tasks whose agent's wait was told and still waits.
const handed = new Map<string, number>()
let asked: ReadonlySet<string> = new Set()
export const handedOver = (task: string, at: number) => { handed.set(task, at) }
export const stillAsked = (tasks: ReadonlySet<string>) => { asked = tasks }
export const resetTold = () => { handed.clear(); asked = new Set() }
// since: when the turn that ended began (0: not known, before wherdr saw it).
export const holdFinish = (task: string, send: () => Promise<unknown>, at = Date.now(), since = 0) => {
  if (since > (handed.get(task) ?? -1)) held.push({ task, at, send })
}
export const dropFinishes = (task: string) => { held = held.filter(f => f.task !== task) }
export function dueFinishes(now: number, told: ReadonlySet<string> = new Set(), later: ReadonlySet<string> = new Set()) {
  held = held.filter(f => !told.has(f.task))
  const due = held.filter(f => now - f.at >= FINISH_HOLD_MS && !later.has(f.task))
  held = held.filter(f => !due.includes(f))
  return due
}
