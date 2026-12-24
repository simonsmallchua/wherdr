// A wake starts a stopped coordinator (or one never started, once its agent is
// chosen or its autopilot on), which stops again once there is nothing
// left to coordinate: wherdr's setting `stopWokenCoordinators`, or the
// project's own choice (stopsWoken; a workspace member's for a wake about its tasks). Off, a stopped one is
// left alone and its wakes wait for it. Only one started this way is stopped (`wokenBy` on its
// record): one the user started, wrote to or opened since stays up. Alfred is never
// one, nor a coordinator whose program cannot take its conversation up again.
import { MAIN, canResume } from '../../shared/pm/coordinator'
import { stopsWoken } from '../../shared/pm/autopilot'
import { resumesAfterRestart, type EndedTerminal } from '../../shared/pm/coordinatorResume'
import { answeredElsewhere, type Elsewhere } from '../../shared/pm/elsewhere'
import type { Project } from '../../shared/pm/project'
import { WAKE, startingWake, wakesSettled } from '../../shared/pm/wakes'
import { asksIn } from '../../shared/questions'
import type { ChatItem, Pane } from '../../shared/types'
import type { CoreAdminDeps } from './coreCreate'
import type { CoordinatorRecord, PmStore } from './pmStore'
import { coordinatorUrls, isStarting, launchAlone, launchCoordinator, serverPort } from './pmCoordinator'
import { HerdrError } from './herdr'
import { wasVisited } from './pmTalk'
import { readSettings } from './settings'
import { typingInto } from './terminalTurns'

// at: when it was started for `what`. terminal: the one it runs in. userAt: the
// record's at that moment (a later one: the user, or Alfred for them, came to
// it). up: its terminal's start when a restart took it up again since. projects: the wake's.
export interface WokenBy { what: string, at: number, terminal: string, userAt?: number, up?: number, projects?: string[] }
type Deps = CoreAdminDeps & { store: PmStore }
type Coord = CoordinatorRecord
const BY = 'engine'
// Its machine cannot run it now: tried again at the next tick.
const TRANSIENT = ['unreachable', 'offline', 'busy']

// about: the projects of its wake (Wake.projects); one On is enough. A member that left the workspace counts as the coordinator's own.
function eligible(c: Coord, projects: Project[], setting: string | undefined, about: string[] = [c.project]) {
  // Never started: the user has at least chosen its agent or turned its autopilot on.
  if (c.project === MAIN || !(c.ran || c.agent || c.autopilot?.on) || !canResume((c.ran ?? c.agent)?.program ?? 'claude')) return false
  return about.some(k => stopsWoken(c.autopilot, setting, projects.find(p => p.key === k && p.workspace === c.project)))
}
// Unreadable settings: off, as before the setting existed.
const setting = async () => (await readSettings()).stopWokenCoordinators

// Does a wake about `project` reach this coordinator? It has run (stopped, the wake waits for it), or the wake may start it.
export async function hearsWakes(store: PmStore, key: string, project = key) {
  const c = await store.coordinator(key)
  return !!c && (!!c.terminal || eligible(c, await store.projects(), await setting(), [project]))
}

// Started by a wake and the user has not come to it since.
export const stillWoken = (c: Coord) => !!c.wokenBy && c.wokenBy.terminal === c.terminal && c.userAt === c.wokenBy.userAt && !wasVisited(c.wokenBy.terminal)

const unmark = (store: PmStore, key: string, terminal: string, more: Partial<Coord> = {}) => store.updateCoordinator(key, (f) => {
  if (f?.wokenBy?.terminal !== terminal) return null
  const { wokenBy: _, ...rest } = f
  return { ...rest, ...more }
})
// The user came to `terminal`: saved at once, since pmTalk.ts forgets it at a restart.
export async function visitedWoken(store: PmStore, terminal: string) {
  for (const c of await store.coordinators()) if (c.wokenBy?.terminal === terminal) await unmark(store, c.project, terminal)
}

// Its coordinator is stopped and a wake that came since waits: started with its last
// conversation, once per wake (the user's Stop meanwhile is kept). The wake
// itself goes at a later tick, once it is idle. True: started.
export async function startForWake(deps: Deps, c: Coord, now: number): Promise<boolean> {
  const { store } = deps
  if (isStarting(c.project) || !startingWake(await store.wakes(), c.project, now)) return false
  const raw = await setting(), projects = await store.projects()
  const t = c.terminal ? await deps.call<EndedTerminal>('terminal.get', { terminal: c.terminal }, 3000).catch(() => undefined) : undefined
  // Ended by a restart: it resumes by itself (pmCoordinatorResume.ts).
  if (resumesAfterRestart(c, t)) return false
  const stoppedAt = c.rested && c.rested.terminal === c.terminal ? c.rested.at : t?.finished_ms ?? 0
  return launchAlone(c.project, async () => {
    // The user may have started it while this waited.
    const cur = await store.coordinator(c.project)
    if (!cur || cur.terminal !== c.terminal) return false
    const w = startingWake(await store.wakes(), c.project, now, stoppedAt, x => eligible(cur, projects, raw, x.projects))
    if (!w || !(await store.updateWake(w.id, x => (x.started || x.endedAt !== undefined ? null : { ...x, started: true })))) return false
    try {
      await launchCoordinator(deps, c.project, cur.ran ? { resume: true } : {}, coordinatorUrls(new URL(`http://127.0.0.1:${serverPort()}`)), [], { what: `wake ${w.id}`, at: now, ...(w.projects ? { projects: w.projects } : {}) })
      await store.logProject(c.project, { by: BY, text: `started the ${cur.terminal ? 'stopped ' : ''}coordinator for wake ${w.id}` }).catch(() => {})
      return true
    } catch (e) {
      // A start under way dropped its record's stopped conversation (issueToken): kept, to resume it later.
      if (cur.terminal) await store.updateCoordinator(c.project, f => (f && !f.terminal ? { ...f, terminal: cur.terminal, ran: cur.ran } : null))
      if (e instanceof HerdrError && TRANSIENT.includes(e.code)) await store.updateWake(w.id, ({ started: _, ...x }) => x)
      else await store.logProject(c.project, { by: BY, text: `could not start the ${cur.terminal ? 'stopped ' : ''}coordinator for wake ${w.id}: ${(e as Error).message}` }).catch(() => {})
      return false
    }
  })
}

// Does its conversation since `since` leave something to the user, or is it not
// read or not over? A turn that only ran tools (an ack) leaves nothing. A card
// (choices, questions) is closed by what the user did on its task elsewhere, as in the conversation.
export function leftOpen(items: ChatItem[], since: number, elsewhere: readonly Elsewhere[] = []): boolean {
  const recent = items.filter(i => Date.parse(i.ts ?? '') >= since)
  if (!recent.some(i => i.role === 'assistant' || i.role === 'tool') || recent.at(-1)!.toolPending) return true
  return recent.some((i) => {
    if (i.role !== 'assistant') return false
    const { card, question } = asksIn(i.text)
    return question || (card && !answeredElsewhere(elsewhere, { text: i.text, at: Date.parse(i.ts!) }))
  })
}

// On its screen: at rest, nothing it asks, runs or waits for.
const quiet = (p: Pane | undefined) => !!p && (p.status === 'idle' || p.status === 'done')
  && !p.prompt && !p.pendingPrompt && !p.menu && !p.wait && !p.background && !p.queued?.length && !p.sending && !p.draft && !p.usageLimit && !p.restart
const calm = (deps: Deps, c: Coord) => !typingInto(c.terminal!) && !isStarting(c.project) && !c.undelivered?.queued && !c.proposal
  && quiet(deps.panes().find(p => p.coreAddress === c.terminal))
// Its wakes are over and it proposes nothing.
const settled = async ({ store }: Deps, key: string) => wakesSettled(await store.wakes(), key) && !(await store.automations(key)).proposals?.some(p => !p.outcome)

// Terminal → since when it is seen at rest. In memory: a restart starts it again.
const restSince = new Map<string, number>()

// Every tick, after the wakes went: those started by a wake and at rest for 2 min stop, as Stop the coordinator does.
export async function restCoordinators(deps: Deps, now: number): Promise<string[]> {
  const { store } = deps, stopped: string[] = []
  const woken = (await store.coordinators()).filter(c => c.wokenBy)
  if (!woken.length) return stopped
  const raw = await setting(), projects = await store.projects()
  for (const c of woken) {
    const by = c.wokenBy!, terminal = by.terminal
    if (!stillWoken(c)) { restSince.delete(terminal); await unmark(store, c.project, terminal); continue }
    // Also when its terminal is gone (no pane): a restart may take it up again.
    if (!eligible(c, projects, raw, by.projects) || !calm(deps, c) || !(await settled(deps, c.project))) { restSince.delete(terminal); continue }
    const since = restSince.get(terminal)
    if (since === undefined) { restSince.set(terminal, now); continue }
    if (now - since < WAKE.IDLE_MS) continue
    // Its conversation, read only now: something open there is looked at again in 2 min.
    const pane = deps.panes().find(p => p.coreAddress === terminal)
    if (!pane) continue
    const [items, jobs] = await Promise.all([
      Promise.resolve(deps.chat?.(pane)).catch(() => null),
      Promise.resolve(deps.openJobs?.(pane, by.up ?? by.at)).catch(() => null),
    ])
    restSince.set(terminal, now)
    if (!items || jobs !== 0 || leftOpen(items, by.at, c.elsewhere)) continue
    // A new wake may have come during that read; one that comes from here on finds it stopped, and starts it again.
    const at = Date.now()
    if (!(await settled(deps, c.project))) continue
    // So may the user: looked at last, nothing awaited between this and the stop.
    const last = await store.coordinator(c.project)
    if (!last || !stillWoken(last) || !calm(deps, last)) continue
    try { await deps.call('terminal.kill', { terminal }, 15000) } catch { continue }
    restSince.delete(terminal)
    await unmark(store, c.project, terminal, { rested: { terminal, at } })
    await store.logProject(c.project, { by: BY, text: `stopped again after ${by.what}: nothing to coordinate` }).catch(() => {})
    stopped.push(c.project)
  }
  return stopped
}
