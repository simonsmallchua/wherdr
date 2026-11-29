import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { archiveDone, board, cardById, unarchiveTask } from '../server/utils/pmBoard'
import { issueToken, runCommand } from '../server/utils/pmCoordinator'
import { updateProject } from '../server/utils/pmProject'
import { toHandle } from '../shared/pm/board'
import { common, wherdr } from '../shared/pm/examples'
import { taskHistory } from '../shared/pm/history'
import { initialState, planSteps } from '../shared/pm/steps'
import type { CoreAdminDeps } from '../server/utils/coreCreate'

const DAY = 86_400_000
let dir = '', store: ReturnType<typeof createPmStore>

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-archive-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await store.saveTemplate(common)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [
    { key: 'CO', name: 'Company', machine: '', path: '/src/co', template: 'common', addedAt: 1 },
  ] }))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

// A task done `daysAgo` days ago (its done mark), or still working.
async function task(title: string, daysAgo?: number) {
  const t = await store.addTask({ project: 'CO', title, type: 'study' })
  if (daysAgo === undefined) return t
  const at = Date.now() - daysAgo * DAY
  const done = { ...t, state: 'working' as const, step: { at: 0, started: true, done: true, proofs: {}, rounds: {} } }
  await store.saveTask(done)
  // The store marks the write now: the done mark goes back in time.
  const saved = (await store.task(t.id))!
  await fs.writeFile(path.join(store.files.tasks, `${t.id}.json`), JSON.stringify({ ...saved, marks: [{ at, step: 0, done: true }] }))
  return saved
}

describe('auto-archive', () => {
  it('archives a task done for longer than the delay, logs it, and takes it off the board', async () => {
    const old = await task('Old', 8), recent = await task('Recent', 2), open = await task('Open')
    await archiveDone(store)
    expect((await store.task(old.id))!.archived).toBeTypeOf('number')
    expect((await store.task(old.id))!.log!.at(-1)!.text).toBe('archived after 7 days done')
    expect((await store.task(recent.id))!.archived).toBeUndefined()
    expect((await store.task(open.id))!.archived).toBeUndefined()
    const b = await board(store)
    expect(b.cards.map(c => c.id)).toEqual([open.id, recent.id])
    expect(b.archived).toEqual({ CO: 1 })
    // A link to it still finds its card.
    expect((await cardById(store, [], old.id)).card).toMatchObject({ id: old.id, archived: expect.any(Number) })
  })

  it('keeps a feature\'s done sub-task until the feature is closed', async () => {
    const sub = await task('Sub', 8), feature = await store.addTask({ project: 'CO', title: 'Feature', type: 'study' })
    await store.saveTask({ ...feature, kind: 'feature' })
    await store.saveTask({ ...(await store.task(sub.id))!, feature: feature.id })
    await archiveDone(store)
    expect((await store.task(sub.id))!.archived).toBeUndefined()
    await store.saveTask({ ...(await store.task(feature.id))!, closed: { at: 1, by: 'coordinator' } })
    await archiveDone(store)
    expect((await store.task(sub.id))!.archived).toBeTypeOf('number')
  })

  it('lists done tasks newest done first', async () => {
    const older = await task('Older', 3), newer = await task('Newer', 1)
    expect((await board(store)).cards.map(c => c.id)).toEqual([newer.id, older.id])
  })

  it('Never keeps done tasks; a shorter delay archives at once', async () => {
    const t = await task('Done', 40)
    await updateProject(store, 'CO', { archiveAfter: 0 })
    await archiveDone(store)
    expect((await store.task(t.id))!.archived).toBeUndefined()
    await updateProject(store, 'CO', { archiveAfter: 30 })
    expect((await store.task(t.id))!.log!.at(-1)!.text).toBe('archived after 30 days done')
    await expect(updateProject(store, 'CO', { archiveAfter: 5 })).rejects.toThrow('archiveAfter')
  })

  it('unarchive brings it back to Done, and its delay runs again from then', async () => {
    const t = await task('Done', 8)
    await archiveDone(store)
    await unarchiveTask(store, t.id)
    await archiveDone(store)
    expect((await store.task(t.id))!.archived).toBeUndefined()
    expect((await board(store)).cards.find(c => c.id === t.id)?.phase).toBe('done')
    await expect(unarchiveTask(store, t.id)).rejects.toThrow('not archived')
  })
})

it('keeps the board and pending review readable beside a legacy stopped archive', async () => {
  await store.saveWorkflow('CO', wherdr)
  const old = await store.addTask({ project: 'CO', title: 'Earlier change', type: 'visual' })
  const pending = await store.addTask({ project: 'CO', title: 'Pending review', type: 'visual' })
  const plan = planSteps(wherdr, pending)
  const archiveLog = { at: old.createdAt, by: 'user', text: 'archived; its worktree goes, its branch stays' }
  const oldLink = { label: 'Notes', url: 'https://example.com/notes' }
  // The old Stop → Archive write had no step state to spread. It reached Done
  // immediately, and stayed on the board until its separate auto-archive delay.
  await fs.writeFile(path.join(store.files.tasks, `${old.id}.json`), JSON.stringify({
    ...old, state: 'working', step: { done: true, abandoned: true }, log: [archiveLog], links: [oldLink],
  }))
  const pr = 'https://github.com/example/demo/pull/1'
  await store.saveTask({ ...pending, state: 'working', step: {
    ...initialState(), at: plan.findIndex(p => p.id === 'merge'), started: true,
    yourTurn: { reason: 'user', badge: 'Look at the screenshots, then merge' }, proofs: { pr: { link: pr } },
  } })

  const { cards } = await board(store)
  expect(cards.find(c => c.id === old.id)).toMatchObject({
    phase: 'done', state: { done: true, abandoned: true }, links: [oldLink], log: [archiveLog],
    plan: expect.arrayContaining([expect.objectContaining({ id: 'review' })]),
  })
  expect(cards.find(c => c.id === pending.id)?.links).toEqual([{ label: 'PR', url: pr }])
  expect(toHandle(cards)).toMatchObject([{ id: pending.id, title: pending.title, label: 'Accept' }])

  const card = (await cardById(store, [], old.id)).card!
  expect(card.links).toEqual([oldLink])
  expect(taskHistory(card.log, card.plan, card.state, true)).toEqual([{ at: archiveLog.at, who: 'user', label: '', text: archiveLog.text }])
})

it('pm list leaves archived tasks out; --archived lists only them', async () => {
  const old = await task('Old', 8), open = await task('Open')
  await archiveDone(store)
  const token = await issueToken(store, 'CO')
  const list = async (argv: string[]) => ((await runCommand({ store, machines: () => [] } as unknown as CoreAdminDeps & { store: typeof store }, token, { argv })) as { tasks: { id: string }[] }).tasks.map(x => x.id)
  expect(await list(['list'])).toEqual([open.id])
  expect(await list(['list', '--archived'])).toEqual([old.id])
})
