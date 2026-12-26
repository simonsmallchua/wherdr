import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { issueToken, noteTurn, runCommand } from '../server/utils/pmCoordinator'
import { syncFiles } from '../server/utils/pmFiles'
import { startTask } from '../server/utils/pmLaunch'
import { setMemorySettings } from '../server/utils/pmMemory'
import { wakeReleased } from '../server/utils/pmRelease'
import { resumeTask, stopTask } from '../server/utils/pmStop'
import { staleSnapshots } from '../shared/pm/context'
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
  await expect(tell()).rejects.toThrow('runs 2 attempts')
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
  await r.add('Other'); await startTask(r.deps(), 'CO-2', { by: 'user' })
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
  ['the setting is taken away', 'does not allow attempts', () => r.edit((t) => { delete t.taskTypes.simple!.attempts })],
  ['another task starts on its files', 'same files (a.ts)', async () => { await r.store.updateTask('CO-1', t => ({ ...t, files: ['a.ts'] })); await r.add('Other', { files: ['a.ts'] }); await startTask(r.deps(), 'CO-2', { by: 'user' }) }],
  ['it is set to start after another', 'CO-2, which is not done', async () => { await r.add('Other'); await r.store.updateTask('CO-1', t => ({ ...t, after: 'CO-2' })) }],
])('while git is read %s: refused, no attempt starts', async (_what, why, then) => {
  once('machine.exec', 'no branch $2', then)
  await expect(r.start()).rejects.toThrow(why)
  expect([(await r.task()).attempts, (await r.store.runs()).filter(x => x.task === 'CO-1')]).toEqual([undefined, []])
}, 60_000)

it('a workflow without the step its attempts are at is refused, nothing saved; one that only moves it is taken', async () => {
  await r.start()
  const before = await r.store.savedWorkflow('CO')
  await expect(r.edit((t) => { t.taskTypes.simple!.steps = t.taskTypes.simple!.steps.filter(s => ['todo', 'done'].includes((s as { id: string }).id)) })).rejects.toThrow('CO-1 runs its attempts')
  expect(await r.store.savedWorkflow('CO')).toEqual(before)
  await r.edit((t) => { t.taskTypes.simple!.steps.splice(1, 0, { id: 'look', column: 'Working', ends: 'user', userLabel: 'Go' }) })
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
