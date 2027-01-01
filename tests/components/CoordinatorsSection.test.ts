// WHR-398/403: the COORDINATORS section under Alfred: the project
// coordinators that run, or whose conversation stopped (WHR-136). One tap
// opens a conversation, or offers to resume the stopped one.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { readBody, setResponseStatus } from 'h3'
import CoordinatorsSection from '~/components/CoordinatorsSection.vue'
import { nextTick } from 'vue'
import { appConfig, coarse, curPane, desk, herdrState, hiddenAgents } from '~/composables/useHerdr'
import { alfred, coordinatorOrder, coordinatorUsage, coordinators, coordinatorsHidden, coordinatorsShow, loadCoordinators, paneCoordinatorName, readCoordinatorsShow, stopWokenCoordinators, usageHistoryDaysSetting } from '~/composables/useCoordinators'
import { answerConfirm, confirmState, menuState } from '~/composables/useUi'
import { reviewContext, reviewOpen } from '~/composables/useReview'
import { paneNotificationsMuted } from '~/composables/useNotificationRules'
import { machineBarSaved, machineGroups } from '~/composables/useMachineBar'
import { MAIN, type CoordinatorView } from '#shared/pm/coordinator'
import type { Pane } from '#shared/types'

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
mockNuxtImport('navigateTo', () => navigate)

const posts: unknown[] = []
registerEndpoint('/api/pm/usage-history', () => ({ from: 0, to: 300_000, step: 300_000, top: [], points: [] }))
registerEndpoint('/api/pm/usage', () => ({ total: { mb: 2560, cores: 1 }, lines: [{ machine: 'host', mb: 512, cores: 0.04 }, { task: 'CO-1', title: 'Add a page', role: 'worker', machine: 'host', mb: 2048 }, { task: 'CO-1', title: 'Add a page', role: 'reviewer', machine: 'laptop', offline: true }], apart: [{ name: 'dev server', machine: 'host', mb: 100 }] }))
let views: CoordinatorView[] = []
let startError = ''
registerEndpoint('/api/pm/coordinator-check', { method: 'POST', handler: async (e) => {
  posts.push({ check: await readBody(e) })
  return { queued: 0, unconfirmed: 1 }
} })
registerEndpoint('/api/pm/coordinators', () => views)
registerEndpoint('/api/pm/coordinator-start', { method: 'POST', handler: async (e) => {
  posts.push(await readBody(e))
  if (startError) { setResponseStatus(e, 400); return { error: startError } }
  const terminal = 'host/t9'
  // Let every successful launch find its pane and finish before another test starts.
  herdrState.value = { ...herdrState.value, panes: [...herdrState.value.panes, pane('w:p9', terminal)] }
  return { terminal }
} })
registerEndpoint('/api/pm/project-update', { method: 'POST', handler: async (e) => { posts.push({ update: await readBody(e) }); return {} } })
registerEndpoint('/api/close', { method: 'POST', handler: async (e) => { posts.push({ close: await readBody(e) }); return {} } })
registerEndpoint('/api/pm/coordinator-agent', { method: 'POST', handler: async (e) => { posts.push({ agent: await readBody(e) }); return {} } })

const pane = (id: string, coreAddress: string, machine?: string) => ({ id, coreAddress, machine, status: 'idle', agent: 'claude', workspace: 'w', tab: 't' }) as Pane
const view = (project: string, more: Partial<CoordinatorView> = {}): CoordinatorView => ({ project, name: `${project.toLowerCase()} app`, agent: { program: 'claude' }, ...more })
let w: Awaited<ReturnType<typeof mountSuspended>> | null = null
const initialConfig = appConfig.value
const initialHidden = hiddenAgents.value
beforeEach(() => { navigate.mockClear() })
// A coordinators read still in flight would answer the next test's first one
// with this test's views (loadCoordinators shares it): let it end first.
afterEach(async () => {
  w?.unmount(); w = null; coordinatorOrder.value = []; coordinatorsHidden.value = []
  appConfig.value = initialConfig; hiddenAgents.value = initialHidden; startError = ''
  coordinatorUsage.value = true; usageHistoryDaysSetting.value = 0; posts.length = 0; navigate.mockReset(); document.body.innerHTML = ''
  await loadCoordinators(); coordinators.value = []
})

it('lists the running project coordinators (Alfred, the main one, has its own row)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [view(MAIN, { main: true, terminal: 'host/t1' }), view('CO', { terminal: 'host/t1' })]
  w = await mountSuspended(CoordinatorsSection)
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
  const co = w.find('[data-testid="coordinator-row"]')
  // Its key badge, then its project's name.
  expect(co.find('[data-testid="project-badge"]').text()).toBe('CO')
  expect(co.find('[data-testid="coordinator-name"]').text()).toBe('co app')
  // Running: one tap opens its conversation, nothing started.
  await co.trigger('click')
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/a/w%3Ap1'))
  expect(posts).toEqual([])
})

it('says Offline · its machine with a grey dot while its machine is offline, its place kept (WHR-637)', async () => {
  const remote = { ...pane('mac-mini~w:p1', 'mac-mini/t1'), machine: 'mac-mini', status: 'working' as const }
  const online = { key: '', label: 'host', local: true, status: 'online' as const, error: null }
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1'), remote], machines: [online, { key: 'mac-mini', label: 'mac-mini', local: false, status: 'offline', error: null }] }
  // Its first message not delivered either: offline comes first.
  views = [view('CO', { terminal: 'mac-mini/t1', undelivered: { why: 'unreachable', at: 1 } }), view('UP', { terminal: 'host/t1' })]
  w = await mountSuspended(CoordinatorsSection)
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(2))
  const [co, up] = w.findAll('[data-testid="coordinator-row"]')
  expect(co!.find('small').text()).toBe('Offline · mac-mini')
  expect(co!.classes()).not.toContain('on')
  expect(up!.find('small').text()).toBe('Claude · Ready')
  // Back online by itself: its last state again.
  herdrState.value = { ...herdrState.value, machines: [online, { key: 'mac-mini', label: 'mac-mini', local: false, status: 'online', error: null }] }
  await vi.waitFor(() => expect(w!.find('[data-testid="coordinator-row"] small').text()).toBe('First message not delivered: Send again in its menu'))
  expect(w.find('[data-testid="coordinator-row"]').classes()).toContain('on')
})

it('shows a coordinator that never started with Start, which launches its saved agent (WHR-570)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [] }
  views = [view('NEW', { agent: { program: 'codex' } })]
  w = await mountSuspended(CoordinatorsSection)
  // The test before's list shows until this one's is read.
  await vi.waitFor(() => expect(w!.find('[data-testid="coordinator-name"]').text()).toBe('new app'))
  const row = w.find('[data-testid="coordinator-row"]')
  expect(row.text()).toContain('Not started')
  expect(w.find('[data-testid="coordinator-start"]').text()).toBe('Start')
  await row.trigger('click')
  await vi.waitFor(() => expect(posts).toEqual([{ project: 'NEW', program: 'codex' }]))
})

it('shows a coordinator whose terminal ended as stopped, and resumes its conversation on demand (WHR-136)', async () => {
  // Panes not read yet: not stopped, no row.
  herdrState.value = { ok: false, workspaces: [], panes: [] }
  views = [view('CO', { terminal: 'host/t1', ran: { program: 'codex' } })]
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await vi.waitFor(() => expect(coordinators.value).toHaveLength(1))
  expect(w.findAll('[data-testid="coordinator-row"]')).toHaveLength(0)
  // Its terminal kept across a herdr-core restart, a bare shell now: stopped too (WHR-689).
  herdrState.value = { ok: true, workspaces: [], panes: [{ ...pane('w:p1', 'host/t1'), lostToRestart: true }] }
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
  const row = w.find('[data-testid="coordinator-row"]')
  expect(row.text()).toContain('Codex · Stopped')
  await row.trigger('click')
  await vi.waitFor(() => expect(document.querySelector('[data-testid="coordinator-stopped-new"]')).not.toBeNull())
  ;(document.querySelector('[data-testid="coordinator-stopped-resume"]') as HTMLElement).click()
  await vi.waitFor(() => expect(posts).toEqual([{ project: 'CO', resume: true, ifStopped: true }]))
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/a/w%3Ap9'))
})

it('shows the coordinator whose conversation is open as selected, one at a time, following navigation', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1'), pane('w:p2', 'host/t2'), pane('w:p3', 'host/t3')] }
  views = [view('CO', { terminal: 'host/t1' }), view('ST', { terminal: 'host/t2' })]
  curPane.value = 'w:p2'
  try {
    w = await mountSuspended(CoordinatorsSection)
    await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(2))
    const current = () => w!.findAll('[data-testid="coordinator-row"]').map(r => [r.classes().includes('sel'), r.attributes('aria-current')])
    expect(current()).toEqual([[false, undefined], [true, 'page']])
    // An agent's conversation opened: no coordinator selected.
    curPane.value = 'w:p3'
    await nextTick()
    expect(current()).toEqual([[false, undefined], [false, undefined]])
  } finally { curPane.value = null }
})

it('follows the home tab: Personal shows the coordinator running there, regardless of project machines (WHR-152)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1', 'laptop'), pane('w:p2', 'host/t2', 'office')] }
  views = [view('HOME', { terminal: 'host/t1', machines: ['office'] }), view('WORK', { terminal: 'host/t2', machines: ['laptop'] })]
  machineGroups.value = [{ id: '*group:personal', name: 'Personal', machines: ['laptop'] }, { id: '*group:work', name: 'Work', machines: ['office'] }]
  try {
    machineBarSaved.value = '*group:personal'
    w = await mountSuspended(CoordinatorsSection)
    const names = () => w!.findAll('[data-testid="coordinator-name"]').map(r => r.text())
    await vi.waitFor(() => expect(names()).toEqual(['home app']))
    machineBarSaved.value = '*'
    await vi.waitFor(() => expect(names()).toEqual(['home app', 'work app']))
  } finally { machineGroups.value = []; machineBarSaved.value = null }
})

it('is hidden while project management is off', async () => {
  views = []
  w = await mountSuspended(CoordinatorsSection)
  await new Promise(r => setTimeout(r, 50))
  expect(w.find('[data-testid="coordinators"]').exists()).toBe(false)
})

it('no ••• button: right click (computer) and long press (touch) open its menu, Restart with… sets the agent and restarts it', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  appConfig.value = { ...appConfig.value, kinds: ['claude', 'codex'] }
  views = [view('CO', { terminal: 'host/t1', agent: { program: 'claude', model: 'm' } })]
  try {
    desk.value = true
    coarse.value = false
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
    expect(w.find('button[aria-label*="Options"]').exists()).toBe(false)
    expect(w.findComponent({ name: 'UContextMenu' }).props('items').flat().map((i: { label: string }) => i.label)).toContain('Restart with…')
    w.unmount()
    desk.value = false
    coarse.value = true
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
    const row = w.find('[data-testid="coordinator-row"]')
    // No iOS text selection or callout on the long press (WHR-354): the shared no-select class.
    expect(row.element.closest('.press-row')).not.toBeNull()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await row.trigger('pointerdown', { pointerType: 'touch', button: 0, clientX: 0, clientY: 0 })
      vi.advanceTimersByTime(720)
      await row.trigger('pointerup')
      await row.trigger('click')
    } finally { vi.useRealTimers() }
    expect(navigate).not.toHaveBeenCalled()
    menuState.items.find(i => i.label === 'Restart with…')!.run!()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="coordinator-sheet"]')).not.toBeNull())
    expect(document.querySelector('[data-agent="claude"]')!.getAttribute('aria-checked')).toBe('true')
    ;(document.querySelector('[data-agent="codex"]') as HTMLElement).click()
    await nextTick()
    ;(document.querySelector('[data-testid="coordinator-restart"]') as HTMLElement).click()
    await vi.waitFor(() => expect(posts).toEqual([{ agent: { project: 'CO', program: 'codex' } }, { project: 'CO', program: 'codex' }]))
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/a/w%3Ap9'))
  } finally { desk.value = false; coarse.value = false; menuState.open = false }
})

it('Restart with… the agent that ran its conversation resumes it, keeping its model', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  appConfig.value = { ...appConfig.value, kinds: ['claude', 'codex'] }
  views = [view('CO', { terminal: 'host/t1', agent: { program: 'claude', model: 'm' }, ran: { program: 'claude', model: 'm' } })]
  desk.value = true
  coarse.value = false
  try {
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
    await vi.waitFor(() => expect(coordinators.value[0]?.ran?.program).toBe('claude'))
    ;(w.findComponent({ name: 'UContextMenu' }).props('items').flat() as { label: string, onSelect: () => void }[]).find(i => i.label === 'Restart with…')!.onSelect()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="coordinator-restart"]')).not.toBeNull())
    ;(document.querySelector('[data-testid="coordinator-restart"]') as HTMLElement).click()
    await vi.waitFor(() => expect(posts).toEqual([{ agent: { project: 'CO', program: 'claude', model: 'm' } }, { project: 'CO', resume: true }]))
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/a/w%3Ap9'))
  } finally { desk.value = false; coarse.value = false }
})

it('offers Check delivery, never Send again, for a first message that may have arrived, and says when it is still unconfirmed', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [view('CO', { terminal: 'host/t1', undelivered: { why: 'x', at: 1, unsure: true } })]
  desk.value = true
  coarse.value = false
  try {
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await loadCoordinators()
    await vi.waitFor(() => expect(w!.find('[data-testid="coordinator-row"] small').text()).toBe('First message not confirmed: Check delivery in its menu'))
    const items = w.findComponent({ name: 'UContextMenu' }).props('items').flat() as { label: string, onSelect: () => void }[]
    expect(items.map(i => i.label)).not.toContain('Send again')
    // A stale menu must keep its original action even after the row changes.
    coordinators.value[0]!.undelivered = { why: 'not typed', at: 2 }
    items.find(i => i.label === 'Check delivery')!.onSelect()
    await vi.waitFor(() => expect(posts).toEqual([{ check: { project: 'CO' } }]))
    await vi.waitFor(() => expect(w!.text()).toContain('Still not confirmed'))
  } finally { desk.value = false; coarse.value = false }
})

async function openRestart(c: CoordinatorView) {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [c]
  desk.value = true
  coarse.value = false
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await loadCoordinators()
  await vi.waitFor(() => expect(w!.find('[data-testid="coordinator-row"]').exists()).toBe(true))
  const items = w.findComponent({ name: 'UContextMenu' }).props('items').flat() as { label: string, onSelect: () => void }[]
  items.find(i => i.label === 'Restart with…')!.onSelect()
  await vi.waitFor(() => expect(document.querySelector('[data-testid="coordinator-sheet"]')).not.toBeNull())
}

it('Restart with… offers visible Antigravity on the project’s home machine and sends an exact custom model', async () => {
  const local = { key: '', label: 'Local', local: true, home: '/repo', dirs: [], online: true, kinds: ['agy', 'claude'] }
  const home = { ...local, key: 'build', label: 'Build', local: false, kinds: ['claude'] }
  appConfig.value = { ...appConfig.value, kinds: local.kinds, machines: [local, home] }
  const antigravity = () => document.querySelector<HTMLButtonElement>('button[data-agent="agy"]')
  try {
    await openRestart(view('CO', { terminal: 'host/t1', machines: ['build', ''] }))
    expect(antigravity()).toBeNull()
    hiddenAgents.value = ['agy']
    appConfig.value = { ...appConfig.value, machines: [local, { ...home, kinds: local.kinds }] }
    await nextTick()
    expect(antigravity()).toBeNull()
    hiddenAgents.value = []
    await nextTick()
    expect(antigravity()!.getAttribute('aria-checked')).toBe('false')
    antigravity()!.click()
    await nextTick()

    const input = document.querySelector<HTMLInputElement>('#coordinator-model')!
    const button = document.querySelector<HTMLButtonElement>('[data-testid="coordinator-restart"]')!
    expect(input.value).toBe('gemini-4-neon-medium')
    expect(input.labels?.[0]?.textContent).toBe('Exact model ID')
    expect(document.querySelector('#coordinator-model-help')?.textContent).toContain('agy models')
    const type = async (value: string) => {
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
    }
    await type('invalid model')
    expect(button.disabled).toBe(true)
    expect(posts).toEqual([])
    await type('  vendor/Preview-v2:medium  ')
    expect(button.disabled).toBe(false)
    button.click()
    await vi.waitFor(() => expect(posts).toEqual([{ project: 'CO', program: 'agy', model: 'vendor/Preview-v2:medium' }]))
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/a/w%3Ap9'))
  } finally { desk.value = false; coarse.value = false }
})

it('Restart with… keeps the configured Antigravity model and shows the actual start refusal without resuming', async () => {
  const agent = { program: 'agy' as const, model: 'vendor/Hidden-model' }
  appConfig.value = { ...appConfig.value, kinds: ['agy', 'claude'] }
  startError = `Antigravity model "${agent.model}" is not available on this machine (agy models)`
  try {
    await openRestart(view('CO', { terminal: 'host/t1', agent, ran: { program: 'agy', model: 'older-model' } }))
    expect(document.querySelector<HTMLInputElement>('#coordinator-model')?.value).toBe(agent.model)
    document.querySelector<HTMLButtonElement>('[data-testid="coordinator-restart"]')!.click()
    await vi.waitFor(() => expect(posts).toEqual([{ project: 'CO', ...agent }]))
    await vi.waitFor(() => expect(document.querySelector('.hw-sheet-foot [role="alert"]')?.textContent).toBe(startError))
    expect(document.querySelector<HTMLInputElement>('#coordinator-model')?.value).toBe(agent.model)
    expect(navigate).not.toHaveBeenCalled()
  } finally { desk.value = false; coarse.value = false }
})

it('a stopped Antigravity cannot resume and tries a fresh start with its configured agent even if undetected', async () => {
  const agent = { program: 'agy' as const, model: 'vendor/Exact-model' }
  appConfig.value = { ...appConfig.value, kinds: ['claude', 'codex'] }
  herdrState.value = { ok: true, workspaces: [], panes: [] }
  views = [view('CO', { terminal: 'host/t1', agent, ran: agent })]
  startError = 'Antigravity (agy) is not installed on the project’s home machine'
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await loadCoordinators()
  await w.get('[data-testid="coordinator-row"]').trigger('click')
  await vi.waitFor(() => expect(document.querySelector('[data-testid="coordinator-stopped-new"]')).not.toBeNull())
  expect(document.querySelector('[data-testid="coordinator-stopped-resume"]')).toBeNull()
  document.querySelector<HTMLButtonElement>('[data-testid="coordinator-stopped-new"]')!.click()
  // The refusal is said on its row (a failed start is not repeated under the list).
  await vi.waitFor(() => expect(w!.get('[data-testid="coordinator-row"] small.failed').attributes('title')).toBe(startError))
  expect(posts).toEqual([{ project: 'CO', ...agent }])
})

it('its menu opens the board, settings and autopilot, renames it inline, mutes it and stops it after a confirm (WHR-325)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [view('CO', { terminal: 'host/t1', autopilot: { on: true, goal: '', events: [], perDay: 10, atOnce: 2 } })]
  desk.value = true
  coarse.value = false
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
  const items = () => w!.findComponent({ name: 'UContextMenu' }).props('items').flat() as { label: string, icon: string, description?: string, onSelect: () => void }[]
  const pick = (label: string) => items().find(i => i.label === label)!.onSelect()
  expect(items().map(i => i.label)).toEqual(['Open the board', 'Project settings', 'Autopilot', 'Rename…', 'Mute notifications', 'Move to hidden', 'Restart with…', 'Stop the coordinator'])
  await vi.waitFor(() => expect(items()[2]).toMatchObject({ icon: 'i-lucide-check', description: 'On' }))
  pick('Open the board')
  pick('Project settings')
  pick('Autopilot')
  expect(navigate.mock.calls.map(c => c[0])).toEqual(['/board?project=CO', '/settings?section=projects&project=CO&tab=general', '/settings?section=projects&project=CO&tab=autopilot'])
  // Rename…: an inline field, saved on Enter; its project's name means none.
  pick('Rename…')
  await vi.waitFor(() => expect(w!.find('[data-testid="coordinator-rename"]').exists()).toBe(true))
  await w.find('[data-testid="coordinator-rename"] input').setValue('Pilot')
  await w.find('[data-testid="coordinator-rename"]').trigger('submit')
  await vi.waitFor(() => expect(posts).toEqual([{ update: { key: 'CO', coordinatorName: 'Pilot' } }]))
  expect(w.find('[data-testid="coordinator-rename"]').exists()).toBe(false)
  // Mute: the conversation header's levels, on its coordinator.
  pick('Mute notifications')
  menuState.items.find(i => i.label === 'None')!.run!()
  expect(paneNotificationsMuted(pane('w:p1', 'host/t1'))).toBe(true)
  await vi.waitFor(() => expect(items().map(i => i.label)).toContain('Unmute notifications'))
  menuState.items.find(i => i.label?.startsWith('Follow the default'))!.run!()
  // Stop: closes its pane once confirmed.
  posts.length = 0
  pick('Stop the coordinator')
  await vi.waitFor(() => expect(confirmState.open).toBe(true))
  expect(JSON.stringify(confirmState)).toContain('Its wakes do not start it again.')
  answerConfirm(false)
  stopWokenCoordinators.value = true
  pick('Stop the coordinator')
  await vi.waitFor(() => expect(confirmState.open).toBe(true))
  expect(JSON.stringify(confirmState)).toContain('The next wake starts it again')
  stopWokenCoordinators.value = false
  answerConfirm(true)
  await vi.waitFor(() => expect(posts).toEqual([{ close: { pane_id: 'w:p1' } }]))
  desk.value = false
  menuState.open = false
})

it("titles a coordinator's pane by its name, not its session title (WHR-15)", () => {
  coordinators.value = [view(MAIN, { main: true, terminal: 'host/t1' }), view('CO', { terminal: 'host/t2' })]
  const p = (id: string, at: string) => ({ ...pane(id, at), title: 'Template proposal' }) as Pane
  expect(paneCoordinatorName(p('w:p2', 'host/t2'))).toBe('co app')
  coordinators.value[1]!.coordinatorName = 'Pilot'
  expect(paneCoordinatorName(p('w:p2', 'host/t2'))).toBe('Pilot')
  // The main coordinator: Alfred's current name, the default before it loads.
  alfred.value = null
  expect(paneCoordinatorName(p('w:p1', 'host/t1'))).toBe('Alfred')
  alfred.value = { name: 'Jeeves', terminal: 'host/t1' }
  expect(paneCoordinatorName(p('w:p1', 'host/t1'))).toBe('Jeeves')
  expect(paneCoordinatorName(p('w:p3', 'host/t3'))).toBe('')
})

// WHR-331: the user's order (drag, arrow keys) and the Hidden group.
const names = () => w!.findAll('[data-testid="coordinator-name"]').map(n => n.text())
const toggle = () => w!.find('[data-testid="coordinators-hidden-toggle"]')
async function mountThree(panes = [pane('w:p1', 'host/t1'), pane('w:p2', 'host/t2'), pane('w:p3', 'host/t3')]) {
  herdrState.value = { ok: true, workspaces: [], panes }
  views = [view('AA', { terminal: 'host/t1' }), view('BB', { terminal: 'host/t2' }), view('CC', { terminal: 'host/t3' })]
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await vi.waitFor(() => expect(names()).toHaveLength(3))
}

it('a drag by the handle saves the new order, a drop on the Hidden group hides it (WHR-331)', async () => {
  await mountThree()
  // Each item 48px tall, one under the other (the Hidden mark last).
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const i = [...document.querySelectorAll('[data-order-id]')].indexOf(this.closest('[data-order-id]')!)
    return { top: i * 48, height: 48, bottom: i * 48 + 48, left: 0, right: 300, width: 300, x: 0, y: i * 48, toJSON: () => ({}) } as DOMRect
  })
  try {
    const drag = (from: number, dy: number) => {
      const grip = w!.findAll('[data-grip]')[from]!.element
      grip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, pointerId: 1, pointerType: 'mouse', button: 0, clientY: from * 48 + 24 }))
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientY: from * 48 + 24 + dy }))
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }))
    }
    drag(0, 60)
    await vi.waitFor(() => expect(names()).toEqual(['bb app', 'aa app', 'cc app']))
    expect(coordinatorOrder.value).toEqual(['BB', 'AA', 'CC'])
    // Below the Hidden mark: hidden, the link counts it.
    drag(2, 60)
    await vi.waitFor(() => expect(names()).toEqual(['bb app', 'aa app']))
    expect(coordinatorsHidden.value).toEqual(['CC'])
    expect(toggle().text()).toBe('Show hidden (1)')
  } finally { rect.mockRestore() }
})

it('Move to hidden / Move back, the group collapsed until its link opens it (WHR-331)', async () => {
  desk.value = true
  try {
    await mountThree()
    const pick = (row: number, label: string) => (w!.findAllComponents({ name: 'UContextMenu' })[row]!.props('items').flat() as { label: string, onSelect: () => void }[]).find(i => i.label === label)!.onSelect()
    pick(0, 'Move to hidden')
    await vi.waitFor(() => expect(names()).toEqual(['bb app', 'cc app']))
    expect(toggle().text()).toBe('Show hidden (1)')
    await toggle().trigger('click')
    await vi.waitFor(() => expect(names()).toEqual(['bb app', 'cc app', 'aa app']))
    expect(toggle().text()).toBe('Hide')
    expect(w.findAll('[data-testid="coordinator-row"]')[2]!.classes()).toContain('aside')
    pick(2, 'Move back')
    await vi.waitFor(() => expect(names()).toEqual(['aa app', 'bb app', 'cc app']))
    expect(coordinatorsHidden.value).toEqual([])
  } finally { desk.value = false }
})

it('a hidden coordinator that needs the user shows in the main list (WHR-331)', async () => {
  coordinatorsHidden.value = ['BB']
  await mountThree([pane('w:p1', 'host/t1'), { ...pane('w:p2', 'host/t2'), status: 'blocked' }, pane('w:p3', 'host/t3')])
  expect(names()).toEqual(['aa app', 'bb app', 'cc app'])
  expect(toggle().classes()).toContain('empty')
  herdrState.value = { ...herdrState.value, panes: [pane('w:p1', 'host/t1'), pane('w:p2', 'host/t2'), pane('w:p3', 'host/t3')] }
  await vi.waitFor(() => expect(names()).toEqual(['aa app', 'cc app']))
  expect(toggle().text()).toBe('Show hidden (1)')
})

it("a workspace's row: on its coordinator's machine, its members' counts, their badges expanding to the list, its own menu (WHR-384)", async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1', 'office'), pane('w:p2', 'host/t2', 'laptop')] }
  const members = [{ key: 'PA', name: 'payroll-api', color: 'teal' as const, working: 2, waiting: [] }, { key: 'WA', name: 'web-app', working: 0, waiting: ['WA-3'] }]
  views = [view('WS', { terminal: 'host/t1', machines: ['office'], workspace: { group: '*group:personal', members, working: 2, waiting: ['WA-3'] } }), view('HOME', { terminal: 'host/t2', machines: ['laptop'] })]
  machineGroups.value = [{ id: '*group:personal', name: 'Personal', machines: ['laptop'] }, { id: '*group:work', name: 'Work', machines: ['office'] }]
  desk.value = true
  coarse.value = false
  try {
    // Its workspace is pinned to Personal, but the coordinator runs in Work.
    machineBarSaved.value = '*group:personal'
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    const names = () => w!.findAll('[data-testid="coordinator-name"]').map(r => r.text())
    await vi.waitFor(() => expect(names()).toEqual(['home app']))
    machineBarSaved.value = '*group:work'
    await vi.waitFor(() => expect(names()).toEqual(['ws app']))
    // The row says who needs the user, its strip how many tasks work.
    expect(w.findAll('[data-testid="workspace-counts"]').map(x => x.text())).toEqual(['1 needs you', '2 working'])
    // Its members' badges, a square on the one waiting; a tap lists them, each opening its board, with its own counts.
    const strip = w.find('[data-testid="workspace-members"]')
    expect(strip.findAll('[data-testid="project-badge"]').map(b => b.text())).toEqual(['PA', 'WA'])
    expect(strip.findAll('.ws-badge').map(b => b.classes().includes('waits'))).toEqual([false, true])
    expect(w.find('[data-testid="workspace-member-list"]').exists()).toBe(false)
    await strip.trigger('click')
    const list = w.find('[data-testid="workspace-member-list"]')
    expect(list.findAll('a').map(a => [a.text(), a.attributes('href')])).toEqual([['PApayroll-api', '#/board?project=PA'], ['WAweb-app', '#/board?project=WA']])
    expect(list.findAll('[data-testid="workspace-member"]').map(m => m.find('[data-testid="workspace-counts"]').exists() ? m.find('[data-testid="workspace-counts"]').text() : '')).toEqual(['2 working', '1 needs you'])
    const items = () => w!.findComponent({ name: 'UContextMenu' }).props('items').flat() as { label: string }[]
    expect(items().map(i => i.label)).toEqual(['Open the board', 'Workspace settings', 'Autopilot', 'Rename…', 'Mute notifications', 'Move to hidden', 'Restart with…', 'Stop the coordinator'])
  } finally { machineGroups.value = []; machineBarSaved.value = null }
})

it("'n need you' opens the one waiting task, or several: a member's Tasks to review, the workspace's board (WHR-480)", async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  // WA waits twice; PA once; the workspace's own feature once (on its row only).
  const members = [{ key: 'PA', name: 'payroll-api', working: 0, waiting: ['PA-1'] }, { key: 'WA', name: 'web-app', working: 0, waiting: ['WA-3', 'WA-4'] }]
  views = [view('WS', { terminal: 'host/t1', workspace: { members, working: 0, waiting: ['WS-1', 'PA-1', 'WA-3', 'WA-4'] } })]
  const router = useRouter()
  try {
    w = await mountSuspended(CoordinatorsSection)
    await vi.waitFor(() => expect(w!.find('[data-testid="workspace-counts"]').text()).toBe('4 need you'))
    await w.find('[data-testid="workspace-waiting"]').trigger('click')
    expect(navigate).toHaveBeenCalledWith('/board?project=WS')
    await w.find('[data-testid="workspace-members"]').trigger('click')
    const waiting = () => w!.findAll('[data-testid="workspace-member"] [data-testid="workspace-waiting"]')
    await waiting()[0]!.trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.query.task).toBe('PA-1'))
    await waiting()[1]!.trigger('click')
    expect([reviewContext.value, reviewOpen.value]).toEqual(['WA', true])
  } finally { reviewOpen.value = false; reviewContext.value = null; await router.replace('/') }
})

it("a project's row counts its tasks whatever its coordinator's state, 'n need you' leading to them (#1174)", async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [
    view('RUN', { terminal: 'host/t1', work: { working: 1, waiting: [] } }),
    view('STOP', { terminal: 'host/t2', ran: { program: 'claude' }, work: { working: 2, waiting: ['STOP-1', 'STOP-2'] } }),
    view('NEW', { work: { working: 0, waiting: ['NEW-1'] } }),
    view('IDLE', { terminal: 'host/t3', work: { working: 0, waiting: [] } }),
  ]
  const router = useRouter()
  try {
    w = await mountSuspended(CoordinatorsSection)
    const row = (key: string) => w!.find(`[data-order-id="${key}"]`)
    const line = (key: string) => row(key).find('.coord-line').text()
    await vi.waitFor(() => expect(line('STOP')).toBe('Claude · Stopped · 2 need you · 2 working'))
    expect(line('RUN')).toMatch(/^Claude · .+ · 1 working$/)
    expect(line('NEW')).toBe('Claude · Not started · 1 needs you')
    expect(row('IDLE').find('[data-testid="coordinator-line"]').exists()).toBe(false)
    expect(w.find('.ws-strip').exists()).toBe(false)
    await row('STOP').find('[data-testid="workspace-waiting"]').trigger('click')
    expect([reviewContext.value, reviewOpen.value]).toEqual(['STOP', true])
    await row('NEW').find('[data-testid="workspace-waiting"]').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.query.task).toBe('NEW-1'))
  } finally { reviewOpen.value = false; reviewContext.value = null; await router.replace('/') }
})

it('opening a running coordinator changes no row while its page loads', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [view('RUN', { terminal: 'host/t1', work: { working: 0, waiting: ['RUN-1'] } }), view('NEW')]
  let loaded = () => {}
  navigate.mockImplementationOnce(() => new Promise<void>((r) => { loaded = r }))
  w = await mountSuspended(CoordinatorsSection)
  const section = () => w!.find('[data-testid="coordinators"]').html()
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(2))
  const before = section()
  await w.find('[data-order-id="RUN"] [data-testid="coordinator-row"]').trigger('click')
  await vi.waitFor(() => expect(navigate).toHaveBeenCalled())
  await nextTick()
  expect(section()).toBe(before)
  loaded()
})

it("a workspace with no members still shows its own waiting feature, one tap from its sheet (WHR-480)", async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [view('WS', { terminal: 'host/t1', workspace: { members: [], working: 0, waiting: ['WS-1'] } })]
  const router = useRouter()
  try {
    w = await mountSuspended(CoordinatorsSection)
    await vi.waitFor(() => expect(w!.find('[data-testid="workspace-counts"]').text()).toBe('1 needs you'))
    expect(w.find('[data-testid="workspace-members"]').exists()).toBe(false)
    await w.find('[data-testid="workspace-waiting"]').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.query.task).toBe('WS-1'))
  } finally { await router.replace('/') }
})

it('Show: All, Active (running ones) or Working, coordinators and members, counted, kept on this device (#1174)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  const members = [{ key: 'PA', name: 'payroll-api', working: 0, waiting: [] }, { key: 'WA', name: 'web-app', working: 1, waiting: [] }]
  // CO runs, idle; ST is stopped, NEW not started; the workspace is stopped with a member's task at work.
  views = [view('CO', { terminal: 'host/t1' }), view('ST', { terminal: 'host/t2', ran: { program: 'claude' } }), view('NEW'), view('WS', { terminal: 'host/t3', ran: { program: 'claude' }, workspace: { members, working: 1, waiting: [] } })]
  const names = () => w!.findAll('[data-testid="coordinator-name"]').map(x => x.text())
  const count = () => w!.find('[data-testid="coordinators-count"]').text()
  try {
    w = await mountSuspended(CoordinatorsSection)
    await vi.waitFor(() => expect(names()).toEqual(['co app', 'st app', 'new app', 'ws app']))
    expect(count()).toBe('4')
    const show = () => w!.find('[data-testid="coordinators-show"]')
    const options = () => w!.findComponent({ name: 'UDropdownMenu' }).props('items') as { label: string, tip: string, checked: boolean, onUpdateChecked: () => void }[]
    const pick = async (i: number) => { options()[i]!.onUpdateChecked(); await nextTick() }
    expect(options().map(o => [o.label, o.checked])).toEqual([['All', true], ['Active', false], ['Working', false]])
    expect(show().text()).toBe('Show: All')
    await w.find('[data-testid="workspace-members"]').trigger('click')
    expect(w.findAll('[data-testid="workspace-member"]')).toHaveLength(2)

    await pick(1)
    expect(names()).toEqual(['co app', 'ws app'])
    expect(count()).toBe('2 of 4')
    expect(readCoordinatorsShow()).toBe('active')

    await pick(2)
    expect(names()).toEqual(['ws app'])
    expect(count()).toBe('1 of 4')
    expect(show().text()).toBe('Show: Working')
    expect(w.findAll('[data-testid="workspace-members"] [data-testid="project-badge"]').map(b => b.text())).toEqual(['WA'])
    expect(w.findAll('[data-testid="workspace-member"]').map(m => m.find('a').text())).toEqual(['WAweb-app'])
    expect(readCoordinatorsShow()).toBe('working')

    // A task agent of a stopped project starts: its row is back at once.
    herdrState.value = { ...herdrState.value, panes: [...herdrState.value.panes, { ...pane('w:p4', 'host/t4'), task: 'ST-5', status: 'working' }] }
    await nextTick()
    expect(names()).toEqual(['st app', 'ws app'])

    // The last one running stops, no task at work: one line, the choice still there.
    herdrState.value = { ...herdrState.value, panes: [] }
    coordinators.value = [views[0] as typeof coordinators.value[number]]
    await nextTick()
    expect(w.find('[data-testid="coordinators-none"]').text()).toBe('No coordinators working')
    await pick(1)
    expect(w.find('[data-testid="coordinators-none"]').text()).toBe('No active coordinators')
    expect(count()).toBe('0 of 1')
    await pick(0)
    expect(names()).toEqual(['co app'])
    expect(readCoordinatorsShow()).toBe('all')
  } finally { coordinatorsShow.value = 'all' }
})

it('a Show active switch left on, or the older On, becomes Active', () => {
  try {
    localStorage.setItem('coordinatorsActiveOnly', '1')
    expect(readCoordinatorsShow()).toBe('active')
    expect(localStorage.getItem('coordinatorsActiveOnly')).toBeNull()
    localStorage.setItem('coordinatorsShow', 'on')
    expect(readCoordinatorsShow()).toBe('active')
    localStorage.setItem('coordinatorsShow', 'working')
    expect(readCoordinatorsShow()).toBe('working')
  } finally { localStorage.removeItem('coordinatorsShow') }
})

it('resumes a coordinator stopped while idle in one tap, without the Resume / New sheet', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [] }
  views = [view('IDLE', { terminal: 'host/t1', ran: { program: 'codex' }, idleStopped: true })]
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
  const row = w.find('[data-testid="coordinator-row"]')
  expect(row.text()).toContain('Codex · Stopped while idle')
  await row.trigger('click')
  await vi.waitFor(() => expect(posts).toEqual([{ project: 'IDLE', resume: true, ifStopped: true }]))
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/a/w%3Ap9'))
  expect(document.querySelector('[data-testid="coordinator-stopped"]')).toBeNull()
})

it('shows each row\'s memory, which opens one line per agent while the row still opens the conversation', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [view('CO', { terminal: 'host/t1', usage: { mb: 2560, cores: 0.42 } }), view('OFF', { usage: { mb: 1638, offline: ['laptop'] } }), view('GONE', { usage: { offline: ['laptop'] } }), view('DASH', { usage: {} })]
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-usage"]').map(b => b.text())).toEqual(['2.5 GB0.4 cores', '1.6 GBlaptop\u00A0offline', 'laptop\u00A0offline', '–']))
  await w.find('[data-testid="coordinator-usage"]').trigger('click')
  await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="usage-line"]')).toHaveLength(3))
  const lines = [...document.querySelectorAll('[data-testid="usage-line"]')].map(l => l.textContent!.replace(/\s+/g, ' ').trim())
  expect(lines).toEqual(['Coordinator host0.5 GB0.0 cores', 'Worker host2.0 GB–', 'Reviewer laptop · Offline'])
  expect(document.querySelector('[data-testid="usage-apart"]')!.textContent).toContain('dev server')
  expect(navigate).not.toHaveBeenCalled()
  await w.find('[data-testid="coordinator-row"]').trigger('click')
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/a/w%3Ap1'))
  // Turned off: no figure, no sheet.
  coordinatorUsage.value = false
  await nextTick()
  expect(w.findAll('[data-testid="coordinator-usage"]')).toHaveLength(0)
})

it('leads to the history from a row with nothing running, only while one is kept', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [] }
  views = [view('CO')]
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
  const button = () => w!.find('[data-testid="coordinator-usage"]')
  expect(button().exists()).toBe(false)
  usageHistoryDaysSetting.value = 7
  await nextTick()
  expect(button().text()).toBe('History')
  await button().trigger('click')
  await vi.waitFor(() => expect(document.querySelector('[data-testid="usage-sheet"]')?.textContent).toContain('No readings in this period.'))
  expect(posts).toEqual([])
  coordinatorUsage.value = false
  await nextTick()
  expect(button().exists()).toBe(false)
})

it('still leads to the history when Show leaves no row', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [] }
  views = [view('CO')]
  coordinatorsShow.value = 'working'
  try {
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await vi.waitFor(() => expect(w!.find('[data-testid="coordinators-none"]').exists()).toBe(true))
    expect(w.find('[data-testid="coordinators-history"]').exists()).toBe(false)
    usageHistoryDaysSetting.value = 7
    await nextTick()
    await w.get('[data-testid="coordinators-history"]').trigger('click')
    await vi.waitFor(() => expect(document.querySelector('[data-testid="usage-sheet"]')?.textContent).toContain('No readings in this period.'))
  } finally { coordinatorsShow.value = 'all' }
})
