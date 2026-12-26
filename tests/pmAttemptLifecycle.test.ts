import fs from 'node:fs'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CoreError } from '../server/utils/core'
import { readAttempt } from '../server/utils/pmAttemptWaits'
import { attemptsTick, endAttempt, pauseAttempt, startAgain } from '../server/utils/pmAttemptStart'
import { issueToken, noteTurn, runCommand } from '../server/utils/pmCoordinator'
import { reconcileRuns } from '../server/utils/pmLaunch'
import { watchAgents } from '../server/utils/pmWatchdog'
import { withAttempt } from '../shared/pm/attempts'
import { Race, user } from './helpers/attemptRace'

let r: Race, n = 0
beforeEach(async () => { r = await new Race(`life${++n}`).open() })
afterEach(() => r.close())
const first = async () => (await r.task()).attempts!.list[0]!
const run = async (terminal: string) => (await r.store.runs()).find(x => x.terminal === terminal)!
const pause = async () => pauseAttempt(r.deps(), await r.task(), 'a', 'memory', 'user')
const duringGet = (fn: () => Promise<unknown>) => {
  r.before = async (method, p) => {
    if (method !== 'terminal.get' || p.terminal !== 't1') return
    r.before = undefined
    await fn()
  }
}
const exit = (terminal: string, text: string) => Object.assign(r.terms[terminal]!, { state: 'finished', exit_code: 1, text })

it.each(['checking for a crash', 'reading a report'])('a pause wins while %s', async (when) => {
  await r.start()
  duringGet(pause)
  if (when === 'checking for a crash') await attemptsTick(r.deps())
  else await endAttempt(r.deps(), await run('t1'), 'done')
  expect(await first()).toMatchObject({ state: 'held', rest: { why: 'paused' } })
  expect(r.live()).toEqual(['t2'])
})

it('an immediate replacement owns its own reports, not the first agent’s question', async () => {
  duringGet(async () => { r.says('t1', 'blocked:question'); await r.tick(); exit('t1', 'old') })
  await r.start()
  expect(await first()).toMatchObject({ state: 'working', run: (await run('t2')).id })
  r.says('t2', 'done'); await r.tick()
  expect(await r.states()).toEqual(['ready', 'working'])
})

it.each(['quick', 'later'])('a %s crash uses the same retry as a second quick exit, retaining the last run and output', async (when) => {
  r.before = (method, p) => {
    if (method !== 'terminal.get') return
    if (when === 'quick' && p.terminal === 't1') exit('t1', 'old')
    if (p.terminal === (when === 'quick' ? 't2' : 't3')) exit(String(p.terminal), 'new')
  }
  await r.start()
  if (when === 'later') { exit('t1', 'old'); await r.tick() }
  const last = await run(when === 'quick' ? 't2' : 't3')
  expect(await first()).toMatchObject({ state: 'failed', run: last.id, output: 'new' })
  expect(r.live()).toEqual([when === 'quick' ? 't3' : 't2'])
})

it('a launch retry that later crashes does not get another agent', async () => {
  duringGet(async () => exit('t1', 'old'))
  await r.start(); exit('t2', 'new'); await r.tick()
  expect(await first()).toMatchObject({ state: 'failed', output: 'new' })
  expect(r.live()).toEqual(['t3'])
})

it('manually restarting a failed attempt does not renew an exhausted automatic retry', async () => {
  await r.start(); exit('t1', 'old'); await r.tick(); exit('t3', 'new'); await r.tick()
  await startAgain(r.deps(), 'CO-1', 'a', user, 'user')
  exit('t4', 'last'); await r.tick()
  expect(await first()).toMatchObject({ state: 'failed', output: 'last' })
  expect(r.live()).toEqual(['t2'])
})

it('an offline quick retry retains the immediately preceding conversation and its spent retry', async () => {
  duringGet(async () => {
    exit('t1', 'first crash')
    r.before = method => {
      if (method !== 'terminal.run') return
      r.before = undefined; r.online = false
      throw new CoreError('unreachable', 'machine unreachable')
    }
  })
  await r.start()
  expect(await first()).toMatchObject({ state: 'held', run: (await run('t1')).id, rest: { why: 'gone' }, tried: true })
  expect(await readAttempt(r.deps(), await r.task(), 'a')).toMatchObject({ text: 'first crash' })
  r.online = true; await r.tick()
  exit('t2', 'second crash'); await r.tick()
  expect(await first()).toMatchObject({ state: 'failed', output: 'second crash' })
})

it.each(['quick', 'later'])('a forged %s exit cannot supply the failed attempt’s output', async when => {
  await r.start(); exit('t1', 'old')
  const forge = () => {
    exit('t3', 'not A').labels['wherdr.run'] = r.terms.t2!.labels['wherdr.run']!
  }
  const reads: unknown[] = []
  r.before = (method, p) => {
    if (when === 'quick' && method === 'terminal.get' && p.terminal === 't3') forge()
    if (method === 'terminal.read' && p.terminal === 't3') reads.push(p.terminal)
  }
  await r.tick()
  if (when === 'later') forge()
  await r.tick()
  expect(reads).toEqual([])
  expect((await first()).output).toBeUndefined()
  expect((await r.task()).log?.some(x => x.text.includes('cannot be tied'))).toBe(true)
  await expect(readAttempt(r.deps(), await r.task(), 'a')).rejects.toThrow()
  expect(r.terms.t3!.sent).toBeUndefined()
})

it('a confirmed offline refusal restores the interrupted run until its replacement can start', async () => {
  await r.start(); const old = await first(); exit('t1', 'old')
  r.before = method => {
    if (method !== 'terminal.run') return
    r.before = undefined; r.online = false
    throw new CoreError('unreachable', 'machine unreachable')
  }
  await r.tick(); await r.tick()
  expect(await first()).toMatchObject({ state: 'held', run: old.run, rest: { why: 'gone' } })
  r.online = true; await r.tick()
  expect([await r.states(), r.live()]).toEqual([['working', 'working'], ['t2', 't3']])
})

it.each(['tick', 'restart', 'reconnect'])('a resolved outage during a %s is not the cause of a later crash of the same agent', async (when) => {
  await r.start(); r.online = false
  if (when === 'restart') await reconcileRuns(r.deps())
  else await r.tick()
  r.online = true
  if (when === 'reconnect') await reconcileRuns(r.deps())
  else await r.tick()
  exit('t1', 'old'); await r.tick(); exit('t3', 'new'); await r.tick()
  expect(await first()).toMatchObject({ state: 'failed', output: 'new' })
  expect((await r.store.incidents()).filter(i => i.runs.includes(r.terms.t1!.labels['wherdr.run']!)).map(i => i.cause)).toEqual(['offline', 'killed'])
})

it.each(['unchanged', 'renamed', 'renamed back', 'detached'])('the engine adopts only a kept terminal on its original branch: %s', async (branch) => {
  await r.start()
  const worker = await run('t1'), t = r.terms.t1!
  await r.store.saveRun({ ...worker, state: 'ended', endedBy: 'lost' })
  await r.store.updateTask('CO-1', x => withAttempt(x, 'a', { state: 'held', rest: { why: 'gone', cause: 'restart', at: Date.now() } }))
  Object.assign(t, { reason: 'server_stop' }); await attemptsTick(r.deps())
  expect((await first()).why).toContain('herdr-core')
  if (branch.startsWith('renamed')) r.git(t.cwd, 'branch', '-m', 'other')
  if (branch === 'renamed back') r.git(t.cwd, 'branch', '-m', worker.branch)
  if (branch === 'detached') r.git(t.cwd, 'checkout', '--detach')
  Object.assign(t, { reason: null, status: { state: 'working' } })
  if (branch === 'unchanged') await r.tick()
  else await attemptsTick(r.deps())
  expect((await first()).run).toBe(worker.id)
  expect([(await first()).state, r.live()]).toEqual(branch === 'unchanged' ? ['working', ['t1', 't2']] : ['failed', ['t2']])
})

async function held(ended = true) {
  await r.start()
  const worker = await run('t1')
  if (ended) await r.store.saveRun({ ...worker, state: 'ended', endedBy: 'lost' })
  await r.store.updateTask('CO-1', x => withAttempt(x, 'a', { state: 'held', rest: { why: 'gone', cause: 'restart', at: Date.now() } }))
  r.terms.t1!.status = { state: 'working' }
  return worker
}

it.each(['moved', 'interrupted'])('a kept agent survives a %s recovery and owns its reports', async when => {
  const worker = await held(when !== 'interrupted')
  const address = when === 'moved' ? 't3' : 't1'
  if (when === 'moved') { r.terms.t3 = r.terms.t1!; delete r.terms.t1 }
  await r.tick()
  expect(await first()).toMatchObject({ state: 'working', run: worker.id })
  expect((await run(address)).id).toBe(worker.id)
  r.says(address, 'done'); await r.tick()
  expect([await r.states(), r.live()]).toEqual([['ready', 'working'], ['t2']])
})

it('duplicate restored identities are left alone until core can identify one agent', async () => {
  await held()
  r.terms.t3 = structuredClone(r.terms.t1!)
  await r.tick()
  expect([await r.states(), r.live()]).toEqual([['held', 'working'], ['t1', 't2', 't3']])
  expect([r.terms.t1!.sent, r.terms.t3.sent]).toEqual([undefined, undefined])
})

it('a report rechecks the live terminal after reading the core inventory', async () => {
  await r.start()
  duringGet(async () => { r.terms.t1!.cwd = r.terms.t2!.cwd })
  await endAttempt(r.deps(), await run('t1'), 'done')
  expect([await r.states(), r.live()]).toEqual([['working', 'working'], ['t1', 't2']])
})

it.each(['while held', 'during adoption'])('a spec edit %s reaches a worker restored by core', async when => {
  await held()
  const token = await issueToken(r.store, 'CO')
  await noteTurn(r.store, 'CO', 'user')
  const edit = () => runCommand(r.deps(), token, { argv: ['task', 'edit', 'CO-1', '--description', 'Use blue', '--reason', 'New color'] })
  if (when === 'while held') await edit()
  else r.before = async (method, p) => {
    if (method !== 'terminal.send' || p.terminal !== 't1') return
    r.before = undefined
    await edit()
  }
  await r.tick()
  expect(r.terms.t2!.sent).toContainEqual(expect.stringContaining('Use blue'))
  expect(r.terms.t1!.sent).toContainEqual(expect.stringContaining('Use blue'))
  expect(await r.states()).toEqual(['working', 'working'])
})

it.each(['adoption', 'report', 'missing cwd', 'foreground'])('an agent outside its worktree cannot complete an attempt: %s', async when => {
  if (when === 'adoption') await held()
  else await r.start()
  const t = r.terms.t1!
  if (when === 'missing cwd') Reflect.deleteProperty(t, 'cwd')
  else if (when === 'foreground') Object.assign(t, { foreground: { cwd: r.terms.t2!.cwd } })
  else t.cwd = r.terms.t2!.cwd
  if (when === 'adoption') {
    await r.tick()
    expect((await first()).state).not.toBe('working')
  }
  r.says('t1', 'done'); await r.tick()
  expect((await first()).state).not.toBe('ready')
  expect(t.sent).toBeUndefined()
})

it('an inconclusive core inventory does not replace a pending kept terminal', async () => {
  await r.start(); r.says('t2', 'done'); await r.tick()
  const worker = await run('t1')
  await r.store.saveRun({ ...worker, state: 'ended', endedBy: 'lost' })
  await r.store.updateTask('CO-1', x => withAttempt(x, 'a', { state: 'held', rest: { why: 'gone', cause: 'restart', at: Date.now() } }))
  r.before = method => {
    if (method !== 'terminal.list') return
    r.before = undefined
    throw new CoreError('timeout', 'no answer')
  }
  await attemptsTick(r.deps())
  expect(await first()).toMatchObject({ run: worker.id, state: 'held' })
  expect(r.live()).toEqual(['t1'])
})

it('reconciliation cannot exchange terminal addresses when the labels are swapped', async () => {
  await r.start()
  const a = await run('t1'), b = await run('t2')
  r.terms.t1!.labels['wherdr.run'] = b.id
  r.terms.t2!.labels['wherdr.run'] = a.id
  await reconcileRuns(r.deps())
  expect([(await run('t1')).id, (await run('t2')).id]).toEqual([a.id, b.id])
})

it.each(['reconcile', 'watchdog'])('%s only adopts an unconfirmed agent in its own worktree', async (how) => {
  r.mute = true; await r.start()
  const cwd = r.terms.t1!.cwd
  r.terms.t1!.cwd = r.terms.t2!.cwd
  const adopt = () => how === 'reconcile' ? reconcileRuns(r.deps()) : watchAgents(r.deps(), async () => [], Date.now() + 120_000)
  await adopt()
  const a = async () => (await r.store.runs()).find(x => x.variant === 'a')!
  expect((await a()).terminal).toBeUndefined()
  r.terms.t1!.cwd = cwd; await adopt()
  expect((await a()).terminal).toBe('t1')
})

it('a resumed conversation is directed to reread the changed instructions', async () => {
  await r.start(); await pause()
  await r.store.updateTask('CO-1', x => withAttempt({ ...x, description: 'Use blue' }, 'a', { rest: { why: 'paused', need: 'memory', room: r.machine, at: 0 } }))
  await r.tick()
  const worker = await run('t3')
  expect(fs.readFileSync(worker.instructions, 'utf8')).toContain('Use blue')
  expect(r.terms.t3!.line).toMatch(/reread .*instructions\.md/i)
})

it('a dependency added during session capture cannot close a block cycle', async () => {
  await r.add('Other'); await r.start()
  duringGet(() => r.store.updateTask('CO-2', x => ({ ...x, after: 'CO-1' })))
  await endAttempt(r.deps(), await run('t1'), 'blocked:on CO-2: its endpoint')
  expect([await r.states(), r.live(), r.terms.t1!.sent]).toEqual([['working', 'working'], ['t1', 't2'], [expect.stringContaining('already waits')]])
})
