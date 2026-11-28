import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { SIGNAL_READ_SCRIPT, advanceTick } from '../server/utils/pmAdvance'
import { actionsSettled } from '../server/utils/pmBoard'
import { mechanicTick, startHeld } from '../server/utils/pmMechanic'
import { cleanTask } from '../server/utils/pmCleanup'
import { startTask } from '../server/utils/pmLaunch'
import { issueToken, noteTurn, runCommand } from '../server/utils/pmCoordinator'
import { startFileWaits } from '../server/utils/pmFiles'
import { forgetMemory } from '../server/utils/pmMemory'
import { machinesNow, placeFor } from '../server/utils/pmPlace'
import { CAPACITY_SCRIPT } from '../shared/pm/capacity'
import { github } from '../shared/pm/examples'
import { initialState, onEvent, planSteps } from '../shared/pm/steps'
import type { Run } from '../shared/pm/run'

// A project on the wherdr host whose task runs on machine B: everything done
// for that run (signal read, actions, reviewer, login check, cleanup) goes to B.
let dir = '', calls: [string, Record<string, unknown>][] = []
const readyResult = 'clone ok https://github.com/o/r\npush ok\nagent:claude ok\ndisk ok 9999999'
const meminfo = 'cores: 8\nMemTotal: 33554432 kB\nMemAvailable: 25165824 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB'
let ready = '', capacity = '', bOnline = true, bConnected = true
const terms: Record<string, Record<string, string>> = {}
const machines = () => [{ key: '', local: true, label: 'host' }, { key: 'b', local: false, status: bOnline ? 'online' : 'offline', label: 'machine-b' }]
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
  if (script.includes('wherdr-ready-check')) return { code: 0, stdout: Buffer.from(ready).toString('base64') }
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

it('starts a task of a two-machine project on either; a started task goes back to its own', async () => {
  const t = await setup()
  await allowB()
  await expect(startTask(deps(), t.id, { on: 'c' })).rejects.toThrow('not allowed for the project')
  // B not ready: refused with each failed check, the task left to do, no worktree made.
  ready = 'clone ok https://github.com/o/r\npush fail fatal: Authentication failed\nagent:claude fail Not logged in'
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
