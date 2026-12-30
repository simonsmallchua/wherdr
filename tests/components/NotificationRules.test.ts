import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { readBody, setResponseStatus } from 'h3'
import NotificationRules from '~/components/NotificationRules.vue'
import SettingsView from '~/components/SettingsView.vue'
import { desk, herdrState } from '~/composables/useHerdr'
import { notificationClock, notificationRules } from '~/composables/useNotificationRules'
import { pushOn } from '~/composables/usePush'
import { LEVEL_EVENTS, NOTIFICATION_EVENTS, chooseLevel, defaultNotifications, type NotificationEvent, type NotificationException, type NotificationSettings } from '#shared/notificationRules'
import type { Pane } from '#shared/types'
import { segPick, segValue } from '../helpers/select'

const pane = (id: string, p: Partial<Pane> = {}): Pane => ({ id, workspace: id.split(':')[0]!, tab: `${id.split(':')[0]}:t1`, tabLabel: null, agent: 'claude', name: null, label: null, status: 'idle', title: null, cwd: '/tmp/demo', agentSession: null, ...p })
const MAIN = 'default/top/'
const choice = (events: readonly NotificationEvent[]) => events.length % 6 ? chooseLevel('custom', events) : chooseLevel(events.length ? 'all' : 'none')
const agent = (id: string, label: string, opts: Partial<NotificationException> = {}): NotificationException =>
  ({ kind: 'conversation', machine: '', id, label, subagents: false, until: null, ...choice(LEVEL_EVENTS.custom), ...opts, ...(opts.events ? choice(opts.events) : {}) })
const exception = (id: string, opts: Partial<NotificationException> = {}): NotificationException =>
  ({ kind: 'coordinator', machine: '', id, label: 'Example', subagents: false, until: null, ...choice(LEVEL_EVENTS.custom), ...opts, ...(opts.events ? choice(opts.events) : {}) })
const policy = (events: readonly NotificationEvent[], ...exceptions: NotificationException[]): NotificationSettings =>
  ({ version: 3, default: { ...choice(events), subagents: false }, exceptions })

type ExampleCounts = { sent: number, failed: number }
let exampleReply: ExampleCounts | Promise<ExampleCounts> | number = { sent: 2, failed: 0 }
const examplesSent: unknown[] = []
registerEndpoint('/api/push/example', { method: 'POST', handler: async (e) => {
  examplesSent.push(await readBody(e))
  if (typeof exampleReply !== 'number') return exampleReply
  setResponseStatus(e, exampleReply)
  return { error: 'Web Push is not configured' }
} })

async function mount(settings: NotificationSettings) {
  notificationRules.value = settings
  notificationClock.value = Date.now()
  herdrState.value = { ok: true, workspaces: [], panes: [
    pane('w1:p1', { title: 'First agent' }), pane('w3:p1', { title: 'Standalone agent' }), pane('w4:p1', { agent: null, title: 'A shell' }),
  ] }
  const w = await mountSuspended(NotificationRules)
  await flushPromises()
  return w
}
afterEach(() => {
  notificationRules.value = defaultNotifications()
  herdrState.value = { ok: false, workspaces: [], panes: [] }
  exampleReply = { sent: 2, failed: 0 }
  examplesSent.length = 0
})

describe('notification settings: a default and exceptions', () => {
  it('shows the switches only under Custom, and keeps them while None or All is chosen', async () => {
    const w = await mount(defaultNotifications()), level = w.find('[data-testid="notification-default"]')
    const on = () => level.findAll('[role="switch"]').map(x => x.attributes('aria-checked') === 'true')
    const saved = () => notificationRules.value.default
    expect(level.findAll('[data-testid="notification-level"] [data-value]').map(b => b.text())).toEqual(['None', 'All', 'Custom'])
    expect(segValue(level, 'notification-level')).toBe('custom')
    expect(on()).toEqual([true, true, true, true, false, false])
    expect(level.text()).toContain('Only the types switched on below send a push.')
    await level.find('[data-testid="notification-type-stuck"] [role="switch"]').trigger('click')
    for (const [value, events, line] of [['none', [], 'No push is sent.'], ['all', LEVEL_EVENTS.all, 'Every type sends a push.']] as const) {
      await segPick(level, 'notification-level', value)
      expect([saved().events, on()]).toEqual([events, []])
      expect(level.text()).toContain(line)
    }
    await segPick(level, 'notification-level', 'custom')
    expect(on()).toEqual([true, true, false, true, false, false])
    expect(saved().events).toEqual(['ask', 'review', 'finished'])
    // All off, then all on: still Custom, its switches still there.
    for (const all of [false, true]) {
      for (const s of level.findAll('[role="switch"]')) if ((s.attributes('aria-checked') === 'true') !== all) await s.trigger('click')
      expect(on()).toEqual(Array(6).fill(all))
      expect(segValue(level, 'notification-level')).toBe('custom')
      expect(saved().events).toHaveLength(all ? 6 : 0)
      expect(level.text().includes('Every type below is off: no push is sent.')).toBe(!all)
    }
    w.unmount()
  })

  it('shows one example for each default type, including an off switch, with none on exceptions', async () => {
    const settings = policy(LEVEL_EVENTS.custom, agent('w3:p1', 'Standalone agent'))
    const w = await mount(settings)
    const level = w.get('[data-testid="notification-default"]')
    const card = w.get('[data-testid="notification-exception"]')
    expect(card.findAll('button').some(button => button.text() === 'Send example')).toBe(false)
    for (const type of NOTIFICATION_EVENTS) {
      const row = level.get(`[data-testid="notification-type-${type}"]`)
      const buttons = row.findAll('button').filter(button => button.text() === 'Send example')
      expect(buttons).toHaveLength(1)
      expect(buttons[0]!.isVisible()).toBe(true)
      expect(buttons[0]!.element.closest('label')).toBeNull()
    }
    const row = level.get('[data-testid="notification-type-task-finished"]')
    expect(row.get('[role="switch"]').attributes('aria-checked')).toBe('false')
    await row.get('button[aria-label^="Send example:"]').trigger('click')
    await expect.poll(() => row.get('[role="status"]').text()).toBe('Sent to 2 devices.')
    expect(examplesSent).toEqual([{ type: 'task-finished' }])
    expect(row.get('[role="switch"]').attributes('aria-checked')).toBe('false')
    expect(notificationRules.value.default).toEqual(settings.default)
    w.unmount()
  })

  it.each(['none', 'all'] as const)('opens examples under %s without enabling switches or changing policy', async (value) => {
    const settings = policy(LEVEL_EVENTS[value])
    exampleReply = { sent: 0, failed: 0 }
    const w = await mount(settings)
    const level = w.get('[data-testid="notification-default"]')
    const disclosure = level.get('button[aria-controls][aria-expanded="false"]')
    const panel = level.get<HTMLElement>(`[id="${disclosure.attributes('aria-controls')}"]`)
    expect(panel.element.style.display).toBe('none')
    await disclosure.trigger('click')
    expect(disclosure.attributes('aria-expanded')).toBe('true')
    expect(panel.element.style.display).not.toBe('none')
    expect(panel.findAll('button[aria-label^="Send example:"]')).toHaveLength(6)
    expect(level.findAll('[role="switch"]')).toHaveLength(0)
    const row = level.get('[data-testid="notification-type-ask"]')
    await row.get('button[aria-label^="Send example:"]').trigger('click')
    await expect.poll(() => row.get('[role="status"]').text()).toBe('No subscribed devices available.')
    expect(examplesSent).toEqual([{ type: 'ask' }])
    expect(segValue(level, 'notification-level')).toBe(value)
    expect(notificationRules.value.default).toEqual(settings.default)
    w.unmount()
  })

  it('blocks another example until the active request finishes', async () => {
    const { promise, resolve } = Promise.withResolvers<ExampleCounts>()
    exampleReply = promise
    const w = await mount(defaultNotifications())
    const buttons = w.findAll('button[aria-label^="Send example:"]')
    const status = w.get('[data-testid="notification-type-ask"] [role="status"]')
    try {
      await buttons[0]!.trigger('click')
      expect(status.text()).toBe('Sending example…')
      expect(buttons.every(button => button.attributes('aria-disabled') === 'true')).toBe(true)
      await buttons[1]!.trigger('click')
    } finally {
      resolve({ sent: 1, failed: 0 })
    }
    await expect.poll(() => status.text()).toBe('Sent to 1 device.')
    expect(examplesSent).toEqual([{ type: 'ask' }])
    expect(buttons.every(button => button.attributes('aria-disabled') === 'false')).toBe(true)
    w.unmount()
  })

  it.each([
    [{ sent: 1, failed: 2 }, 'Sent to 1 device. Failed on 2 devices.'],
    [{ sent: 0, failed: 1 }, 'Failed on 1 device.'],
    [503, 'Could not send the example.'],
    [429, 'Too many examples. Wait a moment and try again.'],
  ] as const)('reports delivery and request failures beside the sent example (%j)', async (reply, message) => {
    exampleReply = reply
    const w = await mount(defaultNotifications())
    const row = w.get('[data-testid="notification-type-review"]')
    await row.get('button[aria-label^="Send example:"]').trigger('click')
    await expect.poll(() => row.get('[role="status"]').text()).toBe(message)
    expect(w.get('[data-testid="notification-type-ask"] [role="status"]').text()).toBe('')
    w.unmount()
  })

  it('adds an exception for an agent conversation, never a shell', async () => {
    const w = await mount(policy([]))
    await w.find('.notification-add').trigger('click')
    const picker = w.find('[data-testid="notification-picker"]')
    expect(picker.text()).toContain('First agent')
    expect(picker.text()).toContain('Standalone agent')
    expect(picker.text()).not.toContain('A shell')
    await picker.findAll('button').find(b => b.text() === 'Standalone agent')!.trigger('click')
    // Default None: the new exception starts at Custom, with the first four types.
    expect(notificationRules.value.exceptions).toEqual([expect.objectContaining({ kind: 'conversation', id: 'w3:p1', events: LEVEL_EVENTS.custom })])
    const card = w.find('[data-testid="notification-exception"]')
    expect(card.text()).toContain('Louder than the default (None)')
    w.unmount()
  })

  it('shows a quieter exception, removes it back to the default, and removes all', async () => {
    const w = await mount(policy(LEVEL_EVENTS.all, exception('default/project/shop', { events: [] })))
    const card = w.find('[data-testid="notification-exception"]')
    expect(card.text()).toContain('Quieter than the default (All)')
    expect(card.text()).toContain('Back to the default: All')
    await card.find('.settings-action').trigger('click')
    expect(notificationRules.value.exceptions).toEqual([])
    notificationRules.value = policy([], exception(MAIN), exception('default/project/shop'))
    await flushPromises()
    await w.find('.notification-reset').trigger('click')
    expect(notificationRules.value.exceptions).toEqual([])
    w.unmount()
  })

  it('after a timed mute ends, the agent can be added again and the old record goes', async () => {
    const w = await mount(policy([], agent('w3:p1', 'Standalone agent', { events: null, until: Date.now() - 1000 })))
    expect(w.findAll('[data-testid="notification-exception"]')).toHaveLength(0)
    await w.find('.notification-add').trigger('click')
    const again = w.find('[data-testid="notification-picker"]').findAll('button').find(b => b.text() === 'Standalone agent')
    expect(again).toBeTruthy()
    await again!.trigger('click')
    expect(notificationRules.value.exceptions).toEqual([expect.objectContaining({ id: 'w3:p1', events: LEVEL_EVENTS.custom, until: null })])
    w.unmount()
  })

  it('sorts exceptions by machine then name, not muted first', async () => {
    const w = await mount(policy([], exception('default/project/shop', { events: [] }), { ...exception('w3:p1'), kind: 'conversation', label: 'Standalone agent' }, exception(MAIN)))
    const names = w.findAll('[data-testid="notification-exception"] .notification-rule-head b').map(b => b.text())
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)))
    expect(names).toHaveLength(3)
    w.unmount()
  })

  it('shows an older main coordinator exception as Alfred’s, and a removed machine as Unknown machine', async () => {
    const w = await mount(policy([], exception(MAIN, { machine: '0a1b2c3d', label: 'Main coordinator' }), agent('0a1b2c3d/w3:p9', 'Gone agent', { machine: '0a1b2c3d' })))
    const heads = w.findAll('[data-testid="notification-exception"] .notification-rule-head').map(h => h.text())
    expect(heads[0]).toMatch(/^Coordinator\s*Alfred/)
    expect(heads[1]).toMatch(/^Unknown machine · Conversation\s*Gone agent/)
    expect(notificationRules.value.exceptions).toContainEqual(expect.objectContaining({ kind: 'coordinator', machine: '', id: '/top/', label: 'Alfred' }))
    w.unmount()
  })

  it('an exception has the same three choices, with the switches of its own types', async () => {
    const w = await mount(policy([], exception(MAIN), agent('w3:p1', 'Standalone agent')))
    const [main, own] = w.findAll('[data-testid="notification-exception"]')
    expect(main!.findAll('[role="switch"]')).toHaveLength(5)
    expect(own!.findAll('[role="switch"]')).toHaveLength(2)
    await main!.find('[data-testid="notification-type-scheduled"] [role="switch"]').trigger('click')
    await segPick(main!, 'notification-level', 'none')
    const saved = () => notificationRules.value.exceptions.find(e => e.kind === 'coordinator')
    expect(saved()).toMatchObject({ level: 'none', events: [] })
    expect(main!.findAll('[role="switch"]')).toHaveLength(0)
    await segPick(main!, 'notification-level', 'custom')
    expect(saved()).toMatchObject({ level: 'custom', events: ['ask', 'review', 'stuck', 'finished', 'scheduled'] })
    w.unmount()
  })

  it('a timed mute shows as None; Custom ends it with the switches it had', async () => {
    const until = Date.now() + 3600000
    const w = await mount(policy(['stuck'], exception(MAIN, { events: ['ask'], until }), agent('w3:p1', 'Standalone agent', { events: null, until })))
    const cards = w.findAll('[data-testid="notification-exception"]')
    expect(cards[0]!.text()).toMatch(/Muted until .*, then Custom/)
    for (const card of cards) {
      expect(segValue(card, 'notification-level')).toBe('none')
      await segPick(card, 'notification-level', 'custom')
    }
    expect(notificationRules.value.exceptions.map(e => [e.events, e.until])).toEqual([[['ask'], null], [['stuck'], null]])
    w.unmount()
  })
})

it('orders the Notifications section: Do not disturb, default, exceptions, this device', async () => {
  // Computer layout: on a phone, Settings re-routes after mounting (history), past the test's end.
  const wasDesk = desk.value
  desk.value = true
  // A browser that can be asked (jsdom has no notifications).
  vi.stubGlobal('Notification', { permission: 'default' })
  Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true })
  const w = await mountSuspended(SettingsView, { route: '/settings?section=notifications', global: { stubs: { UTooltip: { template: '<span><slot /></span>' } } } })
  const html = w.html()
  const at = (id: string) => html.indexOf(`data-testid="${id}"`)
  expect(at('notification-quiet')).toBeGreaterThan(-1)
  expect(at('notification-quiet')).toBeLessThan(at('notification-default'))
  expect(at('notification-default')).toBeLessThan(at('notification-exceptions'))
  expect(at('notification-exceptions')).toBeLessThan(at('push-card'))
  expect(w.find('[data-testid="notification-quiet"]').text()).toContain('Pauses automatic notifications. You can still send an example or test.')
  // No subscription on this device: its card shows first, with Enable notifications.
  await flushPromises()
  const device = () => w.find('[data-ui-target="notifications.device"]')
  expect(device().classes()).toContain('first')
  expect(w.find('[data-testid="push-card"]').text()).toContain('What notifies is set below')
  expect(w.find('[data-testid="push-card"] .settings-action').text()).toBe('Enable notifications')
  pushOn.value = true
  await nextTick()
  expect(device().classes()).not.toContain('first')
  expect(w.find('[data-testid="push-card"]').text()).toContain('What notifies is set above')
  expect(w.find('[data-testid="push-card"] .settings-action').text()).toBe('Send a test notification')
  pushOn.value = null
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'serviceWorker')
  w.unmount()
  desk.value = wasDesk
})
