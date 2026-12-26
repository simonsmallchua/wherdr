// What happens to one attempt of a task happens to that one only: its question, its failure, its machine, its pause.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { answerQuestion } from '../server/utils/pmAnswer'
import { startAgain } from '../server/utils/pmAttemptStart'
import { issueToken, noteTurn, runCommand } from '../server/utils/pmCoordinator'
import { answerPermission } from '../server/utils/pmPermission'
import { withAttempt, type AttemptKey } from '../shared/pm/attempts'
import type { Cause } from '../shared/pm/incident'
import { Race, user } from './helpers/attemptRace'

let r: Race, n = 0
beforeEach(async () => { r = await new Race(`f${++n}`).open() })
afterEach(() => r.close())

const one = async (key: AttemptKey) => (await r.task()).attempts!.list.find(a => a.key === key)!
const pm = async (argv: string[], turn: 'user' | 'wake' = 'user') => {
  const token = await issueToken(r.store, 'CO')
  await noteTurn(r.store, 'CO', turn)
  return runCommand(r.deps(), token, { argv }) as Promise<Record<string, unknown>>
}
const asks = (terminal: string) => r.says(terminal, 'blocked:question')
const goes = (terminal: string) => { r.terms[terminal]!.state = 'finished' }
const log = async () => (await r.task()).log!.map(l => l.text).join('\n')
const instructions = (folder: string) => fs.readFileSync(path.join(r.root, `.wherdr/pm/tasks/${folder}/instructions.md`), 'utf8')
// The agent of this attempt is gone by this cause, as herdr-core's facts would say.
const lost = async (key: AttemptKey, terminal: string, cause: Cause) => {
  const run = (await one(key)).run!
  await r.store.addIncidents([{ at: Date.now(), machine: r.machine, label: r.machine, cause, evidence: ['seen'], tasks: ['CO-1'], runs: [run] }])
  goes(terminal)
}

it('one asks: the card names it, the other goes on, the answer reaches it only', async () => {
  await r.start(); asks('t2'); await r.tick()
  const t = await r.task()
  expect([await r.states(), t.state, t.waitKind, t.waiting]).toEqual([['working', 'asks'], 'waiting', 'question', 'Attempt B asks a question'])
  const at = (await one('b')).asks!.at
  await answerQuestion(r.deps(), 'CO-1', 'blue', undefined, { key: 'b', at })
  expect([r.terms.t1!.sent, r.terms.t2!.sent, await r.states(), (await r.task()).state]).toEqual([undefined, ['blue'], ['working', 'working'], 'working'])
})

it('an answer that names no attempt, one that asks nothing, or an older question is refused: nothing is sent', async () => {
  await r.start(); asks('t2'); await r.tick()
  const at = (await one('b')).asks!.at
  await expect(answerQuestion(r.deps(), 'CO-1', 'blue')).rejects.toThrow('say which one')
  await expect(answerQuestion(r.deps(), 'CO-1', 'blue', undefined, { key: 'd' })).rejects.toThrow('no attempt "d"')
  await expect(answerQuestion(r.deps(), 'CO-1', 'blue', undefined, { key: 'a' })).rejects.toThrow('no longer waits')
  await expect(answerQuestion(r.deps(), 'CO-1', 'blue', undefined, { key: 'b', at: at - 1 })).rejects.toThrow('no longer waits')
  expect([r.terms.t1!.sent, r.terms.t2!.sent]).toEqual([undefined, undefined])
})

it('two ask: the first is shown, each answer clears its own', async () => {
  await r.start(); asks('t2'); await r.tick(); asks('t1'); await r.tick()
  expect((await r.task()).waiting).toMatch(/^Attempt B/)
  await answerQuestion(r.deps(), 'CO-1', 'x', undefined, { key: 'b' })
  expect([await r.states(), (await r.task()).waiting]).toEqual([['asks', 'working'], expect.stringMatching(/^Attempt A/)])
})

it('a permission request is that attempt\'s: refused without its name, pressed in its terminal only', async () => {
  await r.start(); r.terms.t1!.status = { state: 'blocked', msg: 'run npm test' }
  r.terms.t1!.text = ' Bash command\n   npm test\n Do you want to proceed?\n ❯ 1. Yes\n   2. No, and tell Claude what to do differently (esc)\n\n Esc to cancel'
  await r.tick()
  expect((await r.task()).waiting).toBe('Attempt A asks for a permission: run npm test')
  await expect(answerPermission(r.deps(), 'CO-1', false)).rejects.toThrow('say which one')
  await answerPermission(r.deps(), 'CO-1', false, { key: 'a' })
  expect([r.terms.t1!.keys, r.terms.t2!.keys, await r.states()]).toEqual([[expect.any(Array)], undefined, ['working', 'working']])
})

it('tell and read reach the attempt named, and are refused without one', async () => {
  await r.start(); r.terms.t1!.text = 'I am A'; r.terms.t2!.text = 'I am B'
  await expect(pm(['tell', 'CO-1', 'go on'])).rejects.toThrow('say which one')
  await expect(pm(['read', 'CO-1'])).rejects.toThrow('say which one')
  expect(await pm(['tell', 'CO-1', 'use the cache', '--attempt', 'b'])).toMatchObject({ sentTo: 'attempt B' })
  expect([r.terms.t1!.sent, r.terms.t2!.sent]).toEqual([undefined, [expect.stringContaining('use the cache')]])
  expect(await pm(['read', 'CO-1', '--attempt', 'b'])).toMatchObject({ attempt: 'B', text: 'I am B' })
  await r.add('Plain')
  await expect(pm(['tell', 'CO-2', 'x', '--attempt', 'a'])).rejects.toThrow('has no attempts')
})

it('an agent that ends without a report is tried once more, then fails with its last output; the other goes on', async () => {
  await r.start(); goes('t1'); await r.tick()
  expect([await r.states(), r.live()]).toEqual([['working', 'working'], ['t2', 't3']])
  expect([r.terms.t3!.cwd, instructions('CO-1')]).toEqual([r.terms.t1!.cwd, expect.stringContaining('ended')])
  r.terms.t3!.text = 'out of ideas'; goes('t3'); await r.tick(); await r.tick()
  expect([await one('a'), r.live(), (await r.task()).state]).toEqual([expect.objectContaining({ state: 'failed', output: 'out of ideas' }), ['t2'], 'working'])
  expect(await pm(['read', 'CO-1', '--attempt', 'a'])).toMatchObject({ state: 'failed', text: 'out of ideas' })
})

it('attempt B started again keeps its folder and its branch', async () => {
  await r.start()
  const branch = (await one('b')).branch
  goes('t2'); await r.tick()
  expect([r.terms.t3!.cwd, (await one('b')).branch, r.git(r.terms.t3!.cwd, 'branch', '--show-current')]).toEqual([r.terms.t2!.cwd, branch, branch])
})

it('all failed: the task waits; the user starts one again, a wake may not', async () => {
  await r.start()
  for (const a of ['t1', 't2']) goes(a)
  await r.tick(); for (const a of r.live()) goes(a)
  await r.tick()
  expect([await r.states(), (await r.task()).state, (await r.task()).waiting]).toEqual([['failed', 'failed'], 'waiting', expect.stringContaining('start a failed one again')])
  await expect(pm(['task', 'start', 'CO-1', '--attempt', 'b'], 'wake')).rejects.toThrow('never in a wake')
  expect(await pm(['task', 'start', 'CO-1', '--attempt', 'b'])).toMatchObject({ attempts: expect.stringMatching(/^A failed .*, B working$/) })
  await expect(startAgain(r.deps(), 'CO-1', 'b', user, 'user')).rejects.toThrow('has not failed')
  await expect(startAgain(r.deps(), 'CO-1', undefined, user, 'user')).rejects.toThrow('say which one')
})

it('a restart of herdr-core does not use up its second try; the same cause again right after does fail it', async () => {
  await r.start(); await lost('a', 't1', 'restart'); await r.tick()
  expect(await one('a')).toMatchObject({ state: 'working', back: { cause: 'restart' } })
  expect((await one('a')).tried).toBeUndefined()
  await lost('a', 't3', 'restart'); await r.tick()
  expect(await r.states()).toEqual(['failed', 'working'])
})

it('a refused model fails its attempt at once, with no second try', async () => {
  await r.start(); r.terms.t2!.text = 'The \'gpt-5\' model is not supported when using Codex'; await r.tick(); await r.tick()
  expect([await one('b'), r.live()]).toEqual([expect.objectContaining({ state: 'failed', why: expect.stringContaining('refused model gpt-5') }), ['t1']])
})

it('its login expired: it waits, its agent ends, and it starts again once the login is renewed', async () => {
  await r.start(); r.terms.t1!.status = { state: 'blocked' }; r.terms.t1!.text = 'Please run /login'; await r.tick(); await r.tick()
  expect([await one('a'), r.live()]).toEqual([expect.objectContaining({ state: 'held', why: expect.stringContaining('login') }), ['t2']])
  await r.store.renewIncident((await r.store.incidents())[0]!.id, Date.now() + 1); await r.tick()
  expect([await r.states(), r.live()]).toEqual([['working', 'working'], ['t2', 't3']])
})

it('its machine offline: it waits for it by name, nothing is started again, and it goes on once it is back', async () => {
  await r.start(); r.online = false; await r.tick()
  expect([await r.states(), (await r.task()).held]).toEqual([['working', 'working'], expect.stringContaining('(offline)')])
  r.online = true; await r.tick()
  expect([await r.states(), (await r.task()).held, r.live()]).toEqual([['working', 'working'], undefined, ['t1', 't2']])
})

it('blocked on a task: only that attempt waits, and it goes on once that task is over', async () => {
  await r.add('Endpoint'); await r.start(); r.says('t1', 'blocked:on CO-2: its endpoint'); await r.tick()
  const t = await r.task()
  expect([await one('a'), r.live(), t.state, t.parked, t.after]).toEqual([expect.objectContaining({ state: 'held', why: 'Waits for CO-2: its endpoint' }), ['t2'], 'working', undefined, undefined])
  await r.tick()
  expect(r.live()).toEqual(['t2'])
  await r.store.removeTask(await r.task('CO-2'), 'user', 'gone'); await r.tick()
  expect([await r.states(), r.live(), await log()]).toEqual([['working', 'working'], ['t2', 't3'], expect.stringContaining('CO-2 is over')])
})

it('blocked on what cannot be understood: its agent is told, and it goes on', async () => {
  await r.start(); r.says('t1', 'blocked:on CO-2'); await r.tick()
  expect([await r.states(), r.terms.t1!.sent, r.terms.t1!.labels['wherdr.report']]).toEqual([['working', 'working'], [expect.stringContaining('Not understood')], ''])
})

it('a pause ends one attempt, the last started; it goes on by itself later', async () => {
  await r.start()
  // Two of Claude: both conversations can be taken up again.
  for (const run of await r.store.runs()) await r.store.saveRun({ ...run, program: 'claude', session: 's' })
  await pm(['task', 'stop', 'CO-1', '--for-room', '--reason', 'memory'])
  expect([await one('b'), r.live(), (await r.task()).stopped]).toEqual([expect.objectContaining({ state: 'held', why: expect.stringContaining('memory') }), ['t1'], undefined])
  await r.tick()
  expect(r.live()).toEqual(['t1'])
  await r.store.updateTask('CO-1', t => withAttempt(t, 'b', { rest: { why: 'paused', need: 'memory', room: r.machine, at: 0 } }))
  await r.tick()
  expect([await r.states(), r.live()]).toEqual([['working', 'working'], ['t1', 't3']])
})

it('paused while its start still watches it: it stays paused, no agent is started in its place', async () => {
  r.before = async (method, p) => {
    if (method !== 'terminal.get' || p.terminal !== 't2') return
    r.before = undefined
    for (const run of await r.store.runs()) await r.store.saveRun({ ...run, program: 'claude', session: 's' })
    await pm(['task', 'stop', 'CO-1', '--for-room', '--attempt', 'b', '--reason', 'memory'])
  }
  await r.start(); await r.tick()
  expect([await one('b'), r.live()]).toEqual([expect.objectContaining({ state: 'held', why: expect.stringContaining('memory') }), ['t1']])
})

it('a pause names one with --attempt; a plain stop takes none', async () => {
  await r.start()
  for (const run of await r.store.runs()) await r.store.saveRun({ ...run, program: 'claude', session: 's' })
  await expect(pm(['task', 'stop', 'CO-1', '--attempt', 'a', '--reason', 'x'])).rejects.toThrow('--for-room')
  await pm(['task', 'stop', 'CO-1', '--for-room', '--attempt', 'a', '--reason', 'memory'])
  expect([await r.states(), r.live()]).toEqual([['held', 'working'], ['t2']])
})

it('a report that is not one attempt\'s current agent\'s moves nothing, and is said', async () => {
  await r.start()
  const run = (await r.store.runs()).find(x => x.variant === 'b')!
  await r.store.saveRun({ ...run, variant: undefined }); r.says('t2', 'done'); await r.tick()
  expect([(await one('b')).state, await log()]).toEqual(['working', expect.stringContaining('cannot be tied to one attempt')])
})

it('one needs a person: said by its letter, cleared for it only', async () => {
  await r.start(); r.says('t1', 'needs-human: login https://example.com/a'); r.says('t2', 'needs-human: login https://example.com/b'); await r.tick()
  expect([(await one('a')).needsHuman, (await one('b')).needsHuman]).toMatchObject([{ attempt: 'a', url: 'https://example.com/a' }, { attempt: 'b', url: 'https://example.com/b' }])
  r.says('t1', 'needs-human:clear'); await r.tick()
  expect([(await one('a')).needsHuman, (await one('b')).needsHuman?.attempt, (await r.task()).needsHuman?.attempt]).toEqual([undefined, 'b', 'b'])
})
