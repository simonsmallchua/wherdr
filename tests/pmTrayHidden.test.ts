import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chooseLevel, coordinatorTarget, defaultNotifications, type NotificationSettings } from '../shared/notificationRules'
import { decisionOccurrence } from '../shared/pm/decisions'
import type { Task } from '../shared/pm/run'

let policy: NotificationSettings
vi.mock('../server/utils/settings', async original => ({
  ...await original<typeof import('../server/utils/settings')>(),
  loadSettings: async () => ({ notificationRules: JSON.stringify(policy) }),
}))

import { createPmStore, type PmStore } from '../server/utils/pmStore'
import { decisions, trayDecisionOccurrences, trayDecisions } from '../server/utils/pmDecisions'
import { createTrayResolver } from '../server/utils/pushTrayPolicy'

let dir: string, store: PmStore, question: Task, permission: Task, keys: string[]
// A new resolver per request, as the endpoint does.
const ask = async () => {
  const resolve = createTrayResolver({
    core: () => undefined, prompt: async () => undefined, finishedOccurrence: () => false,
    decisions: () => store.trayRead(trayDecisions), decisionOccurrences: () => store.trayRead(trayDecisionOccurrences),
    task: async () => null, wakes: async () => [],
  })
  return { group: await resolve({ kind: 'decisions' }), each: await Promise.all(keys.map(key => resolve({ kind: 'decision', key }))) }
}
const active = { state: 'active' }, resolved = { state: 'resolved' }, unknown = { state: 'unknown' }

beforeEach(async () => {
  policy = defaultNotifications()
  dir = await mkdtemp(join(tmpdir(), 'pm-tray-hidden-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'GH', name: 'GitHub', machine: '', path: '/src/gh', template: 'github', addedAt: 1 }] }))
  const add = (title: string) => store.addTask({ project: 'GH', title, type: 'simple' })
  question = await store.saveTask({ ...await add('Choose a port'), state: 'waiting', waitKind: 'question', waiting: 'Which port?', waitAt: 1 })
  permission = await store.saveTask({ ...await add('Run checks'), state: 'waiting', waitKind: 'permission', waiting: 'Approve Bash: npm test', waitAt: 1 })
  const open = await decisions(store)
  keys = [question, permission].map(t => decisionOccurrence(open.find(d => d.task === t.id)!))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

it.each([
  ['held back for now', async () => { await store.saveTask({ ...permission, waitAt: Date.now() }) }],
  ['of a type switched off', async () => { Object.assign(policy.default, chooseLevel('custom', ['review'])) }],
  ['of a muted project', async () => {
    policy.exceptions.push({ kind: 'coordinator', machine: '', id: coordinatorTarget('GH'), label: 'GH coordinator', ...chooseLevel('none'), subagents: false, until: null })
  }],
])('still counts a decision %s', async (_name, hide) => {
  await hide()
  const { group, each } = await ask()
  expect(group).toMatchObject({ state: 'summary', count: 2, members: expect.arrayContaining(keys) })
  expect(each).toEqual([active, active])
})

it('cannot tell while projects are off, and counts the same decisions once they are on again', async () => {
  const before = await ask()
  await store.setEnabled(false)
  expect(await ask()).toEqual({ group: unknown, each: [unknown, unknown] })
  await store.setEnabled(true)
  expect(await ask()).toEqual(before)
})

it('cannot tell when a task cannot be read', async () => {
  store = createPmStore(dir) // nothing cached
  await writeFile(join(store.files.tasks, `${question.id}.json`), '{')
  expect(await ask()).toEqual({ group: unknown, each: [unknown, unknown] })
})

it('drops a decision once it is settled, even one hidden before', async () => {
  Object.assign(policy.default, chooseLevel('none'))
  const settle = (t: Task) => store.saveTask({ ...t, state: 'working', waitKind: undefined, waiting: undefined })
  await settle(question)
  expect(await ask()).toMatchObject({ group: { state: 'summary', count: 1, members: [keys[1]] }, each: [resolved, active] })
  await settle(permission)
  expect(await ask()).toMatchObject({ group: { state: 'summary', count: 0 }, each: [resolved, resolved] })
})
