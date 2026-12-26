// What the agent of one attempt asks, and what is said to it (shared/pm/attempts.ts): each one by itself, found by its
// own run. A message or an answer names its attempt, and is refused when it does not: nothing here guesses.
import { createHash } from 'node:crypto'
import { attemptAtWork, attemptNamed, attemptOfRun, racing, racingRefusal, withAttempt, type Attempt, type AttemptAsk, type AttemptKey } from '../../shared/pm/attempts'
import { tellRefusal } from '../../shared/pm/autopilot'
import type { Command } from '../../shared/pm/coordinator'
import { showIds } from '../../shared/pm/projectKey'
import { LABEL, isLoginPrompt, refusedModelOf, runLabels, waitOf, type LabelledTerminal, type Run, type Task } from '../../shared/pm/run'
import type { Pane } from '../../shared/types'
import type { CoreAdminDeps } from './coreCreate'
import { HerdrError } from './herdr'
import type { PmLaunchDeps } from './pmLaunch'
import { READ_LINES, askedQuestion, lastWords } from './pmRead'
import { loginIncident } from './pmRecovery'
import { attemptAnswered } from './pmReply'
import { noteSession } from './pmSession'
import type { PmStore } from './pmStore'
import { wakeCoordinators } from './pmWakes'

type Terminal = LabelledTerminal & { status?: string | { state?: string, msg?: string } | null }
type Deps = Pick<CoreAdminDeps, 'call'> & { store: PmStore }

function no(why: string): never { throw new HerdrError('refused', why) }
const nameOf = (a: Attempt) => `attempt ${a.key.toUpperCase()}`

// A label alone is not a destination: two live terminals can be mislabelled, or an address reused.
export function attemptTerminal(install: string, run: Run, term: LabelledTerminal) {
  return run.role === 'worker' && (!run.terminal || run.terminal === term.address)
    && Object.entries(runLabels(install, run)).every(([key, value]) => term.labels?.[key] === value)
}

export async function ignoreAttemptEvent(store: PmStore, task: Task, run: Run, event: string) {
  const text = `ignored ${event.slice(0, 100)} (run ${run.id}): it cannot be tied to one attempt`
  if (!task.log?.some(l => l.text === text)) await store.updateTask(task.id, t => t.log?.some(l => l.text === text) ? null : t, { by: 'engine', text })
}

// Bind the card to both the status message and the command shown, without saving a terminal screen on the task.
function permissionHash(term: Terminal, screen: string) {
  const msg = typeof term.status === 'object' ? term.status?.msg : undefined
  return createHash('sha256').update(msg?.trim() ?? '').update('\0').update(screen.trim()).digest('hex')
}

// The attempt as it was read, still: same agent, same wait, not stopped. Its change is dropped otherwise.
const same = (x: Task, a: Attempt) => {
  const now = attemptAtWork(x, a.key)
  return !!now && now.run === a.run && now.state === a.state && now.asks?.at === a.asks?.at && now.questionAck?.at === a.questionAck?.at
}

// Each attempt's question or permission, from its own terminal (syncWaits, pmMechanic.ts). tasks: read before `terminals`,
// so an answer given meanwhile is never undone. trust: runs at a folder trust box. settled: runs whose menu was just answered.
export async function syncAttempts(deps: PmLaunchDeps, tasks: Task[], runs: Run[], terminals: Terminal[], trust: ReadonlySet<string>, settled: ReadonlySet<string>, install: string) {
  for (const run of runs) {
    if (!run.terminal || run.state === 'ended' || settled.has(run.id)) continue
    const task = tasks.find(t => t.id === run.task && racing(t) && !t.stopped)
    if (!task) continue
    const term = terminals.find(x => x.address === run.terminal && x.state !== 'finished')
    if (!term) continue
    const a = attemptOfRun(task, run)
    if (!a || !attemptTerminal(install, run, term)) {
      const kind = waitOf(term)
      if (kind) await ignoreAttemptEvent(deps.store, task, run, kind)
      continue
    }
    await syncAttempt(deps, task, a, run, term, trust.has(run.id)).catch(() => {}) // one never holds the others; tried again at the next tick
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
  const waits = waitOf(term) ?? (trust ? 'permission' : undefined)
  if (!waits) {
    if (a.asks || a.questionAck) await store.updateTask(task.id, x => (same(x, a) ? withAttempt(x, a.key, { state: 'working', questionAck: undefined }) : null))
    return
  }
  const kind = waits === 'question' ? waits : 'permission'
  const msg = waits === 'auth' ? 'it is not logged in' : term.status && typeof term.status === 'object' ? term.status.msg?.trim().slice(0, 300) : undefined
  // A login prompt, not a permission: the account's incident takes it; its agent ends, and starts again once it is renewed.
  const prompt = kind === 'permission' ? await screen(0) : ''
  if (waits === 'auth' || (kind === 'permission' && isLoginPrompt(`${msg ?? ''}\n${prompt}`))) {
    const i = await loginIncident(deps, task, run)
    if (i) {
      await noteSession(deps, run)
      return void await store.updateTask(task.id, x => (same(x, a) ? withAttempt(x, a.key, { state: 'held', rest: { why: 'gone', cause: 'login', id: i.id, at: Date.now() }, why: `Waits for a login: ${run.program} on ${i.label}` }) : null),
        { by: 'engine', text: `${nameOf(a)}: incident ${i.id} on ${i.label}: ${run.program}'s login expired; started again once it is renewed` })
    }
  }
  const asked = kind === 'question' ? await askedQuestion(deps, run.terminal!) : undefined
  const promptHash = kind === 'permission' ? permissionHash(term, prompt) : questionHash(asked, msg)
  if (kind === 'question' && a.questionAck?.run === run.id && a.questionAck.promptHash === promptHash) return
  if (a.asks?.kind === kind && (a.asks.promptHash === promptHash || (a.asks.full && !asked))) return
  const at = Math.max(Date.now(), (a.asks?.at ?? a.questionAck?.at ?? 0) + 1)
  const asks: AttemptAsk = { kind, at, ...(promptHash ? { promptHash } : {}), ...(asked ? { full: asked.full } : {}),
    text: trust ? 'asks whether to trust a folder: answer it in its conversation' : kind === 'permission' ? `asks for a permission${msg ? `: ${msg}` : ''}` : `asks a question${asked ? `: ${asked.line}` : ''}` }
  const saved = await store.updateTask(task.id, x => (same(x, a) ? withAttempt(x, a.key, { state: 'asks', asks, questionAck: undefined, ...(kind === 'question' ? { replied: undefined } : {}) }) : null))
  if (saved && kind === 'question') await attemptAnswered(store, task, a, asked?.full ?? 'it asked a question (see the task)', Date.now())
}

// An attempt's wait gone from its terminal, from the state the server polls (clearGoneWaits, pmMechanic.ts).
export async function clearAttempts(store: PmStore, task: Task, runs: Run[], panes: Pick<Pane, 'coreAddress' | 'wait'>[], call?: Deps['call']) {
  for (const a of task.attempts!.list.filter(x => x.asks)) {
    const run = runs.find(r => r.id === a.run && r.state !== 'ended' && r.terminal), pane = run && panes.find(p => p.coreAddress === run.terminal)
    if (!run || !pane || pane.wait) continue
    if (!call) { await ignoreAttemptEvent(store, task, run, 'a wait clear'); continue }
    const term = await inspect({ store, call }, task, a, run, 'clear')
    if (term && !waitOf(term)) await store.updateTask(task.id, x => (same(x, a) ? withAttempt(x, a.key, { state: 'working' }) : null))
  }
}

// terminal.get is addressed directly; some core versions omit the requested address in the reply.
async function inspect(deps: Deps, task: Task, a: Attempt, run: Run, mode: 'message' | 'history' | 'clear' = 'message') {
  const { store } = deps, history = mode === 'history', event = mode === 'clear' ? 'a wait clear' : 'a message'
  if (!run.terminal || run.task !== task.id || run.variant !== a.key || run.id !== a.run || run.role !== 'worker' || (!history && !attemptOfRun(task, run))) {
    await ignoreAttemptEvent(store, task, run, event)
    return
  }
  const install = await store.install()
  const term = await deps.call<Terminal>('terminal.get', { terminal: run.terminal }, 3000).catch(() => null)
  if (!term || (!history && term.state === 'finished') || (mode === 'clear' && term.state !== 'running')) {
    if (mode === 'clear') await ignoreAttemptEvent(store, task, run, event)
    return
  }
  const current = await store.task(task.id), latest = (await store.runs()).find(r => r.id === run.id)
  if (!attemptTerminal(install, run, { ...term, address: term.address ?? run.terminal })
    || !current || (history ? current.attempts?.list.find(x => x.key === a.key)?.run !== run.id : !same(current, a))
    || !latest || latest.task !== task.id || latest.variant !== a.key || latest.role !== run.role || latest.terminal !== run.terminal || latest.state !== run.state) {
    await ignoreAttemptEvent(store, task, run, event)
    return
  }
  return term
}

function stale(a: Attempt, kind: AttemptAsk['kind']): never {
  throw new HerdrError('stale', `Attempt ${a.key.toUpperCase()} no longer waits on this ${kind}`)
}

// The attempt an answer names and the agent that waits for it. at: when what is answered was asked, as the user saw it.
async function waiting(store: PmStore, task: Task, kind: AttemptAsk['kind'], key: unknown, at: unknown) {
  const a = attemptNamed(task, key)
  if (typeof a === 'string') no(a)
  const run = (await store.runs()).find(r => r.id === a.run && r.state !== 'ended' && r.terminal)
  if (!run || a.asks?.kind !== kind || (at !== undefined && at !== a.asks.at)) stale(a, kind)
  return { a, run }
}

// The report belongs to the agent. Clearing it after a read can erase a concurrent `done`.
// A label with no message is identifiable only until it disappears or a message arrives.
function questionHash(asked?: { full: string, at?: string | null }, msg?: string) {
  const text = asked ? `${asked.at ?? ''}\0${asked.full}` : msg
  return text ? createHash('sha256').update(text).digest('hex') : undefined
}

type AnswerDeps = Deps & Pick<CoreAdminDeps, 'panes' | 'chat'>

function acknowledgement(a: Attempt, term: Terminal, asked?: { full: string, at?: string | null }) {
  const msg = typeof term.status === 'object' ? term.status?.msg?.trim().slice(0, 300) : undefined
  const promptHash = a.asks?.promptHash ?? questionHash(a.asks?.full ? { full: a.asks.full } : asked, msg)
  return { run: a.run!, at: a.asks?.at ?? Date.now(), promptHash }
}

const answered = (store: PmStore, task: Task, a: Attempt, by: string, text: string, questionAck?: Attempt['questionAck']) =>
  store.updateTask(task.id, x => (same(x, a) && (a.asks || questionAck) ? withAttempt(x, a.key, { state: 'working', questionAck }) : x), { by, text })

// The user's answer to one attempt's question; without text, word that they gave it in the conversation of `terminal`.
export async function answerAttempt(deps: AnswerDeps, task: Task, said: string, { key, at, terminal }: { key?: unknown, at?: unknown, terminal?: unknown }): Promise<Task> {
  const { store } = deps
  if (!said) {
    const run = terminal ? (await store.runs()).find(r => r.task === task.id && r.terminal === terminal && r.state !== 'ended') : undefined
    if (!run) return task
    const a = attemptOfRun(task, run)
    if (!a) { await ignoreAttemptEvent(store, task, run, 'a conversation answer'); return task }
    if ((key !== undefined && a.key !== key) || (at !== undefined && a.asks?.at !== at) || (a.asks && a.asks.kind !== 'question')) return task
    const term = await inspect(deps, task, a, run)
    if (!term || waitOf(term) !== 'question') return task
    const ack = acknowledgement(a, term, a.asks ? undefined : await askedQuestion(deps, run.terminal!))
    return await answered(store, task, a, 'user', `answered ${nameOf(a)}'s question in its conversation`, ack) ?? task
  }
  const { a, run } = await waiting(store, task, 'question', key, at)
  const term = await inspect(deps, task, a, run)
  if (!term || waitOf(term) !== 'question') stale(a, 'question')
  const ack = acknowledgement(a, term)
  await deps.call('terminal.send', { terminal: run.terminal, text: said }, 30000)
  return await answered(store, task, a, 'user', `answered ${nameOf(a)}'s question: ${said.slice(0, 300)}`, ack) ?? task
}

// press: the keys sent to that attempt's agent, whose screen is read there (pmPermission.ts).
export async function permitAttempt(deps: Deps, task: Task, allow: boolean, { key, at }: { key?: unknown, at?: unknown }, press: (run: Run, verify: (text: string) => void) => Promise<void>): Promise<Task> {
  const { store } = deps
  const { a, run } = await waiting(store, task, 'permission', key, at)
  const first = await inspect(deps, task, a, run)
  if (!first || waitOf(first) !== 'permission') stale(a, 'permission')
  const screen = await deps.call<{ text?: string }>('terminal.read', { terminal: run.terminal, lines: 0 }, 3000)
  if (permissionHash(first, screen?.text ?? '') !== a.asks?.promptHash) stale(a, 'permission')
  const term = await inspect(deps, task, a, run)
  if (!term || waitOf(term) !== 'permission') stale(a, 'permission')
  await press(run, text => {
    if (permissionHash(term, text) !== a.asks?.promptHash) stale(a, 'permission')
  })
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
  const term = await inspect(deps, task, a, run)
  if (!term) no(`Cannot verify the agent of ${nameOf(a)}`)
  const live = waitOf(term)
  if (a.asks && live !== a.asks.kind) stale(a, a.asks.kind)
  const why = tellRefusal({ ...task, state: live ? 'waiting' : 'working', waitKind: live }, wake)
  if (why) no(why)
  let ack: Attempt['questionAck']
  if (live === 'question') {
    const asked = a.asks ? undefined : await askedQuestion(deps, run.terminal!)
    if (!a.asks && waitOf(await inspect(deps, task, a, run)) !== 'question') stale(a, 'question')
    ack = acknowledgement(a, term, asked)
  }
  await deps.call('terminal.send', { terminal: run.terminal, text: said }, 30000)
  const saved = await answered(store, task, a, by, `told ${nameOf(a)}: ${cmd.text.slice(0, 300)}`, ack)
  return { task: saved ?? task, sentTo: nameOf(a) }
}

// `read --attempt`: what that one's agent last said, ended or not.
export async function readAttempt(deps: PmLaunchDeps, task: Task, key: unknown, lines = READ_LINES) {
  const a = attemptNamed(task, key)
  if (typeof a === 'string') no(a)
  const run = (await deps.store.runs()).find(r => r.id === a.run)
  const said = run && !a.output && await inspect(deps, task, a, run, run.state === 'ended' ? 'history' : 'message')
    ? await lastWords(deps, run.terminal!, lines).catch(() => null) : undefined
  if (!said && !a.output) throw new HerdrError(run ? 'unreachable' : 'not_found', run ? `Nothing to read from ${nameOf(a)}: its conversation and its terminal are out of reach` : `Attempt ${a.key.toUpperCase()} has had no agent yet`)
  return { attempt: a.key.toUpperCase(), state: a.state, ...(a.why ? { why: a.why } : {}), running: !!run && run.state !== 'ended', ...(a.asks ? { waits: a.asks.kind } : {}), ...(said ?? { text: a.output }) }
}

// Its coordinator, once, on something of one attempt.
export const wakeForAttempt = async (deps: PmLaunchDeps, task: Task, key: AttemptKey, text: string) =>
  wakeCoordinators(deps, task, showIds(await deps.store.projects(), `${task.id} (${task.title}), attempt ${key.toUpperCase()}: ${text}`), Date.now())
