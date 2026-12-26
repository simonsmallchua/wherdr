import { afterEach, beforeEach, expect, it } from 'vitest'
import { answerQuestion } from '../server/utils/pmAnswer'
import { issueToken, noteTurn, runCommand } from '../server/utils/pmCoordinator'
import type { PmLaunchDeps } from '../server/utils/pmLaunch'
import { syncWaits } from '../server/utils/pmMechanic'
import { answerPermission } from '../server/utils/pmPermission'
import { parseCommand } from '../shared/pm/coordinator'
import { LABEL } from '../shared/pm/run'
import { Race } from './helpers/attemptRace'

let r: Race, n = 0
beforeEach(async () => { r = await new Race(`messages${++n}`).open() })
afterEach(() => r.close())
const question = () => r.says('t1', 'blocked:question')
const ask = async () => (await r.task()).attempts!.list[0]!.asks!
const pm = async (argv: string[]) => {
  const token = await issueToken(r.store, 'CO')
  await noteTurn(r.store, 'CO', 'user')
  return runCommand(r.deps(), token, { argv })
}
const tell = () => pm(['tell', 'CO-1', 'yes', '--attempt', 'a'])
const answer = () => answerQuestion(r.deps(), 'CO-1', 'yes', undefined, { key: 'a' })
const menu = (command: string) => ` Bash command\n   ${command}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No, and tell Claude what to do differently (esc)\n\n Esc to cancel`

it('a replacement permission with the same status cannot be approved from the old card', async () => {
  await r.start()
  const t = r.terms.t1!
  t.status = { state: 'blocked', msg: 'run command' }; t.text = menu('npm test')
  await syncWaits(r.deps())
  const at = (await ask()).at
  await syncWaits(r.deps())
  expect((await ask()).at).toBe(at)
  t.text = menu('npm run build')
  const approve = () => answerPermission(r.deps(), 'CO-1', true, { key: 'a', at })
  await expect(approve()).rejects.toThrow('no longer waits')
  await syncWaits(r.deps())
  expect((await ask()).at).toBeGreaterThan(at)
  await expect(approve()).rejects.toThrow('no longer waits')
  expect(t.keys).toBeUndefined()
  await answerPermission(r.deps(), 'CO-1', true, { key: 'a', at: (await ask()).at })
  expect(t.keys).toEqual([expect.any(Array)])
})

it('a command replaced during the final ownership lookup receives no permission keys', async () => {
  await r.start()
  const t = r.terms.t1!
  t.status = { state: 'blocked', msg: 'run command' }; t.text = menu('npm test')
  await syncWaits(r.deps())
  let gets = 0
  r.before = method => { if (method === 'terminal.get' && ++gets === 2) t.text = menu('npm publish') }
  await expect(answerPermission(r.deps(), 'CO-1', true, { key: 'a', at: (await ask()).at })).rejects.toThrow('no longer waits')
  expect(t.keys).toBeUndefined()
})

it.each(['answer', 'tell', 'conversation'])('%s acknowledges only this question without writing the agent’s report', async (via) => {
  await r.start(); question()
  let text = 'Which branch?'
  let ts: string | null = null
  const deps = { ...r.deps(), panes: () => [{ coreAddress: 't1' }], chat: async () => [{ role: 'assistant', text, ts }] } as unknown as PmLaunchDeps
  await syncWaits(deps)
  const at = (await ask()).at
  r.before = method => { if (method === 'terminal.label') r.says('t1', 'done') }
  if (via === 'conversation') await answerQuestion(deps, 'CO-1', '', 't1')
  else await (via === 'tell' ? tell() : answer())
  const report = r.terms.t1!.labels[LABEL.report]
  expect(report).toBe('blocked:question')
  await syncWaits(deps)
  expect(await r.states()).toEqual(['working', 'working'])
  text = 'Which port?'
  await syncWaits(deps)
  expect((await ask()).full).toBe(text)
  expect((await ask()).at).toBeGreaterThan(at)
  await answer()
  ts = '2026-01-02T01:02:03Z'
  await syncWaits(deps)
  expect((await ask()).full).toBe(text)
  await answer()
  r.says('t1', 'done'); await r.tick()
  expect(await r.states()).toEqual(['ready', 'working'])
})

it('an answer in the conversation before the first poll acknowledges the visible question only', async () => {
  await r.start(); question()
  let text = 'Which port?'
  const deps = { ...r.deps(), panes: () => [{ coreAddress: 't1' }], chat: async () => [{ role: 'assistant', text, ts: null }] } as unknown as PmLaunchDeps
  await answerQuestion(deps, 'CO-1', '', 't1')
  await syncWaits(deps)
  expect(await r.states()).toEqual(['working', 'working'])
  text = 'Which host?'
  await syncWaits(deps)
  expect((await ask()).full).toBe(text)
})

it('a label-only question stays answered until its label disappears, not across a new wait', async () => {
  await r.start(); question(); await syncWaits(r.deps()); await answer()
  await syncWaits(r.deps())
  expect(await r.states()).toEqual(['working', 'working'])
  r.says('t1', ''); await syncWaits(r.deps())
  question(); await syncWaits(r.deps())
  expect(await r.states()).toEqual(['asks', 'working'])
})

it.each(['answer', 'tell', 'conversation'])('%s leaves a newer report for the engine', async (via) => {
  await r.start(); question(); await syncWaits(r.deps())
  if (via === 'conversation') {
    r.says('t1', 'done')
    await answerQuestion(r.deps(), 'CO-1', '', 't1')
  } else {
    r.before = method => { if (method === 'terminal.send') r.says('t1', 'done') }
    await (via === 'tell' ? tell() : answer())
  }
  expect(r.terms.t1!.labels[LABEL.report]).toBe('done')
  await r.tick()
  expect(await r.states()).toEqual(['ready', 'working'])
})

it('a report before the send makes a stored question stale', async () => {
  await r.start(); question(); await syncWaits(r.deps()); r.says('t1', 'done')
  await expect(answer()).rejects.toThrow('no longer waits')
  await expect(tell()).rejects.toThrow('no longer waits')
  expect([r.terms.t1!.sent, r.terms.t1!.labels[LABEL.report]]).toEqual([undefined, 'done'])
})

it('a terminal labelled for another run cannot receive an answer or supply a read, question or report', async () => {
  await r.start(); question(); await syncWaits(r.deps())
  const t = r.terms.t1!
  t.labels[LABEL.run] = r.terms.t2!.labels[LABEL.run]!; t.text = 'other output'
  await expect(answer()).rejects.toThrow()
  await expect(tell()).rejects.toThrow()
  await expect(pm(['read', 'CO-1', '--attempt', 'a'])).rejects.toThrow()
  await answerQuestion(r.deps(), 'CO-1', '', 't1')
  expect([t.sent, t.labels[LABEL.report]]).toEqual([undefined, 'blocked:question'])
  r.says('t1', 'done'); await r.tick()
  expect([t.labels[LABEL.report], r.live()]).toEqual(['done', ['t1', 't2']])
  expect((await r.task()).log?.some(l => l.text.includes('cannot be tied to one attempt'))).toBe(true)
})

it('a run losing its letter while a question is open cannot receive the reply', async () => {
  await r.start(); question(); await syncWaits(r.deps())
  const run = (await r.store.runs()).find(x => x.variant === 'a')!
  await r.store.saveRun({ ...run, variant: undefined })
  await expect(answer()).rejects.toThrow('no longer waits')
  expect([r.terms.t1!.sent, r.terms.t1!.labels[LABEL.report]]).toEqual([undefined, 'blocked:question'])
  expect((await r.task()).log?.some(l => l.text.includes('cannot be tied to one attempt'))).toBe(true)
})

it('a terminal reassigned during the permission screen read receives no keys', async () => {
  await r.start()
  const t = r.terms.t1!
  t.status = { state: 'blocked', msg: 'run tests' }; t.text = menu('npm test')
  await syncWaits(r.deps())
  r.before = (method) => { if (method === 'terminal.read') t.labels[LABEL.run] = r.terms.t2!.labels[LABEL.run]! }
  await expect(answerPermission(r.deps(), 'CO-1', true, { key: 'a', at: (await ask()).at })).rejects.toThrow('no longer waits')
  expect(t.keys).toBeUndefined()
})

it('a permission with different status text replaces the card even if its menu is unchanged', async () => {
  await r.start()
  const t = r.terms.t1!
  t.status = { state: 'blocked', msg: 'run tests' }; t.text = menu('npm test')
  await syncWaits(r.deps())
  const at = (await ask()).at
  t.status.msg = 'run build'
  await expect(answerPermission(r.deps(), 'CO-1', true, { key: 'a', at })).rejects.toThrow('no longer waits')
  await syncWaits(r.deps())
  expect((await ask()).text).toContain('run build')
  expect((await ask()).at).toBeGreaterThan(at)
  expect(t.keys).toBeUndefined()
})

it('a question from a run no longer tied to its letter is logged, not offered', async () => {
  await r.start()
  const run = (await r.store.runs()).find(x => x.variant === 'a')!
  await r.store.saveRun({ ...run, variant: undefined }); question(); await syncWaits(r.deps()); await syncWaits(r.deps())
  expect(await r.states()).toEqual(['working', 'working'])
  expect((await r.task()).log?.filter(l => l.text.includes('cannot be tied to one attempt'))).toHaveLength(1)
})

it.each([['tell', 'CO-1', 'yes'], ['read', 'CO-1']])('%s rejects ambiguous targets', (...args) => {
  expect(parseCommand([...args, '--attempt', 'a', '--attempt', 'b'])).toHaveProperty('error')
  expect(parseCommand([...args, '--attempt', 'a', '--to', 'reviewer'])).toHaveProperty('error')
})
