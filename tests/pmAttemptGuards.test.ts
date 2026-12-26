import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { issueToken, noteTurn, runCommand } from '../server/utils/pmCoordinator'
import { startFileWaits, syncFiles } from '../server/utils/pmFiles'
import { startTask } from '../server/utils/pmLaunch'
import { startAttempts } from '../server/utils/pmAttemptStart'
import { automationTick } from '../server/utils/pmAutomations'
import { startHeld } from '../server/utils/pmMechanic'
import { forgetMemory, setMemorySettings } from '../server/utils/pmMemory'
import { resumeParked } from '../server/utils/pmPark'
import { wakeReleased } from '../server/utils/pmRelease'
import { resumeTask, stopTask } from '../server/utils/pmStop'
import type { PmStore } from '../server/utils/pmStore'
import { staleSnapshots } from '../shared/pm/context'
import { initialState } from '../shared/pm/steps'
import { Race, user } from './helpers/attemptRace'

const dir = vi.hoisted(() => {
  const d = `${process.env.TMPDIR || '/tmp'}/pm-guards-${process.pid}`
  process.env.DATA_DIR = d
  return d
})
let r: Race, n = 0
beforeEach(async () => { r = await new Race(`g${++n}`).open() })
afterEach(() => { r.close(); fs.rmSync(dir, { recursive: true, force: true }) })

const setup = (command: string) => r.edit((t) => { t.worktree = { ...t.worktree, command } })
const archive = async () => { await stopTask(r.deps(), 'CO-1', user, 'enough', 'user'); await resumeTask(r.deps(), 'CO-1', 'archive', user, 'user') }
const remote = () => r.git(r.root, '--git-dir=origin.git', 'for-each-ref', '--format=%(refname:short)').split('\n')
const sync = () => syncFiles(r.deps(), Date.now() + n * 3_600_000) // each test's tasks have the same ids: read anew
const commit = (terminal: string, file: string, text = 'x') => { const at = r.terms[terminal]!.cwd; fs.writeFileSync(path.join(at, file), text); r.git(at, 'add', file); r.git(at, 'commit', '-qm', file) }
// The first time herdr-core is asked for `method` with that text in its script: `then` first.
const once = (method: string, text: string, then: () => unknown) => {
  r.before = async (m, _p, script) => { if (m === method && script.includes(text)) { r.before = undefined; await then() } }
}
// Holds a start in its worktree's setup command until let go.
const paused = () => {
  let go!: () => void, reached!: () => void
  const at = new Promise<void>((ok) => { reached = ok }), gate = new Promise<void>((ok) => { go = ok })
  once('machine.exec', 'wherdr-setup.failed"; start=', () => { reached(); return gate })
  return { at, go }
}

it('archived with none chosen, no agent starts on it again: not by a message, nor by opening its conversation', async () => {
  await r.start(); r.says('t1', 'done'); r.says('t2', 'done'); await r.tick()
  const token = await issueToken(r.store, 'CO')
  await noteTurn(r.store, 'CO', 'user')
  const tell = () => runCommand(r.deps(), token, { argv: ['tell', 'CO-1', 'go on'] })
  await expect(tell()).rejects.toThrow('say which one')
  await archive()
  await expect(tell()).rejects.toThrow('none of its 2 attempts chosen')
  await expect(wakeReleased(r.deps(), 'CO-1')).rejects.toThrow('none of its 2 attempts chosen')
  await expect(startTask(r.deps(), 'CO-1', { by: 'user', revive: true })).rejects.toThrow('none of its 2 attempts chosen')
  expect(Object.keys(r.terms)).toEqual(['t1', 't2'])
}, 60_000)

it('the worktree setup command cannot push an attempt; an ordinary task\'s still can', async () => {
  await setup('git push -q origin HEAD || true')
  await r.start()
  expect([await r.states(), remote()]).toEqual([['working', 'working'], ['main']])
  await r.add('Other'); await startTask(r.deps(), 'CO-2', { by: 'user', force: true })
  expect(remote()).toEqual(['main', 'task/CO-2'])
}, 60_000)

it('in a public repository, a report is scanned for leaks first: that attempt is told, and is ready once clean', async () => {
  await r.store.setVisibility('CO', { value: 'public', at: 1, by: 'user' })
  await r.start()
  commit('t2', 'a.ts', `const dir = "/${'home'}/jdoe/src"\n`)
  r.says('t1', 'done'); r.says('t2', 'done'); await r.tick()
  expect([await r.states(), r.live(), r.terms.t2!.labels['wherdr.report']]).toEqual([['ready', 'working'], ['t2'], ''])
  expect(r.terms.t2!.sent?.join()).toContain('a.ts')
  r.git(r.terms.t2!.cwd, 'rm', '-q', 'a.ts'); r.git(r.terms.t2!.cwd, 'commit', '-qm', 'gone')
  r.says('t2', 'done'); await r.tick()
  expect([await r.states(), r.live()]).toEqual([['ready', 'ready'], []])
}, 60_000)

it.each([
  ['renamed branch', 'renamed or copied', (dir: string) => r.git(dir, 'branch', '-m', 'mine')],
  ['copied branch under the original name', 'renamed or copied', (dir: string) => {
    r.git(dir, 'switch', '-qc', 'mine')
    r.git(dir, 'branch', '-C', 'mine', 'task/CO-1.b')
    r.git(dir, 'switch', '-q', 'task/CO-1.b')
  }],
  ['different start commit', 'made from another commit', (dir: string) =>
    r.git(dir, 'config', 'branch.task/CO-1.b.wherdrstart', r.git(dir, 'rev-parse', 'HEAD'))],
])('refuses a report from a %s, without refusing its sibling', async (_case, why, change) => {
  await r.start()
  const dir = r.terms.t2!.cwd
  commit('t2', 'work.txt')
  const head = r.git(dir, 'rev-parse', 'HEAD')
  change(dir)
  r.says('t1', 'done'); r.says('t2', 'done'); await r.tick()
  expect([await r.states(), r.live()]).toEqual([['ready', 'working'], ['t2']])
  expect(r.git(dir, 'rev-parse', 'HEAD')).toBe(head)
  expect(r.terms.t2!.sent?.join()).toContain(why)
}, 60_000)

it.each([
  ['the setting is taken away', 'does not allow attempts', () => r.edit((t) => { delete t.taskTypes.simple!.attempts })],
  ['another task starts on its files', 'same files (a.ts)', async () => { await r.store.updateTask('CO-1', t => ({ ...t, files: ['a.ts'] })); await r.add('Other', { files: ['a.ts'] }); await startTask(r.deps(), 'CO-2', { by: 'user' }) }],
  ['it is set to start after another', 'CO-2, which is not done', async () => { await r.add('Other'); await r.store.updateTask('CO-1', t => ({ ...t, after: 'CO-2' })) }],
])('while git is read %s: refused, no attempt starts', async (_what, why, then) => {
  once('machine.exec', 'no branch $2', then)
  await expect(r.start()).rejects.toThrow(why)
  expect([(await r.task()).attempts, (await r.store.runs()).filter(x => x.task === 'CO-1')]).toEqual([undefined, []])
}, 60_000)

it('while git is read a task on its files is still in its setup: refused, no attempt starts', async () => {
  await setup('true'); await r.store.updateTask('CO-1', t => ({ ...t, files: ['a.ts'] })); await r.add('Other', { files: ['a.ts'] })
  let go!: () => void, other!: Promise<unknown>
  once('machine.exec', 'no branch $2', async () => { const p = paused(); go = p.go; other = startTask(r.deps(), 'CO-2', { by: 'user' }); await p.at })
  await expect(r.start()).rejects.toThrow('CO-1 waits for CO-2: same files (a.ts)')
  go(); await other
  expect([(await r.task()).attempts, r.live()]).toEqual([undefined, ['t1']])
}, 60_000)

it('a task that starts as the attempts are written waits behind them for its files', async () => {
  await r.store.updateTask('CO-1', t => ({ ...t, files: ['a.ts'] })); await r.add('Other', { files: ['a.ts'] })
  const deps = r.deps(), { promise: reads, resolve } = Promise.withResolvers<void>()
  const settled: PmStore['settled'] = (fn) => { resolve(); return r.store.settled(fn) }
  const asks = { ...r.deps(), store: { ...r.store, settled } }
  let other!: Promise<{ sameFiles?: string }>
  // CO-2 asks for the tasks once CO-1's last check is made, before what it gave is written.
  deps.store = { ...r.store, updateTask: (id, change, log) => r.store.updateTask(id, async (t, all, now) => {
    const next = await change(t, all, now)
    if (next?.attempts && !other) { other = startTask(asks, 'CO-2', { by: 'user' }); await reads }
    return next
  }, log) }
  await startAttempts(deps, 'CO-1', user, 'user', 2)
  expect([(await other).sameFiles, await r.states(), r.live()]).toEqual(['CO-1', ['working', 'working'], ['t1', 't2']])
}, 60_000)

it.each([
  ['the user\'s', { holder: 'none', ends: 'user', userLabel: 'Go' } as const],
  ['one of wherdr\'s own actions', { ends: 'action', action: { kind: 'git.land', target: 'dev' } } as const],
])('a workflow that makes the step its attempts are at %s is refused, nothing saved', async (_what, as) => {
  await r.start()
  const before = (await r.store.savedWorkflow('CO'))!, simple = before.taskTypes.simple!, at = (await r.task()).step!.at
  const steps = simple.steps.flatMap((s, i) => i === at ? [{ id: s.id, column: s.column, ...as }, { ...s, id: 'implement' }] : [s])
  await expect(r.store.saveWorkflow('CO', { ...before, taskTypes: { ...before.taskTypes, simple: { ...simple, steps } } })).rejects.toThrow('changes the steps up to "work", where CO-1 runs its attempts')
  expect(await r.store.savedWorkflow('CO')).toEqual(before)
}, 60_000)

it('a workflow without the step its attempts are at, or with one more before it, is refused, nothing saved; one that changes a later step is taken', async () => {
  await r.start()
  const before = await r.store.savedWorkflow('CO')
  await expect(r.edit((t) => { t.taskTypes.simple!.steps = t.taskTypes.simple!.steps.filter(s => ['todo', 'done'].includes((s as { id: string }).id)) })).rejects.toThrow('CO-1 runs its attempts')
  const look = { id: 'look', column: 'Working', ends: 'user', userLabel: 'Go' } as const
  await expect(r.edit((t) => { t.taskTypes.simple!.steps.splice(1, 0, look) })).rejects.toThrow('CO-1 runs its attempts')
  expect(await r.store.savedWorkflow('CO')).toEqual(before)
  await r.edit((t) => { t.taskTypes.simple!.steps.splice(2, 0, look) })
  await r.tick()
  expect([await r.states(), r.live(), (await r.task()).step?.done]).toEqual([['working', 'working'], ['t1', 't2'], undefined])
}, 60_000)

it('too big for the machine, an attempt starts only once no agent of any task is left there', async () => {
  r.ram = 2
  await r.add('Other'); await startTask(r.deps(), 'CO-2', { by: 'user' })
  await r.start()
  expect([await r.states(), r.live()]).toEqual([['held', 'held'], ['t1']])
  await stopTask(r.deps(), 'CO-2', user, 'x', 'user'); await r.tick()
  expect([await r.states(), r.live()]).toEqual([['working', 'held'], ['t2']])
}, 60_000)

it.each([['another task\'s attempts', () => r.start(2, undefined, 'CO-2')], ['an attempt beside it', () => r.start()]])('a start still in its setup has its place on the machine: %s', async (what, first) => {
  await setMemorySettings(r.machine, { maxAgents: 1 }); await setup('true'); await r.add('Other')
  const { at, go } = paused(), one = first()
  await at
  const id = what.startsWith('another') ? 'CO-1' : 'CO-2'
  await r.start(2, undefined, id)
  expect(await r.states(id)).toEqual(['held', 'held'])
  go(); await one
  expect(r.live()).toEqual(['t1'])
}, 60_000)

it('an ordinary task still in its setup has its place too', async () => {
  await setMemorySettings(r.machine, { maxAgents: 1 }); await setup('true'); await r.add('Other')
  const { at, go } = paused(), one = startTask(r.deps(), 'CO-2', { by: 'user' })
  await at; await r.start()
  expect(await r.states()).toEqual(['held', 'held'])
  go(); await one
  expect(r.live()).toEqual(['t1'])
}, 60_000)

it('an attempt placed while the engine places a waiting task has the machine; that task waits on', async () => {
  await setMemorySettings(r.machine, { maxAgents: 1 }); await r.add('Other')
  await r.store.updateTask('CO-2', t => ({ ...t, held: 'Waits for room', machineWait: r.machine }))
  forgetMemory(r.machine)
  once('machine.exec', 'cat /proc/meminfo', () => r.start())
  await startHeld(r.deps())
  expect([await r.states(), r.live(), (await r.task('CO-2')).state]).toEqual([['working', 'held'], ['t1'], 'todo'])
  await startHeld(r.deps())
  expect([r.live(), (await r.task('CO-2')).held]).toEqual([['t1'], expect.stringContaining('cap 1')])
}, 60_000)

it('a scheduled task placed as an attempt takes the machine waits, and says so', async () => {
  await setMemorySettings(r.machine, { maxAgents: 1 }); const now = Date.now()
  await r.store.changeAutomations('CO', f => ({ file: { ...f, automations: [{ id: 'daily', name: 'Daily', prompt: 'x', on: true, schedule: '* * * * *', last: now - 120_000 }] }, out: 0 }))
  forgetMemory(r.machine)
  once('machine.exec', 'cat /proc/meminfo', () => r.start())
  expect(await automationTick(r.deps(), now)).toEqual(['CO-2'])
  expect([await r.states(), r.live(), (await r.task('CO-2')).held]).toEqual([['working', 'held'], ['t1'], expect.stringContaining('took its place')])
}, 60_000)

it('a task that starts while an attempt is placed has the machine; the attempt waits', async () => {
  await setMemorySettings(r.machine, { maxAgents: 1 }); await r.add('Other')
  forgetMemory(r.machine)
  once('machine.exec', 'cat /proc/meminfo', () => startTask(r.deps(), 'CO-2', { by: 'user' }))
  await r.start()
  expect([await r.states(), r.live()]).toEqual([['held', 'held'], ['t1']])
}, 60_000)

it('stopped and archived while its worktree is set up: no agent starts', async () => {
  await setup('true')
  const { at, go } = paused(), one = r.start()
  await at; await archive()
  go(); await one
  expect([Object.keys(r.terms), (await r.store.runs()).filter(x => x.state !== 'ended'), (await r.task()).step?.abandoned]).toEqual([[], [], true])
}, 60_000)

it('stopped as its terminal opens: the agent ends at once', async () => {
  once('terminal.run', '', () => stopTask(r.deps(), 'CO-1', user, 'enough', 'user'))
  await r.start()
  expect([Object.keys(r.terms), r.live(), (await r.store.runs()).map(x => x.state), (await r.task()).stopped?.why]).toEqual([['t1'], [], ['ended'], 'enough'])
}, 60_000)

it('stopped as its terminal opens, and where it runs never said: found by its label and ended, once its machine answers', async () => {
  once('terminal.run', '', async () => { await stopTask(r.deps(), 'CO-1', user, 'enough', 'user'); r.mute = true })
  await r.start()
  r.mute = false
  expect([r.live(), (await r.store.runs()).map(x => [x.state, x.terminal])]).toEqual([['t1'], [['ended', undefined]]])
  r.online = false; await r.tick()
  r.online = true; await r.tick()
  expect(r.live()).toEqual([])
}, 60_000)

it('a stop while the changed files are read stays', async () => {
  await r.start(); commit('t2', 'a.ts')
  once('machine.exec', '--wherdr-files--', () => stopTask(r.deps(), 'CO-1', user, 'enough', 'user'))
  await sync()
  expect([(await r.task()).stopped?.why, (await r.task()).state, (await r.task()).changed]).toEqual(['enough', 'waiting', ['a.ts']])
  await r.store.saveTask({ ...(await r.task()), stopped: undefined, state: 'working' }) // an older copy
  expect([(await r.task()).stopped?.why, (await r.task()).state]).toEqual(['enough', 'waiting'])
}, 60_000)

it('an attempt that reports while its start still watches it is ready, not started again', async () => {
  once('terminal.get', '', async () => { r.says('t1', 'done'); await r.tick() })
  await r.start()
  expect([(await r.states())[0], (await r.store.runs()).filter(x => x.variant === 'a').map(x => [x.endedBy, x.attempt])]).toEqual(['ready', [['released', 1]]])
}, 60_000)

it('the files of every attempt keep another task from starting on them', async () => {
  await r.start(); commit('t1', 'a.ts'); commit('t2', 'b.ts')
  await sync()
  expect((await r.task()).changed?.toSorted()).toEqual(['a.ts', 'b.ts'])
  for (const file of ['a.ts', 'b.ts']) {
    const { id } = await r.add('Other', { files: [file] })
    expect((await startTask(r.deps(), id, { by: 'user' })).sameFiles).toBe('CO-1')
  }
}, 60_000)

it('the context folders of every attempt stay', async () => {
  await r.start()
  const runs = (await r.store.runs()).map(x => ({ ...x, context: [{ member: 'PAY', repo: 'p', sha: x.variant!, dir: `/ctx/PAY/${x.variant}` }] }))
  expect(staleSnapshots(['/ctx/PAY/a', '/ctx/PAY/b', '/ctx/PAY/old'], '/ctx', r.machine, [await r.task()], runs)).toEqual(['/ctx/PAY/old'])
  const away = runs.map(x => (x.variant === 'b' ? { ...x, machine: 'other' } : x))
  expect(staleSnapshots(['/ctx/PAY/a'], '/ctx', r.machine, [await r.task()], away)).toEqual([])
})

it.each(['as its terminal opens', 'before its task is parked no more'])('a parked task taken up again has its place on the machine: %s', async (moment) => {
  await setMemorySettings(r.machine, { maxAgents: 1 }); await r.add('Other'); await r.add('First')
  await startTask(r.deps(), 'CO-2', { by: 'user' })
  const [run] = await r.store.runs()
  await r.call('terminal.kill', { terminal: run!.terminal }); await r.store.saveRun({ ...run!, state: 'ended', endedBy: 'released', endedAt: Date.now() })
  await r.store.updateTask('CO-3', t => ({ ...t, step: { ...initialState(), started: true, done: true } }))
  await r.store.updateTask('CO-2', t => ({ ...t, after: 'CO-3', parked: { on: 'CO-3', need: 'x', at: Date.now(), before: [] } }))
  const deps = r.deps()
  if (moment.startsWith('as')) once('terminal.run', '', () => r.start())
  else deps.store = { ...r.store, logTask: async (t, by, text) => { if (text.startsWith('started the worker again')) await r.start(); return r.store.logTask(t, by, text) } }
  await resumeParked(deps)
  expect([await r.states(), r.live(), (await r.task('CO-2')).parked]).toEqual([['held', 'held'], ['t2'], undefined])
}, 60_000)

it.each(['before', 'while'])('a task whose files are free waits for the place an attempt took %s it is placed, then starts', async (when) => {
  await setMemorySettings(r.machine, { maxAgents: 1 }); await r.add('Other', { files: ['a.ts'] }); await r.add('First')
  await r.store.updateTask('CO-2', t => ({ ...t, sameFiles: 'CO-3' }))
  forgetMemory(r.machine)
  if (when === 'before') await r.start(); else once('machine.exec', 'cat /proc/meminfo', () => r.start())
  await startFileWaits(r.deps())
  expect([await r.states(), r.live(), (await r.task('CO-2')).state]).toEqual([['working', 'held'], ['t1'], 'todo'])
  await archive(); await startHeld(r.deps())
  expect([r.live(), (await r.task('CO-2')).state]).toEqual([['t2'], 'working'])
}, 60_000)

it('a template copied over the workflow with a plan-only step before the attempts\' own: refused, the one still held reads the step its task is at', async () => {
  await setMemorySettings(r.machine, { maxAgents: 1 }); await r.start()
  const before = (await r.store.savedWorkflow('CO'))!, at = (await r.task()).step!.at, simple = before.taskTypes.simple!
  const copy = async (id: string, steps: typeof simple.steps) => {
    await r.store.saveTemplate({ ...before, id, version: undefined, taskTypes: { ...before.taskTypes, simple: { ...simple, steps } } })
    return r.store.setTemplate('CO', id)
  }
  const plan = { id: 'plan', column: 'Working', holder: 'worker', ends: 'report', instructions: 'Plan only, change nothing.' } as const
  await expect(copy('mine', simple.steps.toSpliced(at, 0, plan))).rejects.toThrow('changes the steps up to "work", where CO-1 runs its attempts')
  expect(await r.store.savedWorkflow('CO')).toEqual(before)
  r.says('t1', 'done'); await r.tick(); await r.tick()
  expect([await r.states(), r.live(), (await r.task()).step!.at]).toEqual([['ready', 'working'], ['t2'], at])
  const told = fs.readFileSync((await r.store.runs()).find(x => x.variant === 'b')!.instructions, 'utf8')
  expect([told.includes('Run the unit tests'), told.includes('Plan only')]).toEqual([true, false])
}, 60_000)

it('a template copied over the workflow: an ordinary started task keeps its step, wherever it is now', async () => {
  await startTask(r.deps(), 'CO-1', { by: 'user' })
  const t = (await r.store.savedWorkflow('CO'))!, at = (await r.task()).step!.at, simple = t.taskTypes.simple!
  await r.store.saveTemplate({ ...t, id: 'moved', version: undefined, taskTypes: { ...t.taskTypes, simple: { ...simple, steps: simple.steps.toSpliced(1, 0, { id: 'look', column: 'Working', ends: 'user', userLabel: 'Go' }) } } })
  await r.store.setTemplate('CO', 'moved')
  expect((await r.task()).step!.at).toBe(at + 1)
}, 60_000)

it('a workflow saved while a start reads the tasks: the files of one at work still hold it', async () => {
  const id = (s: unknown) => (s as { id?: string }).id ?? s
  await r.edit((t) => { t.taskTypes.simple!.steps = t.taskTypes.simple!.steps.filter((s, i) => i < 2 || id(s) === 'done') })
  await r.store.updateTask('CO-1', t => ({ ...t, files: ['a.ts'] })); await r.add('Other', { files: ['a.ts'] })
  await startTask(r.deps(), 'CO-1', { by: 'user' })
  let edit: Promise<unknown> | undefined
  const saved = () => edit ??= r.edit((t) => { t.taskTypes.simple!.steps.shift() })
  const store: PmStore = { ...r.store, settled: fn => r.store.settled(async (read) => { void saved(); return fn(read) }), readWorkflowSnapshot: async (fn) => { await saved(); return r.store.readWorkflowSnapshot(fn) } }
  expect((await startTask({ ...r.deps(), store }, 'CO-2', { by: 'user' })).sameFiles).toBe('CO-1')
  await edit
  expect((await r.task()).step!.at).toBe(0)
}, 60_000)
