// What the agent of one attempt asks, and what is said to it (shared/pm/attempts.ts): each one by itself, found by its
// own run. A message or an answer names its attempt, and is refused when it does not: nothing here guesses.
import { attemptAtWork, attemptNamed, attemptOfRun, racing, racingRefusal, withAttempt, type Attempt, type AttemptAsk, type AttemptKey } from '../../shared/pm/attempts'
import { tellRefusal } from '../../shared/pm/autopilot'
import type { Command } from '../../shared/pm/coordinator'
import { showIds } from '../../shared/pm/projectKey'
import { isLoginPrompt, refusedModelOf, waitOf, type LabelledTerminal, type Run, type Task } from '../../shared/pm/run'
import type { Pane } from '../../shared/types'
import type { CoreAdminDeps } from './coreCreate'
import { HerdrError } from './herdr'
import { clearQuestion } from './pmAnswer'
import type { PmLaunchDeps } from './pmLaunch'
import { READ_LINES, askedQuestion, lastWords } from './pmRead'
import { loginIncident } from './pmRecovery'
import { attemptAnswered } from './pmReply'
import { noteSession } from './pmSession'
import type { PmStore } from './pmStore'
import { wakeCoordinators } from './pmWakes'

type Terminal = LabelledTerminal & { status?: string | { state?: string, msg?: string } | null }
type Waits = Parameters<typeof waitOf>[0]

function no(why: string): never { throw new HerdrError('refused', why) }
const nameOf = (a: Attempt) => `attempt ${a.key.toUpperCase()}`

// The attempt as it was read, still: same agent, same wait, not stopped. Its change is dropped otherwise.
const same = (x: Task, a: Attempt) => {
  const now = attemptAtWork(x, a.key)
  return !!now && now.run === a.run && now.state === a.state && now.asks?.at === a.asks?.at
}

// Each attempt's question or permission, from its own terminal (syncWaits, pmMechanic.ts). tasks: read before `terminals`,
// so an answer given meanwhile is never undone. trust: runs at a folder trust box. settled: runs whose menu was just answered.
export async function syncAttempts(deps: PmLaunchDeps, tasks: Task[], runs: Run[], terminals: Terminal[], trust: ReadonlySet<string>, settled: ReadonlySet<string>) {
  for (const task of tasks.filter(t => racing(t) && !t.stopped)) for (const a of task.attempts!.list) {
    const run = (a.state === 'working' || a.state === 'asks') && runs.find(r => r.id === a.run && r.state !== 'ended' && r.terminal && !settled.has(r.id))
    const term = run && terminals.find(x => x.address === run.terminal && x.state !== 'finished')
    if (run && term) await syncAttempt(deps, task, a, run, term, trust.has(run.id)).catch(() => {}) // one never holds the others; tried again at the next tick
  }
}

const refused = new Set<string>() // runs whose refused model was handled
async function syncAttempt(deps: PmLaunchDeps, task: Task, a: Attempt, run: Run, term: Terminal, trust: boolean) {
  const { store } = deps
  const screen = async (lines: number) => String((await deps.call<{ text?: string }>('terminal.read', { terminal: run.terminal, lines }, 3000).catch(() => null))?.text || '')
  // The same model would be refused again: it fails at once, its agent ends (look, pmAttemptStart.ts).
  if (a.state === 'working' && !refused.has(run.id) && Date.now() - run.startedAt < 10 * 60_000) {
    const model = refusedModelOf(await screen(30))
    if (model !== undefined) {
      const why = `its agent refused model ${model || run.model || 'its default model'} (${run.program})`
      if (await store.updateTask(task.id, x => (same(x, a) ? withAttempt(x, a.key, { state: 'failed', why }) : null), { by: 'engine', text: `${nameOf(a)}: failed: ${why}` })) refused.add(run.id)
      return
    }
  }
  const waits = waitOf(term as Waits) ?? (trust ? 'permission' : undefined)
  if (!waits) {
    if (a.asks) await store.updateTask(task.id, x => (same(x, a) ? withAttempt(x, a.key, { state: 'working' }) : null))
    return
  }
  const kind = waits === 'question' ? waits : 'permission'
  const msg = waits === 'auth' ? 'it is not logged in' : term.status && typeof term.status === 'object' ? term.status.msg?.trim().slice(0, 300) : undefined
  // A login prompt, not a permission: the account's incident takes it; its agent ends, and starts again once it is renewed.
  if (waits === 'auth' || (kind === 'permission' && isLoginPrompt(`${msg ?? ''}\n${await screen(10)}`))) {
    const i = await loginIncident(deps, task, run)
    if (i) {
      await noteSession(deps, run)
      return void await store.updateTask(task.id, x => (same(x, a) ? withAttempt(x, a.key, { state: 'held', rest: { why: 'gone', cause: 'login', id: i.id, at: Date.now() }, why: `Waits for a login: ${run.program} on ${i.label}` }) : null),
        { by: 'engine', text: `${nameOf(a)}: incident ${i.id} on ${i.label}: ${run.program}'s login expired; started again once it is renewed` })
    }
  }
  if (a.asks?.kind === kind && (kind === 'permission' || a.asks.full)) return
  const asked = kind === 'question' ? await askedQuestion(deps, run.terminal!) : undefined
  const asks: AttemptAsk = { kind, at: a.asks?.kind === kind ? a.asks.at : Date.now(), ...(asked ? { full: asked.full } : {}),
    text: trust ? 'asks whether to trust a folder: answer it in its conversation' : kind === 'permission' ? `asks for a permission${msg ? `: ${msg}` : ''}` : `asks a question${asked ? `: ${asked.line}` : ''}` }
  const saved = await store.updateTask(task.id, x => (same(x, a) ? withAttempt(x, a.key, { state: 'asks', asks, ...(kind === 'question' ? { replied: undefined } : {}) }) : null))
  if (saved && kind === 'question') await attemptAnswered(store, task, a, asked?.full ?? 'it asked a question (see the task)', Date.now())
}

// An attempt's wait gone from its terminal, from the state the server polls (clearGoneWaits, pmMechanic.ts).
export async function clearAttempts(store: PmStore, task: Task, runs: Run[], panes: Pick<Pane, 'coreAddress' | 'wait'>[]) {
  for (const a of task.attempts!.list.filter(x => x.asks)) {
    const run = runs.find(r => r.id === a.run && r.state !== 'ended' && r.terminal), pane = run && panes.find(p => p.coreAddress === run.terminal)
    if (pane && !pane.wait) await store.updateTask(task.id, x => (same(x, a) ? withAttempt(x, a.key, { state: 'working' }) : null))
  }
}

// The attempt an answer names and the agent that waits for it. at: when what is answered was asked, as the user saw it.
async function waiting(store: PmStore, task: Task, kind: AttemptAsk['kind'], key: unknown, at: unknown) {
  const a = attemptNamed(task, key)
  if (typeof a === 'string') no(a)
  const run = (await store.runs()).find(r => r.id === a.run && r.state !== 'ended' && r.terminal)
  if (!run || !attemptAtWork(task, a.key) || a.asks?.kind !== kind || (at !== undefined && at !== a.asks.at)) throw new HerdrError('stale', `Attempt ${a.key.toUpperCase()} no longer waits on this ${kind}`)
  return { a, run }
}

const answered = (store: PmStore, task: Task, a: Attempt, by: string, text: string) =>
  store.updateTask(task.id, x => (same(x, a) && a.asks ? withAttempt(x, a.key, { state: 'working' }) : x), { by, text })

// The user's answer to one attempt's question; without text, word that they gave it in the conversation of `terminal`.
export async function answerAttempt(deps: Pick<CoreAdminDeps, 'call'> & { store: PmStore }, task: Task, said: string, { key, at, terminal }: { key?: unknown, at?: unknown, terminal?: unknown }): Promise<Task> {
  const { store } = deps
  if (!said) {
    const run = terminal ? (await store.runs()).find(r => r.task === task.id && r.terminal === terminal && r.state !== 'ended') : undefined
    const a = run && attemptOfRun(task, run)
    if (!a || (a.asks?.kind !== 'question' && waitOf(await deps.call<Waits>('terminal.get', { terminal }, 3000).catch(() => null)) !== 'question')) return task
    await clearQuestion(deps, run.terminal!)
    return await answered(store, task, a, 'user', `answered ${nameOf(a)}'s question in its conversation`) ?? task
  }
  const { a, run } = await waiting(store, task, 'question', key, at)
  await deps.call('terminal.send', { terminal: run.terminal, text: said }, 30000)
  await clearQuestion(deps, run.terminal!)
  return await answered(store, task, a, 'user', `answered ${nameOf(a)}'s question: ${said.slice(0, 300)}`) ?? task
}

// press: the keys sent to that attempt's agent, whose screen is read there (pmPermission.ts).
export async function permitAttempt(store: PmStore, task: Task, allow: boolean, { key, at }: { key?: unknown, at?: unknown }, press: (run: Run) => Promise<void>): Promise<Task> {
  const { a, run } = await waiting(store, task, 'permission', key, at)
  await press(run)
  return await answered(store, task, a, 'user', `${allow ? 'allowed' : 'denied'} ${nameOf(a)}'s permission request`) ?? task
}

// A coordinator's `tell --attempt`: to the agent of that one only.
export async function tellAttempt(deps: PmLaunchDeps, task: Task, cmd: Extract<Command, { name: 'tell' }>, by: string, said: string, wake: boolean) {
  if (task.attempts && !racing(task)) no(racingRefusal(task)!)
  const { store } = deps, a = attemptNamed(task, cmd.attempt)
  if (typeof a === 'string') no(a)
  if (cmd.to === 'reviewer') no(`${task.id}'s attempts have no reviewer`)
  if (cmd.spec) no(`A spec change is for every attempt of ${task.id}: use task note or task edit, which tell them all`)
  if (cmd.fix) no('--fix is for a task\'s one worker: tell the attempt without it')
  const run = attemptAtWork(task, a.key) && (await store.runs()).find(r => r.id === a.run && r.state !== 'ended' && r.terminal)
  if (!run) no(`Attempt ${a.key.toUpperCase()} of ${task.id} is not at work: ${a.state}${a.why ? ` (${a.why})` : ''}${a.state === 'failed' ? `. \`wherdr pm task start ${task.id} --attempt ${a.key}\` starts it again, in a turn of the user` : ''}`)
  const live = waitOf(await deps.call<Waits>('terminal.get', { terminal: run.terminal }, 3000).catch(() => null)) ?? a.asks?.kind
  const why = tellRefusal({ ...task, state: live ? 'waiting' : 'working', waitKind: live }, wake)
  if (why) no(why)
  await deps.call('terminal.send', { terminal: run.terminal, text: said }, 30000)
  if (live === 'question') await clearQuestion(deps, run.terminal!)
  const saved = await answered(store, task, a, by, `told ${nameOf(a)}: ${cmd.text.slice(0, 300)}`)
  return { task: saved ?? task, sentTo: nameOf(a) }
}

// `read --attempt`: what that one's agent last said, ended or not.
export async function readAttempt(deps: PmLaunchDeps, task: Task, key: unknown, lines = READ_LINES) {
  const a = attemptNamed(task, key)
  if (typeof a === 'string') no(a)
  const runs = (await deps.store.runs()).filter(r => r.task === task.id && r.variant === a.key && r.terminal), run = runs.find(r => r.id === a.run) ?? runs.sort((x, y) => y.startedAt - x.startedAt)[0]
  const said = run && await lastWords(deps, run.terminal!, lines).catch(() => null)
  if (!said && !a.output) throw new HerdrError(run ? 'unreachable' : 'not_found', run ? `Nothing to read from ${nameOf(a)}: its conversation and its terminal are out of reach` : `Attempt ${a.key.toUpperCase()} has had no agent yet`)
  return { attempt: a.key.toUpperCase(), state: a.state, ...(a.why ? { why: a.why } : {}), running: !!run && run.state !== 'ended', ...(a.asks ? { waits: a.asks.kind } : {}), ...(said ?? { text: a.output }) }
}

// Its coordinator, once, on something of one attempt.
export const wakeForAttempt = async (deps: PmLaunchDeps, task: Task, key: AttemptKey, text: string) =>
  wakeCoordinators(deps, task, showIds(await deps.store.projects(), `${task.id} (${task.title}), attempt ${key.toUpperCase()}: ${text}`), Date.now())
