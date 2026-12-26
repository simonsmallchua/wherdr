// Each pass of the engine over a task with attempts (server/plugins/pm.ts, mechanicTick): what it does to one of them,
// or that it leaves them all alone. The passes about one attempt's own events: pmAttemptFollow.test.ts.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { advanceTick } from '../server/utils/pmAdvance'
import { attemptsTick } from '../server/utils/pmAttemptStart'
import { automationTick } from '../server/utils/pmAutomations'
import { resumeMerges } from '../server/utils/pmBoard'
import { sweepWorktrees } from '../server/utils/pmCleanup'
import { decisions } from '../server/utils/pmDecisions'
import { startFileWaits, syncFiles } from '../server/utils/pmFiles'
import { finishOf } from '../server/utils/pmFinish'
import { reconcileRuns } from '../server/utils/pmLaunch'
import { clearFeatures, clearGoneWaits, mechanicTick, startChained, startHeld, startNext } from '../server/utils/pmMechanic'
import { recoverMoves } from '../server/utils/pmMove'
import { needsHumanTick } from '../server/utils/pmNeedsHuman'
import { resumeParked } from '../server/utils/pmPark'
import { samplePeaks } from '../server/utils/pmPeaks'
import { sweepOrphans } from '../server/utils/pmProcs'
import { resumeInterrupted } from '../server/utils/pmRecovery'
import { releaseIdle } from '../server/utils/pmRelease'
import { sentinelTick } from '../server/utils/pmSentinel'
import { noteSessions } from '../server/utils/pmSession'
import { repairDoneTasks } from '../server/utils/pmStop'
import { summaryTick } from '../server/utils/pmSummary'
import { watchAgents } from '../server/utils/pmWatchdog'
import { DEFAULT_AUTOPILOT, autopilotEvents, limitsLeft } from '../shared/pm/autopilot'
import { withAttempt } from '../shared/pm/attempts'
import { incidentReasons } from '../shared/pm/incidentWake'
import { PEAK_SCRIPT } from '../shared/pm/peaks'
import { CLAUDE_SESSION_SCRIPT } from '../shared/pm/programResume'
import { Race } from './helpers/attemptRace'

let r: Race, n = 0
beforeEach(async () => { r = await new Race(`p${++n}`).open() })
afterEach(() => r.close())

const later = () => Date.now() + 3 * 3600_000
const one = async (key: string) => (await r.task()).attempts!.list.find(a => a.key === key)!
const idle = () => { for (const t of Object.values(r.terms)) t.status = { state: 'idle' } }
const commit = (terminal: string, file: string) => { const at = r.terms[terminal]!.cwd; fs.writeFileSync(path.join(at, file), 'x'); r.git(at, 'add', file); r.git(at, 'commit', '-qm', file) }
const remote = () => r.git(r.root, '--git-dir=origin.git', 'for-each-ref', '--format=%(refname:short)').split('\n')

// Both at rest for hours with work to push, one asking: what would tempt any pass made for a task's one worker.
const quiet: [string, () => Promise<unknown>][] = [
  ['clearFeatures', () => clearFeatures(r.deps())],
  ['resumeInterrupted', () => resumeInterrupted(r.deps(), later())],
  ['releaseIdle', async () => { await releaseIdle(r.deps()); await releaseIdle(r.deps(), later()) }],
  ['resumeParked', () => resumeParked(r.deps(), later())],
  ['attempts', () => attemptsTick(r.deps())],
  ['startChained', () => startChained(r.deps(), later())],
  ['startHeld', () => startHeld(r.deps(), later())],
  ['startFileWaits', () => startFileWaits(r.deps())],
  ['startNext', () => startNext(r.deps(), later())],
  ['watchAgents', () => watchAgents(r.deps(), async () => { throw new Error('woken') }, later())],
  ['sentinelTick', () => sentinelTick(r.deps(), later(), { wake: async () => { throw new Error('woken') } })],
  ['moves', () => recoverMoves(r.deps())],
  ['automations', () => automationTick(r.deps(), later())],
  ['resumeMerges', () => resumeMerges(r.deps())],
  ['repairDoneTasks', () => repairDoneTasks(r.store)],
  ['sweepWorktrees', () => sweepWorktrees(r.deps())],
  ['sweepOrphans', () => sweepOrphans(r.deps(), later())],
  ['reconcileRuns', () => reconcileRuns(r.deps())],
]
it.each(quiet)('%s leaves attempts at work as they are: none ends, starts, is told or pushed', async (_name, pass) => {
  await r.start(); commit('t1', 'a.ts'); commit('t2', 'b.ts'); idle()
  for (const asked of [false, true]) {
    if (asked) r.says('t2', 'blocked:question')
    await r.tick()
    const before = [await r.task(), await r.store.runs(), structuredClone(r.terms), remote()]
    await pass()
    expect([await r.task(), await r.store.runs(), r.terms, remote()]).toEqual(before)
  }
}, 60_000)

it('releaseIdle: all over, one\'s agent still to be ended: its branch is not pushed', async () => {
  await r.start(); commit('t1', 'a.ts'); idle()
  await r.store.updateTask('CO-1', t => withAttempt(withAttempt(t, 'a', { state: 'ready' }), 'b', { state: 'ready' }))
  await releaseIdle(r.deps()); await releaseIdle(r.deps(), later())
  expect([remote(), r.live()]).toEqual([['main'], ['t1', 't2']])
}, 60_000)

it('the whole tick, hours later, on two at rest: the same (followTask, queueTick, moveTask included)', async () => {
  await r.start(); commit('t1', 'a.ts'); idle(); await r.tick()
  const before = [await r.states(), (await r.task()).step, r.live(), remote()]
  await mechanicTick(r.deps(), later())
  expect([await r.states(), (await r.task()).step, r.live(), remote()]).toEqual(before)
  expect(Object.values(r.terms).map(t => t.sent)).toEqual([undefined, undefined])
}, 60_000)

it('advanceTick: each report ends its own attempt; the step stays', async () => {
  await r.start(); const at = (await r.task()).step!.at
  r.says('t2', 'done'); await advanceTick(r.deps())
  expect([await r.states(), r.live(), (await r.task()).step!.at]).toEqual([['working', 'ready'], ['t1'], at])
})

it('noteSessions: a conversation is noted on the run of its own attempt', async () => {
  await r.start(2, [{ agent: 'claude', model: 'opus' }, { agent: 'claude', model: 'sonnet' }])
  const id = (pid: string) => `00000000-0000-4000-8000-00000000000${pid}`, call = r.call
  r.call = async (m, p) => {
    if (m === 'terminal.get') return { ...r.terms[String(p.terminal)], pid: Number(String(p.terminal).slice(1)) }
    const argv = (p.argv ?? []) as string[]
    if (m === 'machine.exec' && argv.includes(CLAUDE_SESSION_SCRIPT)) return { code: 0, stdout: Buffer.from(JSON.stringify({ sessionId: id(argv.at(-1)!) })).toString('base64') }
    return call(m, p)
  }
  await noteSessions(r.deps())
  expect(Object.fromEntries((await r.store.runs()).map(x => [x.variant, x.session]))).toEqual({ a: id('1'), b: id('2') })
})

it('syncFiles: the task holds the files of all its attempts', async () => {
  await r.start(); commit('t1', 'a.ts'); commit('t2', 'b.ts')
  await syncFiles(r.deps(), later() + 3600_000) // past the last read of a task of that name, by the tests before
  expect((await r.task()).changed?.toSorted()).toEqual(['a.ts', 'b.ts'])
})

it('samplePeaks: the memory used in one attempt\'s folder raises that one\'s peak only', async () => {
  await r.start(); const call = r.call
  r.call = async (m, p) => ((p.argv ?? []) as string[]).includes(PEAK_SCRIPT)
    ? { code: 0, stdout: Buffer.from(`p7\nr${300 * 1024}\np7\nn${r.terms.t2!.cwd}\n`).toString('base64') } : call(m, p)
  await samplePeaks(r.deps())
  expect(Object.fromEntries((await r.store.runs()).map(x => [x.variant, x.peakMb]))).toEqual({ a: undefined, b: 300 })
})

it('watchAgents: a start never confirmed on a machine out of reach is not ended', async () => {
  await r.start(); const run = (await r.store.runs()).find(x => x.variant === 'b')!
  await r.store.saveRun({ ...run, state: 'starting', terminal: undefined }); r.online = false
  await watchAgents(r.deps(), async () => [], later())
  expect((await r.store.runs()).find(x => x.variant === 'b')!.state).toBe('starting')
})

it('clearGoneWaits: an answer given in the terminal clears that attempt\'s question only', async () => {
  await r.start(); r.says('t1', 'blocked:question'); r.says('t2', 'blocked:question'); await r.tick()
  r.says('t1', '')
  await clearGoneWaits(r.store, [{ coreAddress: 't1', wait: undefined }, { coreAddress: 't2', wait: 'question' }], r.deps().call)
  expect([await r.states(), (await r.task()).waiting]).toEqual([['working', 'asks'], 'Attempt B asks a question'])
})

it.each(['missing', 'wrong task', 'wrong run'])('clearGoneWaits: %s ownership cannot clear an attempt’s question', async (what) => {
  await r.start(); r.says('t1', 'blocked:question'); await r.tick()
  r.says('t1', '')
  const t = r.terms.t1!
  if (what === 'wrong task') t.labels['wherdr.task'] = 'CO-2'
  if (what === 'wrong run') t.labels['wherdr.run'] = r.terms.t2!.labels['wherdr.run']!
  await clearGoneWaits(r.store, [{ coreAddress: 't1' }], what === 'missing' ? undefined : r.deps().call)
  expect(await r.states()).toEqual(['asks', 'working'])
  expect((await r.task()).log?.some(l => l.text.includes('cannot be tied to one attempt'))).toBe(true)
})

it('clearGoneWaits: an older pane cannot clear a live question', async () => {
  await r.start(); r.says('t1', 'blocked:question'); await r.tick()
  await clearGoneWaits(r.store, [{ coreAddress: 't1' }], r.deps().call)
  expect(await r.states()).toEqual(['asks', 'working'])
})

it('decisions: one per attempt that asks, one when all are over', async () => {
  await r.start(); r.says('t1', 'blocked:question'); r.says('t2', 'blocked:question'); await r.tick()
  const ids = (await decisions(r.store)).map(d => d.id)
  expect([ids.length, new Set(ids).size]).toEqual([2, 2])
  r.says('t1', 'done'); r.says('t2', 'done'); await r.tick()
  expect((await decisions(r.store)).map(d => d.id)).toEqual([expect.stringMatching(/^attempts:CO-1:/)])
})

it('needs-human: each attempt\'s need is pushed by itself, once until it is due again', async () => {
  await r.start(); const at = Date.now()
  const need = (attempt: 'a' | 'b') => ({ needsHuman: { kind: 'login', at, pushed: 0, step: 0, attempt } })
  await r.store.updateTask('CO-1', t => withAttempt(withAttempt(t, 'a', need('a')), 'b', need('b')))
  const told: unknown[] = [], notify = async (_t: unknown, x: { attempt?: string }) => { told.push(x.attempt); return 1 }
  await needsHumanTick(r.store, at + 1, notify, async () => true); await needsHumanTick(r.store, at + 2, notify, async () => true)
  expect(told).toEqual(['a', 'b'])
})

it('wakes: a coordinator hears once of each attempt\'s question, named', async () => {
  await r.start(); r.says('t2', 'blocked:question'); await r.tick()
  const events = async (seen: Parameters<typeof autopilotEvents>[2]) => autopilotEvents(DEFAULT_AUTOPILOT, await r.store.tasks(), seen)
  const first = await events({ 'CO-1': 'working' })
  expect(first.reasons).toEqual(['CO-1 (Fix): question: attempt B asks a question'])
  expect((await events(first.seen)).reasons).toEqual([])
  r.says('t1', 'blocked:question'); await r.tick()
  expect((await events(first.seen)).reasons).toEqual(['CO-1 (Fix): question: attempt A asks a question'])
  expect(limitsLeft(DEFAULT_AUTOPILOT, await r.store.tasks(), await r.store.runs(), Date.now())).toMatchObject({ working: 0 })
})

it('wakeIncidents: the wake says which attempt was started again and which still waits', async () => {
  await r.start(); const runs = (await r.store.runs()).map(x => x.id)
  const [i] = await r.store.addIncidents([{ at: Date.now(), machine: r.machine, label: r.machine, cause: 'restart', evidence: ['seen'], tasks: ['CO-1'], runs }])
  await r.store.updateTask('CO-1', t => withAttempt(withAttempt(t, 'a', { back: { cause: 'restart', id: i!.id, at: 1 } }), 'b', { state: 'held', rest: { why: 'gone', cause: 'restart', id: i!.id, at: 1 } }))
  const said = incidentReasons(i!, await r.store.tasks()).join('\n')
  expect([/Resumed: CO-1 attempt A/.test(said), /Still waits.*CO-1 attempt B/.test(said)]).toEqual([true, true])
})

it('a turn that ends is told only for an attempt still at work', async () => {
  await r.start(); const run = { a: (await one('a')).run!, b: (await one('b')).run! }
  r.says('t2', 'blocked:question'); await r.tick()
  const end = (id: string, more = {}) => finishOf(r.store, 'x', { 'wherdr.task': 'CO-1', 'wherdr.run': id, ...more }, async () => '')
  expect([(await end(run.a))?.event, await end(run.b), await end(run.a, { 'wherdr.report': 'done' }), await end('older')]).toEqual(['task-finished', null, null, null])
})

it('summaries: the question of an attempt gets its short form', async () => {
  await r.start(); await r.store.updateTask('CO-1', t => withAttempt(t, 'b', { state: 'asks', asks: { kind: 'question', at: 1, text: 'asks a question', full: 'Which colour, blue or green, for the button?' } }))
  await summaryTick({ store: r.store, summarize: async () => 'Pick a colour', pace: async () => ({ go: true }) as never })
  expect([(await r.task()).questionTldr?.text, await r.states()]).toEqual(['Pick a colour', ['working', 'asks']])
})
