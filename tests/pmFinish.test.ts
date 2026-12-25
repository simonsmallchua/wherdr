import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { askedLines } from '../shared/askedLines'
import { HOLD, decisionEvent, type Decision } from '../shared/pm/decisions'
import { noteTurn } from '../server/utils/pmCoordinator'
import { decisionsTick, resetDecisionsTold } from '../server/utils/pmDecisions'
import { FINISH_HOLD_MS, dueFinishes, finishOf, holdFinish, userWroteTo } from '../server/utils/pmFinish'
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
  expect(await ends(card(PORT))).toEqual({ event: 'ask', or: 'scheduled' })
  await noteTurn(store, 'GH', 'wake')
  expect(await ends(card(PORT))).toBeNull()
  expect(await ends()).toEqual({ event: 'scheduled' })
  // Repeated after a restart, and by a save from an older copy of the record.
  const old = (await store.coordinator('GH'))!
  await store.saveCoordinator({ ...old, pushed: undefined })
  expect(await finishOf(createPmStore(dir), 't1', undefined, async () => card(PORT))).toBeNull()
  // A new question beside it is told; an answer closes both.
  expect(await ends(card(PORT, 'choices "Ship it"'))).toEqual({ event: 'ask', or: 'scheduled' })
  // A refused message leaves the question open, a delivered one closes it.
  await noteTurn(store, 'GH', 'user', 'Port 80')
  expect(await ends(card(PORT))).toBeNull()
  await userWroteTo(store, 't1')
  expect(await ends(card(PORT))).toEqual({ event: 'ask', or: 'finished' })
})

it('tells a task\'s agent, an automation\'s and the user\'s own apart', async () => {
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  const of = (id?: string) => finishOf(store, 't9', id ? { 'wherdr.task': id } : {}, async () => '')
  expect(await of(task.id)).toEqual({ event: 'task-finished', task: task.id })
  await store.saveTask({ ...task, auto: 'nightly' })
  expect(await of(task.id)).toEqual({ event: 'scheduled', task: task.id })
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
  let types = ['ask'], direct = true
  const tick = (at = now) => decisionsTick(store, notify, async (_, e) => types.includes(e), at, async () => direct)
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  await tick()
  holdFinish(task.id, send, now)
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  await tick()
  await tick(now + FINISH_HOLD_MS)
  expect([notify.mock.calls.length, send.mock.calls.length]).toEqual([1, 0])
  types = []
  holdFinish(task.id, send, now)
  await tick()
  expect(send).not.toHaveBeenCalled()
  await tick(now + FINISH_HOLD_MS)
  expect([notify.mock.calls.length, send.mock.calls.length]).toEqual([1, 1])
  // Its own needs-human push tells it already.
  types = ['ask']
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'permission', needsHuman: { kind: 'login', at: 1, pushed: 1, step: 0 } })
  holdFinish(task.id, send, now)
  await tick()
  await tick(now + FINISH_HOLD_MS)
  expect([notify.mock.calls.length, send.mock.calls.length]).toEqual([1, 1])
  // That push switched off: the finish is told.
  direct = false
  types = []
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
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {}), now = Date.now()
  let ask = true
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
  await asks()
  await tick(FINISH_HOLD_MS)
  await store.saveTask(task)
  await tick(FINISH_HOLD_MS + 30_000)
  expect(counts()).toEqual([1, 1])
  // Questions switched off: nothing to wait for.
  ask = false
  await asks()
  await tick(FINISH_HOLD_MS)
  expect(counts()).toEqual([1, 2])
})
