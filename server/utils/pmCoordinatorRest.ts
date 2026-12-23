// A wake starts a stopped coordinator, which stops again once there is nothing
// left to coordinate: wherdr's setting `stopWokenCoordinators`, or the
// project's own choice (stopsWoken). Off, a stopped one is left alone and its
// wakes wait for it. Only one started this way is stopped (`wokenBy` on its
// record): one the user started, wrote to or opened since stays up. Alfred is never
// one, nor a coordinator whose program cannot take its conversation up again.
import { MAIN, canResume } from '../../shared/pm/coordinator'
import { stopsWoken } from '../../shared/pm/autopilot'
import { resumesAfterRestart, type EndedTerminal } from '../../shared/pm/coordinatorResume'
import { WAKE, startingWake, wakesSettled, type Wake } from '../../shared/pm/wakes'
import type { ChatItem, Pane } from '../../shared/types'
import type { CoreAdminDeps } from './coreCreate'
import type { CoordinatorRecord, PmStore } from './pmStore'
import { coordinatorUrls, isStarting, serverPort, startCoordinator } from './pmCoordinator'
import { HerdrError } from './herdr'
import { wasVisited } from './pmTalk'
import { readSettings } from './settings'
import { typingInto } from './terminalTurns'

// at: when it was started for `what`. terminal: the one it runs in. userAt: the
// record's at that moment (a later one: the user, or Alfred for them, came to
// it). up: its terminal's start when a restart took it up again since.
export interface WokenBy { what: string, at: number, terminal: string, userAt?: number, up?: number }
type Deps = CoreAdminDeps & { store: PmStore }
type Coord = CoordinatorRecord
const BY = 'engine'
// Its machine cannot run it now: tried again at the next tick.
const TRANSIENT = ['unreachable', 'offline', 'busy']

const eligible = (c: Coord, setting: string | undefined) => c.project !== MAIN && !!c.ran && canResume(c.ran.program) && stopsWoken(c.autopilot, setting)
// Unreadable settings: off, as before the setting existed.
const setting = async () => (await readSettings()).stopWokenCoordinators

export async function stopsAfterWake(store: PmStore, key: string) {
  const c = await store.coordinator(key)
  return !!c && eligible(c, await setting())
}

// Started by a wake and the user has not come to it since.
export const stillWoken = (c: Coord) => !!c.wokenBy && c.wokenBy.terminal === c.terminal && c.userAt === c.wokenBy.userAt && !wasVisited(c.wokenBy.terminal)

// Notes that `terminal` runs for a wake: its first start, or taken up again after a restart (by has its terminal).
export const wokenAgain = (store: PmStore, key: string, terminal: string, by: Pick<WokenBy, 'what' | 'at'> & { terminal?: string }) =>
  store.updateCoordinator(key, c => c?.terminal !== terminal ? null
    : { ...c, wokenBy: { what: by.what, at: by.at, terminal, ...(c.userAt !== undefined ? { userAt: c.userAt } : {}), ...(by.terminal ? { up: Date.now() } : {}) } })

// One start for a wake at a time ("Wake now" ticks the queue besides the timer).
let waking = false

// Its coordinator is stopped and a wake waits: started with its last
// conversation, once per wake (the user's Stop meanwhile is kept). The wake
// itself goes at a later tick, once it is idle. True: started, or being started.
export async function startForWake(deps: Deps, c: Coord, queue: Wake[], now: number): Promise<boolean> {
  const { store } = deps, w = startingWake(queue, c.project, now)
  if (!w || !c.terminal || waking || isStarting(c.project)) return false
  waking = true
  try {
    if (!eligible(c, await setting())) return false
    const t = await deps.call<EndedTerminal>('terminal.get', { terminal: c.terminal }, 3000).catch(() => undefined)
    // Ended by a restart: it resumes by itself (pmCoordinatorResume.ts).
    if (resumesAfterRestart(c, t)) return false
    await store.saveWakes([{ ...w, started: true }])
    try {
      const { terminal } = await startCoordinator(deps, c.project, { resume: true }, coordinatorUrls(new URL(`http://127.0.0.1:${serverPort()}`)))
      await wokenAgain(store, c.project, terminal, { what: `wake ${w.id}`, at: now })
      await store.logProject(c.project, { by: BY, text: `started the stopped coordinator for wake ${w.id}` }).catch(() => {})
      return true
    } catch (e) {
      // A start under way dropped its record's stopped conversation (issueToken): kept, to resume it later.
      await store.updateCoordinator(c.project, f => (f && !f.terminal ? { ...f, terminal: c.terminal, ran: c.ran } : null))
      if (e instanceof HerdrError && TRANSIENT.includes(e.code)) await store.saveWakes([w])
      else await store.logProject(c.project, { by: BY, text: `could not start the stopped coordinator for wake ${w.id}: ${(e as Error).message}` }).catch(() => {})
      return false
    }
  } finally { waking = false }
}

// Does its conversation since `since` leave something to the user, or no answer
// yet? A card (choices, questions) counts wherever it is, a question in prose only at the end.
export function leftOpen(items: ChatItem[], since: number): boolean {
  const said = items.filter(i => i.role === 'assistant' && i.text.trim() && Date.parse(i.ts ?? '') >= since).map(i => i.text)
  if (!said.length) return true
  return said.some(t => [...t.matchAll(/```wherdr\s*\n([\s\S]*?)```/g)].some(b => /^\s*(choices|questions)\b/m.test(b[1]!)))
    || /\?["'”’)*_\s]*$/.test(said.at(-1)!.replace(/```[\s\S]*?```/g, '').trim())
}

// On its screen: at rest, nothing it asks, runs or waits for.
const quiet = (p: Pane | undefined) => !!p && (p.status === 'idle' || p.status === 'done')
  && !p.prompt && !p.pendingPrompt && !p.menu && !p.wait && !p.background && !p.queued?.length && !p.sending && !p.draft && !p.usageLimit && !p.restart

// Terminal → since when it is seen at rest. In memory: a restart starts it again.
const restSince = new Map<string, number>()

async function busy(deps: Deps, c: Coord, queue: Wake[]): Promise<boolean> {
  if (typingInto(c.terminal!) || !wakesSettled(queue, c.project) || c.undelivered?.queued || c.proposal) return true
  if (!quiet(deps.panes().find(p => p.coreAddress === c.terminal))) return true
  return !!(await deps.store.automations(c.project)).proposals?.some(p => !p.outcome)
}

// Every tick, after the wakes went: those started by a wake and at rest for 2 min stop, as Stop the coordinator does.
export async function restCoordinators(deps: Deps, now: number): Promise<string[]> {
  const { store } = deps, stopped: string[] = []
  const woken = (await store.coordinators()).filter(c => c.wokenBy)
  if (!woken.length) return stopped
  const raw = await setting(), queue = await store.wakes()
  const drop = (key: string) => store.updateCoordinator(key, f => { if (!f) return null; const { wokenBy: _, ...rest } = f; return rest })
  for (const c of woken) {
    const terminal = c.wokenBy!.terminal
    if (!stillWoken(c)) { restSince.delete(terminal); await drop(c.project); continue }
    // Also when its terminal is gone (no pane): a restart may take it up again.
    if (!eligible(c, raw) || await busy(deps, c, queue)) { restSince.delete(terminal); continue }
    const since = restSince.get(terminal)
    if (since === undefined) { restSince.set(terminal, now); continue }
    if (now - since < WAKE.IDLE_MS) continue
    // Its conversation, read only now: something open there is looked at again in 2 min.
    const pane = deps.panes().find(p => p.coreAddress === terminal)!
    const [items, jobs] = await Promise.all([
      Promise.resolve(deps.chat?.(pane)).catch(() => null),
      Promise.resolve(deps.openJobs?.(pane, c.wokenBy!.up ?? c.wokenBy!.at)).catch(() => null),
    ])
    restSince.set(terminal, now)
    if (!items || jobs !== 0 || leftOpen(items, c.wokenBy!.at)) continue
    // The user, or a new wake, may have come during that read.
    const last = await store.coordinator(c.project)
    if (!last || !stillWoken(last) || await busy(deps, last, await store.wakes())) continue
    try { await deps.call('terminal.kill', { terminal }, 15000) } catch { continue }
    restSince.delete(terminal)
    await drop(c.project)
    await store.logProject(c.project, { by: BY, text: `stopped again after ${c.wokenBy!.what}: nothing to coordinate` }).catch(() => {})
    stopped.push(c.project)
  }
  return stopped
}
