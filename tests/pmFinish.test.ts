import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { askedLines } from '../shared/askedLines'
import { HOLD, decisionEvent, type Decision } from '../shared/pm/decisions'
import { noteTurn } from '../server/utils/pmCoordinator'
import { decisionsTick, resetDecisionsTold } from '../server/utils/pmDecisions'
import { needsHumanTick } from '../server/utils/pmNeedsHuman'
import { FINISH_HOLD_MS, dueFinishes, asksNotTold, finishOf, holdFinish, userWroteTo } from '../server/utils/pmFinish'
import { createPmStore, type PmStore } from '../server/utils/pmStore'

let dir = '', store: PmStore, clock = 1000
beforeEach(async () => {
  vi.spyOn(Date, 'now').mockImplementation(() => ++clock)
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-finish-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'GH', name: 'Website', machine: '', path: '/src/gh', template: 'github', addedAt: 1 }] }))
  await store.saveCoordinator({ project: 'GH', tokenHash: '', terminal: 't1' })
})
afterEach(async () => { vi.restoreAllMocks(); dueFinishes(Infinity); await fs.rm(dir, { recursive: true, force: true }) })
const card = (...lines: string[]) => `Two ways.\n\n\`\`\`wherdr\n${lines.join('\n')}\n\`\`\`\n`
const ends = (text = 'Done.') => finishOf(store, 't1', undefined, async () => text)
const PORT = 'choices "Port 80" | "Port 81"'

it('reads the questions of a message\'s cards, not of other blocks', () => {
  expect(askedLines(`${card('questions', '1 "Which one?" | "A" | "B"', '2 "When?" | "Now" | "Later"')}\n\`\`\`sh\nchoices "x"\n\`\`\`\n${card('task CO-1')}`))
    .toEqual(['"Which one?" | "A" | "B"', '"When?" | "Now" | "Later"'])
  expect(askedLines('Shall I go on?')).toEqual([])
})

it('a coordinator finished answering the user once per message; woken by wherdr or another agent, it did not', async () => {
  await noteTurn(store, 'GH', 'wake')
  expect(await ends()).toEqual({ event: 'scheduled' })
  // Noted, then refused: nothing was typed, so the wake after it answers nobody.
  await noteTurn(store, 'GH', 'user', 'How is it going?')
  expect(await ends()).toEqual({ event: 'scheduled' })
  await userWroteTo(store, 't1')
  // A wake typed before the answer was told does not hide it.
  await noteTurn(store, 'GH', 'wake')
  expect(await ends()).toEqual({ event: 'finished' })
  expect(await ends()).toEqual({ event: 'scheduled' }) // `hc send` from another agent: no turn noted
  await noteTurn(store, 'GH', 'relay', 'Alfred says')
  expect(await ends()).toEqual({ event: 'scheduled' })
})

it('a woken coordinator that ends with a question asks it, once while it stays open', async () => {
  await noteTurn(store, 'GH', 'wake')
  expect(await ends(card(PORT))).toMatchObject({ event: 'ask', or: 'scheduled' })
  await noteTurn(store, 'GH', 'wake')
  expect(await ends(card(PORT))).toBeNull()
  expect(await ends()).toEqual({ event: 'scheduled' })
  // Repeated after a restart, and by a save from an older copy of the record.
  const old = (await store.coordinator('GH'))!
  await store.saveCoordinator({ ...old, pushed: undefined })
  expect(await finishOf(createPmStore(dir), 't1', undefined, async () => card(PORT))).toBeNull()
  // A new question beside it is told; an answer closes both.
  expect(await ends(card(PORT, 'choices "Ship it"'))).toMatchObject({ event: 'ask', or: 'scheduled' })
  // A refused message leaves the question open, a delivered one closes it.
  await noteTurn(store, 'GH', 'user', 'Port 80')
  expect(await ends(card(PORT))).toBeNull()
  await userWroteTo(store, 't1')
  expect(await ends(card(PORT))).toMatchObject({ event: 'ask', or: 'finished' })
})

it('another question with the same options is told; the same one said again is not', async () => {
  const asks = (question: string) => ends(`${question}\n\n\`\`\`wherdr\nchoices "Yes" | "No"\n\`\`\`\n`)
  await noteTurn(store, 'GH', 'wake')
  expect(await asks('Merge PR #1 now?')).toMatchObject({ event: 'ask', or: 'scheduled' })
  await noteTurn(store, 'GH', 'wake')
  expect(await asks('Delete the production branch?')).toMatchObject({ event: 'ask', or: 'scheduled' })
  expect(await asks('Merge  PR #1\nnow?')).toBeNull()
})

it('tells a task\'s agent, an automation\'s and the user\'s own apart', async () => {
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  const of = (id?: string) => finishOf(store, 't9', id ? { 'wherdr.task': id } : {}, async () => '')
  expect(await of(task.id)).toEqual({ event: 'task-finished', task: task.id, taskTitle: 'Fix it' })
  await store.saveTask({ ...task, auto: 'nightly' })
  expect(await of(task.id)).toEqual({ event: 'scheduled', task: task.id, taskTitle: 'Fix it' })
  expect(await of()).toEqual({ event: 'finished' })
})

it('gives each waiting decision its type', () => {
  const type = (group: Decision['group'], failed?: true) => decisionEvent({ group, failed })
  expect([type('agent'), type('proposal'), type('arbitrate'), type('step'), type('step', true), type('stopped'), type('overdue'), type('coordinator')])
    .toEqual(['ask', 'ask', 'review', 'review', 'stuck', 'stuck', 'stuck', 'stuck'])
})

it('one push for one thing: a task that waits for the user speaks for its agent; a type switched off does not', async () => {
  resetDecisionsTold()
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {}), now = Date.now()
  let types = ['ask']
  const tick = (at = now) => decisionsTick(store, notify, async (_, e) => types.includes(e), at)
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  await tick()
  holdFinish(task.id, send, now)
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  await tick()
  await tick(now + FINISH_HOLD_MS)
  expect([notify.mock.calls.length, send.mock.calls.length]).toEqual([1, 0])
  // Never told, its type being off, even if it is switched on since: the finish is.
  await store.saveTask(task)
  await tick()
  types = []
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  holdFinish(task.id, send, now)
  await tick()
  types = ['ask']
  await tick(now + 30_000)
  expect(send).not.toHaveBeenCalled()
  await tick(now + FINISH_HOLD_MS)
  expect([notify.mock.calls.length, send.mock.calls.length]).toEqual([1, 1])
  // Its own needs-human push tells it already.
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'permission', needsHuman: { kind: 'login', at: 1, pushed: 1, step: 0, told: true } })
  holdFinish(task.id, send, now)
  await tick()
  await tick(now + FINISH_HOLD_MS)
  expect([notify.mock.calls.length, send.mock.calls.length]).toEqual([1, 1])
  // That push was switched off: the finish is told.
  await store.saveTask({ ...task, needsHuman: { kind: 'login', at: 1, pushed: 1, step: 0 } })
  holdFinish(task.id, send, now)
  await tick(now + FINISH_HOLD_MS)
  expect([notify.mock.calls.length, send.mock.calls.length]).toEqual([1, 2])
})

it('told, then answered before the finish was due: still one push', async () => {
  resetDecisionsTold()
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {}), now = Date.now()
  const tick = (at: number) => decisionsTick(store, notify, async () => true, at)
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  await tick(now)
  holdFinish(task.id, send, now)
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  await tick(now + 30_000)
  await store.saveTask(task)
  for (const at of [60_000, FINISH_HOLD_MS, 2 * FINISH_HOLD_MS]) await tick(now + at)
  expect([notify.mock.calls.length, send.mock.calls.length]).toEqual([1, 0])
})

it('a question left to its coordinator holds the finish: one push, the question\'s, or the finish once it was answered', async () => {
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {})
  let now = Date.now(), ask = true
  const tick = (at: number) => decisionsTick(store, notify, async (_, e) => e !== 'ask' || ask, now + at)
  await store.saveCoordinator({ project: 'GH', tokenHash: '', terminal: 't1', autopilot: { on: true } as never })
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  const counts = () => [notify.mock.calls.length, send.mock.calls.length]
  const asks = async () => {
    await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?', waitAt: now })
    holdFinish(task.id, send, now)
  }
  resetDecisionsTold()
  await tick(0)
  await asks()
  await tick(FINISH_HOLD_MS)
  expect(counts()).toEqual([0, 0])
  await tick(HOLD.question + 1000)
  await tick(HOLD.question + 31_000)
  expect(counts()).toEqual([1, 0])
  // The next agent turn asks the same words after the first wait was cleared.
  // Saving the same open wait would keep the exact request already notified.
  await store.saveTask(task)
  now += HOLD.question + 31_001
  await asks()
  await tick(FINISH_HOLD_MS)
  await store.saveTask(task)
  await tick(FINISH_HOLD_MS + 30_000)
  expect(counts()).toEqual([1, 1])
  // Muted for now, the question may be told once it shows: still held. Then it is.
  now += FINISH_HOLD_MS + 30_001
  ask = false
  await asks()
  await tick(FINISH_HOLD_MS)
  expect(counts()).toEqual([1, 1])
  ask = true
  await tick(HOLD.question + 1000)
  await tick(HOLD.question + 31_000)
  expect(counts()).toEqual([2, 1])
  // Still off once it shows: the finish is told.
  await store.saveTask(task)
  now += HOLD.question + 31_001
  await tick(0)
  ask = false
  await asks()
  await tick(FINISH_HOLD_MS)
  await tick(HOLD.question + 1000)
  expect(counts()).toEqual([2, 2])
})

it('told before its agent\'s finish: that finish says nothing, the next turn\'s does', async () => {
  resetDecisionsTold()
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {}), now = Date.now()
  const tick = (at: number) => decisionsTick(store, notify, async () => true, now + at)
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  const of = () => finishOf(store, 't9', { 'wherdr.task': task.id }, async () => '')
  const counts = () => [notify.mock.calls.length, send.mock.calls.length]
  await tick(0)
  // Handed over at 30 s, its turn (begun at 1 s) ends at 33 s, the user answers at 50 s.
  await store.saveTask({ ...task, stopped: { by: 'coordinator', why: 'x', at: 1 } })
  await tick(30_000)
  holdFinish(task.id, send, now + 33_000, now + 1000)
  await store.saveTask(task)
  for (const at of [60_000, 150_000]) await tick(at)
  expect(counts()).toEqual([1, 0])
  holdFinish(task.id, send, now + 160_000, now + 100_000)
  await tick(160_000 + FINISH_HOLD_MS)
  expect(counts()).toEqual([1, 1])
  // A question told: its finish says nothing while it waits, a later one does.
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  expect(await of()).toEqual({ event: 'task-finished', task: task.id, taskTitle: 'Fix it' })
  await tick(300_000)
  expect(counts()).toEqual([2, 1])
  expect(await of()).toBeNull()
  await store.saveTask(task)
  expect(await of()).toEqual({ event: 'task-finished', task: task.id, taskTitle: 'Fix it' })
})

it('a login gives way or not as its own push did, whatever the switches say later', async () => {
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {}), login = vi.fn(async () => 1)
  for (const allowed of [false, true]) {
    resetDecisionsTold()
    send.mockClear(); login.mockClear()
    const now = Date.now(), task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
    await store.saveTask({ ...task, step: { at: 0, started: true, since: 1, proofs: {}, rounds: {} }, needsHuman: { kind: 'login', at: now, pushed: 0, step: 0 } })
    await decisionsTick(store, notify, async () => !allowed, now)
    if (allowed) holdFinish(task.id, send, now)
    await needsHumanTick(store, now + 5000, login, async () => allowed)
    const late = await finishOf(store, 't9', { 'wherdr.task': task.id }, async () => '')
    expect(late === null).toBe(allowed)
    if (late) holdFinish(task.id, send, now + 8000)
    for (const at of [30_000, 120_000]) await decisionsTick(store, notify, async () => !allowed, now + at)
    expect([login.mock.calls.length, send.mock.calls.length]).toEqual(allowed ? [1, 0] : [0, 1])
  }
})

it('lets the finish through only for the decision whose independent delivery failed', async () => {
  resetDecisionsTold()
  const now = Date.now()
  const [delivered, failed] = [
    await store.addTask({ project: 'GH', title: 'First choice', type: 'simple' }),
    await store.addTask({ project: 'GH', title: 'Second choice', type: 'simple' }),
  ]
  const deliveredFinish = vi.fn(async () => {}), failedFinish = vi.fn(async () => {})
  const notify = vi.fn(async ({ title }: { title: string }) => title.startsWith(`${delivered.id}:`) ? 1 : 0)
  await decisionsTick(store, notify, async () => true, now)
  const question = { state: 'waiting', waitKind: 'question', waiting: 'Which port?' } as const
  await store.saveTask({ ...delivered, ...question })
  await store.saveTask({ ...failed, ...question })
  holdFinish(delivered.id, deliveredFinish, now)
  holdFinish(failed.id, failedFinish, now)
  await decisionsTick(store, notify, async () => true, now + 30_000)
  await decisionsTick(store, notify, async () => true, now + FINISH_HOLD_MS)
  expect(notify).toHaveBeenCalledTimes(2)
  expect(deliveredFinish).not.toHaveBeenCalled()
  expect(failedFinish).toHaveBeenCalledTimes(1)
})

it('a push that reached no device told nothing: the finish goes', async () => {
  resetDecisionsTold()
  const send = vi.fn(async () => {}), now = Date.now(), none = async () => 0
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  const tick = (at: number) => decisionsTick(store, none, async () => true, now + at)
  await tick(0)
  holdFinish(task.id, send, now)
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  for (const at of [30_000, FINISH_HOLD_MS]) await tick(at)
  expect(send).toHaveBeenCalledTimes(1)
  await store.saveTask({ ...task, step: { at: 0, started: true, since: 1, proofs: {}, rounds: {} }, needsHuman: { kind: 'login', at: now, pushed: 0, step: 0 } })
  holdFinish(task.id, send, now)
  await needsHumanTick(store, now + 5000, none, async () => true)
  expect((await store.task(task.id))!.needsHuman).toMatchObject({ pushed: 1 })
  await tick(FINISH_HOLD_MS)
  expect(send).toHaveBeenCalledTimes(2)
})
