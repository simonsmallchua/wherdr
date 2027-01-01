// Agent state on herdr-core: core's documents read into a HerdrState, enriched
// (on-screen questions, previews) and broadcast on every change. One
// events.subscribe connection drives the polls (see startCoreEvents).
import fs from 'node:fs'
import path from 'node:path'
import type { ChatItem, HerdrState, Pane } from '../../shared/types'
import { currentAgentWait, explicitAgentWait, paneCanWait, terminalCanWait } from '../../shared/agentWaiting'
import { notificationCopy } from '../../shared/notificationCopy'
import { coordinatorTarget, type NotificationEvent } from '../../shared/notificationRules'
import { readCoreState, staleCoreDocs, useCoreSession } from './readCoreState'
import { CoreSession } from './coreSession'
import { type CoreAlertKind, createCoreAlerts } from './coreAlerts'
import { coreActivity, seenTurn, type CoreTerminal } from '../../shared/coreInventory'
import { asksTrust, readCoreScreen } from './coreScreen'
import { coreScreens } from './coreScreenDeps'
import type { TraySource } from '../../shared/pushTray'
import { notificationAllowed } from './notificationRules'
import { DATA_DIR, HOME, NOTIFY_SETTLE_MS, POLL_MS, log } from './env'
import { sleep } from './herdr'
import { deliveredMemory } from './delivered'
import { ownSends } from './agentMessages'
import { takeBackInterrupted } from './interruptRestore'
import { uploadNames } from '../../shared/queuedMatch'
import { startingState } from '../../shared/stateReady'
import { type TranscriptPane } from './transcripts'
import { type CoreTranscripts, createCoreTranscripts } from './coreTranscripts'
import { coreCall } from './core'
import { createCodexDaemonHistory } from './codexDaemon'
import { createCodexDaemonRpc } from './codexDaemonRpc'
import { createCorePreviews } from './corePreview'
import { createCoreMetadata } from './coreMetadata'
import { pushSend } from './push'
import { machineOfPane } from './machines'
import { createCodexStatus, dirWritable } from './codexStatus'
import { runLocal, setCodexKnownWeek } from './quotas'
import { pmStore } from './pmStore'
import { boardAgents } from './pmBoard'
import { asksNotTold, finishOf, holdFinish, userWroteTo, type Finish } from './pmFinish'
import { projectCoordinatorName } from '../../shared/pm/project'
import { shownTaskId } from '../../shared/pm/projectKey'
import { isLoginPrompt, LABEL } from '../../shared/pm/run'
import { cleanTitle } from '../../shared/paneTitle'
import { createHeld, heldFile } from './coreHeld'
import { coreInputDeps, coreSend, isSending } from './coreInput'
import { onSubmittingChange } from './submitting'

const fsp = fs.promises
const hcCall = <T>(method: string, params: object, timeout: number) => coreCall<T>(process.env.HC_SOCKET || '', method, params, timeout)

// Transcripts: the agent's process and start come from core, a remote
// machine's disk through its exec.
let coreTr: CoreTranscripts | null = null
function coreTranscriptsOf(): CoreTranscripts {
  return coreTr ||= createCoreTranscripts({
    call: hcCall, pane: findPane, localHome: HOME,
    codexHistory: createCodexDaemonHistory({ rpc: createCodexDaemonRpc(process.env.CODEX_HOME || path.join(HOME, '.codex')) }),
  })
}
let coreSubtitles: ReturnType<typeof createCorePreviews> | null = null
const corePreviews = () => coreSubtitles ||= createCorePreviews({
  reply: p => coreTranscriptsOf().latestReply(p),
  read: async address => (await hcCall<{ text?: string }>('terminal.read', { terminal: address }, 4000)).text || '',
  viewed: isViewed,
  wake: () => scheduleCorePoll(),
})
const coreMetadata = createCoreMetadata({
  model: p => coreTranscriptsOf().sessionModel(p),
  wake: () => scheduleCorePoll(),
})
export const transcripts = {
  chat: (p: TranscriptPane, o: Parameters<CoreTranscripts['chat']>[1] = {}) => coreTranscriptsOf().chat(p, o),
  preview: (p: TranscriptPane) => coreTranscriptsOf().preview(p),
  image: (p: TranscriptPane, file: string | null, ref: string | null, i: number) => coreTranscriptsOf().image(p, file, ref, i),
  model: (p: TranscriptPane) => coreTranscriptsOf().model(p),
  locate: (p: TranscriptPane) => coreTranscriptsOf().locate(p),
  ompSession: (p: TranscriptPane) => coreTranscriptsOf().ompSession(p),
  jobs: (p: TranscriptPane) => coreTranscriptsOf().jobs(p),
  openJobs: (p: TranscriptPane, since: number) => coreTranscriptsOf().openJobs(p, since),
  pendingTool: (p: TranscriptPane) => coreTranscriptsOf().pendingTool(p),
  pendingAsk: (p: TranscriptPane) => coreTranscriptsOf().pendingAsk(p),
  pendingClaudeQuestions: (p: TranscriptPane) => coreTranscriptsOf().pendingClaudeQuestions(p),
  search: (p: TranscriptPane, query: string, deadline: number) => coreTranscriptsOf().search(p, query, deadline),
  forget: (id: string) => coreTranscriptsOf().forget(id),
}

// ---------------------------------------------------------------- clients
// What each device is looking at (no notification for the agent shown on screen),
// its kind and when the user last used it (`ui open` goes to that one).
// `visible`: on screen, focused and recently used (the notification lease).
// `shown`: only on screen, which is what the screen poll's pace follows.
export interface EventClient { send: (data: string) => void, pane: string | null, visible: boolean, shown?: boolean, device?: 'phone' | 'computer', activeAt?: number }
export const eventClients = new Map<string, EventClient>()

let state: HerdrState = startingState()
let stateJson = JSON.stringify(state)
export const getStateJson = () => stateJson
export const getState = () => state
export const findPane = (id: string | null | undefined) => state.panes.find(p => p.id === id)

function broadcastState() {
  for (const c of eventClients.values()) {
    try { c.send(stateJson) }
    catch { /* client gone */ }
  }
}

const trayChanged = JSON.stringify({ type: 'push-tray-changed' })
let trayTimer: ReturnType<typeof setTimeout> | undefined
// Clients fetch authoritative statuses only if their browser has tray items.
export function announceTrayChange() {
  if (trayTimer || !eventClients.size) return
  trayTimer = setTimeout(() => {
    trayTimer = undefined
    for (const c of eventClients.values()) {
      try { c.send(trayChanged) } catch { /* client gone */ }
    }
  }, 100)
  trayTimer.unref?.()
}

// The server is stopping (a restart for an update): open pages keep what they
// show until it is back, instead of switching to their offline look.
export function announceRestart() {
  const msg = JSON.stringify({ type: 'restarting' })
  for (const c of eventClients.values()) {
    try { c.send(msg) }
    catch { /* client gone */ }
  }
}

export function isViewed(paneId: string) {
  for (const v of eventClients.values()) if (v.pane === paneId && v.visible) return true
  return false
}
// On someone's screen, used or not: a conversation (or its terminal window)
// watched without touching it is still read at the viewed pace.
export function isShown(paneId: string) {
  for (const v of eventClients.values()) if (v.pane === paneId && (v.visible || v.shown)) return true
  return false
}

// ---------------------------------------------------------------- Codex weekly window
// Latest Codex weekly window per machine, kept across restarts (quotas.ts).
const CODEX_WEEK_FILE = path.join(DATA_DIR, 'codex-week.json')
let codexWeekWrite: Promise<unknown> = Promise.resolve()
const codexStatus = createCodexStatus({
  machineOf: (id) => {
    const m = machineOfPane(id)
    if (!m || !m.home) return null
    const exec = m.exec
    return {
      key: m.info().baseKey || m.key, label: m.label, local: m.local, home: m.home, fs: m.fs,
      online: m.local || m.status === 'online',
      exec: exec ? (script, input, timeoutMs) => exec(script, [], { input, timeoutMs }) : null,
    }
  },
  // Codex screens are not read on core: the weekly window comes from its conversation.
  readScreen: () => Promise.reject(new Error('no screen on core')),
  rolloutOf: async p => (await transcripts.locate(p))?.file || null,
  agentPid: async () => null,
  runLocal,
  writable: dirWritable,
  onChange: () => { void poll() },
  log,
  loadWeeks: () => {
    try { return JSON.parse(fs.readFileSync(CODEX_WEEK_FILE, 'utf8')) } catch { return null }
  },
  saveWeeks: (weeks) => {
    const text = JSON.stringify(weeks) + '\n'
    // One write at a time, in order: the last one wins.
    codexWeekWrite = codexWeekWrite
      .then(() => fsp.mkdir(DATA_DIR, { recursive: true }))
      .then(() => fsp.writeFile(CODEX_WEEK_FILE, text, { mode: 0o600 }))
      .catch(() => {})
  },
})
setCodexKnownWeek((key, rolled) => codexStatus.knownWeek(key, state.panes, rolled))

// ---------------------------------------------------------------- taken back
// Messages taken back after a Stop (see interruptRestore.ts): hidden from the
// conversation, by text and time, until Claude's transcript drops them itself
// (next message written as their sibling).
const takenBack = new Map<string, { text: string, ts: string | null }[]>()
let takenBackSeq = 0
export const takenBackOf = (paneId: string) => ({ hidden: takenBack.get(paneId) || [], seq: takenBackSeq })
export function takeBack(paneId: string, item: { text: string, ts?: string | null, images?: number }): { text: string, lost: number } {
  takenBackSeq++
  takenBack.set(paneId, [...takenBackOf(paneId).hidden, { text: item.text, ts: item.ts || null }].slice(-20))
  setTimeout(poll, 50)
  // Photos Claude does not give back with the text are lost (it keeps no copy of them).
  return { text: item.text, lost: Math.max(0, (item.images || 0) - uploadNames(item.text).length) }
}

// After an interrupt: the prompt Claude put back into its field, taken out of
// it (see interruptRestore.ts). The transcript is looked for again: a brand new
// Claude's first message may be the only thing in it, and only just written.
export function takeBackFromClaude(p: Pane, io: { screen: () => Promise<string>, keys: (keys: string[]) => Promise<void> }): Promise<ChatItem | null> {
  return takeBackInterrupted({
    screen: io.screen,
    keys: io.keys,
    chat: async () => ownSends((await transcripts.chat(p, { fresh: true })).items || [], p.coreAddress ? deliveredMemory().to(p.coreAddress) : []),
    sleep,
    pending: () => [],
  }).catch(() => null)
}

// ---------------------------------------------------------------- held messages
// Sent while Codex installs or updates itself: typed once it is ready (coreHeld.ts),
// kept on disk so that a restart of wherdr resumes them.
// With the app's id (delivered.ts): typed once, listed as delivered. Checked
// as a repeat when held (prompt.post.ts), never again when typed: the user chose.
export const heldMessages: ReturnType<typeof createHeld> = createHeld((p, q) => coreSend(
  coreInputDeps(heldMessages), { pane_id: p.id, text: q.text, client_id: q.id, force: true }, { held: q, typed: () => userWroteTo(pmStore(), p.coreAddress) },
), Date.now, heldFile(path.join(DATA_DIR, 'held.json')))

// ---------------------------------------------------------------- poll
export async function poll() {
  lastCorePoll = Date.now()
  const previous = state
  const current = await readCoreState(previous)
  const prevMachines = previous.machines
  const machines = current.machines
  const connectivityChanged = current.ok !== previous.ok || machines?.length !== prevMachines?.length
    || machines?.some((m, i) => m.key !== prevMachines?.[i]?.key || m.status !== prevMachines?.[i]?.status)
  state = current
  if (connectivityChanged) announceTrayChange()
  // Core unreadable (its panes are the last known, none at startup): nothing is dropped.
  if (current.ok !== false) heldMessages.apply(current.panes)
  // The app's messages typed there lately: their "Not sent" records go (delivered.ts).
  for (const p of current.panes) {
    const ids = p.coreAddress ? deliveredMemory().ids(p.coreAddress) : []
    if (ids.length) p.delivered = ids
    const pasted = p.coreAddress ? deliveredMemory().pasted(p.coreAddress, isSending) : []
    if (pasted.length) p.unconfirmed = pasted
  }
  const coreStatus = new Map(current.panes.map(p => [p.id, p.status]))
  await coreScreens().enrich(current.panes).catch(() => {})
  if (state !== current) return
  // The screen can add a prompt core did not report, and the lease can end meanwhile.
  const now = Date.now()
  for (const p of current.panes) {
    if (p.externalWait && (!paneCanWait(p) || !currentAgentWait(p.externalWait, now))) delete p.externalWait
  }
  notifyScreenQuestions(coreStatus, now)
  if (coreAlerts && current.ok) for (const p of current.panes) {
    if (!p.coreAddress) continue
    const t = getTrayTerminal(p.coreAddress)
    if (!t || p.coreCreated !== t.created_ms || p.coreTurn !== t.turn || p.coreStamp !== (t.status_ms ?? undefined)) continue
    p.coreFinished = coreAlerts.finishedWindow(t)
    if (p.interaction === 'native' && p.prompt?.identity) {
      void coreAlerts.observePrompt(t, p.prompt.identity)
        .then(changed => { if (changed) announceTrayChange() }, e => log('notification:', e.message))
    }
  }
  void coreTranscriptsOf().observe(current.panes)
  corePreviews().apply(current.panes)
  coreMetadata.apply(current.panes)
  // A task's question or permission gone from its agent leaves Tasks to review now (pmMechanic.ts).
  if (current.ok !== false) { const panes = current.panes; void import('./pmMechanic').then(m => m.clearGoneWaits(pmStore(), panes)).catch(() => {}) }
  const json = JSON.stringify(current)
  if (json !== stateJson) {
    stateJson = json
    broadcastState()
    if (state.panes.length < previous.panes.length || state.panes.some((p, i) => {
      const prior = previous.panes[i]
      return p.prompt?.identity !== prior?.prompt?.identity || (p.prompt?.identity && p.id !== prior?.id)
    })) announceTrayChange()
  }
}

// ---------------------------------------------------------------- core events
// One events.subscribe connection instead of a poll every second. State is
// rebuilt (debounced) on each change; machines are read again every few seconds, and the
// poll comes back to POLL_MS while the connection is down.
let pollTimer: ReturnType<typeof setTimeout> | null = null
let stopped = false
let lastCorePoll = 0
let coreSession: CoreSession | null = null
let coreAlerts: ReturnType<typeof createCoreAlerts> | null = null

// A disconnected session has no authoritative terminals. For a remote, core can
// keep the last known terminal while that machine is away, so don't use it then.
export function getTrayTerminal(address: string) {
  const slash = address.indexOf('/')
  if (slash !== -1) {
    const host = address.slice(0, slash)
    if (state.ok !== true || !state.machines?.some(m => !m.local && m.label === host && m.status === 'online')) return
  }
  return coreSession?.get(address)
}

export function hasTrayFinishedOccurrence(terminal: CoreTerminal, stamp: number) {
  return coreAlerts?.finishedOccurrence(terminal, stamp) ?? false
}

function sameTrayOccurrence(before: CoreTerminal, after?: CoreTerminal) {
  return !!after && before.address === after.address && before.state === after.state && before.parent === after.parent &&
    before.created_ms === after.created_ms && before.turn === after.turn && before.status_ms === after.status_ms &&
    before.status?.state === after.status?.state && before.status?.msg === after.status?.msg
}

// A screen is authoritative only for the same live core occurrence after the
// read. An unavailable or unrecognized screen never proves a prompt is gone.
export async function getTrayPrompt(terminal: CoreTerminal, screenTrust = false) {
  const p = state.panes.find(p => p.coreAddress === terminal.address)
  const activity = coreActivity(terminal)
  if (!p || p.coreCreated !== terminal.created_ms || terminal.state !== 'live' || terminal.parent ||
    (screenTrust ? p.agent !== 'claude' : activity !== 'blocked' && activity !== 'error')) return
  const text = await coreScreens().fresh(p).catch(() => '')
  const current = getTrayTerminal(terminal.address)
  if (!text || current?.state !== 'live' || current.parent || !sameTrayOccurrence(terminal, current)) return
  const screen = readCoreScreen(text, p.agent, screenTrust ? undefined : 'blocked')
  if (screenTrust && !asksTrust(text)) return screen.interaction === 'input' ? null : undefined
  return screen.interaction === 'native' ? screen.choices?.identity : undefined
}
// Core events come in bursts (a streaming agent, a resize): each poll is still
// debounced by `debounceMs`, and two event polls start at least `gapMs` apart,
// so a burst does not broadcast the whole state many times a second. One poll
// at a time; an event during a poll asks for another one after it.
export function corePollGate(run: () => Promise<void>, { debounceMs = 50, gapMs = 400, now = Date.now, active = (): boolean => true }: { debounceMs?: number, gapMs?: number, now?: () => number, active?: () => boolean } = {}) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let busy = false
  let again = false
  let last = -Infinity
  function schedule() {
    if (timer || !active()) return
    if (busy) { again = true; return }
    timer = setTimeout(async () => {
      timer = null
      if (busy) { again = true; return }
      busy = true
      last = now()
      try { await run() } finally {
        busy = false
        if (again) { again = false; schedule() }
      }
    }, Math.max(debounceMs, last + gapMs - now()))
  }
  function cancel() {
    if (timer) clearTimeout(timer)
    timer = null
    again = false
  }
  return { schedule, cancel }
}
const corePolls = corePollGate(() => poll(), { active: () => !stopped })
const scheduleCorePoll = corePolls.schedule
/** Another poll soon, through the same debounce and gap as core's events. */
export const wakeCorePoll = () => scheduleCorePoll()

export function startPolling() {
  stopped = false
  // A send to Claude starts or ends: its "Sending…" changes on every open page now.
  onSubmittingChange(scheduleCorePoll)
  const endpoint = process.env.HC_SOCKET
  if (endpoint) {
    coreAlerts = createCoreAlerts({
      settleMs: NOTIFY_SETTLE_MS, current: getTrayTerminal,
      prompt: async t => (await getTrayPrompt(t)) ?? undefined,
      send: (a, k, since, source) => { notifyCorePane(a, k, since, source).catch(e => log('notification:', e.message)) },
    })
    coreSession = new CoreSession({ endpoint,
      onEvent: (e, before, after) => {
        coreAlerts?.onEvent(e, before, after)
        if (before
          ? !sameTrayOccurrence(before, after) || (after && before.labels !== after.labels && seenTurn(before) !== seenTurn(after))
          : after) announceTrayChange()
      },
      onChange: (what) => {
        if (what !== 'terminal') staleCoreDocs()
        if (what === 'snapshot') {
          coreAlerts?.resync(address => coreSession?.get(address))
          announceTrayChange()
        }
        scheduleCorePoll()
      },
      onStatus: (connected) => {
        if (!connected) coreAlerts?.pause()
        scheduleCorePoll()
      },
      statusTime: a => hcCall<{ status_ms?: number | null }>('terminal.get', { terminal: a }, 3000).then(t => t?.status_ms) })
    useCoreSession(coreSession)
    coreSession.start()
  }
  const loop = async () => {
    if (!coreSession?.connected || Date.now() - lastCorePoll > 5000) await poll()
    if (!stopped) pollTimer = setTimeout(loop, coreSession?.connected ? 5000 : POLL_MS)
  }
  void loop()
}

export function stopPolling() {
  stopped = true
  coreSession?.stop()
  coreAlerts?.stop()
  coreSession = null
  coreAlerts = null
  useCoreSession(null)
  corePolls.cancel()
  if (pollTimer) clearTimeout(pollTimer)
  if (trayTimer) clearTimeout(trayTimer)
  trayTimer = undefined
}

// ---------------------------------------------------------------- notifications
const AGENT_LABEL: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode', cursor: 'Cursor', omp: 'OMP', agy: 'Antigravity' }
const agentLabel = (k: string | null) => (k && AGENT_LABEL[k]) || (k ? k[0]!.toUpperCase() + k.slice(1) : 'Agent')

const isTaskAgent = async (address: string) => {
  try { const pm = pmStore(); return (await pm.enabled()) && (await pm.runs()).some(r => r.terminal === address && r.state !== 'ended') }
  catch { return false }
}

// Alfred's or a project coordinator's terminal: its coordinator exception
// decides, and its push names it (Alfred's name, else the coordinator's: projectCoordinatorName).
const coordinatorAt = async (address: string) => {
  try {
    const store = pmStore(), c = (await store.coordinators()).find(x => x.terminal === address)
    if (!c) return undefined
    const p = (await store.projects()).find(x => x.key === c.project)
    const name = p ? projectCoordinatorName(p) : (await (await import('./pmCoordinator')).alfredView({ store })).name
    return { target: coordinatorTarget(c.project), name }
  } catch { return undefined }
}

// A trust question only the screen shows, core reporting no status (Claude's box for a
// folder added with --add-dir, at its start: WHR-648): core's alerts never see it, so its
// push goes from here, once per question. Only once it stayed up SCREEN_ASK_MS: the box of
// a folder wherdr made is answered by wherdr within that time (answerOwnTrust, syncWaits).
const SCREEN_ASK_MS = 10_000
const screenAsked = new Map<string, { asked: string, at: number, sent?: true }>()
function notifyScreenQuestions(coreStatus: Map<string, string | null | undefined>, now = Date.now()) {
  for (const p of state.panes) {
    const core = coreStatus.get(p.id)
    const asked = (!core || core === 'unknown') && p.status === 'blocked' && p.coreAddress && /\bone\s+you\s+trust\?/.test(p.prompt?.question || '') ? p.prompt!.identity || p.prompt!.question! : null
    let seen = screenAsked.get(p.id)
    if (asked === null) { screenAsked.delete(p.id); continue }
    if (seen?.asked !== asked) screenAsked.set(p.id, seen = { asked, at: now })
    if (seen.sent || now - seen.at < SCREEN_ASK_MS) continue
    seen.sent = true
    // A redraw or disappearance replaces the entry, even if the text comes back.
    const occurrence = seen
    notifyScreenTrust(p.coreAddress!, asked, () => screenAsked.get(p.id) === occurrence).catch(e => log('notification:', e.message))
  }
  for (const id of screenAsked.keys()) if (!state.panes.some(p => p.id === id)) screenAsked.delete(id)
}

async function notifyScreenTrust(address: string, asked: string, isCurrent: () => boolean) {
  const t = getTrayTerminal(address)
  let source: TraySource | undefined
  // Without a core status stamp, track only a freshly verified native prompt
  // on an exact generation and turn. Otherwise preserve the untracked alert.
  if (t?.state === 'live' && !t.parent && coreActivity(t) === 'unknown' &&
    t.created_ms !== undefined && t.created_ms > 0 && Number.isFinite(t.created_ms) &&
    t.turn !== undefined && Number.isSafeInteger(t.turn) && t.turn >= 0 &&
    await getTrayPrompt(t, true) === asked) {
    source = { kind: 'question', key: address, created: t.created_ms, turn: t.turn, prompt: asked }
  }
  if (!isCurrent()) return
  await notifyCorePane(address, 'needs-you', undefined, source, isCurrent)
}

// The agent's last message, whole.
const lastSaid = async (p: Pane) => (await transcripts.chat(p)).items?.findLast(i => i.role === 'assistant' && i.text.trim())?.text ?? ''

// A turn that ended on a confirmed external wait is a pause, not a finished job. Only
// its own label, or the evidence the PM engine already stored, says so.
async function pausedOnWait(id: string, address: string) {
  const taskAgent = (await isTaskAgent(address)) ? (await boardAgents(pmStore()).catch(() => undefined))?.[address] : undefined
  const terminal = coreSession?.get(address), pane = findPane(id), now = Date.now()
  return !!pane && paneCanWait(pane) && !taskAgent?.needsYou
    && (!!explicitAgentWait(terminal, now) || (!!currentAgentWait(taskAgent?.externalWait, now) && terminalCanWait(terminal)))
}

async function notifyCorePane(address: string, kind: CoreAlertKind, since?: number, source?: TraySource, isCurrent?: () => boolean) {
  const p = state.panes.find(x => x.coreAddress === address)
  if (!p) return
  const terminal = coreSession?.get(address)
  let message: Promise<string> | undefined
  const said = () => message ??= lastSaid(p).catch(() => '')
  // Before anything is left out: a turn seen on screen is told too.
  const about: Finish | null = kind === 'finished' ? await finishOf(pmStore(), address, terminal?.labels, said) : { event: 'ask' }
  if (!about || isViewed(p.id)) return
  // A project task's agent waiting for the user goes into the grouped push of what waits for the user (pmDecisions.ts).
  if (kind === 'needs-you' && await isTaskAgent(address)) return
  const { event, or, task, taskTitle, asks } = about
  const coordinator = await coordinatorAt(address)
  const allowed = (e: NotificationEvent) => notificationAllowed(e, state, p, { machine: p.machine ?? '', ...(coordinator ? { coordinator: coordinator.target } : {}) })
  const agent = agentLabel(p.agent)
  const subject = coordinator?.name || cleanTitle(p.label || p.title || p.name) || agent
  const machine = p.machine && state.machines?.find(m => m.key === p.machine)?.label
  const context = coordinator ? '' : machine ? `${agent} · ${machine}` : agent
  const send = async () => {
    // What it counts as says what it is told as: a question switched off is a plain finish.
    const as = await allowed(event) ? event : or && await allowed(or) ? or : null
    if (!as || isViewed(p.id) || isCurrent?.() === false) return
    // Never a question or a coordinator's reply: those always reach the user.
    if (kind === 'finished' && event !== 'ask' && !coordinator && await pausedOnWait(p.id, address)) return
    let copy
    if (as === 'ask') {
      const status = terminal?.status?.msg ?? ''
      const report = terminal?.labels?.[LABEL.report]
      const command = p.prompt?.detail?.command ?? /^approve(?:\s+[\w-]+)?:\s*(.+)/i.exec(status)?.[1]
      if (kind === 'finished') {
        copy = notificationCopy('ask', subject, asks?.[0], context)
      } else if (p.screen?.kind === 'login' || report === 'blocked:auth' || isLoginPrompt(status)) {
        copy = notificationCopy('login', subject, `Log in to ${agent} again`, context)
      } else if (terminal?.status?.state === 'error') {
        copy = notificationCopy('failed', subject, 'Check the error', context)
      } else if (command || p.prompt?.detail || report === 'blocked:permission' || /^permission prompt\b/i.test(status)) {
        copy = notificationCopy('permission', subject, command, context)
      } else {
        copy = notificationCopy('ask', subject, p.prompt?.question || status, context)
      }
    } else if (task) {
      const shown = shownTaskId(await pmStore().projects(), task)
      const reviewer = (terminal?.labels?.[LABEL.role] ?? p.role) === 'reviewer'
      copy = notificationCopy(as === 'scheduled' ? 'automation-finished' : reviewer ? 'reviewer-finished' : 'worker-finished', shown, undefined, taskTitle)
    } else if (coordinator) {
      copy = notificationCopy(as === 'scheduled' ? 'scheduled' : 'replied', subject, undefined, event === 'ask' ? '' : await said())
    } else {
      copy = notificationCopy('finished', subject, undefined, context)
    }
    if (isViewed(p.id) || isCurrent?.() === false) return
    if (source?.kind === 'question') {
      if (source.stamp !== undefined) {
        if (!coreAlerts?.questionCurrent(source)) return
      } else {
        // A verified screen-only trust prompt can be replaced while policy awaits.
        // Recheck before pushSend gives it a new tray order.
        const current = getTrayTerminal(address)
        if (!current || coreActivity(current) !== 'unknown' || current.created_ms !== source.created || current.turn !== source.turn ||
          await getTrayPrompt(current, true) !== source.prompt ||
          !sameTrayOccurrence(current, getTrayTerminal(address)) || isViewed(p.id)) return
      }
    }
    const badge = state.panes.filter(x => x.status === 'blocked' || x.status === 'done').length
    // A newer screen occurrence can be observed while the fresh read is pending.
    if (isCurrent?.() === false) return
    const sent = await pushSend({ ...copy, tag: `pane-${p.id}`, url: `/#/a/${encodeURIComponent(p.id)}`, badge, source })
    return sent ? as : undefined
  }
  // Held: the switches and exceptions as they are when it goes.
  if (task) holdFinish(task, async () => { if (!isViewed(p.id)) await send() }, undefined, since)
  else if (await send() !== 'ask' && asks) await asksNotTold(pmStore(), address, asks)
}
