// WHR-294: Home's Tasks to review card counts what waits for the user on the
// home tab's projects; a tap opens the review sheet, one task at a time: Approve
// (Accept, the next one shows), Reject (a note and screenshots back to the worker),
// the others' own answers, previous and next (a task passed over stays), the keys,
// All done after the last; its filter follows the group tab by default.
import { afterEach, expect, it, vi } from 'vitest'
import { createError, readBody } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'
import ReviewCard from '~/components/ReviewCard.vue'
import MenuSheet from '~/components/MenuSheet.vue'
import ReviewSheet from '~/components/ReviewSheet.vue'
import { reviewOpen, showReview } from '~/composables/useReview'
import { lightboxSrc, menuState } from '~/composables/useUi'
import { taskSheetTick } from '~/composables/useTaskSheet'
import { setToaster } from '~/composables/useHerdr'
import { toHandle, type Board, type Card } from '#shared/pm/board'
import { summaryOf } from '#shared/pm/boardSummary'

// Home's card, and the sheet as app.vue shows it.
const Home = defineComponent({ setup: () => () => [h(ReviewCard), reviewOpen.value ? h(ReviewSheet, { onClosed: () => showReview(false) }) : null] })

const plan = [{ id: 'work', holder: 'worker', ends: 'report' }, { id: 'review', holder: 'reviewer', ends: 'verdict' }, { id: 'merge', holder: 'user', ends: 'user', action: { kind: 'github.merge' } }]
const card = (id: string, project: string, over: Partial<Card> = {}): Card => ({
  id, shown: id, project, title: `Task ${id}`, description: '', column: 'Merge', phase: 'your-turn', holder: 'user', tags: [], log: [],
  links: [{ label: 'PR', url: `https://example.com/o/r/pull/${id.length}` }], plan: plan as Card['plan'], yourTurn: 'Merge', userLabel: 'Accept', tldr: `What ${id} changes.`,
  state: { at: 2, started: true, proofs: {}, rounds: { review: 1 }, yourTurn: { reason: 'user', badge: 'Merge' }, shots: { work: [{ file: 'aaaaaaaaaaaa.png', phase: 'after', at: 1 }] } },
  ...over,
})
let cards: Card[] = []
const accepted: string[] = []
// The list reads the summary only; the task on screen reads its whole card on its own.
const boardAsked: string[] = [], cardAsked: string[] = []
// Answers a card read in its place (a slow or failed one), once.
let cardReply: ((id: string) => unknown) | undefined
registerEndpoint('/api/pm/board', (e) => {
  boardAsked.push(e.path.split('?')[1] ?? '')
  return summaryOf({ projects: [{ key: 'home', name: 'Home', columns: [], types: [] }, { key: 'work', name: 'Work', columns: [], types: [] }], cards } as unknown as Board, Date.now())
})
registerEndpoint('/api/pm/archived', (e) => {
  const id = new URL(e.path, 'http://test').searchParams.get('id')!
  cardAsked.push(id)
  const reply = cardReply
  cardReply = undefined
  return reply ? reply(id) : { card: cards.find(c => c.id === id) ?? null }
})
registerEndpoint('/api/pm/handle', () => toHandle(cards))
registerEndpoint('/api/pm/step-user', { method: 'POST', handler: async (e) => {
  const { id } = await readBody(e) as { id: string }
  if (id === 'HO-X') throw createError({ statusCode: 409, statusMessage: 'The PR has conflicts' })
  if (id === 'HO-R') return { task: { id, step: { yourTurn: { reason: 'action', badge: 'Merge refused: conflict' } } } }
  accepted.push(id)
  cards = cards.filter(c => c.id !== id)
  return { task: { id } }
} })
const hid: Record<string, unknown>[] = []
registerEndpoint('/api/pm/review-hide', { method: 'POST', handler: async (e) => {
  const b = await readBody(e) as { id: string, until?: number, dismiss?: boolean, show?: boolean }
  hid.push(b)
  cards = cards.map(c => (c.id !== b.id ? c : b.show ? { ...c, hidden: undefined } : { ...c, hidden: b.dismiss ? { kind: 'dismissed' as const } : { kind: 'snoozed' as const, until: b.until! } }))
  return { ok: true }
} })
let sentBack: unknown
registerEndpoint('/api/pm/step-back', { method: 'POST', handler: async (e) => { sentBack = await readBody(e); return { task: {} } } })
afterEach(() => { menuState.open = false; hid.length = 0; boardAsked.length = 0; cardAsked.length = 0; cardReply = undefined; reviewOpen.value = false; accepted.length = 0 })

const sheet = () => document.querySelector('[data-testid="review-sheet"]')
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
// The task on screen, once its whole card is read (data-kind).
const shown = () => sheet()?.querySelector('[data-testid="review-item"][data-kind]')?.getAttribute('data-task') ?? (q('review-done') ? 'done' : null)
const progress = () => q('review-progress')?.textContent

it('counts what waits on Home and reviews it one by one: Approve, Reject, the others\' own answers, previous, next and the keys', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home', { tldr: undefined, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'user', badge: 'Merge' } } }),
    card('HO-3', 'home', { yourTurn: 'Merge refused: conflict', state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge: 'Merge refused: conflict' } } })]
  const w = await mountSuspended(Home)
  await expect.poll(() => w.find('[data-testid="review-count"]').exists() && w.find('[data-testid="review-count"]').text()).toBe('3')
  // The card names them: each id as its project's key badge.
  expect(w.findAll('[data-testid="review-ids"] [data-testid="project-badge"]').map(b => b.text())).toEqual(['HO-1', 'HO-2', 'HO-3'])
  await w.find('[data-testid="review-open"]').trigger('click')
  await expect.poll(shown).toBe('HO-1')
  // A task to approve: TL;DR, its screenshots, its PR and the verdict in one line.
  expect(sheet()!.querySelector('[data-testid="todo-tldr"]')?.textContent).toContain('What HO-1 changes.')
  expect(sheet()!.querySelectorAll('[data-testid="shot"]').length).toBe(1)
  expect([q('review-pr')?.textContent, q('review-verdict')?.textContent]).toEqual(['PR #4', 'Review passed, 1 send-back'])
  expect([progress(), q('review-skip')]).toEqual(['1 of 3', null]) // the arrows move on, no Skip

  q('review-next')!.click() // passed over, it stays
  await expect.poll(shown).toBe('HO-2')
  expect(q('shot')).toBeNull() // no screenshots
  q('review-prev')!.click()
  await expect.poll(shown).toBe('HO-1')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await expect.poll(shown).toBe('HO-2')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) // A: approve
  await expect.poll(shown).toBe('HO-3') // it leaves the list, the next one shows
  expect(accepted).toEqual(['HO-2'])
  expect(progress()).toBe('2 of 2')
  // The screenshot viewer open over it keeps its keys: no next, no approve behind it.
  lightboxSrc.value = '/shot.png'
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
  await new Promise(r => setTimeout(r, 50))
  expect([shown(), accepted.length]).toEqual(['HO-3', 1])
  lightboxSrc.value = null
  // Anything else that waits shows its To do answers: a failed merge, Try again.
  expect([q('review-approve'), !!q('task-todo'), q('review-answer')?.textContent]).toEqual([null, true, 'Open the task'])
  q('review-retry')!.click()
  await expect.poll(shown).toBe('done') // answered, read again: it left Your turn
  expect(accepted).toEqual(['HO-2', 'HO-3'])
  expect(q('review-done')!.textContent).toContain('1 passed over, still in the list.')
  q('review-restart')!.click()
  await expect.poll(shown).toBe('HO-1')

  // R: Reject, with a note and the screenshots that are wrong, back to its worker.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))
  await expect.poll(() => !!q('review-reject')).toBe(true)
  const field = q('review-reject-note')!
  const note = (field.tagName === 'TEXTAREA' ? field : field.querySelector('textarea')!) as HTMLTextAreaElement
  note.value = 'The toggle is cut off'
  note.dispatchEvent(new Event('input'))
  q('task-report-shot')!.click()
  await expect.poll(() => q('review-reject-send')?.hasAttribute('disabled')).toBe(false)
  q('review-reject-send')!.click()
  await expect.poll(shown).toBe('done')
  expect(sentBack).toEqual({ id: 'HO-1', note: 'The toggle is cut off', shots: ['aaaaaaaaaaaa.png'] })
  expect(q('review-done')!.textContent).toContain('The engine takes over')
  w.unmount()
})

it('shows what to review below the TL;DR of a task to approve, once: one PR link, no screenshots chip above the gallery', async () => {
  const preview = 'https://example.com/preview/4'
  cards = [
    card('HO-1', 'home', { links: [{ label: 'PR', url: 'https://example.com/o/r/pull/4' }, { label: 'Preview', url: preview }] }),
    card('HO-2', 'home', { yourTurn: 'Read the notes, then pick', userLabel: 'Pick', links: [{ label: 'Notes', url: 'https://example.com/notes' }], plan: [plan[0], { id: 'pick', holder: 'user', ends: 'user' }] as Card['plan'], state: { at: 1, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'user', badge: 'Read the notes, then pick' } } }),
  ]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  const blocks = () => [...sheet()!.querySelectorAll('[data-testid="task-review"]')]
  const labels = () => [...blocks()[0]!.querySelectorAll('.tr-label')].map(l => l.textContent)
  expect(labels()).toEqual(['Preview'])
  expect(sheet()!.querySelectorAll('a[href="https://example.com/o/r/pull/4"]')).toHaveLength(1)
  expect(q('todo-tldr')!.compareDocumentPosition(blocks()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(blocks()[0]!.compareDocumentPosition(q('task-shots')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  // Another step of the user's: TaskTodo's, under its line.
  expect(labels()).toEqual(['Notes'])
  expect(q('task-badge')!.compareDocumentPosition(blocks()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  w.unmount()
})

it('leaves the keys to a window open over it: no next task and no approval behind a file', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  const over = document.createElement('div')
  over.setAttribute('role', 'dialog')
  document.body.append(over)
  for (const key of ['ArrowRight', 'a']) over.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  await nextTick() // a key that acted would have moved the sheet by now
  expect([shown(), accepted.length]).toEqual(['HO-1', 0])
  over.remove()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await expect.poll(shown).toBe('HO-2')
  w.unmount()
})

it('shows what to review on an agent\'s question too: its report\'s address and its screenshots chip, no gallery there', async () => {
  cards = [card('HO-1', 'home', { yourTurn: 'Which port?', asks: { kind: 'question', text: 'Which port?' }, links: [], workReports: [{ at: 1, text: 'Ready on https://preview.example.test/home' }] as Card['workReports'] })]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  expect(q('review-question')).not.toBeNull()
  expect(q('task-shots')).toBeNull()
  const rows = [...sheet()!.querySelectorAll('[data-testid="task-review-row"]')].map(r => [r.getAttribute('data-kind'), r.querySelector('.tr-label')!.textContent])
  expect(rows).toEqual([['shots', 'Screenshots (1)'], ['url', 'preview.example.test/home']])
  w.unmount()
})

const chips = () => [...document.querySelectorAll('[data-testid="review-chip"]')].map(c => [c.querySelector('[data-testid="project-badge"]')?.textContent ?? '', c.querySelector('[data-testid="review-chip-n"]')?.textContent, c.getAttribute('aria-checked')])

it('opens on All with a chip per project that has items, counts on each, and a tap filters', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home'), card('WK-1', 'work'), card('OT-1', 'other', { yourTurn: undefined })]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  // All N first, then the projects that have items (not Other: nothing waits there), the selected one on.
  expect(chips()).toEqual([['', '3', 'true'], ['home', '2', 'false'], ['work', '1', 'false']])
  expect(q('review-filter')!.querySelector('[data-testid="review-chip"]')!.textContent).toContain('All')
  expect(progress()).toBe('1 of 3')
  ;[...document.querySelectorAll<HTMLElement>('[data-testid="review-chip"]')][2]!.click()
  await expect.poll(shown).toBe('WK-1')
  expect([progress(), chips().map(c => c[2])]).toEqual(['1 of 1', ['false', 'false', 'true']])
  w.unmount()
  // Closed and opened again: All, the earlier pick is never kept.
  const again = await mountSuspended(Home)
  reviewOpen.value = true
  await expect.poll(() => chips().map(c => c[2])).toEqual(['true', 'false', 'false'])
  expect(progress()).toBe('1 of 3')
  again.unmount()
})

it('opened for a project it starts on that chip, All one tap away; a project with nothing waiting shows All', async () => {
  cards = [card('HO-1', 'home'), card('WK-1', 'work'), card('WK-2', 'work')]
  showReview(true, 'work')
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('WK-1')
  expect([progress(), chips().map(c => c[2])]).toEqual(['1 of 2', ['false', 'false', 'true']])
  ;[...document.querySelectorAll<HTMLElement>('[data-testid="review-chip"]')][0]!.click()
  await expect.poll(progress).toBe('1 of 3')
  w.unmount()
  showReview(false)
  showReview(true, 'ghost')
  const ghost = await mountSuspended(Home)
  await expect.poll(() => chips().length).toBe(3)
  expect(chips()[0]![2]).toBe('true')
  ghost.unmount()
})

it('confirms Approve, then slides to the next task; a failure stays put; reduced motion fades', async () => {
  cards = [card('HO-1', 'home'), card('HO-X', 'home'), card('HO-3', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  expect(q('review-stage')!.dataset.motion).toBe('slide')
  q('review-approve')!.click()
  // Approved on its button, the same task still there, then the next one.
  await expect.poll(() => q('review-approve')?.textContent).toBe('Approved')
  expect([shown(), progress()]).toEqual(['HO-1', '1 of 3'])
  await expect.poll(shown).toBe('HO-X')
  expect([progress(), q('review-approve')?.textContent]).toEqual(['1 of 2', 'Approve'])
  q('review-approve')!.click() // refused by the server: the error, the same task, no confirmation
  await expect.poll(() => !!q('review-error')).toBe(true)
  await new Promise(r => setTimeout(r, 500))
  expect([shown(), q('review-approve')?.textContent]).toEqual(['HO-X', 'Approve'])
  w.unmount()

  const mm = vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: query.includes('reduced-motion'), media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList)
  try {
    const r = await mountSuspended(Home)
    await expect.poll(() => q('review-stage')?.dataset.motion).toBe('fade')
    r.unmount()
  } finally { mm.mockRestore() }
})

it('keeps its order while open: a new task goes at the end, the one on screen stays, handled elsewhere with a muted line', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home'), card('HO-3', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  // A task ready meanwhile, first on the board: appended, the task on screen stays.
  cards = [card('HO-0', 'home'), ...cards]
  taskSheetTick.value++
  await expect.poll(progress).toBe('2 of 4')
  expect(shown()).toBe('HO-2')
  // A screenshot opened and closed: the same task.
  lightboxSrc.value = '/shot.png'
  lightboxSrc.value = null
  taskSheetTick.value++
  await new Promise(r => setTimeout(r, 50))
  expect([shown(), progress()]).toEqual(['HO-2', '2 of 4'])
  // Merged elsewhere: it stays with what happened; another one just drops out.
  cards = cards.filter(c => c.id !== 'HO-3').map(c => (c.id === 'HO-2' ? { ...c, yourTurn: undefined, state: { ...c.state!, done: true } } : c))
  taskSheetTick.value++
  await expect.poll(() => q('review-gone')?.textContent).toBe('Handled elsewhere: done')
  expect([shown(), progress(), q('review-approve')]).toEqual(['HO-2', '2 of 3', null])
  q('review-next')!.click() // moved on: it leaves the list
  await expect.poll(shown).toBe('HO-0')
  expect([progress(), q('review-gone')]).toEqual(['2 of 2', null])
  // A merge refused here, then handled elsewhere: still kept, with its line.
  cards = [...cards, card('HO-R', 'home')]
  taskSheetTick.value++
  await expect.poll(progress).toBe('2 of 3')
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-R')
  q('review-approve')!.click()
  await expect.poll(() => !!q('review-refused')).toBe(true)
  cards = cards.filter(c => c.id !== 'HO-R')
  taskSheetTick.value++
  await expect.poll(() => q('review-gone')?.textContent).toBe('Handled elsewhere: removed from the board')
  expect(shown()).toBe('HO-R')
  w.unmount()
  // Closed and opened again: the board's order.
  const again = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-0')
  expect(progress()).toBe('1 of 2')
  again.unmount()
})

it('asks the agent to fix a blocked merge: it leaves at once, and comes back on the agent\'s question', async () => {
  const conflict = 'Merge: The PR conflicts with its target branch'
  const blocked = (badge: string) => card('HO-F', 'home', { yourTurn: badge, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge, error: badge } } })
  cards = [blocked(conflict), card('HO-2', 'home')]
  const asked: string[] = []
  registerEndpoint('/api/pm/agent-fix', { method: 'POST', handler: async (e) => { asked.push((await readBody(e) as { id: string }).id); return { task: {} } } })
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-F')
  // Ask the agent to fix it first; Try again stays, secondary.
  expect(q('todo-fix')?.textContent).toBe('Ask the agent to fix it')
  expect(q('review-retry')?.className).not.toContain('bg-primary')
  q('todo-fix')!.click()
  await expect.poll(() => q('review-fixing')?.textContent).toBe('The agent is fixing it')
  await expect.poll(shown, { timeout: 3000 }).toBe('HO-2') // off the list, even before the board says so
  expect([asked, progress()]).toEqual([['HO-F'], '1 of 1'])
  // The agent asks a question: its badge changed, back at the end of the list.
  cards = [{ ...blocked(conflict), yourTurn: 'Its agent asks a question' }, cards[1]!]
  taskSheetTick.value++
  await expect.poll(progress).toBe('1 of 2')
  w.unmount()
})

it('an item handled elsewhere keeps no stale action or error: only its Handled elsewhere line', async () => {
  const conflict = 'Merge: main is checked out in another worktree'
  cards = [card('HO-F', 'home', { yourTurn: conflict, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge: conflict, error: conflict } } }), card('HO-X', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-F')
  expect([!!q('todo-fix'), !!q('review-retry')]).toEqual([true, true])
  // It moved on to Working elsewhere.
  cards = cards.map(c => (c.id === 'HO-F' ? { ...c, column: 'Working', yourTurn: undefined, phase: 'working' as Card['phase'] } : c))
  taskSheetTick.value++
  await expect.poll(() => q('review-gone')?.textContent).toBe('Handled elsewhere: moved on to Working')
  expect([shown(), q('todo-fix'), q('review-retry'), q('todo-step'), q('review-error'), q('review-refused'), q('review-snooze')]).toEqual(['HO-F', null, null, null, null, null, null])
  // An approval refused here, then handled elsewhere: its error goes too.
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-X')
  q('review-approve')!.click()
  await expect.poll(() => q('review-error')?.textContent).toBeTruthy()
  cards = cards.map(c => (c.id === 'HO-X' ? { ...c, column: 'Done', yourTurn: undefined, state: { ...c.state!, done: true } } : c))
  taskSheetTick.value++
  await expect.poll(() => q('review-gone')?.textContent).toBe('Handled elsewhere: done')
  expect([q('review-error'), q('review-approve')]).toEqual([null, null])
  w.unmount()
})

it('a merge refused outside the code (herdr-core, the network) has Try again first, and no Ask the agent to fix it', async () => {
  const error = 'merge: herdr-core rejected the request (unavailable)', badge = `Merge: ${error}`
  cards = [card('HO-C', 'home', { yourTurn: badge, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge, error } } })]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-C')
  expect(q('review-retry')?.className).toContain('bg-primary')
  expect(q('todo-fix')).toBeNull()
  // Failed for a reason nobody knows: Try again first, the agent second.
  cards = [card('HO-C', 'home', { yourTurn: 'Merge: merge: exit code 1', state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge: 'Merge: merge: exit code 1', error: 'merge: exit code 1' } } })]
  taskSheetTick.value++
  await expect.poll(() => !!q('todo-fix')).toBe(true)
  expect(q('todo-fix')?.className).not.toContain('bg-primary')
  expect(q('review-retry')?.className).toContain('bg-primary')
  w.unmount()
})

it('copies the task id from its badge, with the Copied toast, and the task stays on screen', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home')]
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
  const added: { title: string }[] = []
  setToaster({ add: (x: { title: string }) => added.push(x), clear: () => {} } as unknown as Parameters<typeof setToaster>[0])
  const w = await mountSuspended(Home)
  await expect.poll(() => w.find('[data-testid="review-open"]').exists()).toBe(true)
  await w.find('[data-testid="review-open"]').trigger('click')
  await expect.poll(shown).toBe('HO-1')
  const badge = sheet()!.querySelector<HTMLElement>('.review-head [data-testid="project-badge"]')!
  expect([badge.getAttribute('role'), badge.getAttribute('aria-label')]).toEqual(['button', 'Copy HO-1'])
  badge.click()
  await expect.poll(() => added.map(x => x.title)).toEqual(['Copied: HO-1'])
  expect(writeText).toHaveBeenCalledWith('HO-1')
  expect(shown()).toBe('HO-1')
  setToaster(null as unknown as Parameters<typeof setToaster>[0])
  vi.unstubAllGlobals()
  w.unmount()
})

it('snoozes or dismisses an item for the user only: it leaves the list and the counts, Show brings it back', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home'), card('HO-3', 'home')]
  const w = await mountSuspended(Home)
  await expect.poll(() => w.find('[data-testid="review-count"]').exists() && w.find('[data-testid="review-count"]').text()).toBe('3')
  await w.find('[data-testid="review-open"]').trigger('click')
  await expect.poll(shown).toBe('HO-1')
  expect(q('review-hidden')).toBeNull()
  q('review-dismiss')!.click()
  await expect.poll(shown).toBe('HO-2') // off the list at once
  expect(hid).toEqual([{ id: 'HO-1', dismiss: true }])
  await expect.poll(() => q('review-hidden')?.textContent).toContain('1 hidden')
  expect(progress()).toBe('1 of 2')
  await expect.poll(() => w.find('[data-testid="review-count"]').text()).toBe('2') // Home's count follows

  q('review-snooze')!.click() // a clock: 1 hour, 4 hours, until tomorrow
  await expect.poll(() => menuState.items.map(i => i.label)).toEqual(['1 hour', '4 hours', 'Until tomorrow'])
  const before = Date.now()
  menuState.items[1]!.run!()
  await expect.poll(shown).toBe('HO-3')
  const snoozed = hid[1] as { id: string, until: number }
  expect(snoozed.id).toBe('HO-2')
  expect(snoozed.until).toBeGreaterThanOrEqual(before + 4 * 3_600_000)
  await expect.poll(() => q('review-hidden')?.textContent).toContain('2 hidden')

  q('review-show-hidden')!.click()
  await expect.poll(() => q('review-hidden')).toBeNull()
  expect(hid.slice(2).map(h => h.show)).toEqual([true, true])
  await expect.poll(() => w.find('[data-testid="review-count"]').text()).toBe('3')
  w.unmount()
})

const ended: [string, unknown][] = []
registerEndpoint('/api/pm/task-close', { method: 'POST', handler: async (e) => {
  const b = await readBody(e) as { id: string }
  ended.push(['done', b])
  if (b.id === 'HO-P') throw createError({ statusCode: 409, statusMessage: 'Its PR is open' })
  cards = cards.filter(c => c.id !== b.id)
  return { task: {} }
} })
registerEndpoint('/api/pm/task-stop', { method: 'POST', handler: async (e) => {
  const b = await readBody(e) as { id: string }
  ended.push(['stop', b])
  cards = cards.map(c => (c.id === b.id ? { ...c, terminal: undefined, yourTurn: 'Stopped by you', stopped: { by: 'the user', why: '', at: 1 } } : c))
  return { task: {} }
} })

it('has the task\'s other actions in a ⋯ menu, under the conditions of its sheet: Mark done and Stop ask first', async () => {
  ended.length = 0
  cards = [card('HO-P', 'home'), card('HO-1', 'home', { terminal: 'core-1' }), card('HO-2', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-P')
  const menu = async () => {
    menuState.items = []
    q('review-more')!.querySelector('button')!.click()
    await expect.poll(() => menuState.items.length).toBeGreaterThan(0)
    return menuState.items.map(i => i.label)
  }
  const pick = (label: string) => { menuState.open = false; menuState.items.find(i => i.label === label)!.run!() }
  // At a merge step no agent runs: no Stop, as on its sheet.
  expect(await menu()).toEqual(['Mark done', 'Open the task'])
  pick('Mark done')
  await expect.poll(() => q('task-done-confirm')?.textContent).toContain('Nothing is merged or landed')
  expect(ended).toEqual([])
  // Neither the button nor its key approves behind the question.
  expect(q('review-approve')!.hasAttribute('disabled')).toBe(true)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
  q('task-done-yes')!.click()
  // Refused (its PR is open): said, the question stays.
  await expect.poll(() => q('review-error')?.textContent).toBe('HTTP 409')
  expect([shown(), !!q('task-done-confirm'), accepted]).toEqual(['HO-P', true, []])

  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-1')
  expect(q('task-done-confirm')).toBeNull()
  expect(await menu()).toEqual(['Mark done', 'Open the task', 'Stop'])
  pick('Stop')
  await expect.poll(() => !!q('task-stop-confirm')).toBe(true)
  q('task-stop-yes')!.click()
  // Stopped, it still waits for the user: Continue shows, and only its sheet is left in the menu.
  await expect.poll(() => !!sheet()!.querySelector('[data-resume="continue"]')).toBe(true)
  expect(q('task-stop-confirm')).toBeNull()
  expect(await menu()).toEqual(['Open the task'])

  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  await menu()
  pick('Mark done')
  await expect.poll(() => !!q('task-done-yes')).toBe(true)
  q('task-done-yes')!.click()
  await expect.poll(shown).toBe('done') // off the list, with no Handled elsewhere line
  expect(ended).toEqual([['done', { id: 'HO-P' }], ['stop', { id: 'HO-1', why: '' }], ['done', { id: 'HO-2' }]])
  w.unmount()
})

it('drops the Mark done question once the task is stopped elsewhere, and a menu entry picked too late asks nothing', async () => {
  ended.length = 0
  cards = [card('HO-1', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  menuState.items = []
  q('review-more')!.querySelector('button')!.click()
  await expect.poll(() => menuState.items.length).toBeGreaterThan(0)
  menuState.open = false
  const markDone = menuState.items.find(i => i.label === 'Mark done')!.run!
  markDone()
  await expect.poll(() => !!q('task-done-yes')).toBe(true)
  const yes = q('task-done-yes')!
  // Another client stops it: it stays in the list, with the same id.
  cards = cards.map(c => ({ ...c, yourTurn: 'Stopped by you', stopped: { by: 'the user', why: '', at: 1 } }))
  taskSheetTick.value++
  await expect.poll(() => !!sheet()!.querySelector('[data-resume="continue"]')).toBe(true)
  expect(q('task-done-confirm')).toBeNull()
  yes.click()
  markDone()
  // Going on again does not bring the old question back.
  cards = [card('HO-1', 'home')]
  taskSheetTick.value++
  await expect.poll(() => !!q('review-approve')).toBe(true)
  expect([q('task-done-confirm'), ended]).toEqual([null, []])
  w.unmount()
})

it('leaves the keys to its menu open as a sheet: A approves nothing behind it', async () => {
  cards = [card('HO-1', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(defineComponent({ setup: () => () => [h(Home), h(MenuSheet)] }))
  await expect.poll(shown).toBe('HO-1')
  q('review-more')!.querySelector('button')!.click()
  await expect.poll(() => !!document.querySelector('.menu button')).toBe(true)
  document.querySelector('.menu button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
  await new Promise(r => setTimeout(r, 50))
  expect([shown(), accepted]).toEqual(['HO-1', []])
  menuState.open = false
  await nextTick()
  w.unmount()
})

it('lists from the board\'s summary and reads one whole card, the one on screen', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home'), card('HO-3', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  expect([boardAsked, cardAsked]).toEqual([['view=summary'], ['HO-1']])
  cardAsked.length = 0
  taskSheetTick.value++
  await expect.poll(() => cardAsked).toEqual(['HO-1'])
  cardAsked.length = 0
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  expect(cardAsked).toEqual(['HO-2'])
  expect(boardAsked.every(x => x === 'view=summary')).toBe(true)
  w.unmount()
})

it('never puts a late card reply over a newer one', async () => {
  cards = [card('HO-1', 'home')]
  let release = () => {}
  cardReply = () => new Promise((resolve) => { release = () => resolve({ card: card('HO-1', 'home', { tldr: 'The old words' }) }) })
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(() => cardAsked.length).toBe(1)
  // Its header shows while it is read, with no action on it.
  expect([sheet()!.querySelector('.review-head h3')?.textContent, q('review-approve')]).toEqual(['Task HO-1', null])
  taskSheetTick.value++
  await expect.poll(() => q('todo-tldr')?.textContent).toContain('What HO-1 changes.')
  release()
  await new Promise(r => setTimeout(r, 50))
  expect(q('todo-tldr')!.textContent).toContain('What HO-1 changes.')
  w.unmount()
})

it('says a task could not be read, with no action on it, and reads it again on Try again', async () => {
  cards = [card('HO-1', 'home')]
  cardReply = () => { throw createError({ statusCode: 500 }) }
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(() => q('review-unread')?.textContent).toContain('This task could not be read.')
  expect([q('review-approve'), q('review-reject-open'), q('review-answer')?.textContent]).toEqual([null, null, 'Open the task'])
  q('review-reread')!.click()
  await expect.poll(shown).toBe('HO-1')
  expect([q('review-unread'), !!q('review-approve')]).toEqual([null, true])
  w.unmount()
})
