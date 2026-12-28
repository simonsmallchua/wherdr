import { expect, it, vi } from 'vitest'
import { createTrayResolver } from '../server/utils/pushTrayPolicy'
import type { CoreTerminal } from '../shared/coreInventory'
import type { Decision } from '../shared/pm/decisions'
import type { Task } from '../shared/pm/run'
import type { Wake } from '../shared/pm/wakes'

const key = 'host-a/t1'
const terminal = (extra: Partial<CoreTerminal> = {}): CoreTerminal => ({ address: key, cwd: '/demo', state: 'live', turn: 7, status_ms: 200, status: { state: 'blocked', msg: 'Approve changes?' }, ...extra })
const question = { kind: 'question', key, turn: 7, stamp: 200, prompt: 'prompt-a' } as const
const finished = { kind: 'finished', key, turn: 7, stamp: 200 } as const
const task = (extra: Partial<Task> = {}): Task => ({ id: 'DEMO-1', project: 'DEMO', title: 'Demo task', description: '', type: 'simple', state: 'working', createdAt: 1, ...extra })
const decision = (extra: Partial<Decision> = {}): Decision => ({ group: 'agent', id: 'agent:DEMO-1:question', project: 'DEMO', task: 'DEMO-1', title: 'Demo task', text: 'Which port?', at: 10, ...extra })
const wake = (extra: Partial<Wake> = {}): Wake => ({ id: 'a1', coordinator: 'DEMO', reasons: ['Check the deploy'], createdAt: 10, tries: 2, ended: 'unanswered', ...extra })
const fixture = () => {
  const core = vi.fn<(address: string) => CoreTerminal | undefined>()
  const prompt = vi.fn(async (_terminal: CoreTerminal, _screenTrust?: boolean): Promise<string | null | undefined> => 'prompt-a')
  const decisions = vi.fn(async (): Promise<Decision[]> => [])
  const storedTask = vi.fn(async (_id: string): Promise<Task | null> => null)
  const wakes = vi.fn(async (): Promise<Wake[]> => [])
  return { core, prompt, decisions, storedTask, wakes, request: () => createTrayResolver({ core, prompt, decisions, task: storedTask, wakes }) }
}

it('keeps an offline, missing, or older generation of a pane unknown', async () => {
  const f = fixture(), resolve = f.request()
  await expect(resolve(question)).resolves.toEqual({ state: 'unknown' })
  f.core.mockReturnValue(terminal({ turn: 1, status_ms: 300, status: { state: 'working' }, labels: { 'herdr.seen': '9' } }))
  await expect(resolve(question)).resolves.toEqual({ state: 'unknown' })
  await expect(resolve(finished)).resolves.toEqual({ state: 'unknown' })
  f.core.mockReturnValue(terminal({ status_ms: 100, status: { state: 'working' } }))
  await expect(resolve(question)).resolves.toEqual({ state: 'unknown' })
  f.core.mockReturnValue(terminal({ status_ms: 300, status: { state: 'working' } }))
  await expect(resolve({ kind: 'question', key, turn: 7 })).resolves.toEqual({ state: 'unknown' })
})

it('resolves a question independently of unread output and detects same-turn prompt replacement', async () => {
  const f = fixture(), resolve = f.request()
  f.core.mockImplementation(a => a === key ? terminal() : undefined)
  await expect(resolve(question)).resolves.toEqual({ state: 'active' })
  await expect(resolve({ ...question, key: 'host-a/t2' })).resolves.toEqual({ state: 'unknown' })
  f.core.mockReturnValue(terminal({ status: { state: 'blocked', msg: 'Another generic status' } }))
  await expect(resolve(question)).resolves.toEqual({ state: 'active' })
  f.prompt.mockResolvedValue(undefined)
  await expect(f.request()(question)).resolves.toEqual({ state: 'unknown' })
  f.prompt.mockResolvedValue('prompt-b')
  await expect(f.request()(question)).resolves.toEqual({ state: 'resolved' })
  await expect(f.request()({ ...question, prompt: 'prompt-b' })).resolves.toEqual({ state: 'active' })
  f.core.mockReturnValue(terminal({ status_ms: 300, status: { state: 'working' }, labels: { 'herdr.seen': '6' } }))
  await expect(resolve(question)).resolves.toEqual({ state: 'resolved' })
  await expect(resolve(finished)).resolves.toEqual({ state: 'active' })
})

it('requires positive same-generation evidence for a screen-only trust alert', async () => {
  const f = fixture()
  const trust = { kind: 'question', key, created: 10, turn: 0, prompt: 'trust-a' } as const
  const live = terminal({ created_ms: 10, turn: 0, status_ms: null, status: null })
  f.core.mockReturnValue(live)
  f.prompt.mockResolvedValueOnce('trust-a').mockResolvedValueOnce(undefined).mockResolvedValueOnce(null)

  await expect(f.request()(trust)).resolves.toEqual({ state: 'active' })
  expect(f.prompt).toHaveBeenCalledWith(live, true)
  await expect(f.request()(trust)).resolves.toEqual({ state: 'unknown' })
  await expect(f.request()(trust)).resolves.toEqual({ state: 'resolved' })

  f.prompt.mockClear()
  f.core.mockReturnValue({ ...live, created_ms: 11 })
  await expect(f.request()(trust)).resolves.toEqual({ state: 'unknown' })
  f.core.mockReturnValue({ ...live, turn: 1 })
  await expect(f.request()(trust)).resolves.toEqual({ state: 'resolved' })
  expect(f.prompt).not.toHaveBeenCalled()
})

it('checks the actual alerted finished turn, not whether the current pane is idle', async () => {
  const f = fixture(), resolve = f.request()
  f.core.mockReturnValue(terminal({ status: { state: 'idle' } }))
  await expect(resolve(finished)).resolves.toEqual({ state: 'unknown' })
  f.core.mockReturnValue(terminal({ turn: 8, status_ms: 300, labels: { 'herdr.seen': '7' } }))
  await expect(resolve(finished)).resolves.toEqual({ state: 'resolved' })
  await expect(resolve({ ...finished, turn: 8, stamp: 300 })).resolves.toEqual({ state: 'active' })
})

it('recognizes an exact finished turn after reconnect without comparing different generations', async () => {
  const f = fixture(), resolve = f.request()
  const fromLiveEvent = { ...finished, created: 10 }
  // Core events fallback to receive time; its reconnect snapshot carries native time.
  f.core.mockReturnValue(terminal({ created_ms: 10, status_ms: 190, labels: { 'herdr.seen': '7' } }))
  await expect(resolve(fromLiveEvent)).resolves.toEqual({ state: 'resolved' })
  f.core.mockReturnValue(terminal({ created_ms: 250, status_ms: 300, labels: { 'herdr.seen': '7' } }))
  await expect(resolve(fromLiveEvent)).resolves.toEqual({ state: 'unknown' })
})

it('reconciles only exact legacy decision summaries and invalidates same-count previews', async () => {
  const f = fixture()
  f.decisions.mockResolvedValue([decision()])
  const r = f.request()
  const current = await r({ tag: 'pm-decisions', url: '/#/review' })
  expect(current).toMatchObject({ state: 'summary', count: 1, revision: expect.any(String) })
  expect(current).not.toHaveProperty('body')
  await expect(r({ kind: 'decisions' })).resolves.toEqual(current)
  await expect(r({ tag: 'pm-decisions', url: '/' })).resolves.toEqual({ ...current, private: true })
  await expect(r({ tag: 'pm-decisions', url: '/#/board' })).resolves.toEqual({ state: 'unknown' })
  await expect(r({ tag: 'pane-t1', url: '/#/a/t1' })).resolves.toEqual({ state: 'unknown' })
  expect(f.decisions).toHaveBeenCalledTimes(1)

  f.decisions.mockResolvedValue([decision({ text: 'Which host instead?' })])
  const changed = await f.request()({ kind: 'decisions' })
  expect(changed).toMatchObject({ state: 'summary', count: 1 })
  expect(changed).not.toEqual(current)
  f.decisions.mockResolvedValue([decision({ id: 'agent:DEMO-1:permission' })])
  await expect(f.request()({ kind: 'decisions' })).resolves.not.toEqual(current)
  f.decisions.mockResolvedValue([])
  await expect(f.request()({ kind: 'decisions' })).resolves.toMatchObject({ state: 'summary', count: 0 })
  f.decisions.mockRejectedValue(new Error('Cannot read projects'))
  await expect(f.request()({ kind: 'decisions' })).resolves.toEqual({ state: 'unknown' })
})

it('resolves the previous stall occurrence without touching the new one', async () => {
  const f = fixture()
  const source = { kind: 'stall', key: 'DEMO-1', occurrence: JSON.stringify(['red:abc', 200, 400]) } as const
  const stall = { cause: 'red:abc', since: 200, reason: 'CI red' }
  f.storedTask.mockResolvedValue(task({ stall, stalls: { 'red:abc': { since: 200, handled: 400 } } }))
  await expect(f.request()(source)).resolves.toEqual({ state: 'active' })
  f.storedTask.mockResolvedValue(task({ stall: { ...stall, since: 500 }, stalls: { 'red:abc': { since: 200, handled: 800, back: 500 } } }))
  const r = f.request()
  await expect(r(source)).resolves.toEqual({ state: 'resolved' })
  await expect(r({ ...source, occurrence: JSON.stringify(['red:abc', 500, 800]) })).resolves.toEqual({ state: 'active' })
  f.storedTask.mockResolvedValue(task())
  await expect(f.request()(source)).resolves.toEqual({ state: 'resolved' })
  f.storedTask.mockRejectedValue(new Error('Cannot read task'))
  await expect(f.request()(source)).resolves.toEqual({ state: 'unknown' })
})

it('keeps plan alerts until a different authoritative outcome is recorded', async () => {
  const f = fixture(), source = { kind: 'plan', key: 'DEMO-1', occurrence: '200' } as const
  f.storedTask.mockResolvedValue(task({ planTick: { at: 200, skipped: 'local changes' } }))
  await expect(f.request()(source)).resolves.toEqual({ state: 'active' })
  f.storedTask.mockResolvedValue(task({ planTick: { at: 200, ticked: [] } }))
  await expect(f.request()(source)).resolves.toEqual({ state: 'active' })
  f.storedTask.mockResolvedValue(task({ planTick: { at: 300, ticked: ['T010'] } }))
  await expect(f.request()(source)).resolves.toEqual({ state: 'resolved' })
  f.storedTask.mockResolvedValue(task())
  await expect(f.request()(source)).resolves.toEqual({ state: 'unknown' })
})

it('resolves a failed wake only against its coordinator’s authoritative queue', async () => {
  const f = fixture(), source = { kind: 'wake', key: 'DEMO', occurrence: 'a1' } as const
  f.wakes.mockResolvedValue([wake(), wake({ id: 'b1', coordinator: 'OTHER', createdAt: 20, ackedAt: 21 })])
  await expect(f.request()(source)).resolves.toEqual({ state: 'active' })
  f.wakes.mockResolvedValue([wake(), wake({ id: 'a2', createdAt: 20, ackedAt: 21 })])
  await expect(f.request()(source)).resolves.toEqual({ state: 'resolved' })
  f.wakes.mockResolvedValue([wake({ ackedAt: 21 })])
  await expect(f.request()(source)).resolves.toEqual({ state: 'resolved' })
  f.wakes.mockResolvedValue([])
  await expect(f.request()(source)).resolves.toEqual({ state: 'unknown' })
})
