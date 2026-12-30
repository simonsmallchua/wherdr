import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { bindFunction } from './stateFunction'
import { notificationCopy } from '../shared/notificationCopy'
import type { NotificationEvent } from '../shared/notificationRules'
import { currentAgentWait, explicitAgentWait, paneCanWait, terminalCanWait } from '../shared/agentWaiting'
import { cleanTitle } from '../shared/paneTitle'
import { shownTaskId } from '../shared/pm/projectKey'
import { isLoginPrompt, LABEL } from '../shared/pm/run'
import type { Pane } from '../shared/types'
import type { CoreTerminal } from '../shared/coreInventory'
import type { Finish } from '../server/utils/pmFinish'

const source = readFileSync('server/utils/state.ts', 'utf8')
function coreDelivery(opts: {
  viewed?: boolean, allowed?: boolean, taskAgent?: boolean, coordinator?: { target: string, name: string },
  finish?: Finish | null, types?: NotificationEvent[], pane?: Partial<Pane>, terminal?: Partial<CoreTerminal>,
  lastSaid?: () => Promise<string>, questionCurrent?: boolean, paused?: boolean,
} = {}) {
  const pane = { id: 'w1:p1', coreAddress: 'm/t1', machine: 'k', workspace: 'w1', agent: 'claude', status: 'blocked', title: 'Example', ...opts.pane }
  const pushSend = vi.fn(async () => 1), holdFinish = vi.fn<(task: string, send: () => Promise<void>, at?: number, since?: number) => void>(), asksNotTold = vi.fn(async () => {})
  const notify = bindFunction(source, 'notifyCorePane', {
    notificationAllowed: async (e: NotificationEvent) => opts.types?.includes(e) ?? opts.allowed ?? true, isViewed: () => opts.viewed ?? false,
    state: { panes: [pane], machines: [{ key: 'k', label: 'laptop' }, { key: '', label: 'Local' }] },
    isTaskAgent: async () => opts.taskAgent ?? false, coordinatorAt: async () => opts.coordinator,
    agentLabel: () => pane.agent === 'omp' ? 'OMP' : 'Claude', notificationCopy, cleanTitle, shownTaskId, isLoginPrompt, LABEL, pushSend,
    finishOf: async () => opts.finish === undefined ? { event: 'finished' } : opts.finish, holdFinish, asksNotTold, pmStore: () => ({ projects: async () => [] }),
    coreSession: { get: () => opts.terminal }, lastSaid: () => opts.lastSaid?.() ?? Promise.resolve(''),
    coreAlerts: { questionCurrent: () => opts.questionCurrent ?? true }, pausedOnWait: async () => opts.paused ?? false,
  })
  return { notify, pushSend, holdFinish, asksNotTold }
}
it('a turn that pauses on a confirmed wait is no finish; a question, a request or a coordinator\'s reply is still pushed', async () => {
  const pushes = async (opts: Parameters<typeof coreDelivery>[0], kind = 'finished') => {
    const d = coreDelivery({ paused: true, ...opts })
    await d.notify('m/t1', kind)
    await d.holdFinish.mock.calls[0]?.[1]()
    return d.pushSend.mock.calls.length
  }
  const pilot = { target: 'coordinator:CO', name: 'Pilot' }
  expect(await pushes({})).toBe(0)
  expect(await pushes({ finish: { event: 'task-finished', task: 'CO-1' } })).toBe(0)
  expect(await pushes({ coordinator: pilot })).toBe(1)
  expect(await pushes({ coordinator: pilot, finish: { event: 'ask', or: 'finished', asks: ['"Which port?" | "80"'] } })).toBe(1)
  expect(await pushes({}, 'needs-you')).toBe(1)
})
it('pauses only on a current wait of the agent\'s own turn or its task, never on a task that needs the user', async () => {
  const now = Date.now(), wait = { kind: 'ci', since: now - 1000, expiresAt: now + 60_000 } as const
  const pane = { id: 'w1:p1', status: 'idle' } as Pane
  const paused = (terminal: object, task?: object, p: Partial<Pane> = {}) => bindFunction(source, 'pausedOnWait', {
    isTaskAgent: async () => !!task, boardAgents: async () => ({ 'm/t1': task }), pmStore: () => ({}), findPane: () => ({ ...pane, ...p }),
    coreSession: { get: () => ({ state: 'live', status: { state: 'idle' }, turn: 3, ...terminal }) }, paneCanWait, explicitAgentWait, currentAgentWait, terminalCanWait,
  })('w1:p1', 'm/t1')
  const label = (turn: number, expiresAt = wait.expiresAt) => ({ labels: { 'wherdr.wait': JSON.stringify({ ...wait, expiresAt, turn }) } })
  expect(await paused(label(3))).toBe(true)
  expect(await paused({}, { externalWait: wait })).toBe(true)
  expect(await paused({})).toBe(false)
  expect(await paused(label(2))).toBe(false)
  expect(await paused(label(3, now - 1))).toBe(false)
  expect(await paused(label(3), { needsYou: true })).toBe(false)
  expect(await paused(label(3), undefined, { pendingPrompt: true })).toBe(false)
})
it('names the standalone conversation and question from core status without terminal glyphs or options', async () => {
  const d = coreDelivery({ pane: { agent: 'omp', title: '\ue000[] NOTIF: Choose a colour' }, terminal: { status: { state: 'blocked', msg: 'Test A: Red or Blue?\nChoose one of these options' } } })
  const entry = { kind: 'question', key: 'm/t1', created: 1, turn: 4, stamp: 8 } as const
  await d.notify('m/t1', 'needs-you', undefined, entry)
  expect(d.pushSend).toHaveBeenCalledExactlyOnceWith({
    title: 'NOTIF: Choose a colour: Test A: Red or Blue?', body: 'OMP · laptop', tag: 'pane-w1:p1',
    url: '/#/a/w1%3Ap1', badge: 1, source: entry,
  })
})
it('drops a core question occurrence that cleared before delivery', async () => {
  const d = coreDelivery({ questionCurrent: false })
  await d.notify('m/t1', 'needs-you', undefined, { kind: 'question', key: 'm/t1', created: 1, turn: 4, stamp: 8 })
  expect(d.pushSend).not.toHaveBeenCalled()
})
it('uses the coordinator name and question, without agent or machine in the body', async () => {
  const d = coreDelivery({ coordinator: { target: 'coordinator:CO', name: 'Pilot' }, terminal: { status: { state: 'blocked', msg: 'Which port?' } } })
  await d.notify('m/t1', 'needs-you')
  expect(d.pushSend).toHaveBeenCalledWith(expect.objectContaining({ title: 'Pilot: Which port?', body: '' }))
})
it.each([
  ['Approve Bash: npm test --token=private', 'Example: Allow `npm test …`?'],
  ['Permission prompt', 'Example: Needs permission'],
  ['OAuth token has expired', 'Example: Log in to Claude again'],
  ['Waiting for input', 'Example: Asks a question'],
])('keeps the status %s to a safe action', async (msg, title) => {
  const d = coreDelivery({ terminal: { status: { state: 'blocked', msg } } })
  await d.notify('m/t1', 'needs-you')
  expect(d.pushSend).toHaveBeenCalledWith(expect.objectContaining({ title }))
})
it('uses a reviewed command summary from the native permission prompt', async () => {
  const d = coreDelivery({
    pane: { prompt: { question: 'Run command?', cursor: 0, options: [], detail: { tool: 'Bash', command: 'git status -- /private/folder' } } },
    terminal: { status: { state: 'blocked', msg: 'Permission prompt' } },
  })
  await d.notify('m/t1', 'needs-you')
  expect(d.pushSend).toHaveBeenCalledWith(expect.objectContaining({ title: 'Example: Allow `git status …`?' }))
})
it('flags a confirmed core error without including the status details', async () => {
  const d = coreDelivery({ types: ['ask'], terminal: { status: { state: 'error', msg: 'Error: private details' } } })
  await d.notify('m/t1', 'needs-you')
  expect(d.pushSend).toHaveBeenCalledWith(expect.objectContaining({ title: 'Example: Check the error', body: 'Claude · laptop' }))
})
it('shows the first coordinator reply line only, and drops the alert if the pane is opened while reading it', async () => {
  const opts = { viewed: false, coordinator: { target: 'coordinator:CO', name: 'Pilot' }, lastSaid: async () => 'Done with the review.\nPrivate second line.' }
  const d = coreDelivery(opts)
  await d.notify('m/t1', 'finished')
  expect(d.pushSend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'Pilot: Replied', body: 'Done with the review.' }))
  opts.lastSaid = async () => { opts.viewed = true; return 'A new reply.' }
  await d.notify('m/t1', 'finished')
  expect(d.pushSend).toHaveBeenCalledTimes(1)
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
  const isCurrent = () => true
  await notify('m/t1', 'prompt-a', isCurrent)
  expect(getTrayPrompt).toHaveBeenCalledWith(terminal, true)
  expect(notifyCorePane).toHaveBeenNthCalledWith(1, 'm/t1', 'needs-you', undefined, {
    kind: 'question', key: 'm/t1', created: 1, turn: 0, prompt: 'prompt-a',
  }, isCurrent)
  await notify('m/t1', 'prompt-before-redraw', isCurrent)
  expect(notifyCorePane).toHaveBeenNthCalledWith(2, 'm/t1', 'needs-you', undefined, undefined, isCurrent)
})

it('leaves a project task\'s agent waiting for you to the grouped push of what waits for you', async () => {
  const d = coreDelivery({ taskAgent: true })
  await d.notify('m/t1', 'needs-you')
  expect(d.pushSend).not.toHaveBeenCalled()
})
it('a task agent\'s finish waits for its task; a coordinator\'s question is pushed as one, a repeated one not at all', async () => {
  const worker = coreDelivery({ finish: { event: 'task-finished', task: 'CO-1', taskTitle: 'Check account settings' } })
  const firstFinish = { kind: 'finished', key: 'm/t1', created: 1, turn: 4, stamp: 8 } as const
  const nextFinish = { ...firstFinish, turn: 5, stamp: 10 }
  await worker.notify('m/t1', 'finished', 7, firstFinish)
  await worker.notify('m/t1', 'finished', 9, nextFinish)
  expect(worker.pushSend).not.toHaveBeenCalled()
  expect(worker.holdFinish).toHaveBeenNthCalledWith(1, 'CO-1', expect.any(Function), undefined, 7)
  expect(worker.holdFinish).toHaveBeenNthCalledWith(2, 'CO-1', expect.any(Function), undefined, 9)
  await worker.holdFinish.mock.calls[0]![1]()
  expect(worker.pushSend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'CO-1: Worker finished', body: 'Check account settings', source: firstFinish }))
  for (const [types, title] of [[['ask'], 'Pilot: Which port?'], [['finished'], 'Pilot: Replied'], [['stuck'], null]] as const) {
    const d = coreDelivery({ coordinator: { target: 'coordinator:CO', name: 'Pilot' }, finish: { event: 'ask', or: 'finished', asks: ['"Which port?" | "80" | "81"'] }, types: [...types] })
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
it.each([
  ['task-finished', 'reviewer', 'CO-1: Reviewer finished'],
  ['scheduled', 'worker', 'CO-1: Automation finished'],
] as const)('uses the held %s category and task role', async (event, role, title) => {
  const d = coreDelivery({ finish: { event, task: 'CO-1', taskTitle: 'Check account settings' }, terminal: { labels: { [LABEL.role]: role } }, types: [event] })
  await d.notify('m/t1', 'finished')
  await d.holdFinish.mock.calls[0]![1]()
  expect(d.pushSend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title, body: 'Check account settings' }))
})
