// Global app state: live agents (WebSocket /ws/events), device
// settings, lock, API calls. Module singletons (client app).
import { createSocketProbe } from '~/utils/socketProbe'
import { backoff } from '~/utils/backoff'
import { refreshNotificationTray } from '~/utils/notificationTray'
import { DESK_QUERY, SIDE_PANEL_QUERY, SLIM_QUERY, TABLET_QUERY, provesHardwareKeyboard } from '~/utils/layoutMode'
import type { AppConfig, AuthStatus, HerdrState, MachineConfig, MachineInfo, Pane, Quotas } from '#shared/types'
import { LOCAL, splitId } from '#shared/ids'
import { isAppLink } from '#shared/appLinks'
import type { UiOpenEvent } from '#shared/uiOpen'
import { parseShowLine, type UiShowEvent } from '#shared/uiShow'
import { clearOffline, readHome, saveHome, type SavedHome } from '~/utils/offlineCache'
import { coreRouteAllowed } from '#shared/coreRoutes'
import { leaseFromStatus, mayReadOffline, readOfflineAccess, setOfflineAccess, type OfflineAccess } from '~/utils/offlineAccess'
import { activeTerminalRenderer, parseTerminalRenderer } from '~/utils/terminalRenderer'
import type { ActiveTerminalRenderer } from '~/utils/terminalRenderer'
import { settleState } from '#shared/stateReady'
import { READY_SORTS, type ReadySort } from '#shared/spaces'
import { DEADLINE_WARNING_MS } from '#shared/sessionLimit'
import { effectiveTypingSpeed, encryptedTextActive, parseTypingSettings } from '~/utils/typewriter'
import { readAgentOrder, readHiddenAgents } from '~/utils/agentChoices'
import { readNamedAgents, type NamedAgent } from '#shared/pm/namedAgents'
import { checkNewVersionOnWake } from './useAppVersion'
import { onceEvery } from '~/utils/onceEvery'
import { keepIfSame } from '~/utils/keepIfSame'
import { migrateContentWidth } from '~/utils/contentWidth'
import { readQuotaDisplay } from '~/utils/quotas'
import { paneFallback } from '~/utils/viewMode'
import { menuAsSheet } from '~/utils/menuRoute'
import { DICTATION_KEY, parseDictationChoice } from '~/utils/dictation/compose'
import { ENGINES } from '~/utils/dictation/registry'
import { flag, settingsSync, syncedRef } from './useSyncedSettings'
import type { SettingsMap } from '#shared/settings'
import type { QuotaDisplay } from '~/utils/quotas'
import type { ContentWidth } from '~/utils/contentWidth'
import { PHONE_KEY_HIDDEN_KEY, PHONE_KEY_ORDER_KEY, readHiddenKeys, readKeyOrder, writeHiddenKeys, writeKeyOrder, type PhoneKeyId } from '~/utils/keybarOrder'

const ls = {
  get(k: string) {
    try { return localStorage.getItem(k) }
    catch { return null }
  },
  set(k: string, v: string) {
    try { localStorage.setItem(k, v) }
    catch { /* stockage indisponible */ }
  },
  remove(k: string) {
    try { localStorage.removeItem(k) }
    catch { /* storage unavailable */ }
  },
}

export const herdrState = shallowRef<HerdrState>({ ok: false, workspaces: [], panes: [] })
let fullState: HerdrState = herdrState.value
// Every open session's state, as the server follows them.
export const allSessionsState = shallowRef<HerdrState>(fullState)
export const eventsOpen = ref(false)
export const netDown = ref(false)
export const cachedAt = ref<number | null>(null)
// Just opened, or back in the foreground, and no live state yet: the last known
// state shows with a quiet "Connecting…" (ConnectingTag). It ends with the live
// state, or offline (netDown) once the wait is over.
export const connecting = ref(false)
// Display only: a cut can leave the last state on screen and the send gate
// open during linkGrace. Opening a replacement socket alone is not recovery.
export const reconnecting = ref(false)
export const offlineView = computed(() => cachedAt.value !== null && !connecting.value)
// The live connection as views show it: a cut shorter than the "Connection
// lost" delay (a server restart for an update) leaves every view as it was,
// with no offline placeholder in between.
const linkGrace = ref(false)
export const linkShown = computed(() => eventsOpen.value || linkGrace.value)
// What is on screen is live: an answer or a key goes to what the user sees.
export const liveNow = computed(() => linkShown.value && !offlineView.value && !connecting.value)
export const locked = ref(false)
export const appConfig = ref<AppConfig>({ kinds: ['claude', 'codex'], home: '', dirs: [], push: { enabled: false, key: null, devices: 0 } })
// Machine name (HOST_LABEL on the server): "<name> · herdr", otherwise "herdr".
export const hostLabel = ref('')
export const brandLabel = computed(() => 'wherdr')
export const curPane = ref<string | null>(null)
export const pageVisible = ref(true)
// Every visible wake, including pageshow/online with unchanged visibility.
export const socketWake = ref(0)

// Device settings.
// Display preferences without anything specific to the device are kept on the
// server and follow the user (shared/settings.ts, useSyncedSettings.ts); the
// others stay on this device.
export const showCounters = syncedRef('showCounters', flag.read(true), flag.write)
export const showQuotas = syncedRef('showQuotas', flag.read(true), flag.write)

if (import.meta.client) {
  // Leftovers of removed settings: the paste journal, the compact list
  // (1.x and 2.x keys) and Show terminals.
  for (const key of ['pasteJournalEnabled', 'compactList', 'compactListV2', 'showShells']) {
    try { localStorage.removeItem(key) } catch { /* storage unavailable */ }
  }
}
export const autoReorderReady = syncedRef('autoReorderReady', flag.read(true), flag.write)
// Sorting of Ready (see shared/spaces.ts sortReady).
export const readySort = syncedRef<ReadySort>('readySort', raw => ((READY_SORTS as readonly string[]).includes(raw || '') ? raw as ReadySort : 'herdr'), v => v)
export const quotaDisplay = syncedRef<QuotaDisplay>('quotaDisplay', readQuotaDisplay, v => v)
export const hiddenAgents = syncedRef<string[]>('hiddenAgents', readHiddenAgents, v => JSON.stringify(v), { deep: true })
// Settings › Agents order: the first offered agent is the default everywhere.
export const agentOrder = syncedRef<string[]>('agentOrder', readAgentOrder, v => JSON.stringify(v), { deep: true })
// Settings › Agents › Named agents (shared/pm/namedAgents.ts), read by the engine too.
export const namedAgents = syncedRef<NamedAgent[]>('namedAgents', readNamedAgents, v => JSON.stringify(v), { deep: true })
// Content width on a computer; migration of the old preference.
export const contentWidth = ref<ContentWidth>(migrateContentWidth(ls.get('contentWidth'), ls.get('chatWidth')))
watch(contentWidth, (v) => {
  ls.set('contentWidth', v)
  if (import.meta.client) {
    try { localStorage.removeItem('chatWidth') } catch { /* stockage indisponible */ }
    document.documentElement.dataset.contentWidth = v
  }
}, { immediate: true })
// Independent settings; migration of the old modes on first read.
const savedTyping = parseTypingSettings(ls.get('typewriterSpeed'), ls.get('encryptedText'), ls.get('typewriterMode'), ls.get('typewriter'))
// Writes the new keys right at migration so as no longer to depend on the
// old values on the next launches.
if (import.meta.client) {
  ls.set('typewriterSpeed', savedTyping.speed)
  ls.set('encryptedText', savedTyping.encrypted ? '1' : '0')
}
export const typewriterSpeed = syncedRef('typewriterSpeed', raw => parseTypingSettings(raw, '0', null, null).speed, v => v)
export const encryptedText = syncedRef('encryptedText', flag.read(true), flag.write)
export const conversationToolActions = syncedRef<'compact' | 'full' | 'none'>('conversationToolActions', raw => (raw === 'compact' || raw === 'none' ? raw : 'full'), v => v)
export const conversationNotices = syncedRef<'compact' | 'expanded'>('conversationNotices', raw => (raw === 'expanded' ? raw : 'compact'), v => v)
export const reducedMotion = ref(false)
if (import.meta.client) {
  const mq = matchMedia('(prefers-reduced-motion: reduce)')
  reducedMotion.value = mq.matches
  mq.addEventListener('change', (e) => { reducedMotion.value = e.matches })
}
export const typingSpeed = computed(() => effectiveTypingSpeed(typewriterSpeed.value, reducedMotion.value))
export const typewriterActive = computed(() => typingSpeed.value !== 'off')
export const encryptedActive = computed(() => encryptedTextActive(typewriterSpeed.value, encryptedText.value, reducedMotion.value))
// Dictation engine of this device (Settings › Conversation): off by default.
export const dictationEngine = ref(parseDictationChoice(ls.get(DICTATION_KEY), Object.keys(ENGINES)))
watch(dictationEngine, v => ls.set(DICTATION_KEY, v))
// Account quotas (read by QuotaStrip, also shown in the machine headers).
export const homeQuotas = ref<Quotas | null>(null)
export const fontSize = ref(Number(ls.get('fontSize')) || 12)
watch(fontSize, v => ls.set('fontSize', String(v)))
// Experimental touch physics is a device rendering preference, like the renderer.
export const smoothTouchScrolling = ref(ls.get('smoothTouchScrolling') === '1')
watch(smoothTouchScrolling, v => ls.set('smoothTouchScrolling', v ? '1' : '0'))

export const terminalRenderer = ref(parseTerminalRenderer(ls.get('terminalRenderer')))
watch(terminalRenderer, v => ls.set('terminalRenderer', v))
// OSC 52 copies of the agents written to this device's clipboard (on by default).
export const agentClipboard = ref(ls.get('agentClipboard') !== '0')
watch(agentClipboard, v => ls.set('agentClipboard', v ? '1' : '0'))
// Order of the phone key bar (utils/keybarOrder.ts), the same in the
// Conversation and the Terminal. The default order is not stored.
export const phoneKeyOrder = ref<PhoneKeyId[]>(readKeyOrder(ls.get(PHONE_KEY_ORDER_KEY)))
watch(phoneKeyOrder, (v) => {
  const raw = writeKeyOrder(v)
  if (raw === null) ls.remove(PHONE_KEY_ORDER_KEY)
  else ls.set(PHONE_KEY_ORDER_KEY, raw)
})
// Keys hidden from that bar, kept on this device like the order.
export const phoneKeyHidden = ref<PhoneKeyId[]>(readHiddenKeys(ls.get(PHONE_KEY_HIDDEN_KEY)))
watch(phoneKeyHidden, (v) => {
  const raw = writeHiddenKeys(v)
  if (raw === null) ls.remove(PHONE_KEY_HIDDEN_KEY)
  else ls.set(PHONE_KEY_HIDDEN_KEY, raw)
})
// The engine actually loaded in xterm; kept after the terminal view
// is closed so Settings can show the last observed result.
export const terminalRenderStatus = ref<ActiveTerminalRenderer | null>(null)
const webglAvailable = ref<boolean | null>(null)
export function reportTerminalRenderer(active: ActiveTerminalRenderer) {
  terminalRenderStatus.value = active
  if (active !== 'html') webglAvailable.value = active === 'webgl'
}
export function refreshTerminalRenderStatus() {
  if (terminalRenderer.value === 'html') {
    terminalRenderStatus.value = 'html'
    return
  }
  if (webglAvailable.value === null && import.meta.client) {
    try {
      const canvas = document.createElement('canvas')
      const gl = canvas.getContext('webgl2')
      webglAvailable.value = Boolean(gl)
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
    } catch { webglAvailable.value = false }
  }
  terminalRenderStatus.value = activeTerminalRenderer(terminalRenderer.value, webglAvailable.value === true)
}
if (import.meta.client) {
  window.addEventListener('storage', (event) => {
    if (event.key === 'smoothTouchScrolling') smoothTouchScrolling.value = event.newValue === '1'
    if (event.key === PHONE_KEY_ORDER_KEY) phoneKeyOrder.value = readKeyOrder(event.newValue)
    if (event.key === PHONE_KEY_HIDDEN_KEY) phoneKeyHidden.value = readHiddenKeys(event.newValue)
    if (event.key === 'terminalRenderer') {
      terminalRenderer.value = parseTerminalRenderer(event.newValue)
      refreshTerminalRenderStatus()
    }
  })
}
// Presentation mode per pane: only an explicit choice is remembered (the
// selector, Ctrl+`, the phone icons — 'chat' included, so switching back
// sticks); a pane without one follows the device default on a computer
// (defaultViewMode, chosen in Settings › Desktop), the conversation on the
// phone. A change of the default applies at once to the panes without one.
export type PaneViewMode = 'chat' | 'term'
function loadViewModes(): Record<string, PaneViewMode> {
  try {
    const v = JSON.parse(ls.get('viewModes') || '{}')
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}
const viewModes = reactive(loadViewModes())
export const defaultViewMode = syncedRef<'chat' | 'term'>('defaultViewMode', raw => (raw === 'term' ? 'term' : 'chat'), v => v)
export const paneViewMode = (id: string): PaneViewMode =>
  (viewModes[id] === 'term' || viewModes[id] === 'chat' ? viewModes[id] : paneFallback({ desk: desk.value, defaultMode: defaultViewMode.value }))
export function setPaneViewMode(id: string, m: PaneViewMode) {
  viewModes[id] = m
  ls.set('viewModes', JSON.stringify(viewModes))
}
// Vanished panes: we forget their tab, but only for online
// machines (a machine not yet reconnected has not listed its panes yet).
function pruneViewModes(s: HerdrState) {
  if (!s.ok) return
  const alive = new Set(fullState.panes.map(p => p.id))
  const online = new Set([LOCAL, ...(fullState.machines || []).filter(m => m.status === 'online').map(m => m.key)])
  let changed = false
  for (const id of Object.keys(viewModes)) {
    if (!alive.has(id) && online.has(splitId(id).machine)) { delete viewModes[id]; changed = true }
  }
  if (changed) ls.set('viewModes', JSON.stringify(viewModes))
}
watch(herdrState, pruneViewModes)

// Computer (≥ 900 px, or a tablet in portrait): list as a sidebar, agent on
// the right. Slim: narrower than 1024 px, the list slides over the agent
// (utils/layoutMode.ts).
export const desk = ref(false)
export const slim = ref(false)
// Room for Settings beside the conversation (≥ 1280 px, utils/settingsPanel.ts).
export const sidePanelRoom = ref(false)
// The panel's "Open full page": the next move to /settings stays a page.
export const fullSettingsOnce = ref(false)
// An agent's `ui open` (shared/uiOpen.ts), until its conversation's view takes
// it (AgentView.vue); then who opened the Settings panel, on which section.
export const uiOpenRequest = ref<UiOpenEvent | null>(null)
export const uiOpenedBy = ref<{ by: string, section: string } | null>(null)
// An agent's `ui show` (shared/uiShow.ts), until its conversation's view takes
// it; then what is shown, beside the conversation or in a sheet (UiShowPanel.vue).
export const uiShowRequest = ref<UiShowEvent | null>(null)
export const uiShown = ref<UiShowEvent | null>(null)
// Slim: the list opened over the agent (HomeView; backdrop in app.vue).
export const listDrawer = ref(false)
// Tablet (shortest side ≥ 700 px, or a touch tablet's screen while the
// on-screen keyboard shortens the window) and hardware keyboard seen (a key an
// on-screen keyboard does not send); forgotten on a touch, when the message
// field loses focus, or when the on-screen keyboard shows.
export const tablet = ref(false)
export const hardwareKeyboard = ref(false)
if (import.meta.client) {
  const tq = matchMedia(TABLET_QUERY)
  tablet.value = tq.matches
  tq.addEventListener('change', () => { tablet.value = tq.matches })
  window.addEventListener('keydown', (e) => { if (provesHardwareKeyboard(e)) hardwareKeyboard.value = true }, true)
  // The proof only covers the current typing: a touch (the on-screen keyboard,
  // possibly floating, may be next) or leaving the message field forgets it.
  const forget = () => { hardwareKeyboard.value = false }
  window.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') forget() }, true)
  window.addEventListener('touchstart', forget, { capture: true, passive: true })
  window.addEventListener('focusout', (e) => { if ((e.target as Element | null)?.closest?.('.prompt')) forget() }, true)
}
if (import.meta.client) {
  const mq = matchMedia(DESK_QUERY)
  const narrow = matchMedia(SLIM_QUERY)
  const room = matchMedia(SIDE_PANEL_QUERY)
  const read = () => { desk.value = mq.matches; slim.value = mq.matches && narrow.matches; sidePanelRoom.value = mq.matches && room.matches }
  room.addEventListener('change', read)
  read()
  mq.addEventListener('change', read)
  narrow.addEventListener('change', read)
}
// Touch screen (phone, tablet): menus open as the bottom sheet, even on a
// computer layout (utils/menuRoute.ts).
export const coarse = ref(false)
if (import.meta.client) {
  const mq = matchMedia('(pointer: coarse)')
  coarse.value = mq.matches
  mq.addEventListener('change', () => { coarse.value = mq.matches })
}
export const sheetMenus = computed(() => menuAsSheet({ desk: desk.value, coarse: coarse.value }))

export const currentPane = computed<Pane | undefined>(() => herdrState.value.panes.find(p => p.id === curPane.value))

// ---------------------------------------------------------------- machines
// Several machines (Herdr SSH profiles): `machines` is only sent if
// there are at least two; with a single one, the app stays exactly as before.
export const machines = computed<MachineInfo[]>(old => keepIfSame(old, herdrState.value.machines || []))
// Those that stay: a temporary one is on no tab and not in New.
export const lastingMachines = computed(() => machines.value.filter(m => !m.temporary))
export const multiMachine = computed(() => lastingMachines.value.length > 1 || Boolean(machines.value[0]?.baseKey))
export const machineInfo = (key: string | null | undefined) => machines.value.find(m => m.key === (key || ''))
// `uname -s` of a pane's machine ('Darwin' = macOS); the local one from the config.
// Machines offered by the "New agent" sheet (null
// with a single machine); online according to the live state (the config may
// have been read before the connection).
export const machineChoices = computed(() => (multiMachine.value ? (appConfig.value.machines || []).filter(m => machines.value.some(s => s.key === m.key)) : null))
export const machineOnline = (m: MachineConfig) => m.local || (machineInfo(m.key)?.status === 'online' && Boolean(m.home))
export const machineStateOf = (m: MachineConfig) => (m.local ? 'online' : machineInfo(m.key)?.status || 'offline')
export const machineName = (key: string | null | undefined) => {
  const m = machineInfo(key)
  return m ? m.label || t('This machine') : ''
}
// Pane of an unreachable machine: its last state, grayed out.
export const paneStale = (p: Pane | null | undefined) => {
  const m = p ? machineInfo(p.machine) : undefined
  return Boolean(m && m.status !== 'online')
}
// Said in a list in place of a stale pane's last state, in the conversation
// header's words: "Offline · mac-mini" ('' while its machine is online).
export const paneOfflineLabel = (p: Pane | null | undefined) => {
  const m = p ? machineInfo(p.machine) : undefined
  if (!m || m.status === 'online') return ''
  return `${m.status === 'connecting' ? t('Reconnecting…') : t('Offline')} · ${machineName(m.key) || m.key}`
}
// "Open in editor" applies to a pane with a folder on a Mac. The core state does not
// give a remote machine's system: unknown is offered, the server answers "not a Mac".
export const canOpenOnMachine = (p: Pane | null | undefined) => {
  const os = p ? machineInfo(p.machine)?.os : undefined
  return Boolean(p?.cwd && !paneStale(p) && (!os || os === 'Darwin'))
}
// The agent's folder in its default editor, on the agent's machine (checked server-side).
// Shared by the agent menu entry and the Mod+Alt+O shortcut.
export async function openFolderOnMachine(pane: Pane) {
  try {
    const r = await api<{ machine: string }>('/api/open-editor', { pane_id: pane.id })
    toast(tl(`Opened in the editor on ${r.machine}`))
  } catch (err) {
    toast((err as Error).message, true)
  }
}
function readList(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw || '[]')
    return Array.isArray(v) ? v.map(String) : []
  } catch { return [] }
}
// Collapsed repo groups of the home list, `<machine>|<group id>`.
export const collapsedRepos = syncedRef<string[]>('collapsedRepos', readList, v => JSON.stringify(v.slice(-200)), { deep: true })
// Last machine chosen in "New".
export const lastMachine = ref(ls.get('lastMachine') || '')
watch(lastMachine, v => ls.set('lastMachine', v))

// ---------------------------------------------------------------- toasts
type Toaster = ReturnType<typeof useToast>
let toaster: Toaster | null = null
export function setToaster(t: Toaster) { toaster = t }
// `action`: one button in it (Restore after Archive…), the toast then stays a
// few seconds longer; a tap runs it and closes the toast.
export interface ToastAction { label: string, icon?: string, run: () => void }
export const ACTION_TOAST_MS = 6000
// `detail`: an extra, smaller line (output of a plugin action…).
export function toast(msg: string, err = false, detail?: string, action?: ToastAction) {
  if (!toaster) return
  toaster.clear()
  toaster.add({
    title: msg,
    description: detail || undefined,
    color: err ? 'error' : 'neutral',
    class: err ? 'hw-toast-error' : undefined,
    icon: err ? 'i-lucide-circle-alert' : undefined,
    duration: action ? ACTION_TOAST_MS : (err ? 4200 : 2600) + (detail ? 2400 : 0),
    close: false,
    ...(action
      ? { orientation: 'horizontal' as const, actions: [{ label: action.label, icon: action.icon, color: 'neutral' as const, variant: 'outline' as const, size: 'xs' as const, class: 'hw-toast-action', onClick: () => action.run() }] }
      : {}),
  })
}

// A toast with one button (`fn` runs in the tap: a user gesture, which iOS
// Safari asks for before writing the clipboard).
export function toastAction(msg: string, label: string, fn: () => void) {
  if (!toaster) return
  toaster.clear()
  toaster.add({
    title: msg,
    color: 'neutral',
    duration: 10000,
    close: false,
    orientation: 'horizontal',
    actions: [{ label, color: 'primary', variant: 'solid', onClick: fn }],
  })
}

// ---------------------------------------------------------------- API
export class ApiError extends Error {
  code?: string
  status: number
  // The server may have done it (a message typed, its Enter lost): never redone as is.
  unconfirmed?: boolean
  // 'already_sent': when that message was sent (server/utils/delivered.ts).
  at?: number
  // Not wherdr's own answer: a proxy's 502/503/504 or a body that is not JSON
  // (wherdr restarting). A send may have gone through (useOutbox.ts).
  get unanswered() { return !this.code && (this.raw || [502, 503, 504].includes(this.status)) }
  raw?: boolean
  constructor(message: string, status: number, code?: string, unconfirmed?: boolean, at?: unknown) {
    super(message)
    this.status = status
    this.code = code
    if (unconfirmed) this.unconfirmed = true
    if (typeof at === 'number') this.at = at
  }
}

// `json`: an answer that is not JSON fails even with a 2xx status (a send: it may have gone through).
// A tagged read's last answer (the board's, server/utils/http.ts etag): asked again with its
// tag, an unchanged one comes back 304 and the very same object is returned, so nothing re-renders.
const tagged = new Map<string, { tag: string, data: unknown }>()
export async function api<T = Record<string, unknown>>(path: string, body?: unknown, signal?: AbortSignal, json = false): Promise<T> {
  if (useRuntimeConfig().public.core && !coreRouteAllowed(path, body === undefined ? 'GET' : 'POST')) throw new Error('Unavailable with herdr-core')
  const last = body === undefined ? tagged.get(path) : undefined
  const opts: RequestInit = body === undefined
    ? { signal, ...(last ? { headers: { 'if-none-match': last.tag } } : {}) }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }
  const asked = performance.now()
  const r = await fetch(path, opts)
  if (r.status === 304 && last) { perfRequest(path, 'GET', r, asked); return last.data as T }
  // Aborted mid-body (deadline): a failure, not an empty answer (`{}` from the
  // status check would read as "lock off").
  let raw = false
  const data = await r.json().catch(() => { signal?.throwIfAborted(); raw = true; return {} })
  perfRequest(path, body === undefined ? 'GET' : 'POST', r, asked)
  // Session expired or app locked: back through the passkey, but only once the
  // server confirms it (a single 401 is not enough to drop the user's screen).
  if (r.status === 401 && data.code === 'locked' && !path.startsWith('/api/auth/')) confirmLock()
  // Erreurs de Herdr transmises telles quelles (en anglais) : message traduit par code.
  const known = data.code === 'agent_not_ready' ? 'The agent isn’t ready in this pane (stopped or still starting).' : null
  // herdr-projects' own refusal (a wait in a circle, an unknown task…): its words as they are,
  // never pieced together from the dictionary's templates.
  if (!r.ok && data.code === 'projects_failed' && data.error) throw new ApiError(String(data.error), r.status, data.code)
  if (!r.ok || (raw && json)) throw Object.assign(new ApiError(t(known || data.error || `HTTP ${r.status}`), r.status, data.code, data.unconfirmed === true, data.at), raw ? { raw } : {})
  const tag = body === undefined && !raw ? r.headers.get('etag') : null
  if (tag) tagged.set(path, { tag, data })
  return data as T
}

if (import.meta.client) {
  settingsSync.setTransport({
    get: async () => (await api<{ settings: SettingsMap }>('/api/settings')).settings,
    post: async (patch, migrate) => (await api<{ settings: SettingsMap }>('/api/settings', { settings: patch, migrate })).settings,
  })
}

// A file from the server saved on this device under `name` (/api/files/download):
// fetched first, so a refusal is an error to show rather than a saved error page.
export async function saveFile(path: string, name: string) {
  const r = await fetch(path)
  if (!r.ok) {
    const data = await r.json().catch(() => ({}))
    if (r.status === 401 && data.code === 'locked') confirmLock()
    throw new ApiError(t(data.error || `HTTP ${r.status}`), r.status, data.code)
  }
  const href = URL.createObjectURL(await r.blob())
  const a = document.createElement('a')
  a.href = href
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoked once the browser has taken the file.
  setTimeout(() => URL.revokeObjectURL(href), 60_000)
}

export async function loadConfig() {
  try {
    appConfig.value = await api<AppConfig>('/api/config')
    setPerfOn(appConfig.value.perf === true)
    if (appConfig.value.hostLabel !== undefined) hostLabel.value = appConfig.value.hostLabel
  }
  catch { /* keep the previous one */ }
}

// ---------------------------------------------------------------- live state
let evWs: WebSocket | null = null
// This socket brought a state.
let evFed = false
// Open since before the return: what it still delivers may be old until it answers the ping.
let evOld = false
// The browser had no network: its return starts a new wait, however soon.
let lostNet = false
let evRetry = 0
// Reconnection after a cut: the server may have restarted (see settleState).
let everOpen = false
let settleUntil = 0
const SETTLE_MS = 30000
let lastStateAt: number | null = null
let evTimer: ReturnType<typeof setTimeout> | undefined
let netTimer: ReturnType<typeof setTimeout> | undefined
const wsBase = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`

// "Connection lost" banner and the last known state: shown if the server stays
// unreachable for more than 2.5 s (a lightning reconnection does not flicker),
// or, while it restarts, for more than RESTART_HOLD_MS.
const NET_GRACE_MS = 2500
// A server restart (an update), announced before it stops or seen in the
// starting state it sends back: the page holds what it shows meanwhile.
const RESTART_HOLD_MS = 60000
let restartUntil = 0
const restarting = () => Date.now() < restartUntil
// After opening or a return to the foreground, the phone's radio and VPN wake up too.
const CONNECT_GRACE_MS = 5000
// A timer this late did not count time in the foreground: the page was frozen.
const FROZEN_MS = 1000
function noteRestart() {
  restartUntil = Date.now() + RESTART_HOLD_MS
  if (!netTimer) return
  clearTimeout(netTimer)
  netTimer = undefined
  setNetDown(true)
}
function setNetDown(down: boolean) {
  if (!down) {
    clearTimeout(netTimer)
    netTimer = undefined
    netDown.value = false
    linkGrace.value = false
    connecting.value = false
    reconnecting.value = false
    lostNet = false
    restartUntil = 0
    return
  }
  // Already shown or about to be: the following attempts do not push the delay back.
  // Hidden: the wait starts on return (recoverEvents).
  if (netDown.value || netTimer || document.hidden) return
  if (!navigator.onLine) return goOffline()
  armNetTimer(NET_GRACE_MS)
}
function armNetTimer(grace: number) {
  clearTimeout(netTimer)
  const wait = Math.max(grace, restartUntil - Date.now())
  const due = Date.now() + wait
  netTimer = setTimeout(() => {
    netTimer = undefined
    if (document.hidden) return
    if (Date.now() - due < FROZEN_MS) return goOffline()
    away = true
    void recoverEvents()
  }, wait)
}
function goOffline() {
  lostNet = !navigator.onLine
  clearTimeout(netTimer)
  netTimer = undefined
  netDown.value = true
  linkGrace.value = false
  if (herdrState.value.ok && lastStateAt) cachedAt.value = lastStateAt
  connecting.value = false
  reconnecting.value = false
}
// The wait for a live state starts (anew): connecting, then offline if none comes.
function awaitLive() {
  if (!navigator.onLine) return goOffline()
  netDown.value = false
  connecting.value = true
  reconnecting.value = herdrState.value.ok
  if (herdrState.value.ok) linkGrace.value = true
  armNetTimer(CONNECT_GRACE_MS)
}
function normalize(s: HerdrState): HerdrState {
  // A question on screen (e.g. Codex's folder trust, which Herdr
  // sees as "idle"): for the user, the agent is waiting for their answer.
  // Same for a recognized waiting screen (Codex hooks, login…).
  for (const p of s.panes) if (((p.prompt && p.prompt.options) || knownScreen(p)) && p.status !== 'working') p.status = 'blocked'
  return s
}

// Each push carries every pane. A pane whose content did not change keeps its
// previous object, so views about other agents see the same value and do not
// re-render. Panes are never mutated after normalize(), so a kept object still
// matches its JSON.
export function createPaneReuse() {
  let seen = new Map<string, { json: string, pane: Pane }>()
  return {
    reuse(state: HerdrState): HerdrState {
      if (!Array.isArray(state.panes)) return state
      const next = new Map<string, { json: string, pane: Pane }>()
      const panes = state.panes.map((p) => {
        const json = JSON.stringify(p)
        const prev = seen.get(p.id)
        const kept = prev && prev.json === json ? prev.pane : p
        next.set(p.id, { json, pane: kept })
        return kept
      })
      seen = next
      return { ...state, panes }
    },
    clear() { seen = new Map() },
  }
}
const paneReuse = createPaneReuse()
// Each return to the foreground reconnects on iOS: the push subscription is
// posted again at most this often on reconnection.
const pushResync = onceEvery(10 * 60000)

const eventProbe = createSocketProbe(() => evWs)
let evHandshake: ReturnType<typeof setTimeout> | undefined
// OPEN but silent: the upgrade succeeded and no real packet followed. An
// open pipe proves nothing (the first state goes out on connect); past this
// window the socket is dead rather than slow, so it is closed for onclose's
// retry path.
let evFirst: ReturnType<typeof setTimeout> | undefined
// Hidden or frozen since the last return.
let away = false
let returnedAt = -Infinity
// One return brings several events (visibilitychange, pageshow, focus, online, resume).
const RETURN_MS = 1000
export function leaveEvents() {
  away = true
  clearTimeout(netTimer)
  netTimer = undefined
}
export async function recoverEvents() {
  if (document.hidden || locked.value) return
  const netBack = lostNet && navigator.onLine
  if (away || netBack || Date.now() - returnedAt >= RETURN_MS) {
    returnedAt = Date.now()
    evRetry = 0
    // A socket still open after a mere focus is only checked (probe), so a click
    // that focuses the window finds its button enabled.
    if (away || netBack || evWs?.readyState !== 1) awaitLive()
    evOld ||= (away || netBack) && evWs?.readyState === 1
    away = false
    // A focus with the network still off is no return: the online event to come is.
    if (navigator.onLine) lostNet = false
    // Started before the return: it may hang until its deadline.
    if (evWs?.readyState === 0) return reconnectEvents()
  }
  connectEvents()
  await probeEvents()
}
// The browser lost the network: offline at once. A server that still answers (on
// this very machine) clears it.
export function noteNoNetwork() {
  if (document.hidden || locked.value) return
  goOffline()
  void probeEvents()
}
const probeEvents = () => eventProbe.recover(() => {
  if (document.hidden || locked.value) return
  if (!connecting.value) awaitLive()
  reconnectEvents()
})
// The open socket answered: what it brought before is still live.
function proved() {
  eventProbe.pong(evWs!)
  evOld = false
  if (!evFed || !(connecting.value || netDown.value)) return
  const until = restartUntil
  setNetDown(false)
  restartUntil = until
  cachedAt.value = null
}
export function reconnectEvents() {
  eventProbe.cancel()
  clearTimeout(evHandshake)
  clearTimeout(evFirst)
  clearTimeout(evTimer)
  if (evWs) { try { evWs.onclose = null; evWs.close() } catch { /* ignore */ } evWs = null }
  if (eventsOpen.value && !netDown.value) linkGrace.value = true
  eventsOpen.value = false
  evRetry = 0
  connectEvents()
}

export function connectEvents() {
  clearTimeout(evTimer)
  if (locked.value) return
  if (evWs && evWs.readyState <= 1) return
  clearTimeout(evHandshake)
  clearTimeout(evFirst)
  eventProbe.cancel()
  const ws = new WebSocket(`${wsBase()}/ws/events`)
  evWs = ws
  evFed = evOld = false
  // A CONNECTING socket fires nothing: no open, no close, no retry. If the
  // network is not actually back yet, the handshake hangs and the app would
  // sit offline forever -- close it on a deadline so onclose retries.
  evHandshake = setTimeout(() => {
    if (evWs === ws && ws.readyState === 0) { try { ws.close() } catch { /* ignore */ } }
  }, 6000)
  ws.onopen = () => {
    if (evWs !== ws) return
    clearTimeout(evHandshake)
    evRetry = 0
    eventsOpen.value = true
    refreshNotificationTray()
    evFirst = setTimeout(() => {
      if (evWs === ws) { try { ws.close() } catch { /* ignore */ } }
    }, 8000)
    if (everOpen) {
      settleUntil = Date.now() + SETTLE_MS
      // Reconnection = often a redeployment: we check right away whether
      // a new version is served ("Reload" banner), at most once a minute.
      checkNewVersionOnWake()
      // Push subscriptions dropped meanwhile (lock turned off while this
      // device slept): post this device's again, at most every 10 minutes
      // (an open app is asked at once with "push-resubscribe").
      if (pushResync.take()) syncPushLanguage().catch(() => {})
    }
    everOpen = true
    sendViewing()
    // Settings kept on the server: changes made offline go out, then the
    // server's values apply (the first time, this device's are sent).
    settingsSync.load()
  }
  ws.onmessage = (e) => {
    try {
      if (evWs !== ws) return
      const data = JSON.parse(e.data)
      if (data?.type === 'pong') { proved(); return }
      // Real traffic (state or settings): the socket proved itself live.
      clearTimeout(evFirst)
      if (data?.type === 'restarting') { noteRestart(); return }
      if (data?.type === 'push-tray-changed') { refreshNotificationTray(); return }
      if (data?.type === 'settings') {
        settingsSync.receive(data.settings || {})
        if (data.settings?.privateNotifications === '1') refreshNotificationTray()
        return
      }
      if (data?.type === 'ui-open') { if (typeof data.pane === 'string' && (data.show === undefined || data.show === 'card' || data.show === 'panel') && typeof data.by === 'string' && isAppLink(data.link)) uiOpenRequest.value = data; return }
      if (data?.type === 'ui-show') { if (typeof data.pane === 'string' && typeof data.by === 'string' && typeof data.arg === 'string' && parseShowLine(`show ${data.what} ${data.arg}`)) uiShowRequest.value = data; return }
      // Lock turned off: the server dropped every push subscription, this device posts its own again.
      if (data?.type === 'push-resubscribe') { syncPushLanguage().catch(() => {}); return }
      const got = paneReuse.reuse(normalize(data) as HerdrState)
      // Server just restarted, state still partial: we keep the whole
      // display, the "reconnecting" banner stays in place.
      // Its very first answer, before it read anything, is no state either.
      const state = got.ready === false && !got.ok ? null : settleState(lastStateAt ? fullState : null, got, Date.now() < settleUntil)
      if (!state) { if (got.ready === false) noteRestart(); return }
      evFed = true
      if (!evOld) setNetDown(false)
      // Ignore preview-only traffic while a terminal streams. Exact resolution
      // stays server-owned; this only wakes the worker on alert-related changes.
      if (state.ok && (
        !fullState.ok || state.panes.length !== fullState.panes.length
        || state.panes.some((p, i) => {
          const prev = fullState.panes[i]
          return !prev || p.id !== prev.id || p.status !== prev.status || p.stateSeq !== prev.stateSeq
            || p.since !== prev.since || p.pendingPrompt !== prev.pendingPrompt || p.prompt?.question !== prev.prompt?.question
        })
      )) refreshNotificationTray()
      fullState = state
      allSessionsState.value = fullState
      herdrState.value = state
      lastStateAt = Date.now()
      cachedAt.value = null
      if (state.ok && mayReadOffline(readOfflineAccess())) saveHome(herdrState.value)
    }
    catch { /* message illisible */ }
  }
  ws.onclose = () => {
    if (evWs !== ws) return
    clearTimeout(evHandshake)
    clearTimeout(evFirst)
    evWs = null
    if (eventsOpen.value && !netDown.value) linkGrace.value = true
    eventsOpen.value = false
    eventProbe.cancel()
    // Refused because of the lock (session expired) rather than a network cut?
    confirmLock()
    if (locked.value) return
    if (evFed && !netDown.value && !restarting() && !document.hidden) reconnecting.value = true
    setNetDown(true)
    // A restarting server is retried every half second, to be back as soon as it is.
    evTimer = setTimeout(connectEvents, restarting() ? 500 : backoff(500, 8000, evRetry++))
  }
}
// The Retry button: a new wait on a new socket, since the current one may be open but silent.
export function retryEvents() {
  if (locked.value) return
  awaitLive()
  reconnectEvents()
}

// Visible, focused and recently used: renew a 30-second server lease.
let notificationActivityAt = Date.now()
let notificationLastSentAt = 0
let notificationLastVisible = false
export function noteNotificationActivity() {
  notificationActivityAt = Date.now()
  if (!notificationLastVisible || notificationActivityAt - notificationLastSentAt >= 1000) sendViewing()
}
export function sendViewing() {
  notificationLastSentAt = Date.now()
  const visible = pageVisible.value && document.hasFocus() && Date.now() - notificationActivityAt < 120_000
  notificationLastVisible = visible
  if (evWs && evWs.readyState === 1) evWs.send(JSON.stringify({ type: 'viewing', pane: curPane.value, visible, shown: pageVisible.value, device: desk.value ? 'computer' : 'phone', idle: Date.now() - notificationActivityAt }))
}
watch(curPane, sendViewing)

// Icon badge: agents waiting or finished.
watch(herdrState, (s) => {
  const n = s.panes.filter(p => p.status === 'blocked' || p.status === 'done').length
  const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>, clearAppBadge?: () => Promise<void> }
  try {
    if (n && nav.setAppBadge) nav.setAppBadge(n).catch(() => {})
    else if (nav.clearAppBadge) nav.clearAppBadge().catch(() => {})
  } catch { /* not supported */ }
})

// A status read that never answers (phone on a tailnet whose wherdr host is
// gone) counts as unreachable past this delay; see `start` for the unlock path.
const STATUS_WAIT_MS = 3000
// Explicit unlock, registration and Settings checks need room for a slow link
// to deliver the fresh offline lease before a later suspend.
const AUTH_STATUS_WAIT_MS = 10000

// Shows the lock screen only when the server itself says the session is
// invalid; a network error or an odd answer leaves the app as it is.
// resume: the app opens, reloads or comes back to the foreground. Only then does
// the server end a session past its maximum duration (never in the middle of use).
export async function confirmLock({ resume = false } = {}) {
  try {
    const st = await api<AuthStatus>(resume ? '/api/auth/status?resume=1' : '/api/auth/status', undefined,
      AbortSignal.timeout(resume ? STATUS_WAIT_MS : AUTH_STATUS_WAIT_MS))
    if (st.enabled && !st.unlocked) return showLock()
    const access = leaseFromStatus(st)
    setOfflineAccess(access)
    if (resume) warnDeadline(access)
  } catch { /* unreachable: not a reason to lock */ }
}

// Last hours before the maximum duration: say once that the next opening asks
// for the passkey again.
let deadlineWarned = false
function warnDeadline(access: OfflineAccess) {
  if (deadlineWarned || !access.deadline || access.deadline - Date.now() > DEADLINE_WARNING_MS) return
  deadlineWarned = true
  toast(t('The passkey will be asked again the next time the app opens.'))
}

// ---------------------------------------------------------------- verrouillage
let booted = false
export function boot() {
  if (booted) return
  booted = true
  locked.value = false
  if (!eventsOpen.value && !connecting.value && !netDown.value) awaitLive()
  connectEvents()
  loadConfig()
  syncPushLanguage().catch(() => {})
}
export function showLock() {
  locked.value = true
  herdrState.value = { ok: false, workspaces: [], panes: [] }
  fullState = herdrState.value
  allSessionsState.value = fullState
  cachedAt.value = null
  setOfflineAccess(null)
  clearOffline()
  forgetBoard()
  paneReuse.clear()
  // Nothing must talk to the server any more until it is unlocked.
  eventProbe.cancel()
  clearTimeout(evHandshake)
  clearTimeout(evFirst)
  const ws = evWs
  evWs = null
  if (ws) {
    ws.onclose = null
    try { ws.close() }
    catch { /* already closed */ }
  }
  eventsOpen.value = false
  clearTimeout(evTimer)
  setNetDown(false)
  booted = false
}

// App opening or back in the foreground: a server that accepts the connection
// but never answers counts as unreachable past STATUS_WAIT_MS, so the last
// known state shows and the live connection keeps retrying. Explicit unlock,
// registration and Settings checks allow AUTH_STATUS_WAIT_MS for the answer.

// resume: see confirmLock.
export async function start({ resume = false } = {}) {
  // A cold start: the wait counts from here, the answer below included.
  if (!locked.value && !eventsOpen.value && !herdrState.value.ok) {
    returnedAt = Date.now()
    awaitLive()
  }
  let access = readOfflineAccess()
  // The last known state is read while the server is asked, and shown as soon
  // as it is read when this device's lease allows it (the rule of offline
  // reading): no empty frame on reload while the answer comes. A server that
  // says the session is locked hides it again (showLock).
  const early = mayReadOffline(access) ? readHome() : null
  early?.then((saved) => {
    if (saved && !locked.value && !eventsOpen.value && !herdrState.value.ok) showSaved(saved)
  })
  try {
    const st = await api<AuthStatus>(resume ? '/api/auth/status?resume=1' : '/api/auth/status', undefined,
      AbortSignal.timeout(resume ? STATUS_WAIT_MS : AUTH_STATUS_WAIT_MS))
    if (st.hostLabel !== undefined) hostLabel.value = st.hostLabel
    if (st.enabled && !st.unlocked) return showLock()
    access = leaseFromStatus(st)
    setOfflineAccess(access)
    if (resume) warnDeadline(access)
  } catch {
    // Server unreachable with an expired lease: hide the cache, unless the live
    // connection is up (a transient HTTP error; the next check retries).
    if (access?.enabled && !mayReadOffline(access) && !eventsOpen.value) return showLock()
  }
  if (mayReadOffline(access)) {
    const saved = await (early || readHome())
    if (saved && !eventsOpen.value) showSaved(saved)
  }
  boot()
}
function showSaved(saved: SavedHome) {
  fullState = saved.state
  allSessionsState.value = fullState
  herdrState.value = fullState
  cachedAt.value = saved.at
  if (connecting.value) linkGrace.value = true
}
