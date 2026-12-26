import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CoreError } from '../server/utils/core'
import { startAttempts } from '../server/utils/pmAttemptStart'
import { issueToken, noteTurn, runCommand } from '../server/utils/pmCoordinator'
import { reconcileRuns, startTask, type PmLaunchDeps } from '../server/utils/pmLaunch'
import { mechanicTick } from '../server/utils/pmMechanic'
import { forgetMemory } from '../server/utils/pmMemory'
import { resumeTask, stopTask } from '../server/utils/pmStop'
import { createPmStore, type PmStore } from '../server/utils/pmStore'
import { DEFAULT_AUTOPILOT, limitsLeft } from '../shared/pm/autopilot'
import { parseCommand } from '../shared/pm/coordinator'
import { github } from '../shared/pm/examples'
import { validateTemplate } from '../shared/pm/workflow'
import { workflowChanges } from '../shared/pm/workflowChanges'

// Real git and a store; the terminals are fake, on a machine whose memory (GB) is full once two agents run.
type Term = { state: string, line: string, cwd: string, env: Record<string, string>, labels: Record<string, string> }
let root: string, repo: string, elsewhere: string, machine = '', n = 0, online = true, ram = 64, terms: Record<string, Term>, store: PmStore
const who = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync('git', a, { cwd, env: { ...process.env, ...who }, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const moveBase = () => { git(elsewhere, 'commit', '-q', '--allow-empty', '-m', 'later'); git(elsewhere, 'push', '-q', 'origin', 'main') }
const call = async (method: string, p: Record<string, unknown>) => {
  const t = terms[String(p.terminal)]
  if (method === 'terminal.run') { const a = `t${Object.keys(terms).length + 1}`; terms[a] = { ...p, state: 'running' } as unknown as Term; return { address: a } }
  if (method === 'terminal.get') { if (!t) throw new CoreError('not_found', 'gone'); return t }
  if (method === 'terminal.kill') { t!.state = 'finished'; return {} }
  if (method === 'terminal.label') { Object.assign(t!.labels, p.labels); return {} }
  if (method === 'terminal.list') return { terminals: online ? Object.entries(terms).map(([address, x]) => ({ address, ...x })) : [], machines: [{ name: machine, state: online ? 'connected' : 'disconnected' }] }
  if (method !== 'machine.exec') return {}
  const [cmd, ...args] = p.argv as string[], answer = (out: string) => ({ code: 0, stdout: Buffer.from(out).toString('base64') })
  if (args[1]!.includes('command -v "$')) return answer('claude\ncodex')
  if (args[1]!.includes('cat /proc/meminfo')) return answer(`MemTotal: ${ram * 1024 * 1024} kB\nMemAvailable: ${(live().length < 2 ? ram : 1) * 1024 * 1024} kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n`)
  const r = spawnSync(cmd!, args, { env: { ...process.env, ...who, HOME: root }, input: Buffer.from(String(p.input ?? ''), 'base64') })
  return { code: r.status, stdout: r.stdout.toString('base64'), stderr: r.stderr.toString('base64') }
}
const deps = () => ({ store, call, machines: () => [{ key: machine, label: machine, status: online ? 'online' : 'offline' }], panes: () => [], launchWatchMs: 0 }) as unknown as PmLaunchDeps
const user = { who: 'user' as const }, two = [{ agent: 'claude', model: 'opus' }, { agent: 'codex', model: 'gpt-5' }]
const start = (count = 2, prefs: typeof two | undefined = two) => startAttempts(deps(), 'CO-1', user, 'user', count, prefs)
const tick = async () => { forgetMemory(machine); await mechanicTick(deps()) }
const task = async () => (await store.task('CO-1'))!
const states = async () => (await task()).attempts!.list.map(a => a.state)
const says = (a: string, report: string) => { terms[a]!.labels['wherdr.report'] = report }
const live = () => Object.keys(terms).filter(a => terms[a]!.state === 'running')

beforeEach(async () => {
  machine = `s${++n}`; online = true; ram = 64; terms = {}
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-race-')))
  repo = path.join(root, 'src'); elsewhere = path.join(root, 'elsewhere')
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  git(root, 'clone', '-q', 'origin.git', 'elsewhere')
  git(elsewhere, 'checkout', '-q', '-B', 'main')
  moveBase()
  git(root, 'clone', '-q', 'origin.git', 'src')
  store = createPmStore(path.join(root, 'data'))
  await store.setEnabled(true)
  const t = structuredClone(github)
  t.taskTypes.doc = structuredClone(t.taskTypes.simple!)
  t.taskTypes.simple!.attempts = 3
  await store.saveTemplate(t)
  await store.addProject({ key: 'CO', machine, path: repo, base: 'main', template: 'github' }, async (_m, p) => p)
  await store.setVisibility('CO', { value: 'private', at: 1, by: 'user' })
  await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

it('two run side by side; the third waits for room, then starts at the same commit though the base moved', async () => {
  const from = git(elsewhere, 'rev-parse', 'main'), before = (await task()).step
  await start(3, [...two, { agent: 'claude', model: 'sonnet' }])
  expect([await states(), live(), (await task()).held]).toEqual([['working', 'working', 'held'], ['t1', 't2'], expect.stringMatching(/^Attempt C: .+/)])
  expect([terms.t1!.line, terms.t2!.line].map(l => /opus|gpt-5/.exec(l)?.[0])).toEqual(['opus', 'gpt-5'])
  expect(limitsLeft(DEFAULT_AUTOPILOT, await store.tasks(), await store.runs(), Date.now())).toMatchObject({ started: 1, working: 3 })
  moveBase()
  await tick(); await tick()
  expect([await states(), live()]).toEqual([['working', 'working', 'held'], ['t1', 't2']]) // neither ends as a second worker
  says('t1', 'done'); await tick()
  expect([await states(), live(), (await task()).held]).toEqual([['ready', 'working', 'working'], ['t2', 't3'], undefined])
  for (const [a, name] of [['t1', 'CO-1'], ['t2', 'CO-1.b'], ['t3', 'CO-1.c']] as const) {
    expect([path.basename(terms[a]!.cwd), git(terms[a]!.cwd, 'rev-parse', 'HEAD')]).toEqual([name, from])
    expect(spawnSync('git', ['push', 'origin', 'HEAD'], { cwd: terms[a]!.cwd, env: { ...process.env, ...terms[a]!.env } }).status).not.toBe(0)
  }
  expect(before).toBeUndefined()
  expect(fs.readFileSync(path.join(root, '.wherdr/pm/tasks/CO-1.b/instructions.md'), 'utf8')).toContain('## Attempt B of 3')
}, 60_000)

it('on a machine too small for the task, one runs at a time', async () => {
  ram = 2; await start()
  expect([await states(), (await task()).held]).toEqual([['working', 'held'], 'Attempt B: Waits for another attempt to end: no machine has room for two'])
  says('t1', 'done'); await tick()
  expect(await states()).toEqual(['ready', 'working'])
})

it('reports move nothing on: no review, no pull request; all over, the task waits; stop then archive ends it', async () => {
  await start()
  const step = (await task()).step!
  says('t1', 'done'); says('t2', 'no-change: already fixed'); await tick(); await tick()
  const t = await task()
  expect([t.state, t.step!.at, t.run, live(), (await store.runs()).map(r => [r.role, r.spare])]).toEqual(['waiting', step.at, undefined, [], [['worker', undefined], ['worker', undefined]]])
  expect(t.waiting).toMatch(/^Its attempts are over: A ready, B ready \(nothing to change: already fixed\)\..*cannot choose one yet/)
  await expect(startTask(deps(), 'CO-1', { by: 'user' })).rejects.toThrow('runs 2 attempts')
  await expect(store.saveTask({ ...t, step: { ...step, at: step.at + 1 } })).rejects.toThrow('runs 2 attempts')
  await stopTask(deps(), 'CO-1', user, 'enough', 'user')
  for (const how of ['continue', 'as-is'] as const) await expect(resumeTask(deps(), 'CO-1', how, user, 'user')).rejects.toThrow('runs 2 attempts')
  expect((await resumeTask(deps(), 'CO-1', 'archive', user, 'user')).step).toMatchObject({ done: true, abandoned: true })
  await vi.waitFor(async () => expect((await task()).cleanup).toEqual({ done: true }), 10_000)
  expect(['t1', 't2'].map(a => fs.existsSync(terms[a]!.cwd))).toEqual([false, false])
}, 60_000)

it('one agent gone fails alone; out of reach, or after a restart of wherdr, it is not gone; blocked fails with its reason; a stop ends all', async () => {
  await start()
  online = false; await reconcileRuns(deps()); await tick()
  expect(await states()).toEqual(['working', 'working'])
  online = true; terms.t1!.state = 'finished'; await tick()
  expect([await states(), (await task()).state, live()]).toEqual([['failed', 'working'], 'working', ['t2']])
  await stopTask(deps(), 'CO-1', user, 'enough', 'user')
  says('t2', 'done'); await tick()
  expect([live(), (await task()).stopped?.why]).toEqual([[], 'enough'])
  await store.addTask({ project: 'CO', title: 'Other', type: 'simple' })
  await startAttempts(deps(), 'CO-2', user, 'user', 2)
  says('t3', 'blocked:on CO-1: its endpoint'); await tick()
  const other = (await store.task('CO-2'))!
  expect([other.parked, other.attempts!.list[0]]).toEqual([undefined, expect.objectContaining({ state: 'failed', why: 'blocked on CO-1: its endpoint' })])
}, 60_000)

it('refuses a type that does not allow it, too many, a wake, a bad agent, a started task: nothing is started', async () => {
  await expect(start(4)).rejects.toThrow('takes 2 to 3 attempts')
  await expect(start(2, [two[0]!, { agent: 'claude', model: 'gpt-5' }])).rejects.toThrow('Attempt B: ')
  await store.addTask({ project: 'CO', title: 'Doc', type: 'doc' })
  await expect(startAttempts(deps(), 'CO-2', user, 'user', 2)).rejects.toThrow('does not allow attempts')
  const token = await issueToken(store, 'CO'), argv = ['task', 'start', 'CO-1', '--attempts', '2', '--with', 'claude:opus,codex:gpt-5']
  await store.saveCoordinator({ ...(await store.coordinator('CO'))!, autopilot: { ...DEFAULT_AUTOPILOT, on: true } })
  await noteTurn(store, 'CO', 'wake')
  await expect(runCommand(deps(), token, { argv })).rejects.toThrow('never in a wake')
  expect([terms, (await task()).attempts]).toEqual([{}, undefined])
  await noteTurn(store, 'CO', 'user')
  expect(await runCommand(deps(), token, { argv })).toMatchObject({ attempts: 'A working, B working' })
  await expect(start()).rejects.toThrow('not a task still to start')
}, 60_000)

it('a task started without attempts is as before', async () => {
  await startTask(deps(), 'CO-1', { by: 'user' })
  expect([(await task()).attempts, (await store.runs())[0]!.variant, terms.t1!.env.WHERDR_ATTEMPT, terms.t1!.env.GIT_CONFIG_COUNT]).toEqual([undefined, undefined, undefined, undefined])
})

it('the command and the setting', () => {
  const on = (...a: string[]) => parseCommand(['task', 'start', 'CO-1', ...a])
  expect(on('--attempts', '2', '--with', 'omp:anthropic/claude-opus-5:high,codex')).toEqual({ name: 'task start', task: 'CO-1', attempts: 2, with: [{ agent: 'omp', model: 'anthropic/claude-opus-5:high' }, { agent: 'codex' }] })
  for (const bad of [['--attempts', '1'], ['--attempts', '5'], ['--attempts', 'x'], ['--with', 'claude,codex'], ['--attempts', '3', '--with', 'claude,codex'], ['--attempts', '2', '--with', ':opus,codex'], ['--attempts', '2', '--on', 'm']])
    expect(on(...bad)).toHaveProperty('error')
  const t = (attempts: unknown) => ({ ...github, taskTypes: { ...github.taskTypes, simple: { ...github.taskTypes.simple!, attempts: attempts as number } } })
  expect([2, 4, 1, 5, 2.5, '3', true].map(x => validateTemplate(t(x)).length)).toEqual([0, 0, 1, 1, 1, 1, 1])
  expect(workflowChanges(github, t(2)).types).toMatchObject([{ type: 'simple', fields: [{ field: 'attempts', after: '2' }] }])
})
