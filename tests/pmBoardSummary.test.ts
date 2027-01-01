// The board's summary view (GET /api/pm/board?view=summary&projects=A,B): the same cards as the full
// board, in its order, filtered by project and by active or done cards, without a sheet's heavy fields.
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const dir = vi.hoisted(() => {
  const d = `${process.env.TMPDIR || '/tmp'}/pm-summary-${process.pid}`
  process.env.DATA_DIR = d
  return d
})
const open = vi.hoisted(() => ({ store: undefined as unknown }))
vi.mock('../server/utils/pmStore', async importOriginal => ({ ...await importOriginal<typeof import('../server/utils/pmStore')>(), pmStore: () => open.store }))
vi.mock('../server/utils/coreAdminDeps', () => ({ coreAdminDeps: () => ({ machines: () => [] }) }))

const { createPmStore } = await import('../server/utils/pmStore')
const { board, prStatus, waitingForTask } = await import('../server/utils/pmBoard')
import { SUMMARY_MAX_PROJECTS, parseBoardQuery, summaryCard, summaryOf, type BoardSummary } from '../shared/pm/boardSummary'
import { cardOf, type Board } from '../shared/pm/board'
import { initialState, planSteps } from '../shared/pm/steps'
import { company } from '../shared/pm/examples'

const store = createPmStore(path.join(dir, 'board'))
// Three invented projects, each with a task to do, one working, one done and one archived.
beforeAll(async () => {
  open.store = store
  await store.setEnabled(true)
  await store.saveTemplate(company)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: ['WEB', 'API', 'OPS'].map(key => ({ key, name: key, machine: '', path: `/src/${key.toLowerCase()}`, template: 'company', addedAt: 1 })) }))
  const step = (s: object) => ({ at: 1, started: true, since: 1, proofs: {}, rounds: {}, ...s })
  for (const project of ['WEB', 'API', 'OPS']) {
    for (const [i, kind] of ['todo', 'working', 'done', 'archived'].entries()) {
      const t = await store.addTask({ project, title: `${kind} in ${project}`, type: 'feature', description: 'A long description only the sheet shows.' })
      const done = { state: 'working' as const, step: step({ at: 6, done: true, merged: true }) }
      await store.saveTask({ ...t, createdAt: 1_700_000_000_000 + i,
        ...(kind === 'working' ? { state: 'working', step: step({ at: 1 }), links: [{ label: 'PR', url: 'https://example.com/org/repo/pull/412' }] } : {}),
        ...(kind === 'done' ? done : {}),
        ...(kind === 'archived' ? { ...done, archived: 5000 } : {}) })
    }
  }
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const route = async () => {
  vi.stubGlobal('defineApi', (h: unknown) => h)
  vi.stubGlobal('getQuery', (e: { query: Record<string, unknown> }) => e.query)
  const handler = (await import('../server/api/pm/board.get')).default as unknown as (e: { query: Record<string, unknown> }) => Promise<unknown>
  return async (query: Record<string, unknown> = {}) => handler({ query })
}
const ids = (cards: { id: string }[]) => cards.map(c => c.id)

it('returns only tasks this completion unblocks across projects', async () => {
  const tasks = await store.tasks()
  const result = await waitingForTask({ tasks: async () => tasks.map(t => {
    if (t.id === 'WEB-1') return { ...t, after: 'API-2, OPS-3' }
    if (t.id === 'OPS-1') return { ...t, after: 'API-2, WEB-1' }
    if (t.id === 'WEB-2') return { ...t, mergeAfter: 'API-2' }
    return t
  }) }, 'API-2')
  expect(result).toEqual({ start: ['WEB-1'], merge: ['WEB-2'] })
})

it('returns just the named PR status, even when another project has the same PR number', async () => {
  const result = await prStatus(store, 'api#412')
  expect(result).toMatchObject({ task: 'API-2', title: 'PR API#412', lines: ['API-2 · working in API'] })
  expect(result).not.toHaveProperty('plan')
  expect(await prStatus(store, 'API#41')).toBeNull()
  expect(await prStatus(store, 'API#.*')).toBeNull()
})

describe('the query', () => {
  const refused = (q: Record<string, unknown>) => (parseBoardQuery(q) as { refused?: string }).refused

  it('keeps the full board for no query, and for view=full', () => {
    expect(parseBoardQuery({})).toEqual({ view: 'full' })
    expect(parseBoardQuery({ view: 'full' })).toEqual({ view: 'full' })
    expect(parseBoardQuery({ other: 'x' })).toEqual({ view: 'full' }) // any other parameter is ignored there, as ever
  })

  it('reads the summary and the project keys, once each, any case', () => {
    expect(parseBoardQuery({ view: 'summary' })).toEqual({ view: 'summary' })
    expect(parseBoardQuery({ view: 'summary', projects: 'web' })).toEqual({ view: 'summary', projects: ['WEB'] })
    expect(parseBoardQuery({ view: 'summary', projects: 'WEB, api,WEB' })).toEqual({ view: 'summary', projects: ['WEB', 'API'] })
    expect(parseBoardQuery({ view: 'summary', cards: 'active', projects: 'WEB' })).toEqual({ view: 'summary', projects: ['WEB'], cards: 'active' })
  })

  it('refuses what it cannot read, so a typo never reads as no filter', () => {
    expect(refused({ view: 'sumary' })).toBe('view: summary or full')
    expect(refused({ view: ['summary', 'full'] })).toBe('view: summary or full')
    expect(refused({ view: '' })).toBe('view: summary or full')
    expect(refused({ projects: 'WEB' })).toMatch(/only with view=summary/) // the full board has no filter
    expect(refused({ view: 'full', projects: 'WEB' })).toMatch(/only with view=summary/)
    expect(refused({ view: 'summary', project: 'WEB' })).toBe('Unknown parameter: project')
    expect(refused({ view: 'summary', cards: 'all' })).toBe('cards: active or done')
    expect(refused({ view: 'summary', projects: '' })).toMatch(/comma-separated project keys/)
    expect(refused({ view: 'summary', projects: 'WEB,' })).toMatch(/comma-separated project keys/)
    expect(refused({ view: 'summary', projects: 'WEB;API' })).toMatch(/comma-separated project keys/)
    expect(refused({ view: 'summary', projects: '../x' })).toMatch(/comma-separated project keys/)
    expect(refused({ view: 'summary', projects: ['WEB', 'API'] })).toBe('projects: one comma-separated list')
    const many = Array.from({ length: SUMMARY_MAX_PROJECTS + 1 }, (_, i) => `P${i}`).join(',')
    expect(refused({ view: 'summary', projects: many })).toBe(`projects: at most ${SUMMARY_MAX_PROJECTS}`)
  })
})

it('lists the full board\'s cards of the named projects, in the board\'s order, lighter', async () => {
  const call = await route()
  const full = await board(store)
  const only = (keys: string[]) => full.cards.filter(c => keys.includes(c.project))
  for (const keys of [['API'], ['WEB', 'OPS'], ['WEB', 'API', 'OPS']]) {
    const got = (await call({ view: 'summary', projects: keys.join(',') })) as BoardSummary
    expect(ids(got.cards), keys.join()).toEqual(ids(only(keys)))
    expect(got.cards).toEqual(only(keys).map(c => summaryCard(c)))
    expect(got.archived).toEqual(Object.fromEntries(keys.map(k => [k, 1])))
  }
  expect(full.cards[0]).toHaveProperty('description')
  expect(((await call({ view: 'summary' })) as BoardSummary).cards[0]).not.toHaveProperty('description')
})

it('answers no query and view=full with the board it always gave', async () => {
  const call = await route()
  vi.useFakeTimers({ toFake: ['Date'] }) // the full card's times are read against the clock
  vi.setSystemTime(Date.now())
  const legacy = (await call({})) as Board
  expect(legacy).toEqual(await board(store))
  expect(await call({ view: 'full' })).toEqual(legacy)
  expect(await call({ cacheBust: '1' })).toEqual(legacy)
  expect(legacy).not.toHaveProperty('v')
})

it('splits the cards: the active view has no done card, the done view only the done ones still on the board', async () => {
  const call = await route()
  const all = ((await call({ view: 'summary' })) as BoardSummary).cards
  const active = (await call({ view: 'summary', cards: 'active' })) as BoardSummary
  const done = (await call({ view: 'summary', cards: 'done' })) as BoardSummary
  expect(active.cards.length).toBeGreaterThan(0)
  expect(active.cards.filter(c => c.phase === 'done')).toEqual([])
  expect(done.cards.map(c => c.phase)).toEqual(['done', 'done', 'done'])
  expect(ids([...active.cards, ...done.cards])).toEqual(ids(all))
  expect(active.archived).toEqual({ WEB: 1, API: 1, OPS: 1 }) // archived tasks only counted
})

it('keeps a done card under 1 KB however long its log, reports and description', () => {
  const long = 'x'.repeat(2000)
  const s = summaryOf({ projects: [], cards: Array.from({ length: 50 }, (_, i) => cardOf(
    { id: `WEB-${i}`, project: 'WEB', title: `Task ${i}`, description: long, type: 'feature', state: 'working', createdAt: 1,
      step: { ...initialState(), started: true, at: 1, done: true, since: 2 },
      log: Array.from({ length: 45 }, (_, j) => ({ at: j, by: 'worker', text: long })),
      workReports: [{ at: 1, step: 'work', text: long }, { at: 2, step: 'work', text: long }] as never,
      report: { at: 3, text: `${long}\n${long}`, shots: [], block: false } },
    planSteps(company, { type: 'feature' }), [])) }, 0)
  expect(s.cards).toHaveLength(50)
  expect(JSON.stringify(s).length).toBeLessThan(50 * 1024)
})
