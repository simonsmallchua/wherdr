import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { github } from '../shared/pm/examples'
import { planSteps, type StepState } from '../shared/pm/steps'
import { stallOf, IDLE_WAIT_MS } from '../shared/pm/blocked'
import { cardOf, toHandle } from '../shared/pm/board'
import { needsHumanDue, parseNeedsHuman } from '../shared/pm/needsHuman'
import type { Task } from '../shared/pm/run'
import { needsHumanTick } from '../server/utils/pmNeedsHuman'
import { createPmStore } from '../server/utils/pmStore'

const plan = planSteps(github, { type: 'simple' })
const at = (i: number): StepState => ({ at: i, started: true, since: 1000, proofs: {}, rounds: {} })
const task = (more: Partial<Task> = {}): Task =>
  ({ id: 'CO-1', project: 'CO', title: 'T', description: '', type: 'simple', state: 'working', step: at(1), createdAt: 1, ...more })
const MIN = 60_000
// The store's updateTask over a test's own rows.
const updater = (get: (id: string) => Task, save: (t: Task, text?: string) => void) =>
  async (id: string, change: (t: Task) => Task | null, log?: { text: string }) => { const next = change(get(id)); if (next) save(next, log?.text); return next }

it('reads the kind and url a worker says, and clear', () => {
  expect(parseNeedsHuman('needs-human: passkey https://example.com/login')).toEqual({ kind: 'passkey', url: 'https://example.com/login' })
  expect(parseNeedsHuman('needs-human: 2fa')).toEqual({ kind: '2fa' })
  expect(parseNeedsHuman('needs-human: clear')).toBe('clear')
  expect(parseNeedsHuman('needs-human:')).toBeUndefined()
})

it('is due at once, again 5 and 15 min after the first, then never', () => {
  const n = (pushed: number) => ({ kind: 'login', at: 1000, pushed })
  expect([0, 5 * MIN - 1].map(d => needsHumanDue(n(0), 1000 + d))).toEqual([true, true])
  expect([needsHumanDue(n(1), 1000 + 5 * MIN - 1), needsHumanDue(n(1), 1000 + 5 * MIN)]).toEqual([false, true])
  expect([needsHumanDue(n(2), 1000 + 15 * MIN - 1), needsHumanDue(n(2), 1000 + 15 * MIN)]).toEqual([false, true])
  expect(needsHumanDue(n(3), 1000 + 99 * MIN)).toBe(false)
})

it('puts the task in the user\'s turn with a Needs you now row, until it is done or stopped', () => {
  const t = task({ needsHuman: { kind: 'login', url: 'https://example.com/login', at: 5, pushed: 1, step: 1 } })
  const card = cardOf(t, plan, [])
  expect(card.yourTurn).toBe('Needs you now: login https://example.com/login')
  expect(toHandle([card])[0]!.needsHuman).toEqual({ kind: 'login', url: 'https://example.com/login', at: 5 })
  expect(cardOf({ ...t, stopped: { by: 'user', why: 'x', at: 1 } }, plan, []).needsHuman).toBeUndefined()
  expect(cardOf({ ...t, step: { ...at(5), done: true } }, plan, []).needsHuman).toBeUndefined()
})

it('pushes the user each time it is due, once per slot, and drops a finished task\'s ask', async () => {
  const saved = new Map<string, Task>()
  const all = [task({ needsHuman: { kind: 'login', at: 0, pushed: 0, step: 1 } }), task({ id: 'CO-2', needsHuman: { kind: 'pay', at: 0, pushed: 0, step: 5 }, step: { ...at(5), done: true } })]
  const store = {
    projects: async () => [], tasks: async () => all.map(t => saved.get(t.id) ?? t),
    updateTask: updater(id => saved.get(id) ?? all.find(t => t.id === id)!, (t) => { saved.set(t.id, t) }),
  }
  const sent: string[] = []
  const notify = async (t: Task, n: { pushed: number }, _s: string, again: boolean) => { sent.push(`${t.id}:${n.pushed}:${again}`); return 1 }
  const run = (now: number) => needsHumanTick(store as never, now, notify as never)
  await run(0); await run(MIN); await run(5 * MIN); await run(15 * MIN); await run(60 * MIN)
  expect(sent).toEqual(['CO-1:0:false', 'CO-1:1:true', 'CO-1:2:true'])
  expect(saved.get('CO-2')!.needsHuman).toBeUndefined()
})

it('is not the step\'s stall: a task that waits for the person is left alone like a parked one', () => {
  const t = task({ idle: 0, step: { ...at(1), told: 1000 } })
  const late = 1000 + IDLE_WAIT_MS + 1
  expect(stallOf(t, plan, late)).toBeDefined()
  expect(stallOf({ ...t, needsHuman: { kind: 'login', at: 5, pushed: 1, step: 1 } }, plan, late)).toBeUndefined()
})

it('ends with its step: the card and the tick drop an ask said in an earlier step', async () => {
  const t = task({ step: at(2), needsHuman: { kind: 'login', at: 5, pushed: 1, step: 1 } })
  const card = cardOf(t, plan, [])
  expect(card.needsHuman).toBeUndefined()
  expect(card.yourTurn).toBeUndefined()
  const saved = new Map<string, Task>()
  const store = { projects: async () => [], tasks: async () => [t], updateTask: updater(() => t, (x) => { saved.set(x.id, x) }) }
  await needsHumanTick(store as never, 99 * MIN, (async () => 1) as never)
  expect(saved.get('CO-1')!.needsHuman).toBeUndefined()
})

it('ends the ask of an already parked task on the next tick; a task that is not parked keeps it', async () => {
  const ask = { kind: '1password-cli-unlock', at: 0, pushed: 1, step: 1 }
  const all = [task({ needsHuman: ask, parked: { on: 'CO-9', need: 'access', at: 1, before: [] } }), task({ id: 'CO-2', needsHuman: ask })]
  const saved = new Map<string, Task>()
  const logged: string[] = []
  const store = {
    projects: async () => [], tasks: async () => all.map(t => saved.get(t.id) ?? t),
    updateTask: updater(id => saved.get(id) ?? all.find(t => t.id === id)!, (t, text) => { saved.set(t.id, t); if (text) logged.push(`${t.id}: ${text}`) }),
  }
  const sent: string[] = []
  await needsHumanTick(store as never, MIN, (async (t: Task) => { sent.push(t.id); return 1 }) as never)
  expect(saved.get('CO-1')!.needsHuman).toBeUndefined()
  expect(logged).toEqual(['CO-1: needs a person: over (1password-cli-unlock)'])
  expect(saved.get('CO-2')?.needsHuman ?? all[1]!.needsHuman).toEqual(ask)
  expect(sent).toEqual([])
})

// The engine runs on its own timer: what it records during this pass stays.
it('keeps a report recorded during the pass, and pushes no ask cleared meanwhile', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-needs-'))
  try {
    const store = createPmStore(dir)
    await store.setEnabled(true)
    const ask = { kind: 'login', at: 0, pushed: 0, step: 1 }
    const sent: string[] = []
    const run = (change: (t: Task) => Task) => needsHumanTick(store, 0, async (t) => { sent.push(t.id); return 1 },
      async (t) => { await store.updateTask(t.id, change, { by: 'worker claude opus', text: 'work: reported' }); return true })
    await store.saveTask(task({ needsHuman: ask }))
    await run(t => ({ ...t, step: { ...t.step!, proofs: { work: { report: 'Done' } } } }))
    const kept = (await store.task('CO-1'))!
    expect(kept.step!.proofs.work).toEqual({ report: 'Done' })
    expect(kept.log!.at(-1)!.text).toBe('work: reported')
    expect(kept.needsHuman).toMatchObject({ pushed: 1, told: true })
    expect(sent).toEqual(['CO-1'])

    await store.saveTask(task({ needsHuman: ask }))
    await run(t => ({ ...t, needsHuman: undefined }))
    expect((await store.task('CO-1'))!.needsHuman).toBeUndefined()
    expect(sent).toEqual(['CO-1'])
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})
