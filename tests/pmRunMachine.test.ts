import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { SIGNAL_READ_SCRIPT, advanceTick } from '../server/utils/pmAdvance'
import { actionsSettled } from '../server/utils/pmBoard'
import { mechanicTick, startChained, startHeld, startNext } from '../server/utils/pmMechanic'
import { cleanTask } from '../server/utils/pmCleanup'
import { startTask } from '../server/utils/pmLaunch'
import { issueToken, noteTurn, runCommand } from '../server/utils/pmCoordinator'
import { startFileWaits } from '../server/utils/pmFiles'
import { forgetMemory } from '../server/utils/pmMemory'
import { machinesNow, placeFor } from '../server/utils/pmPlace'
import { CAPACITY_SCRIPT } from '../shared/pm/capacity'
import { github } from '../shared/pm/examples'
import { initialState, onEvent, planSteps } from '../shared/pm/steps'
import { pauseForRoom, stopTask, resumeTask } from '../server/utils/pmStop'
import { reviveWorker, startQueuedRevive, wakeReleased } from '../server/utils/pmRelease'
import { resumeInterrupted } from '../server/utils/pmRecovery'
import { blockedOn, resumeParked } from '../server/utils/pmPark'
import { interrupted } from '../shared/pm/recovery'
import { DEFAULT_AUTOPILOT } from '../shared/pm/autopilot'
import { boardLanes, cardOf, cardStatus, toHandle } from '../shared/pm/board'
import type { Run, Task } from '../shared/pm/run'
import { readyRows } from './helpers/readyRows'

vi.mock('../server/utils/coreAdminDeps', () => ({ coreAdminDeps: () => deps() }))
vi.mock('../server/utils/pmStore', async original => ({ ...(await original<object>()), pmStore: () => store() }))

// A project on the wherdr host whose task runs on machine B: everything done
// for that run (signal read, actions, reviewer, login check, cleanup) goes to B.
let dir = '', calls: [string, Record<string, unknown>][] = []
const readyResult = 'clone ok https://github.com/o/r\npush ok\nagent:claude ok\ndisk ok 9999999\nend'
const meminfo = 'cores: 8\nMemTotal: 33554432 kB\nMemAvailable: 25165824 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB'
let ready = '', capacity = '', bOnline = true, bConnected = true, bTemporary = false
const terms: Record<string, Record<string, string>> = {}
const machines = () => [{ key: '', local: true, label: 'host' }, { key: 'b', local: false, status: bOnline ? 'online' : 'offline', label: 'machine-b', ...(bTemporary ? { temporary: true } : {}) }]
const call = async (method: string, p: Record<string, unknown>) => {
  calls.push([method, p])
  if (method === 'machine.list') return { machines: [{ name: 'machine-b', state: bConnected ? 'connected' : 'disconnected' }] }
  if (method === 'terminal.list') return { terminals: Object.entries(terms).map(([address, labels]) => ({ address, labels })) }
  if (method === 'terminal.label') Object.assign(terms[p.terminal as string] ?? {}, p.labels)
  if (method === 'terminal.run') {
    const address = p.on ? 'b/t2' : 't2'
    terms[address] = {}
    return { address }
  }
  if (method === 'terminal.get') return { state: 'running' }
  if (method !== 'machine.exec') return {}
  const script = (p.argv as string[])[2]!
  if (script === CAPACITY_SCRIPT) return { code: 0, stdout: Buffer.from(capacity).toString('base64') }
  if (script.includes('wherdr-ready-check')) return { code: 0, stdout: Buffer.from(readyRows(p.argv as string[], ready)).toString('base64') }
  const out = script.includes('get-url origin') ? 'git@github.com:o/r.git' : script.includes('command -v') ? 'claude' : script === SIGNAL_READ_SCRIPT ? ['abc1234', '5', '', ''].join(`\n${(p.argv as string[]).at(-1)}\n`)
    : script.includes('gh pr create') ? 'https://github.com/o/r/pull/9'
      : script.includes('$HOME') ? '/h' : script.includes('worktree list') ? '1 1 0 0' : ''
  // The login check fails: the task stays waiting, nothing restarts.
  return { code: script.includes('--contains') || script.includes('auth status') ? 1 : 0, stdout: Buffer.from(out).toString('base64') }
}
const store = () => createPmStore(dir)
const deps = () => ({ store: store(), call, machines, launchWatchMs: 0 }) as unknown as Parameters<typeof advanceTick>[0]
const worker = (more: Partial<Run> = {}): Run => ({ id: 'r1', task: 'CO-1', role: 'worker', program: 'claude', model: 'sonnet', machine: 'b', worktree: '/h/.wherdr/pm/worktrees/CO-1', branch: 'task/CO-1', instructions: '/h/.wherdr/pm/tasks/CO-1/instructions.md', terminal: 'b/t1', attempt: 1, state: 'running', startedAt: 1, ...more })
const execs = () => calls.filter(([m]) => m === 'machine.exec' || m === 'terminal.run').map(([, p]) => p.on)

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-run-machine-'))
  calls = []
  ready = readyResult
  capacity = meminfo
  bConnected = bOnline = true
  bTemporary = false
  forgetMemory('')
  forgetMemory('b')
  for (const k of Object.keys(terms)) delete terms[k]
  await store().setEnabled(true)
  await store().saveTemplate(github)
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

async function setup(machine = '', key = 'CO') {
  await store().addProject({ key, machine, path: '/src', template: 'github' }, async (_m, p) => p)
  return store().addTask({ project: key, title: 'Fix', type: 'simple' })
}
// B's clone under its home (~ is made B's home folder, /h here).
const allowB = (key = 'CO') => store().updateProject(key, { machines: ['b'], clones: { b: '~/src-b' } })
const worktreeCall = () => calls.find(([m, p]) => m === 'machine.exec' && (p.argv as string[])[2]!.includes('worktree add'))?.[1]
const launches = () => calls.filter(([m]) => m === 'terminal.run').map(([, p]) => p)
const readCapacity = (text: string) => { capacity = text; forgetMemory(''); forgetMemory('b') }
const hot = meminfo.replace('25165824', '2097152')
const throttleHold = 'Waits for room (throttle): host: memory 93 % used (30.0 of 32.0 GB), cap 90 %'
const throttle = async (t: Task) => { await store().updateProject(t.project, { throttlePercent: 90 }); readCapacity(hot) }

it('preserves unrecognised stored task and run data through a start and stop', async () => {
  const task = await setup(), d = deps(), s = d.store
  const saved = { ...task, extra: { reports: ['kept'] } }
  await s.saveTask(saved)
  const started = await startTask(d, task.id, { by: 'user' })
  const run = (await s.runs()).find(r => r.id === started.run)!
  const recorded = { ...run, extra: { branch: 'old' } }
  await s.saveRun(recorded)
  await stopTask(d, task.id, { who: 'user' }, 'enough', 'user')
  expect(await s.task(task.id)).toMatchObject({ extra: saved.extra, stopped: { why: 'enough' } })
  expect(await s.runs()).toContainEqual(expect.objectContaining({ id: run.id, state: 'ended', extra: recorded.extra }))
})

it('a template copied over the workflow keeps a started task on its step', async () => {
  const { id } = await setup(), d = deps(), s = d.store
  const started = await startTask(d, id, { by: 'user' })
  const t = (await s.savedWorkflow('CO'))!, simple = t.taskTypes.simple!
  await s.saveTemplate({ ...t, id: 'moved', version: undefined, taskTypes: { ...t.taskTypes, simple: { ...simple, steps: simple.steps.toSpliced(1, 0, { id: 'look', column: 'Working', ends: 'user', userLabel: 'Go' }) } } })
  await s.setTemplate('CO', 'moved')
  expect((await s.task(id))!.step!.at).toBe(started.step!.at + 1)
})

it('a workflow saved while a start reads the tasks: the files of one at work still hold it', async () => {
  const task = await setup(), d = deps(), s = d.store
  const t = (await s.savedWorkflow('CO'))!, simple = t.taskTypes.simple!
  simple.steps = simple.steps.filter((step, i) => i < 2 || (typeof step === 'string' ? step : step.id) === 'done')
  await s.saveWorkflow('CO', t)
  await s.saveTask({ ...task, files: ['a.ts'] })
  const other = await s.addTask({ project: 'CO', type: 'simple', title: 'Other', files: ['a.ts'] })
  await startTask(d, task.id, { by: 'user' })
  let edit: Promise<unknown> | undefined
  const save = () => edit ??= s.saveWorkflow('CO', { ...t, taskTypes: { ...t.taskTypes, simple: { ...simple, steps: simple.steps.slice(1) } } })
  const concurrent: typeof s = {
    ...s,
    settled: fn => s.settled(async read => { void save(); return fn(read) }),
    readWorkflowSnapshot: async fn => { await save(); return s.readWorkflowSnapshot(fn) },
  }
  expect((await startTask({ ...d, store: concurrent }, other.id, { by: 'user' })).sameFiles).toBe(task.id)
  await edit
  expect((await s.task(task.id))!.step!.at).toBe(0)
})

it('refuses stale start and answer targets instead of acting on the current worker', async () => {
  const { id } = await setup()
  vi.stubGlobal('defineApi', (handler: unknown) => handler)
  vi.stubGlobal('getRequestURL', () => new URL('http://localhost'))
  try {
    // Nitro's defineApi must be installed before evaluating the route modules.
    type Post = (event: object, body: object) => Promise<unknown>
    const start = (await import('../server/api/pm/task-start.post')).default as unknown as Post
    const answer = (await import('../server/api/pm/answer.post')).default as unknown as Post
    const permission = (await import('../server/api/pm/permission.post')).default as unknown as Post
    await expect(start({}, { id, attempts: 2 })).rejects.toMatchObject({ code: 'bad_input' })
    await expect(start({}, { id, attempt: 'b' })).rejects.toMatchObject({ code: 'bad_input' })
    await expect(answer({}, { id, attempt: 'b', text: 'Yes' })).rejects.toMatchObject({ code: 'bad_input' })
    await expect(permission({}, { id, attempt: 'b', allow: true })).rejects.toMatchObject({ code: 'bad_input' })
    expect((await store().task(id))?.state).toBe('todo')
    expect(launches()).toHaveLength(0)
  } finally { vi.unstubAllGlobals() }
})

it('queues the user API even with Start anyway, then starts without a second request', async () => {
  const t = await setup()
  await store().saveTask({ ...t, files: ['src'] })
  const blocker = await store().addTask({ project: t.project, type: 'simple', title: 'Other task' })
  await store().saveTask({ ...blocker, changed: ['src/a.ts'], state: 'working', step: { ...initialState(), started: true, at: 1, since: 1 } })
  vi.stubGlobal('defineApi', (handler: unknown) => handler)
  vi.stubGlobal('getRequestURL', () => new URL('http://localhost'))
  try {
    // The route needs Nitro's API helpers installed before module evaluation.
    const start = (await import('../server/api/pm/task-start.post')).default as unknown as (event: object, body: object) => Promise<{ task: Task }>
    expect(await start({}, { id: t.id })).toMatchObject({ task: { state: 'todo', sameFiles: blocker.id } })
    await throttle(t)
    expect(await start({}, { id: t.id, anyway: true })).toMatchObject({ task: { state: 'todo', held: throttleHold } })
    expect(launches()).toHaveLength(0)
    readCapacity(meminfo)
    expect(await startHeld(deps())).toEqual([t.id])
    expect(await store().task(t.id)).toMatchObject({ state: 'working', machine: '' })
  } finally { vi.unstubAllGlobals() }
})

it('answers and lists coordinator throttle holds, then starts held tasks in board order', async () => {
  const a = await setup()
  await throttle(a)
  const b = await store().addTask({ project: a.project, type: 'simple', title: 'First on the board' })
  await store().saveTask({ ...b, order: -1 })
  const token = await issueToken(store(), a.project)
  await noteTurn(store(), a.project, 'user')
  const cli = (...argv: string[]) => runCommand(deps(), token, { argv })
  for (const task of [a, b]) expect(await cli('task', 'start', task.id)).toMatchObject({ task: { state: 'todo', held: throttleHold }, held: expect.stringMatching(/throttle.*starts by itself/) })
  expect(await cli('show', a.id)).toMatchObject({ task: { state: 'todo', held: throttleHold } })
  expect(await cli('list')).toMatchObject({ tasks: [{ id: b.id, held: throttleHold }, { id: a.id, held: throttleHold }] })
  expect(await startHeld(deps())).toEqual([])
  expect(launches()).toHaveLength(0)
  readCapacity(meminfo)
  expect(await startHeld(deps())).toEqual([b.id])
  expect(await startHeld(deps())).toEqual([a.id])
  expect(launches().map(p => (p.labels as Record<string, string>)['wherdr.task'])).toEqual([b.id, a.id])
})

it.each(['user', 'coordinator'] as const)('queues a stopped task continued by the %s and resumes its own worktree', async (by) => {
  const t = await setup()
  const d = deps()
  await startTask(d, t.id)
  await stopTask(d, t.id, { who: 'user' }, 'take a break', 'user')
  await throttle(t)
  const token = await issueToken(store(), t.project)
  await noteTurn(store(), t.project, 'user')
  if (by === 'user') expect(await resumeTask(d, t.id, 'continue', { who: 'user' }, by)).toMatchObject({ state: 'todo', held: throttleHold })
  else expect(await runCommand(d, token, { argv: ['task', 'start', t.id] })).toMatchObject({ task: { state: 'todo', held: throttleHold }, held: expect.stringContaining('starts by itself') })
  const queued = (await store().task(t.id))!
  const plan = planSteps(github, { type: t.type })
  const todo = cardOf(queued, plan, await store().runs())
  expect(boardLanes([todo], ['To do', 'Working']).find(l => l.id === 'To do')?.cards).toContain(todo)
  expect(cardStatus(todo)).toEqual({ tone: 'wait', text: throttleHold })
  expect(toHandle([todo])).toEqual([])
  expect(launches()).toHaveLength(1)
  readCapacity(meminfo)
  expect(await startHeld(d)).toEqual([t.id])
  expect(await store().task(t.id)).toMatchObject({ state: 'working', machine: '' })
  expect((await store().task(t.id))!.stopped).toBeUndefined()
  expect(launches()[1]!.cwd).toBe(launches()[0]!.cwd)
})

it('keeps the automatic board head queued without handing it to startHeld', async () => {
  const first = await setup()
  await throttle(first)
  const second = await store().addTask({ project: first.project, type: 'simple', title: 'Second' })
  const coordinator = { project: first.project, tokenHash: '', autopilot: { ...DEFAULT_AUTOPILOT, on: true, atOnce: 1 } }
  await store().saveCoordinator(coordinator)
  expect(await startNext(deps())).toEqual([])
  expect(await store().task(first.id)).toMatchObject({ state: 'todo', held: throttleHold })
  expect((await store().task(second.id))!.held).toBeUndefined()
  readCapacity(meminfo)
  await store().saveCoordinator({ ...coordinator, autopilot: { ...coordinator.autopilot, keepBusy: false } })
  expect(await startHeld(deps())).toEqual([])
  expect(await startNext(deps())).toEqual([])
  await store().saveCoordinator(coordinator)
  expect(await startNext(deps())).toEqual([first.id])
  expect(await startNext(deps())).toEqual([])
  expect(launches()).toHaveLength(1)
})

it('queues a formerly blocked dependency and a file wait until the machine cools', async () => {
  const t = await setup()
  const d = deps()
  const follower = await store().addTask({ project: t.project, type: 'simple', title: 'After', after: t.id })
  const files = await store().addTask({ project: t.project, type: 'simple', title: 'Same files', files: ['src/'] })
  await store().saveTask({ ...t, state: 'working', changed: ['src/a.ts'], step: { at: 1, started: true, since: 1, proofs: {}, rounds: {} } })
  expect(await startTask(d, files.id)).toMatchObject({ sameFiles: t.id })
  const blocker = (await store().task(t.id))!
  await store().saveTask({ ...blocker, step: { ...blocker.step!, done: true } })
  await throttle(t)
  expect(await startChained(d)).toEqual([])
  expect(await startFileWaits(d)).toEqual([])
  for (const queued of [follower, files]) expect(await store().task(queued.id)).toMatchObject({ state: 'todo', held: throttleHold })
  expect(launches()).toHaveLength(0)
  readCapacity(meminfo)
  expect(await startChained(d)).toEqual([follower.id])
  expect(await startHeld(d)).toEqual([files.id])
})

it('keeps a released worker’s requested message through a throttle hold', async () => {
  const t = await setup()
  const d = deps()
  const original = await startTask(d, t.id)
  const run = (await store().runs()).at(-1)!
  await store().saveRun({ ...run, state: 'ended', endedBy: 'released' })
  await throttle(t)
  expect(await reviveWorker(d, t.id, 'a requested fix', 'Fix the red tests, then report')).toMatchObject({ state: 'todo', held: throttleHold })
  expect(launches()).toHaveLength(1)
  readCapacity(meminfo)
  expect(await startHeld(d)).toEqual([t.id])
  expect(launches()[1]!.cwd).toBe(launches()[0]!.cwd)
  expect((await store().task(t.id))!.step?.at).toBe(original.step?.at)
  const instructions = calls.flatMap(([m, p]) => m === 'machine.exec' && typeof p.input === 'string' ? [Buffer.from(p.input, 'base64').toString()] : [])
  expect(instructions.at(-1)).toContain('Fix the red tests, then report')
})

it.each([
  ['tell first', 'the engine'], ['wake first', 'the engine'],
  ['tell first', 'a coordinator start'], ['wake first', 'a coordinator start'],
] as const)('%s: a queued message is delivered to the original Claude session by %s', async (order, by) => {
  const t = await setup()
  const d = deps()
  await startTask(d, t.id)
  const run = (await store().runs()).at(-1)!
  expect(run).toMatchObject({ program: 'claude', session: expect.any(String) })
  await store().saveRun({ ...run, state: 'ended', endedBy: 'released', endedAt: 1 })
  await throttle(t)
  const token = await issueToken(store(), t.project)
  await noteTurn(store(), t.project, 'user')
  const cli = () => runCommand(d, token, { argv: ['task', 'start', t.id] })
  const tell = () => runCommand(d, token, { argv: ['tell', t.id, 'Fix the red tests'] })
  if (order === 'wake first') expect(await wakeReleased(d, t.id)).toMatchObject({ state: 'todo', held: throttleHold })
  expect(await tell()).toMatchObject({ task: { state: 'todo', held: throttleHold } })
  if (order === 'tell first') expect(await wakeReleased(d, t.id)).toMatchObject({ state: 'todo', held: throttleHold })
  expect(await cli()).toMatchObject({ task: { state: 'todo', held: throttleHold }, held: expect.stringMatching(/^Queued behind the throttle: /) })
  expect(launches()).toHaveLength(1)
  readCapacity(meminfo)
  if (by === 'the engine') expect(await startHeld(d)).toEqual([t.id])
  else expect(await cli()).toMatchObject({ task: { state: 'working' } })
  expect(launches()).toHaveLength(2)
  expect(launches()[1]!.cwd).toBe(launches()[0]!.cwd)
  const line = String(launches()[1]!.line)
  // The conversation resumes with the queued message as its first message, and nothing else.
  expect(line).toContain(`'--resume' '${run.session}' 'What to do now:\n\nFrom the project coordinator: Fix the red tests'`)
})

it.each(['engine retry', 'a new tell'] as const)('%s delivers each queued message once, including one inside another', async (by) => {
  const t = await setup(), d = deps(), s = store()
  await startTask(d, t.id)
  const run = (await s.runs()).at(-1)!
  await s.saveRun({ ...run, state: 'ended', endedBy: 'released', endedAt: 1 })
  await throttle(t)
  await wakeReleased(d, t.id)
  const token = await issueToken(s, t.project)
  await noteTurn(s, t.project, 'user')
  const tell = (text: string) => runCommand(d, token, { argv: ['tell', t.id, text] })
  expect(await tell('Fix the red tests and send a report')).toMatchObject({ task: { state: 'todo', held: throttleHold } })
  expect(await tell('Fix the red tests')).toMatchObject({ task: { state: 'todo', held: throttleHold } })
  expect(await tell('Check the fixtures\n\nThen report')).toMatchObject({ task: { state: 'todo', held: throttleHold } })
  expect(await startHeld(d)).toEqual([])
  expect(await startHeld(d)).toEqual([])
  expect(launches()).toHaveLength(1)
  readCapacity(meminfo)
  if (by === 'engine retry') expect(await startHeld(d)).toEqual([t.id])
  else expect(await tell('Include the relevant log')).toMatchObject({ task: { state: 'working' } })
  expect(launches()).toHaveLength(2)
  const line = String(launches()[1]!.line)
  expect(line).toContain(`'--resume' '${run.session}'`)
  expect(line).toContain('From the project coordinator: Fix the red tests and send a report\n\nFrom the project coordinator: Fix the red tests\n\nFrom the project coordinator: Check the fixtures\n\nThen report')
  expect(line.match(/From the project coordinator: /g)).toHaveLength(by === 'engine retry' ? 3 : 4)
  if (by === 'a new tell') expect(line).toContain('Then report\n\nFrom the project coordinator: Include the relevant log')
  expect((await s.task(t.id))?.log?.map(x => x.text)).toContain('started the worker again in its worktree: the user opened its conversation; a message of the coordinator')
})

it('a queued conversation wake without work resumes Claude and sends it nothing', async () => {
  const t = await setup(), d = deps(), s = store()
  await startTask(d, t.id)
  const run = (await s.runs()).at(-1)!
  await s.saveRun({ ...run, state: 'ended', endedBy: 'released', endedAt: 1 })
  await throttle(t)
  expect(await wakeReleased(d, t.id)).toMatchObject({ state: 'todo', held: throttleHold })
  readCapacity(meminfo)
  expect(await startHeld(d)).toEqual([t.id])
  expect(launches()).toHaveLength(2)
  expect(String(launches()[1]!.line).endsWith(`'--resume' '${run.session}'`)).toBe(true)
})

it('holds a wake start without consuming its limits or ignoring them on retry', async () => {
  const t = await setup()
  await throttle(t)
  const d = deps(), token = await issueToken(store(), t.project)
  await noteTurn(store(), t.project, 'wake')
  const c = (await store().coordinator(t.project))!
  const on = { ...DEFAULT_AUTOPILOT, on: true, perDay: 1, atOnce: 1 }
  await store().saveCoordinator({ ...c, autopilot: on })
  expect(await runCommand(d, token, { argv: ['task', 'start', t.id] })).toMatchObject({
    task: { state: 'todo', held: throttleHold, autopilot: true }, held: expect.stringContaining('It starts by itself'),
  })
  expect(await store().runs()).toEqual([])
  readCapacity(meminfo)
  await store().saveCoordinator({ ...c, autopilot: { ...on, perDay: 0 } })
  expect(await startHeld(d)).toEqual([])
  await store().saveCoordinator({ ...c, autopilot: on })
  expect(await startHeld(d)).toEqual([t.id])
})

it('starts a feature’s unthrottled member, while a throttled member stays queued', async () => {
  const s = store()
  const check = async (_m: string, p: string) => p
  await s.addProject({ key: 'WS', kind: 'workspace', machine: '', path: '/src/ws', template: 'github' }, check)
  await s.addProject({ key: 'AA', workspace: 'WS', machine: '', path: '/src/ws/aa' }, check)
  await s.addProject({ key: 'BB', workspace: 'WS', machine: 'b', path: '/src/ws/bb' }, check)
  const feature = await s.addTask({ project: 'WS', type: 'feature', title: 'Both' })
  await s.updateProject('AA', { throttlePercent: 90 })
  readCapacity(hot)
  const token = await issueToken(s, 'WS')
  await noteTurn(s, 'WS', 'user')
  const input = JSON.stringify({ order: 'Independent', tasks: [
    { repo: 'AA', type: 'simple', title: 'One' }, { repo: 'BB', type: 'simple', title: 'Two' },
  ] })
  expect(await runCommand(deps(), token, { argv: ['feature', 'split', feature.id], input })).toMatchObject({
    started: ['BB-1'], held: { 'AA-1': expect.stringContaining(throttleHold) },
  })
  expect(await s.task('AA-1')).toMatchObject({ state: 'todo', held: throttleHold })
  expect(await s.task('BB-1')).toMatchObject({ state: 'working', machine: 'b' })
  readCapacity(meminfo)
  expect(await startHeld(deps())).toEqual(['AA-1'])
})

it('does not spawn a reviewer on a throttled pinned machine, but keeps the running worker', async () => {
  const t = await setup()
  const s = store()
  await allowB()
  const plan = planSteps(github, { type: t.type })
  await s.saveRun(worker())
  await s.saveTask({ ...t, state: 'working', machine: 'b', run: 'r1', step: { ...initialState(), at: plan.findIndex(x => x.holder === 'reviewer'), started: true, since: 1 } })
  terms['b/t1'] = {}
  await throttle(t)
  await advanceTick(deps())
  expect(await s.task(t.id)).toMatchObject({ state: 'todo', held: expect.stringContaining('machine-b: memory 93 %') })
  expect(await s.runs()).toMatchObject([{ id: 'r1', state: 'running' }])
  expect(calls.some(([m]) => m === 'terminal.kill')).toBe(false)
  expect(launches()).toHaveLength(0)
  readCapacity(meminfo)
  await advanceTick(deps())
  await advanceTick(deps())
  expect(launches()).toHaveLength(1)
  expect(launches()[0]).toMatchObject({ on: 'machine-b', labels: { 'wherdr.role': 'reviewer' } })
  expect(await s.task(t.id)).toMatchObject({ state: 'working', machine: 'b' })
})

it.each(['incident', 'room pause'] as const)('keeps %s retry queued and resumes the original session below the cap', async (kind) => {
  const t = await setup()
  const d = deps(), s = store()
  const working = await startTask(d, t.id)
  const worker = (await s.runs())[0]!
  if (kind === 'room pause') await pauseForRoom(d, t.id, 'make room for another task', 'coordinator CO')
  else {
    await s.saveRun({ ...worker, state: 'ended', endedBy: 'lost' })
    await s.saveTask(interrupted(working, { id: 'i1', cause: 'killed', machine: '', label: 'host' }, Date.now()).task)
  }
  await throttle(t)
  const retry = kind === 'room pause' ? resumeParked : resumeInterrupted
  await retry(d)
  expect(await s.task(t.id)).toMatchObject({ state: 'todo', held: throttleHold })
  expect(await startHeld(d)).toEqual([])
  expect(launches()).toHaveLength(1)
  readCapacity(meminfo)
  await retry(d)
  expect(await s.task(t.id)).toMatchObject({ state: 'working', machine: '' })
  expect(launches()).toHaveLength(2)
  expect(launches()[1]!.line).toContain(`'--resume' '${worker.session}'`)
  if (kind === 'room pause') await resumeParked(d) // clear the room reservation for the next test
})

it.each(['task start', 'Resume now'] as const)('%s clears a room pause and its reservation after delivering the queued request', async (by) => {
  const t = await setup(), d = deps(), s = store()
  const fresh = await s.addTask({ project: t.project, type: 'simple', title: 'Next' })
  await startTask(d, t.id)
  const run = (await s.runs())[0]!
  await pauseForRoom(d, t.id, 'make room for another task', 'coordinator CO')
  await throttle(t)
  await resumeParked(d)
  const token = await issueToken(s, t.project)
  await noteTurn(s, t.project, 'user')
  const start = () => by === 'task start' ? runCommand(d, token, { argv: ['task', 'start', t.id] })
    : resumeTask(d, t.id, 'continue', { who: 'user' }, 'user').then(task => ({ task }))
  expect(await runCommand(d, token, { argv: ['tell', t.id, 'Check the fixtures'] })).toMatchObject({ task: { state: 'todo', held: throttleHold } })
  expect(await start()).toMatchObject({ task: { state: 'todo', held: throttleHold, parked: { room: 'host' } } })
  expect(launches()).toHaveLength(1)

  // Resume now can override ordinary room, but neither explicit path can override the throttle.
  readCapacity(by === 'Resume now' ? meminfo.replace('25165824', '4194304') : meminfo)
  const reserved = { hold: expect.stringContaining(`${t.id}, paused for room there, starts first`) }
  expect(await placeFor(d, fresh)).toMatchObject(reserved)
  expect(await start()).toMatchObject({ task: { state: 'working' } })
  expect(launches()).toHaveLength(2)
  expect(launches()[1]!.line).toContain(`'--resume' '${run.session}'`)
  expect(launches()[1]!.line).toContain('From the project coordinator: Check the fixtures')
  expect((await s.task(t.id))!.parked).toBeUndefined()
  expect(await placeFor(d, fresh)).not.toMatchObject(reserved)
})

it.each(['current', 'round-2'] as const)('the room scheduler owns a %s queued revive before a fresh task can start', async (savedBy) => {
  const t = await setup(), d = deps(), s = store()
  const fresh = await s.addTask({ project: t.project, type: 'simple', title: 'Next' })
  await startTask(d, t.id)
  const run = (await s.runs())[0]!
  await pauseForRoom(d, t.id, 'make room for another task', 'coordinator CO')
  await throttle(t)
  await resumeParked(d)
  await reviveWorker(d, t.id, 'a requested fix', 'Fix the red tests')
  if (savedBy === 'round-2') {
    const queued = (await s.task(t.id))!
    if (queued.startWait?.kind !== 'revive') throw new Error('expected a queued revive')
    await s.saveTask({ ...queued, startWait: { ...queued.startWait, parked: undefined } })
  }
  readCapacity(meminfo)
  expect(await startHeld(d)).toEqual([])
  expect(await placeFor(d, fresh)).toMatchObject({ hold: expect.stringContaining(`${t.id}, paused for room there, starts first`) })
  expect(launches()).toHaveLength(1)
  await resumeParked(d)
  expect(launches()).toHaveLength(2)
  expect(launches()[1]!.line).toContain(`'--resume' '${run.session}'`)
  expect(launches()[1]!.line).toContain('Fix the red tests')
  expect((await s.task(t.id))!.parked).toBeUndefined()
  expect(await placeFor(d, fresh)).toMatchObject({ machine: '' })
})

it('starting the head room pause keeps the next paused task ahead of fresh work', async () => {
  const head = await setup(), d = deps(), s = store()
  const next = await s.addTask({ project: head.project, type: 'simple', title: 'Next paused' })
  const fresh = await s.addTask({ project: head.project, type: 'simple', title: 'Fresh' })
  for (const t of [head, next]) {
    await startTask(d, t.id)
    await pauseForRoom(d, t.id, 'make room', 'coordinator CO')
  }
  await throttle(head)
  await resumeParked(d)
  readCapacity(meminfo)
  expect(await placeFor(d, fresh)).toMatchObject({ hold: expect.stringContaining(`${head.id}, paused for room there, starts first`) })
  expect(await startQueuedRevive(d, (await s.task(head.id))!)).toMatchObject({ state: 'working' })
  expect(await placeFor(d, fresh)).toMatchObject({ hold: expect.stringContaining(`${next.id}, paused for room there, starts first`) })
  await resumeParked(d)
  expect(launches().slice(2).map(p => p.labels)).toEqual([
    expect.objectContaining({ 'wherdr.task': head.id }), expect.objectContaining({ 'wherdr.task': next.id }),
  ])
  expect(await placeFor(d, fresh)).toMatchObject({ machine: '' })
})

it('a queued revive does not bypass dependency parking, then delivers its message when the dependency is done', async () => {
  const t = await setup(), d = deps(), s = store()
  const other = await s.addTask({ project: t.project, type: 'simple', title: 'API' })
  await startTask(d, t.id)
  const run = (await s.runs())[0]!
  await blockedOn(d, run, `blocked:on ${other.id}: the new field`, 1)
  await throttle(t)
  expect(await wakeReleased(d, t.id)).toMatchObject({ state: 'todo', parked: { on: other.id } })
  expect(await reviveWorker(d, t.id, 'a requested fix', 'Fix the red tests')).toMatchObject({ state: 'todo' })
  readCapacity(meminfo)
  expect(await startQueuedRevive(d, (await s.task(t.id))!)).toMatchObject({ state: 'todo', parked: { on: other.id } })
  expect(await startHeld(d)).toEqual([])
  await resumeParked(d)
  expect(launches()).toHaveLength(1)

  await s.saveTask({ ...other, state: 'working', step: { ...initialState(), started: true, done: true } })
  await resumeParked(d)
  expect(launches()).toHaveLength(2)
  const line = String(launches()[1]!.line)
  expect(line).toContain(`'--resume' '${run.session}'`)
  expect(line).toContain(`${other.id} (API) is done`)
  expect(line).toContain('Fix the red tests')
  expect((await s.task(t.id))!.parked).toBeUndefined()
})

it('a review or an action goes on nowhere once a temporary machine has the name of its worker\'s', async () => {
  const s = store(), t = await setup(), plan = planSteps(github, { type: 'simple' })
  for (const [i, holder] of ['engine', 'reviewer'].entries()) {
    const at = plan.findIndex(x => (holder === 'reviewer' ? x.holder === holder : !!x.action))
    await s.saveRun(worker({ id: 'r1', state: 'ended' }))
    const step = { ...initialState(), at, started: true as const, since: i + 1 }
    await s.saveTask({ ...t, state: 'waiting', machine: 'b', run: 'r1', step })
    calls = []; bTemporary = true
    expect(await startTask(deps(), t.id)).toMatchObject({ state: 'waiting', waiting: expect.stringContaining('machine-b is a temporary machine') })
    await s.saveTask({ ...(await s.task(t.id))!, state: 'working', step }) // it was working when the name changed hands
    await advanceTick(deps())
    await actionsSettled()
    expect([holder, execs().filter(on => on === 'machine-b')]).toEqual([holder, []])
    bTemporary = false
  }
  await advanceTick(deps())
  expect(launches().at(-1)).toMatchObject({ on: 'machine-b', labels: { 'wherdr.role': 'reviewer' } })
})

it('starts nothing on a temporary machine, though a project was given it, pinned or not', async () => {
  const t = await setup()
  await allowB()
  bTemporary = true
  expect(await startTask(deps(), t.id, { on: 'b' })).toMatchObject({ state: 'waiting', waiting: expect.stringContaining('machine-b is a temporary machine') })
  await store().saveTask({ ...(await store().task(t.id))!, machine: 'b' }) // started there before
  expect(await placeFor(deps(), (await store().task(t.id))!)).toMatchObject({ hold: expect.stringContaining('a temporary machine') })
  await startTask(deps(), t.id).catch(() => {})
  expect([launches(), worktreeCall()]).toEqual([[], undefined])
  bTemporary = false
  expect(await placeFor(deps(), (await store().task(t.id))!)).toMatchObject({ machine: 'b' })
})

it('starts a task of a two-machine project on either; a started task goes back to its own', async () => {
  const t = await setup()
  await allowB()
  await expect(startTask(deps(), t.id, { on: 'c' })).rejects.toThrow('not allowed for the project')
  // B not ready: refused with each failed check, the task left to do, no worktree made.
  ready = 'clone ok https://github.com/o/r\npush fail fatal: Authentication failed\nagent:claude fail Not logged in\nend'
  await expect(startTask(deps(), t.id, { on: 'b' })).rejects.toThrow('machine-b is not ready for this project: push rights: fatal: Authentication failed; claude login: not logged in')
  expect(await store().task(t.id)).toMatchObject({ state: 'todo' })
  expect(worktreeCall()).toBeUndefined()
  ready = readyResult
  const started = await startTask(deps(), t.id, { on: 'b' })
  expect(started).toMatchObject({ state: 'working', machine: 'b' })
  expect(worktreeCall()).toMatchObject({ on: 'machine-b', argv: expect.arrayContaining(['/h/src-b']) })
  expect((await store().runs()).at(-1)).toMatchObject({ machine: 'b' })

  // Resume (stopped, a retry): back on B, never home. Its worker ended first: never two.
  const endRuns = async () => { for (const r of await store().runs()) await store().saveRun({ ...r, state: 'ended', endedBy: 'stopped' }) }
  await endRuns()
  await store().saveTask({ ...started, state: 'waiting' })
  calls = []
  expect(await startTask(deps(), t.id)).toMatchObject({ state: 'working', machine: 'b' })
  expect(worktreeCall()).toMatchObject({ on: 'machine-b' })
  await endRuns()
  await store().saveTask({ ...started, state: 'waiting' })
  await expect(startTask(deps(), t.id, { on: '' })).rejects.toThrow('stays there')

  // Another task with no machine asked: the home machine, its own clone.
  const home = await store().addTask({ project: 'CO', title: 'Docs', type: 'simple' })
  calls = []
  expect(await startTask(deps(), home.id)).toMatchObject({ machine: '' })
  expect(worktreeCall()).not.toHaveProperty('on')
  expect(worktreeCall()!.argv).toContain('/src')
})

it('uses task Home in the strategy and preview, but keeps the original repository anchor', async () => {
  const t = await setup('', 'HM')
  await allowB(t.project)
  await store().updateProject(t.project, { preferredMachine: 'b', placement: 'home', offlineFallback: false }, async () => {})
  const p = (await store().project(t.project))!
  expect(p).toMatchObject({ machine: '', path: '/src', preferredMachine: 'b' })
  expect(await placeFor(deps(), t)).toEqual({ machine: 'b' })
  expect(await placeFor(deps(), t, { asked: '' })).toEqual({ machine: '' })
  expect(await machinesNow(deps(), p)).toMatchObject({ machines: [{ key: '', home: false }, { key: 'b', home: true }], next: { task: t.id, on: 'machine-b' } })
  expect(await startTask(deps(), t.id, { on: 'b' })).toMatchObject({ machine: 'b', state: 'working' })
  expect(worktreeCall()).toMatchObject({ on: 'machine-b', argv: expect.arrayContaining(['/h/src-b']) })
})

it('holds while Home is offline without fallback or a fit, including on a newer live inventory', async () => {
  const t = await setup('', 'HF')
  await allowB(t.project)
  await store().updateProject(t.project, { preferredMachine: 'b', offlineFallback: false }, async () => {})
  bConnected = false // the last known state still says online
  const held = { hold: 'Waits for machine-b (offline)', waitFor: 'b' }
  expect(await placeFor(deps(), t)).toEqual(held)
  expect((await machinesNow(deps(), (await store().project(t.project))!)).next).toMatchObject({ hold: held.hold })
  await store().updateProject(t.project, { offlineFallback: true })
  expect(await placeFor(deps(), t)).toEqual({ machine: '' })
  expect((await machinesNow(deps(), (await store().project(t.project))!)).next).toMatchObject({ on: 'host' })
  capacity = 'MemTotal: 256000 kB\nMemAvailable: 250000 kB'
  forgetMemory('')
  expect(await placeFor(deps(), t)).toEqual(held)
  expect((await machinesNow(deps(), (await store().project(t.project))!)).next).toMatchObject({ hold: held.hold })
  expect(worktreeCall()).toBeUndefined()
})

it('does not assume an alternate is ready, but uses its current cached check without any preview-side check', async () => {
  const t = await setup('b', 'PR')
  await store().updateProject(t.project, { machines: [''], clones: { '': '~/src-local' }, placement: 'home' })
  const p = (await store().project(t.project))!
  bConnected = bOnline = false
  const held = { hold: 'Waits for machine-b (offline)', waitFor: 'b' }
  expect((await machinesNow(deps(), p)).next).toMatchObject({ hold: held.hold })
  expect(calls.some(([m, x]) => m === 'machine.exec' && (x.argv as string[])[2]!.includes('wherdr-ready-check'))).toBe(false)
  expect(await placeFor(deps(), t)).toEqual(held) // the offline original clone cannot prove its origin
  bConnected = bOnline = true
  expect(await placeFor(deps(), t)).toEqual({ machine: 'b' }) // caches the local clone's check
  bConnected = bOnline = false
  calls = []
  expect((await machinesNow(deps(), p)).next).toMatchObject({ on: 'host' })
  expect(await placeFor(deps(), t)).toEqual({ machine: '' })
  expect(calls.some(([m, x]) => m === 'machine.exec' && (x.argv as string[])[2]!.includes('wherdr-ready-check'))).toBe(false)
  expect(await startTask(deps(), t.id, { on: '' })).toMatchObject({ machine: '', state: 'working' })
})

it('retains an explicit offline target through a coordinator request and autonomous retry, then pins the run', async () => {
  const t = await setup('', 'EX')
  await allowB(t.project)
  await store().updateProject(t.project, { offlineFallback: false })
  bConnected = bOnline = false
  const token = await issueToken(store(), t.project)
  await noteTurn(store(), t.project, 'user')
  expect(await runCommand(deps(), token, { argv: ['task', 'start', t.id, '--on', 'machine-b'] })).toMatchObject({
    task: { state: 'todo', held: 'Waits for machine-b (offline)', startOn: 'b', machineWait: 'b' },
  })
  expect(await startHeld(deps())).toEqual([])
  expect(worktreeCall()).toBeUndefined()
  // Removing its queued target reports why, without silently choosing Home.
  await store().updateProject(t.project, { machines: [] })
  expect(await startHeld(deps())).toEqual([])
  const waiting = (await store().task(t.id))!
  expect(waiting.held).toContain('not allowed for the project')
  expect(await placeFor(deps(), waiting, { asked: '' })).toEqual({ machine: '' })
  await allowB(t.project)
  bConnected = bOnline = true
  expect(await startHeld(deps())).toEqual([t.id])
  const started = (await store().task(t.id))!
  expect(started).toMatchObject({ state: 'working', machine: 'b' })
  expect(started.startOn).toBeUndefined()

  await store().updateProject(t.project, { paused: ['b'], offlineFallback: true })
  bConnected = bOnline = false
  expect(await placeFor(deps(), started)).toEqual({ hold: 'Waits for machine-b (offline)', best: 'b' })
  await expect(placeFor(deps(), started, { asked: '' })).rejects.toThrow('stays there')
})

it('retries an already authorized local start even with no autopilot', async () => {
  const t = await setup('', 'LA')
  await store().saveTask({ ...t, startOn: '', machineWait: '', held: 'Waits for host (offline)' })
  expect(await startHeld(deps())).toEqual([t.id])
  expect(await store().task(t.id)).toMatchObject({ state: 'working', machine: '' })
})

it('uses the same offline policy when an explicit start is released from a same-files wait', async () => {
  const t = await setup('', 'FL')
  await allowB(t.project)
  await store().updateProject(t.project, { offlineFallback: false })
  const blocker = await store().saveTask({ ...t, state: 'working', changed: ['src/a.ts'], step: { at: 1, started: true, since: 1, proofs: {}, rounds: {} } })
  const deferred = await store().addTask({ project: t.project, title: 'Next', type: 'simple', files: ['src/'] })
  expect(await startTask(deps(), deferred.id, { on: 'b', startOn: 'b' })).toMatchObject({ sameFiles: blocker.id, startOn: 'b' })
  await store().saveTask({ ...blocker, step: { ...blocker.step!, done: true } })
  bConnected = bOnline = false
  expect(await startFileWaits(deps())).toEqual([])
  expect(await store().task(deferred.id)).toMatchObject({ state: 'todo', held: 'Waits for machine-b (offline)', startOn: 'b' })
  expect(worktreeCall()).toBeUndefined()
})

it('reads the signal, runs the PR action and starts the reviewer on the run\'s machine', async () => {
  const t = await setup()
  const plan = planSteps(github, { type: 'simple' })
  const first = onEvent(plan, initialState(), { kind: 'start' }, 1).state
  await store().saveRun(worker())
  await store().saveTask({ ...t, state: 'working', run: 'r1', step: { ...first, told: first.since } })
  terms['b/t1'] = { 'wherdr.report': 'done' }
  await advanceTick(deps()) // the signal, then the PR (started outside the tick)
  await actionsSettled()
  await advanceTick(deps()) // the reviewer
  const task = (await store().task(t.id))!
  expect(task.step!.proofs.pr?.link).toBe('https://github.com/o/r/pull/9')
  expect(calls.find(([m]) => m === 'terminal.run')![1]).toMatchObject({ on: 'machine-b', labels: { 'wherdr.role': 'reviewer' } })
  expect(execs().length).toBeGreaterThan(3)
  expect(execs().every(on => on === 'machine-b')).toBe(true)
})

it('checks the login of a task waiting on it on the run\'s machine', async () => {
  const t = await setup()
  await store().saveRun(worker())
  await store().saveTask({ ...t, state: 'waiting', waitKind: 'auth', waiting: 'The agent is not logged in', run: 'r1', step: { at: 0, started: true, since: 1, proofs: {}, rounds: {} } })
  await mechanicTick(deps())
  const login = calls.find(([m, p]) => m === 'machine.exec' && (p.argv as string[])[2]!.includes('auth status'))
  expect(login?.[1]).toMatchObject({ on: 'machine-b', argv: expect.arrayContaining(['claude']) })
})

it('cleans up on the run\'s machine, in its clone there; a machine with no known clone keeps its worktree, with why', async () => {
  const t = await setup()
  const done = { ...t, state: 'done' as const, run: 'r1', step: { at: 9, started: true, since: 1, done: true, proofs: {}, rounds: {} } }
  await store().saveRun(worker({ state: 'ended' }))
  await store().saveTask(done)
  await cleanTask(deps(), t.id)
  expect(execs()).toEqual([])
  expect((await store().task(t.id))!.cleanup).toEqual({ skipped: 'wherdr knows no clone of the project on its machine (no longer allowed for the project)' })

  // B allowed, with its clone: removed there, in that clone.
  await allowB()
  await cleanTask(deps(), t.id)
  expect(execs().length).toBeGreaterThan(1)
  expect(execs().every(on => on === 'machine-b')).toBe(true)
  // A removal of several GB takes minutes: its own timeout, not exec's minute.
  expect(calls.find(([, p]) => String((p.argv as string[] | undefined)?.[2]).includes('worktree remove'))?.[1]).toMatchObject({ timeout: 600 })
  expect(calls.filter(([, p]) => String((p.argv as string[])[2]).includes('git -C')).every(([, p]) => (p.argv as string[]).includes('/h/src-b'))).toBe(true)
  expect((await store().task(t.id))!.cleanup).toEqual({ done: true })
})
