// Every way a run starts, beside an attempt on a machine too small for two: placed "anyway", as an oversized task is
// with no attempt there, it waits, says why, and starts by itself once the attempts are over. Only the user's own start goes past.
import fs from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireAutomation, automationTick } from '../server/utils/pmAutomations'
import { issueToken, noteTurn, runCommand } from '../server/utils/pmCoordinator'
import { startTask } from '../server/utils/pmLaunch'
import { setMemorySettings } from '../server/utils/pmMemory'
import { reviveWorker, wakeReleased } from '../server/utils/pmRelease'
import { resumeTask, stopTask } from '../server/utils/pmStop'
import { DEFAULT_AUTOPILOT } from '../shared/pm/autopilot'
import type { Run, Task } from '../shared/pm/run'
import { initialState } from '../shared/pm/steps'
import { Race, user } from './helpers/attemptRace'

const dir = vi.hoisted(() => {
  const d = `${process.env.TMPDIR || '/tmp'}/pm-room-${process.pid}`
  process.env.DATA_DIR = d
  return d
})
let r: Race, n = 0
beforeEach(async () => { r = await new Race(`m${++n}`).open(); await r.add('Other') })
afterEach(() => { vi.unstubAllGlobals(); r.close(); fs.rmSync(dir, { recursive: true, force: true }) })

const set = (to: Partial<Task>, id = 'CO-2') => r.store.updateTask(id, t => ({ ...t, ...to }))
const pilot = async (to = {}, key = 'CO') => {
  await issueToken(r.store, key)
  await r.store.saveCoordinator({ ...(await r.store.coordinator(key))!, autopilot: { ...DEFAULT_AUTOPILOT, on: true, keepBusy: false, atOnce: null, ...to } })
}
const say = async (turn: 'user' | 'wake', argv: string[], input?: string, key = 'CO') => {
  const token = await issueToken(r.store, key)
  await noteTurn(r.store, key, turn)
  return runCommand(r.deps(), token, { argv, ...(input ? { input } : {}) })
}
// CO-2 started, its worker released since.
const released = async (to: Partial<Task> = {}) => {
  await startTask(r.deps(), 'CO-2', { by: 'user' })
  const run = (await r.store.runs()).find(x => x.task === 'CO-2')!
  await r.call('terminal.kill', { terminal: run.terminal })
  await r.store.saveRun({ ...run, state: 'ended', endedBy: 'released', endedAt: Date.now() })
  await set(to)
  return run
}
const recovery = (run?: Run) => ({ incident: 'i1', cause: 'offline' as const, machine: r.machine, label: r.machine, ...(run ? { run: run.id } : {}), at: 1, n: 1, waits: true as const })
const daily = (more = {}) => r.store.changeAutomations('CO', f => ({ file: { ...f, automations: [{ id: 'daily', name: 'Daily', prompt: 'x', on: true, schedule: '* * * * *', last: Date.now() - 120_000, ...more }] }, out: 0 }))
const over = async () => { await stopTask(r.deps(), 'CO-1', user, 'enough', 'user'); await resumeTask(r.deps(), 'CO-1', 'archive', user, 'user') }
const ticks = async () => { for (let i = 0; i < 3; i++) await r.tick() }
const refused = (p: Promise<unknown>) => p.then(() => undefined, () => undefined)
const HOLD = 'Waits for room'

// What readies CO-2 before the attempts start, then what starts it when the tick alone does not. id: the task it starts.
const paths: [string, () => Promise<unknown>, (() => Promise<unknown>)?, string?][] = [
  ['its files are free again', () => set({ sameFiles: 'CO-9' })],
  ['held for its machine, released', () => set({ held: 'x', machineWait: '' })],
  ['held by the throttle, asked by the user', () => set({ held: 'x', machineWait: '', startWait: { kind: 'manual' } })],
  ['held in a wake', async () => { await pilot(); await set({ held: 'x', autopilot: true }) }],
  ['the task before it is done', async () => { await r.add('First'); await set({ step: { ...initialState(), started: true, done: true } }, 'CO-3'); await set({ after: 'CO-3' }) }],
  ['the board kept busy', () => pilot({ keepBusy: undefined })],
  ['an automation', () => daily(), () => automationTick(r.deps()), 'CO-3'],
  ['resumed after an incident', async () => { const run = await released(); await set({ state: 'waiting', waiting: 'x', recovery: recovery(run) }) }],
  ['first started after an incident', () => set({ state: 'waiting', waiting: 'x', recovery: recovery() })],
  ['its login is back', async () => { await released(); await set({ state: 'waiting', waiting: 'x', waitKind: 'auth' }) }],
  ['a wake\'s start', () => pilot(), () => say('wake', ['task', 'start', 'CO-2'])],
  ['a wake\'s start of a stopped task', async () => { await pilot(); await released(); await set({ autopilot: true, state: 'waiting', waiting: 'x', stopped: { by: 'coordinator CO', why: 'x', at: 1 } }) }, () => say('wake', ['task', 'start', 'CO-2'])],
  ['its worker needed again', () => released(), () => reviveWorker(r.deps(), 'CO-2', 'it is needed')],
  ['its conversation opened', () => released(), () => refused(wakeReleased(r.deps(), 'CO-2'))],
  ['its queued restart', () => released({ state: 'todo', held: 'x', startWait: { kind: 'revive', why: 'x', stopped: 'x' } })],
  ['what it was parked for is done', async () => { await r.add('First'); await released({ after: 'CO-3' }); await set({ step: { ...initialState(), started: true, done: true } }, 'CO-3'); await set({ parked: { on: 'CO-3', need: 'x', at: Date.now(), before: [] } }) }],
  ['paused for room', async () => { await released(); await set({ parked: { on: r.machine, need: 'x', at: Date.now(), before: [], room: r.machine } }) }],
  ['paused for room, resumed under the throttle', async () => { await released(); await set({ state: 'todo', held: 'x', machineWait: '', startWait: { kind: 'manual' }, parked: { on: r.machine, need: 'x', at: Date.now(), before: [], room: r.machine } }) }],
  ['its reviewer', async () => { await released(); await set({ step: { ...(await r.task('CO-2')).step!, at: 3, since: 5, told: undefined } }) }],
  ['a wake\'s feature split', async () => {
    const check = async (_m: string, p: string) => p
    r.git(r.elsewhere, 'push', '-q', 'origin', 'main:next')
    await r.store.addProject({ key: 'WS', kind: 'workspace', machine: r.machine, path: r.root, template: 'github' }, check)
    await r.store.addProject({ key: 'AA', workspace: 'WS', machine: r.machine, path: r.elsewhere, base: 'main' }, check)
    await r.store.setVisibility('AA', { value: 'private', at: 1, by: 'user' })
    await r.store.addTask({ project: 'WS', type: 'feature', title: 'Both' }); await pilot({}, 'WS')
  }, () => say('wake', ['feature', 'split', 'WS-1'], JSON.stringify({ order: 'One', tasks: [{ repo: 'AA', type: 'simple', title: 'One' }] }), 'WS'), 'AA-1'],
]

it.each(paths)('beside an attempt it waits, and starts once they are over: %s', async (_what, ready, go, id = 'CO-2') => {
  await ready()
  r.ram = 2
  await r.start()
  const alone = r.live()
  expect([await r.states(), alone.length]).toEqual([['working', 'held'], 1])
  await go?.(); await ticks()
  expect(r.live()).toEqual(alone)
  const t = await r.task(id)
  expect(t.held?.startsWith(HOLD) || JSON.stringify(t.log ?? []).includes(HOLD) || _what === 'the board kept busy').toBe(true)
  await over()
  if (_what.startsWith('its worker needed') || _what.startsWith('its conversation')) await go!()
  await ticks()
  expect(r.live().map(a => r.terms[a]!.labels['wherdr.task'])).toEqual([id])
}, 90_000)

it('its files free while the machine is over the throttle, then cooler: still behind the attempt, no user\'s start', async () => {
  await setMemorySettings(r.machine, { maxAgents: 1 }); await set({ sameFiles: 'CO-9' })
  await r.start()
  await r.store.updateProject('CO', { throttlePercent: 90 }); r.hot = true
  await ticks()
  expect([r.live(), (await r.task('CO-2')).held]).toEqual([['t1'], expect.stringContaining('throttle')])
  r.hot = false; await ticks()
  expect([r.live(), (await r.task('CO-2')).held]).toEqual([['t1'], expect.stringContaining(HOLD)])
  await over(); await ticks()
  expect(r.live().map(a => r.terms[a]!.labels['wherdr.task'])).toEqual(['CO-2'])
}, 90_000)

const mine: [string, () => Promise<unknown>, () => Promise<unknown>, string?][] = [
  ['Start', async () => {}, async () => {
    vi.stubGlobal('defineApi', (h: unknown) => h); vi.stubGlobal('getRequestURL', () => new URL('http://localhost'))
    vi.doMock('../server/utils/coreAdminDeps', () => ({ coreAdminDeps: () => r.deps() }))
    vi.doMock('../server/utils/pmStore', async o => ({ ...await o<object>(), pmStore: () => r.store }))
    // Imported once its Nitro globals are there: a route calls defineApi as it loads.
    const { default: post } = await import('../server/api/pm/task-start.post') as unknown as { default: (e: unknown, b: unknown) => Promise<unknown> }
    await post({}, { id: 'CO-2' })
  }],
  ['asked of the coordinator', async () => {}, () => say('user', ['task', 'start', 'CO-2'])],
  ['Resume of a stopped task', async () => { await released(); await set({ state: 'waiting', waiting: 'x', stopped: { by: 'the user', why: 'x', at: 1 } }) }, () => resumeTask(r.deps(), 'CO-2', 'continue', user, 'user')],
  ['Resume of one paused for room', async () => { await released(); await set({ parked: { on: r.machine, need: 'x', at: Date.now(), before: [], room: r.machine } }) }, () => resumeTask(r.deps(), 'CO-2', 'continue', user, 'user')],
  ['Run now', () => daily({ last: Date.now() + 9e6 }), () => fireAutomation(r.deps(), 'CO', 'daily'), 'CO-3'],
]
it.each(mine)('the user\'s own start goes past ordinary room, beside an attempt too: %s', async (_what, ready, go, id = 'CO-2') => {
  await ready()
  r.ram = 2
  await r.start()
  await go()
  expect(r.live().map(a => r.terms[a]!.labels['wherdr.task'])).toEqual(['CO-1', id])
}, 90_000)
