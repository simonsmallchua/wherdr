import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NOTIFICATION_EVENTS, coordinatorTarget, defaultNotifications, type NotificationSettings } from '../shared/notificationRules'

const deps = vi.hoisted(() => ({ readSettings: vi.fn(), pushSend: vi.fn(), allowed: vi.fn(), findPane: vi.fn() }))
vi.mock('../server/utils/settings', () => ({ readSettings: deps.readSettings, loadSettings: deps.readSettings }))
vi.mock('../server/utils/machines', () => ({ getMachine: () => undefined, machineOfPane: () => undefined }))

import { notificationAllowed, notificationPresence, projectNotificationAllowed } from '../server/utils/notificationRules'

let policy: NotificationSettings
beforeEach(() => {
  policy = defaultNotifications()
  deps.readSettings.mockImplementation(async () => ({ notificationRules: JSON.stringify(policy) }))
})

describe('server notification gate', () => {
  // First: the gate keeps the rules it last read, so it must not have read any yet.
  it('an unreadable settings file: nothing notified until the rules were read once, then the last ones kept', async () => {
    deps.readSettings.mockRejectedValue(new Error('settings_unreadable'))
    const source = { machine: '', conversation: 'w9:p1' }
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(false)
    policy.default.events = []
    deps.readSettings.mockImplementation(async () => ({ notificationRules: JSON.stringify(policy) }))
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(false)
    deps.readSettings.mockRejectedValue(new Error('settings_unreadable'))
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(false)
  })
  it('reads the shared policy anew after a device changes it', async () => {
    policy.default.events = []
    const source = { machine: '', conversation: 'w1:p1' }
    expect(await notificationAllowed('ask', { workspaces: [] }, undefined, source)).toBe(false)
    policy.exceptions.push({ kind: 'conversation', machine: '', id: 'w1:p1', label: 'Example', events: ['ask'], subagents: false, until: null })
    expect(await notificationAllowed('ask', { workspaces: [] }, undefined, source)).toBe(true)
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(false)
  })
  it('suppresses an enabled conversation for all recipients while another device views it', async () => {
    policy.default.events = ['finished']
    const source = { machine: '', conversation: 'w3:p1' }
    notificationPresence.heartbeat('desktop', source.conversation, true)
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(false)
    // An expired lease permits push without the browser ever disconnecting.
    notificationPresence.heartbeat('desktop', source.conversation, true, Date.now() - 30000)
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(true)
  })
  it('a project\'s own pushes (decisions, an unanswered coordinator) follow its coordinator\'s Muted', async () => {
    expect(await projectNotificationAllowed('SHOP', 'review')).toBe(true)
    policy.exceptions.push({ kind: 'coordinator', machine: '', id: coordinatorTarget('SHOP'), label: 'SHOP coordinator', events: [], subagents: false, until: null })
    expect(await projectNotificationAllowed('SHOP', 'review')).toBe(false)
    expect(await projectNotificationAllowed('CO', 'review')).toBe(true)
  })
  it.each(NOTIFICATION_EVENTS)('%s alone switched on is sent, and is the only one left out switched off', async (event) => {
    const sent = async () => { const out = []; for (const e of NOTIFICATION_EVENTS) if (await notificationAllowed(e, { workspaces: [] }, undefined, { machine: '' })) out.push(e); return out }
    policy.default.events = [event]
    expect(await sent()).toEqual([event])
    policy.default.events = NOTIFICATION_EVENTS.filter(e => e !== event)
    expect(await sent()).toEqual(policy.default.events)
  })
})
