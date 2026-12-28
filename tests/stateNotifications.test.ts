import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { bindFunction } from './stateFunction'
import type { NotificationEvent } from '../shared/notificationRules'
import type { Finish } from '../server/utils/pmFinish'

const source = readFileSync('server/utils/state.ts', 'utf8')
function coreDelivery(opts: { viewed?: boolean, allowed?: boolean, taskAgent?: boolean, coordinator?: { target: string, name: string }, finish?: Finish | null, types?: NotificationEvent[] } = {}) {
  const pane = { id: 'w1:p1', coreAddress: 'm/t1', machine: 'k', workspace: 'w1', agent: 'claude', status: 'blocked', title: 'Example' }
  const pushSend = vi.fn(async () => 1), holdFinish = vi.fn(), asksNotTold = vi.fn(async () => {})
  const notify = bindFunction(source, 'notifyCorePane', {
    notificationAllowed: async (e: NotificationEvent) => opts.types?.includes(e) ?? opts.allowed ?? true, isViewed: () => opts.viewed ?? false, notificationTitle: (s: string) => s,
    state: { workspaces: [{ id: 'w1', label: 'demo' }], panes: [pane], machines: [{ key: 'k', label: 'laptop' }, { key: '', label: 'Local' }] },
    isTaskAgent: async () => opts.taskAgent ?? false, coordinatorAt: async () => opts.coordinator,
    agentLabel: () => 'Claude', agentNotificationTitle: (kind: string, who: string) => ({ title: `${who} ${kind}`, titleFr: '' }), pushSend, log: () => {},
    finishOf: async () => opts.finish === undefined ? { event: 'finished' } : opts.finish, holdFinish, asksNotTold, pmStore: () => ({}), coreSession: null, lastSaid: async () => '',
  })
  return { notify, pushSend, holdFinish, asksNotTold }
}
it('pushes a core agent alert to every device, naming its machine', async () => {
  const d = coreDelivery()
  await d.notify('m/t1', 'needs-you')
  expect(d.pushSend).toHaveBeenCalledWith(expect.objectContaining({ title: 'laptop · Claude blocked', tag: 'pane-w1:p1', body: 'demo · Example' }))
})
it('names a coordinator by its name, not its agent', async () => {
  const d = coreDelivery({ coordinator: { target: 'coordinator:CO', name: 'Pilot' } })
  await d.notify('m/t1', 'needs-you')
  expect(d.pushSend).toHaveBeenCalledWith(expect.objectContaining({ title: 'laptop · Pilot blocked' }))
})
it('pushes nothing for a viewed agent, a muted one or an unknown terminal', async () => {
  for (const [opts, address] of [[{ viewed: true }, 'm/t1'], [{ allowed: false }, 'm/t1'], [{}, 'm/other']] as const) {
    const d = coreDelivery(opts)
    await d.notify(address, 'finished')
    expect(d.pushSend).not.toHaveBeenCalled()
  }
})
it('tracks a standalone trust alert only when its observed screen identity is confirmed', async () => {
  const terminal = { address: 'm/t1', state: 'live', status: null, created_ms: 1, turn: 0 }
  const getTrayPrompt = vi.fn(async () => 'prompt-a')
  const notifyCorePane = vi.fn()
  const notify = bindFunction(source, 'notifyScreenTrust', {
    getTrayTerminal: () => terminal, coreActivity: () => 'unknown', getTrayPrompt, notifyCorePane,
  })
  await notify('m/t1', 'prompt-a')
  expect(getTrayPrompt).toHaveBeenCalledWith(terminal, true)
  expect(notifyCorePane).toHaveBeenNthCalledWith(1, 'm/t1', 'needs-you', undefined, {
    kind: 'question', key: 'm/t1', created: 1, turn: 0, prompt: 'prompt-a',
  })
  await notify('m/t1', 'prompt-before-redraw')
  expect(notifyCorePane).toHaveBeenNthCalledWith(2, 'm/t1', 'needs-you', undefined, undefined)
})

it('leaves a project task\'s agent waiting for you to the grouped push of what waits for you', async () => {
  const d = coreDelivery({ taskAgent: true })
  await d.notify('m/t1', 'needs-you')
  expect(d.pushSend).not.toHaveBeenCalled()
})
it('a task agent\'s finish waits for its task; a coordinator\'s question is pushed as one, a repeated one not at all', async () => {
  const worker = coreDelivery({ finish: { event: 'task-finished', task: 'CO-1' } })
  const firstFinish = { kind: 'finished', key: 'm/t1', created: 1, turn: 4, stamp: 8 } as const
  const nextFinish = { ...firstFinish, turn: 5, stamp: 10 }
  await worker.notify('m/t1', 'finished', 7, firstFinish)
  await worker.notify('m/t1', 'finished', 9, nextFinish)
  expect(worker.pushSend).not.toHaveBeenCalled()
  expect(worker.holdFinish).toHaveBeenNthCalledWith(1, 'CO-1', expect.any(Function), undefined, 7)
  expect(worker.holdFinish).toHaveBeenNthCalledWith(2, 'CO-1', expect.any(Function), undefined, 9)
  await worker.holdFinish.mock.calls[0]![1]()
  expect(worker.pushSend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: firstFinish }))
  for (const [types, title] of [[['ask'], 'laptop · Claude blocked'], [['finished'], 'laptop · Claude done'], [['stuck'], null]] as const) {
    const d = coreDelivery({ finish: { event: 'ask', or: 'finished', asks: ['"A"'] }, types: [...types] })
    await d.notify('m/t1', 'finished')
    expect(d.asksNotTold).toHaveBeenCalledTimes(types[0] === 'ask' ? 0 : 1)
    if (title) expect(d.pushSend).toHaveBeenCalledWith(expect.objectContaining({ title }))
    else expect(d.pushSend).not.toHaveBeenCalled()
  }
  // The switches and exceptions of when it is sent decide.
  for (const [before, types] of [[['task-finished'], ['task-finished']], [['task-finished'], []], [[], ['task-finished']]] as NotificationEvent[][][]) {
    const opts = { finish: { event: 'task-finished', task: 'CO-1' } as Finish, types: before }
    const held = coreDelivery(opts)
    await held.notify('m/t1', 'finished')
    opts.types = types!
    await held.holdFinish.mock.calls[0]![1]()
    expect(held.pushSend).toHaveBeenCalledTimes(types!.length)
  }
  const again = coreDelivery({ finish: null })
  await again.notify('m/t1', 'finished')
  expect(again.pushSend).not.toHaveBeenCalled()
})
