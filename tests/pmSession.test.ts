import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { reconcileRuns, startTask, type PmLaunchDeps } from '../server/utils/pmLaunch'
import { resumeParked } from '../server/utils/pmPark'
import { interruptTask, resumeInterrupted } from '../server/utils/pmRecovery'
import { reviveWorker, wakeReleased } from '../server/utils/pmRelease'
import { inSessionFolder, noteSession, noteSessions } from '../server/utils/pmSession'
import { endAgents, pauseForRoom, resumeTask, stopTask } from '../server/utils/pmStop'
import { watchAgents } from '../server/utils/pmWatchdog'
import { taskWorker } from '../shared/pm/attempts'
import { AGENTLESS_MS } from '../shared/pm/watchdog'
import { wherdr } from '../shared/pm/examples'

// An omp task on m1: its worker's session as its terminal names it (`found`),
// the files its machine has, and the starts that exit at once.
const SESSIONS = '/home/u/.omp/agent/sessions'
const FILE = `${SESSIONS}/-.wherdr-pm-worktrees-WH-1/2026-01-02_a.jsonl`
let dir = ''
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-session-')) })
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

async function setup() {
  const store = createPmStore(dir)
  await store.setEnabled(true)
  await store.saveTemplate({ ...wherdr, prefs: { ...wherdr.prefs, agent: 'omp', model: 'x/large' } })
  await store.addProject({ key: 'WH', machine: 'm1', path: '/home/u/wh', template: 'wherdr' }, async (_m, p) => p)
  await store.addTask({ project: 'WH', title: 'Client', type: 'simple' })
  const env = { found: { file: FILE } as { file: string | null } | null, gone: false, ends: undefined as Record<string, unknown> | undefined, onLook: undefined as (() => Promise<void>) | undefined }
  const lines: string[] = [], files: Record<string, string> = {}
  const call = async (method: string, p: Record<string, unknown>) => {
    if (method === 'machine.exec') {
      const [, , script, , ...args] = p.argv as string[]
      if (p.input) files[args[0]!] = Buffer.from(p.input as string, 'base64').toString()
      if (script!.includes('exit 3')) await env.onLook?.()
      const out = script!.includes('command -v') ? 'claude\nomp' : script!.includes('$HOME') ? '/home/u' : ''
      return { code: script!.includes('exit 3') && env.gone ? 3 : 0, stdout: Buffer.from(out).toString('base64') }
    }
    if (method === 'terminal.run') { lines.push(String(p.line)); return { address: `m1/t${lines.length}` } }
    if (method === 'terminal.list') return { terminals: [] }
    if (method === 'terminal.get' && env.ends && String(p.terminal) === 'm1/t2') return { state: 'finished', ...env.ends }
    if (['terminal.get', 'terminal.kill', 'terminal.label', 'terminal.send', 'terminal.read'].includes(method)) return { state: 'running', text: '' }
    throw new Error(`unexpected ${method}`)
  }
  const deps = {
    call, store, launchWatchMs: 0, machines: () => [{ key: 'm1', label: 'm1', local: false, status: 'online' }],
    panes: () => lines.map((_, i) => ({ id: `p${i + 1}`, agent: 'omp', coreAddress: `m1/t${i + 1}` })), ompSession: async () => env.found,
  } as unknown as PmLaunchDeps
  await startTask(deps, 'WH-1')
  const run = async () => (await store.runs()).sort((a, b) => b.startedAt - a.startedAt)[0]!
  const log = async () => (await store.task('WH-1'))!.log!.map(e => e.text).join('\n')
  return { store, deps, env, lines, files, run, log }
}
const RESUMED = `'--model' 'x/large' '--resume=${FILE}'`

it('an omp session is recorded only when it is certain: never a guess, nor another folder\'s', async () => {
  const { deps, env, run } = await setup()
  for (const found of [null, { file: null }, { file: `${SESSIONS}/-.wherdr-pm-worktrees-WH-12/x.jsonl` }]) {
    env.found = found
    await noteSessions(deps)
    expect((await run()).session).toBeUndefined()
  }
  await expect(pauseForRoom(deps, 'WH-1', 'full', 'c')).rejects.toThrow('no session wherdr knows yet')
  expect((await run()).state).toBe('running')
  env.found = { file: FILE }
  await noteSessions(deps)
  expect((await run()).session).toBe(FILE)
  expect(inSessionFolder('/home/u/.omp/agent/sessions/--srv-w-WH-1--/x.jsonl', '/srv/w/WH-1')).toBe(true)
  expect(inSessionFolder('/home/u/.omp/agent/sessions/--srv-w-WH-2--/x.jsonl', '/srv/w/WH-1')).toBe(false)
})

it('an omp worker that changed session just before it is stopped: the one it was in, or none, never the one before', async () => {
  const { deps, store, env, run } = await setup()
  await noteSessions(deps)
  env.found = null // not readable: the last one known
  await noteSessions(deps)
  expect((await run()).session).toBe(FILE)
  env.found = { file: FILE.replace('_a', '_b') }
  await endAgents(deps, (await store.task('WH-1'))!, 'stopped')
  expect(await run()).toMatchObject({ state: 'ended', session: FILE.replace('_a', '_b') })
  await store.saveRun({ ...await run(), state: 'running' })
  env.found = { file: null }
  await endAgents(deps, (await store.task('WH-1'))!, 'stopped')
  expect((await run()).session).toBeUndefined()
})

it('a session noted while its run is stopped never brings the run back', async () => {
  const { deps, store, run } = await setup()
  const live = await run()
  await Promise.all([store.saveRun({ ...live, state: 'ended', endedBy: 'stopped' }), noteSession(deps, live)])
  expect(await run()).toMatchObject({ state: 'ended', endedBy: 'stopped' })
})

it.each(['a message', 'a step'] as const)('a released omp worker gets %s in its conversation', async (kind) => {
  const { deps, store, env, lines, files, log } = await setup()
  await endAgents(deps, (await store.task('WH-1'))!, 'released')
  await reviveWorker(deps, 'WH-1', 'work needs it', kind === 'a message' ? 'Fix the red tests' : undefined)
  expect(lines[1]).toContain(`${RESUMED} 'Your agent had ended, and the engine started it again: work needs it. Read the Handover section`)
  expect(lines[1]!.includes('What to do now:\n\nFix the red tests')).toBe(kind === 'a message')
  expect(Object.values(files).at(-1)).toContain('## Handover')
  env.gone = true
  await endAgents(deps, (await store.task('WH-1'))!, 'released')
  await reviveWorker(deps, 'WH-1', 'work needs it', 'Fix the red tests')
  expect(lines[2]).not.toContain('--resume')
  expect(Object.values(files).at(-1)).toContain('Fix the red tests')
  expect(await log()).toContain('work needs it; its conversation could not be taken up again (its omp session file is gone)')
})

it('an omp worker restarted because it stalled starts anew', async () => {
  const { deps, store, lines, run } = await setup()
  await noteSessions(deps)
  await store.saveRun({ ...await run(), state: 'ended', endedBy: 'released' }) // as pmStall.ts ends it
  await reviveWorker(deps, 'WH-1', 'restarted: stalled after its nudge', 'Finish your step')
  expect(lines[1]).not.toContain('--resume')
})

it('a parked omp task whose model changed meanwhile: a new agent, never the old model\'s session', async () => {
  const { deps, store, lines, files, log } = await setup()
  await pauseForRoom(deps, 'WH-1', 'full', 'c')
  await store.saveTask({ ...(await store.task('WH-1'))!, prefs: { model: 'x/small' } })
  await resumeParked(deps)
  expect(lines[1]).toContain('\'--model\' \'x/small\' \'Read ')
  expect(Object.values(files).at(-1)).toContain('paused this task to free room')
  expect(await log()).toContain('could not be taken up again (the task\'s agent or model was changed)')
})

it.each(['parked', 'interrupted', 'stopped'] as const)('the workflow\'s model changed while a %s omp worker\'s session file is looked at: never the old model\'s session', async (kind) => {
  const { deps, store, env, lines, files, run, log } = await setup()
  await noteSessions(deps)
  if (kind === 'parked') await pauseForRoom(deps, 'WH-1', 'full', 'c')
  else if (kind === 'stopped') await stopTask(deps, 'WH-1', { who: 'user' }, 'wrong way', 'user')
  else {
    await store.saveRun({ ...await run(), state: 'ended', endedBy: 'exit' })
    const [i] = await store.addIncidents([{ at: Date.now(), machine: 'm1', label: 'm1', cause: 'killed', evidence: [], tasks: ['WH-1'], runs: [(await run()).id] }])
    await interruptTask(deps, (await store.task('WH-1'))!, i!)
  }
  env.onLook = async () => {
    const w = (await store.workflow('WH'))!
    await store.saveWorkflow('WH', { ...w, prefs: { ...w.prefs, model: 'x/small' } })
  }
  if (kind === 'parked') await resumeParked(deps)
  else if (kind === 'stopped') await resumeTask(deps, 'WH-1', 'continue', { who: 'user' }, 'user')
  else await resumeInterrupted(deps)
  expect(lines).toHaveLength(2)
  expect(lines[1]).toContain('\'--model\' \'x/small\' \'Read ')
  expect(lines[1]).not.toContain('--resume')
  expect(Object.values(files).at(-1)).toContain('## Handover')
  expect((await run()).session).toBeUndefined()
  expect(await log()).toContain('its conversation could not be taken up again (the task\'s agent or model was changed): a new agent reads a handover note')
  expect(await log()).not.toContain('conversation taken up again')
})

it('paused for room, an omp worker goes on in its session with its model and why it paused', async () => {
  const { deps, store, lines, run } = await setup()
  await pauseForRoom(deps, 'WH-1', 'machine over its cap', 'c')
  expect(await run()).toMatchObject({ state: 'ended', endedBy: 'released', session: FILE })
  await resumeParked(deps)
  expect(lines[1]).toContain(`${RESUMED} 'Your coordinator paused this task to free room on m1: machine over its cap`)
  expect(await run()).toMatchObject({ state: 'running', session: FILE })
  expect((await store.task('WH-1'))!.parked).toBeUndefined()
})

it.each(['taken up', 'gone', 'never recorded'] as const)('after a crash, its session %s', async (kind) => {
  const { deps, store, env, lines, files, run, log } = await setup()
  if (kind !== 'never recorded') await noteSessions(deps)
  env.gone = kind === 'gone'
  await store.saveRun({ ...await run(), state: 'ended', endedBy: 'exit' })
  const [i] = await store.addIncidents([{ at: Date.now(), machine: 'm1', label: 'm1', cause: 'killed', evidence: [], tasks: ['WH-1'], runs: [(await run()).id] }])
  await interruptTask(deps, (await store.task('WH-1'))!, i!)
  expect((await resumeInterrupted(deps)).resumed).toEqual(['WH-1'])
  if (kind === 'taken up') {
    expect(lines[1]).toContain(`${RESUMED} 'You were interrupted`)
    expect(await log()).toContain('the worker\'s conversation taken up again')
    return
  }
  expect(lines[1]).not.toContain('--resume')
  expect(lines[1]).toMatch(/'Read \S+instructions\.md and follow it\.'$/)
  expect(Object.values(files).at(-1)).toContain('## Handover')
  expect((await run()).session).toBeUndefined()
  expect(await log()).toContain(`its conversation could not be taken up again (${kind === 'gone' ? 'its omp session file is gone' : 'no omp session of it is known'}): a new agent reads a handover note`)
})

it('ended in the middle of its step, an omp worker goes on in its session; its file gone, a new agent', async () => {
  const { deps, env, lines, files, run, log } = await setup()
  await noteSessions(deps)
  const now = Date.now(), pass = (at: number) => watchAgents(deps, async () => [], now + at * AGENTLESS_MS)
  await pass(0)
  expect(await pass(1)).toEqual(['WH-1'])
  expect(lines[1]).toContain(`${RESUMED} 'Your agent was no longer running`)
  expect(await run()).toMatchObject({ state: 'running', session: FILE })
  env.gone = true
  expect(await pass(2)).toEqual(['WH-1'])
  expect(lines[2]).not.toContain('--resume')
  expect(Object.values(files).at(-1)).toContain('## Handover')
  expect(await log()).toContain('its agent was not running; its conversation could not be taken up again (its omp session file is gone)')
})

it('omp refusing its session at once: a new agent with the handover, said in the log', async () => {
  const { deps, env, lines, run, log } = await setup()
  await pauseForRoom(deps, 'WH-1', 'full', 'c')
  env.ends = { exit_code: 1 }
  await resumeParked(deps)
  expect(lines[1]).toContain('--resume=')
  expect(lines[2]).not.toContain('--resume')
  expect((await run()).session).toBeUndefined()
  expect(await log()).toContain('omp could not take its conversation up again (exit code 1): a new agent reads a handover note')
})

it('omp killed as it takes its session up: tried once more with the same session and message', async () => {
  const { deps, env, lines, run, log } = await setup()
  await pauseForRoom(deps, 'WH-1', 'full', 'c')
  env.ends = { exit_code: null, signal: '9' }
  await resumeParked(deps)
  expect(lines[2]).toBe(lines[1])
  expect(lines[2]).toContain(`${RESUMED} 'Your coordinator paused`)
  expect(await run()).toMatchObject({ state: 'running', session: FILE, attempt: 2 })
  expect(await log()).toContain('omp was killed as it took its conversation up again (9): tried once more')
})

// Two live workers for a moment: the one its task records, with its session, and a newer one without.
it.each(['paused for room', 'stopped', 'released', 'released at the review'] as const)('%s with a second worker beside it: the one that had the task is taken up again, not the newer', async (kind) => {
  const { deps, store, lines, run } = await setup()
  await noteSessions(deps)
  const own = await run(), t = (await store.task('WH-1'))!
  await store.saveRun({ ...own, id: 'second', startedAt: own.startedAt + 1, session: undefined, terminal: 'm1/t9' })
  expect(t.run).toBe(own.id)
  if (kind === 'paused for room') {
    await pauseForRoom(deps, 'WH-1', 'full', 'c')
    await resumeParked(deps)
  }
  else if (kind === 'stopped') {
    await stopTask(deps, 'WH-1', { who: 'user' }, 'later', 'user')
    await resumeTask(deps, 'WH-1', 'continue', { who: 'user' }, 'user')
  }
  else {
    await endAgents(deps, t, 'released')
    if (kind === 'released at the review') await store.saveTask({ ...(await store.task('WH-1'))!, run: 'a-reviewer' })
    await reviveWorker(deps, 'WH-1', 'work needs it')
  }
  expect(lines).toHaveLength(2)
  expect(lines[1]).toContain(RESUMED)
})

it.each([['aaa', 'by itself'], ['zzz', 'by itself'], ['aaa', 'by hand'], ['zzz', 'by hand']])('a second worker (run %s) lost before the pause, then resumed %s: the conversation that was checked goes on', async (id, how) => {
  const { deps, store, lines, run } = await setup()
  await noteSessions(deps)
  const own = await run()
  await store.saveRun({ ...own, id, startedAt: own.startedAt + 1, session: undefined, terminal: 'm1/t9' })
  // wherdr restarts: only the first one's terminal is still there.
  const terminals = [{ address: 'm1/t1', state: 'running', labels: { 'wherdr.install': await store.install(), 'wherdr.run': own.id } }]
  const restarted = { ...deps, call: async (method: string, p: Record<string, unknown>) => method === 'terminal.list' ? { terminals } : deps.call(method, p) } as PmLaunchDeps
  await reconcileRuns(restarted)
  expect((await store.runs()).find(r => r.id === id)).toMatchObject({ state: 'ended', endedBy: 'lost' })
  await pauseForRoom(deps, 'WH-1', 'full', 'c')
  if (how === 'by itself') await resumeParked(deps)
  else await resumeTask(deps, 'WH-1', 'continue', { who: 'user' }, 'user')
  expect(lines).toHaveLength(2)
  expect(lines[1]).toContain(RESUMED)
})

it.each(['aaa', 'zzz'])('both workers lost over a restart (the second is run %s): the one that had the task is taken up again', async (id) => {
  const { deps, store, run } = await setup()
  await noteSessions(deps)
  const own = await run()
  await store.saveRun({ ...own, id, startedAt: own.startedAt + 1, session: undefined, terminal: 'm1/t9' })
  await reconcileRuns(deps)
  expect((await store.runs()).every(r => r.state === 'ended')).toBe(true)
  expect(taskWorker(await store.runs(), (await store.task('WH-1'))!)?.id).toBe(own.id)
})

it('a released omp worker the user opens comes back with no message', async () => {
  const { deps, store, lines } = await setup()
  await endAgents(deps, (await store.task('WH-1'))!, 'released')
  await wakeReleased(deps, 'WH-1')
  expect(lines[1]!.endsWith(RESUMED)).toBe(true)
})

it('a stopped omp task continued goes on in its session; with its model changed, in a new one', async () => {
  const { deps, store, lines, files } = await setup()
  await stopTask(deps, 'WH-1', { who: 'user' }, 'wrong way', 'user')
  await resumeTask(deps, 'WH-1', 'continue', { who: 'user' }, 'user')
  expect(lines[1]).toContain(`${RESUMED} 'This task was stopped by the user: wrong way`)
  expect(Object.values(files).at(-1)).not.toContain('not yours to take up')
  await stopTask(deps, 'WH-1', { who: 'user' }, 'another model', 'user')
  await store.saveTask({ ...(await store.task('WH-1'))!, prefs: { model: 'x/small' } })
  await resumeTask(deps, 'WH-1', 'continue', { who: 'user' }, 'user')
  expect(lines[2]).toContain(`'--model' 'x/small' 'Read `)
})
