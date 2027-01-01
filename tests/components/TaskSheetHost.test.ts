// WHR-113: a task's sheet opens over the page the user is on (?task=ID on the
// current route), not on the board; closing leaves that page as it was. The
// board keeps its own sheet.
import { expect, it } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { getQuery } from 'h3'
import { useRouter } from '#app'
import ChatTaskCard from '~/components/ChatTaskCard.vue'
import TaskSheetHost from '~/components/TaskSheetHost.vue'
import { initialState } from '#shared/pm/steps'
import type { Card } from '#shared/pm/board'
import type { BoardSummary } from '#shared/pm/boardSummary'

const card: Card = {
  id: 'CO-4', project: 'CO', title: 'Fix login redirect', description: '', column: 'To do', phase: 'todo', step: '', holder: 'none',
  tags: [], links: [], log: [], plan: [], state: initialState(),
}
// Started, with a branch and no step naming a target: it goes to the project's working branch.
const branched: Card = { ...card, id: 'CO-5', title: 'Branched task', phase: 'working', branch: 'task/CO-5', state: { ...initialState(), started: true } }
// The board's summary (the project's working branch), and each card read on its own, archived ones too.
// heldBoard: the next board read waits for it, answering the base as it was when asked.
let base = 'v3', heldBoard: Promise<void> | null = null, boardAnswered = false
registerEndpoint('/api/pm/board', async (): Promise<Partial<BoardSummary>> => {
  const out = { cards: [], projects: [{ key: 'CO', base, name: 'Company', columns: [], types: [] }] }, hold = heldBoard
  if (hold) { heldBoard = null; await hold; boardAnswered = true }
  return out
})
const archivedCard: Card = { ...card, id: 'CO-7', title: 'Old login fix', phase: 'done', archived: 1 }
const slowCard: Card = { ...card, id: 'CO-8', title: 'Slow task' }
let heldCard: Promise<void> | null = null // card reads wait for it (a slow link)
const shownCard: Card = { ...card, id: 'CO-9', title: 'Before rename' } // on the page before its sheet opens
let shownReads = 0
registerEndpoint('/api/pm/archived', async (e): Promise<{ card: Card | null }> => {
  const id = getQuery(e).id
  if (id === shownCard.id) shownReads++
  if (heldCard) await heldCard
  return { card: [card, branched, archivedCard, slowCard, shownCard].find(c => c.id === id) ?? null }
})
const sheet = () => document.querySelector('[data-testid="task-sheet"]')

it('opens over the current page and closing returns to it', async () => {
  const w = await mountSuspended(TaskSheetHost, { route: '/settings?section=phone' })
  const router = useRouter()
  await openTaskSheet('CO-4')
  expect(router.currentRoute.value.fullPath).toBe('/settings?section=phone&task=CO-4')
  await expect.poll(sheet).not.toBeNull()
  expect(document.body.textContent).toContain('Fix login redirect')
  closeTaskSheet()
  await expect.poll(() => router.currentRoute.value.fullPath).toBe('/settings?section=phone')
  await expect.poll(sheet).toBeNull()
  // A linked or reloaded sheet (no entry of ours behind it): only ?task goes.
  await router.replace('/settings?section=phone&task=CO-4')
  await expect.poll(sheet).not.toBeNull()
  closeTaskSheet()
  await expect.poll(() => router.currentRoute.value.fullPath).toBe('/settings?section=phone')
  w.unmount()
})

it('leaves the board to its own sheet', async () => {
  const w = await mountSuspended(TaskSheetHost, { route: '/board?task=CO-4' })
  await new Promise(r => setTimeout(r, 50))
  expect(w.html()).not.toContain('task-sheet')
  expect(sheet()).toBeNull()
  w.unmount()
})

// WHR-230: a link to an archived task reads its card on its own, as any other.
it('opens an archived task from a link, with Unarchive', async () => {
  const w = await mountSuspended(TaskSheetHost, { route: '/settings?section=phone&task=CO-7' })
  await expect.poll(sheet).not.toBeNull()
  expect(document.body.textContent).toContain('Old login fix')
  expect(document.querySelector('[data-testid="task-unarchive"]')).not.toBeNull()
  closeTaskSheet()
  await expect.poll(sheet).toBeNull()
  w.unmount()
})

// A sheet opened off the board still knows the project's working branch.
it('shows the branch line with the project\'s working branch', async () => {
  const w = await mountSuspended(TaskSheetHost, { route: '/settings?task=CO-5' })
  await expect.poll(() => document.querySelector('[data-testid="branch-base"]')?.textContent).toBe('v3')
  expect(document.querySelector('[data-testid="branch-head"]')?.textContent).toBe('task/CO-5')
  closeTaskSheet()
  await expect.poll(sheet).toBeNull()
  w.unmount()
})

it('opens at once with skeletons while its card is read', async () => {
  let release!: () => void
  heldCard = new Promise((r) => { release = r })
  const w = await mountSuspended(TaskSheetHost, { route: '/settings?task=CO-8' })
  await expect.poll(() => document.querySelector('[data-testid="task-sheet-loading"]')).not.toBeNull()
  expect(sheet()).toBeNull()
  heldCard = null
  release()
  await expect.poll(() => document.body.textContent).toContain('Slow task')
  await expect.poll(sheet).not.toBeNull()
  closeTaskSheet()
  await expect.poll(sheet).toBeNull()
  w.unmount()
})

it('drops a board read answering after a newer one', async () => {
  let release!: () => void
  heldBoard = new Promise((r) => { release = r })
  boardAnswered = false
  const w = await mountSuspended(TaskSheetHost, { route: '/settings?task=CO-5' })
  await expect.poll(() => heldBoard).toBeNull()
  base = 'v4'
  taskChanged()
  const shown = () => document.querySelector('[data-testid="branch-base"]')?.textContent
  await expect.poll(shown).toBe('v4')
  release()
  await expect.poll(() => boardAnswered).toBe(true)
  await new Promise(r => setTimeout(r, 50))
  expect(shown()).toBe('v4')
  base = 'v3'
  closeTaskSheet()
  await expect.poll(sheet).toBeNull()
  w.unmount()
})

// A card on the page already holds the task, maybe an old answer of it.
it('reads the task again when its sheet opens over a card that shows it', async () => {
  const row = await mountSuspended(ChatTaskCard, { props: { id: 'CO-9' } })
  await expect.poll(() => row.text()).toContain('Before rename')
  const w = await mountSuspended(TaskSheetHost, { route: '/settings' })
  shownCard.title = 'After rename'
  shownReads = 0
  await openTaskSheet('CO-9')
  await expect.poll(sheet).not.toBeNull()
  await expect.poll(() => document.querySelector('[data-testid="sheet-title"]')?.textContent).toBe('After rename')
  expect(shownReads).toBe(1)
  closeTaskSheet()
  await expect.poll(sheet).toBeNull()
  w.unmount()
  row.unmount()
})
