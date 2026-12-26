import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NOTIFICATION_EVENTS, chooseLevel, coordinatorTarget, defaultNotifications, type NotificationSettings } from '../shared/notificationRules'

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
    Object.assign(policy.default, chooseLevel('none'))
    deps.readSettings.mockImplementation(async () => ({ notificationRules: JSON.stringify(policy) }))
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(false)
    deps.readSettings.mockRejectedValue(new Error('settings_unreadable'))
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(false)
  })
  it('reads the shared policy anew after a device changes it', async () => {
    Object.assign(policy.default, chooseLevel('none'))
    const source = { machine: '', conversation: 'w1:p1' }
    expect(await notificationAllowed('ask', { workspaces: [] }, undefined, source)).toBe(false)
    policy.exceptions.push({ kind: 'conversation', machine: '', id: 'w1:p1', label: 'Example', ...chooseLevel('custom', ['ask']), subagents: false, until: null })
    expect(await notificationAllowed('ask', { workspaces: [] }, undefined, source)).toBe(true)
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(false)
  })
  it('suppresses an enabled conversation for all recipients while another device views it', async () => {
    Object.assign(policy.default, chooseLevel('custom', ['finished']))
    const source = { machine: '', conversation: 'w3:p1' }
    notificationPresence.heartbeat('desktop', source.conversation, true)
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(false)
    // An expired lease permits push without the browser ever disconnecting.
    notificationPresence.heartbeat('desktop', source.conversation, true, Date.now() - 30000)
    expect(await notificationAllowed('finished', { workspaces: [] }, undefined, source)).toBe(true)
  })
  it('a project\'s own pushes (decisions, an unanswered coordinator) follow its coordinator\'s None', async () => {
    expect(await projectNotificationAllowed('SHOP', 'review')).toBe(true)
    policy.exceptions.push({ kind: 'coordinator', machine: '', id: coordinatorTarget('SHOP'), label: 'SHOP coordinator', ...chooseLevel('none'), subagents: false, until: null })
    expect(await projectNotificationAllowed('SHOP', 'review')).toBe(false)
    expect(await projectNotificationAllowed('CO', 'review')).toBe(true)
  })
  it.each(NOTIFICATION_EVENTS)('%s alone switched on is sent, and is the only one left out switched off', async (event) => {
    const sent = async () => { const out = []; for (const e of NOTIFICATION_EVENTS) if (await notificationAllowed(e, { workspaces: [] }, undefined, { machine: '' })) out.push(e); return out }
    Object.assign(policy.default, chooseLevel('custom', [event]))
    expect(await sent()).toEqual([event])
    Object.assign(policy.default, chooseLevel('custom', NOTIFICATION_EVENTS.filter(e => e !== event)))
    expect(await sent()).toEqual(policy.default.events)
  })
})
