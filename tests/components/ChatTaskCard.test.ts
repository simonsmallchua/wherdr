// WHR-202: a `task <ID>` line of a `wherdr` block shows the task's live card
// from the board, and a tap opens its sheet over the conversation. Parsed with
// marked (the renderer md() installs): happy-dom cannot run DOMPurify, see ChatMarkdownSvg.
import { expect, it, vi } from 'vitest'
import { getQuery } from 'h3'
import { nextTick } from 'vue'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { marked } from 'marked'
import { useRouter } from '#app'
import ChatMarkdown from '~/components/ChatMarkdown.vue'
import { md } from '~/utils/markdown'
import ChatTaskCard from '~/components/ChatTaskCard.vue'
import type { Card } from '#shared/pm/board'

const card = { id: 'CO-4', shown: 'CO-4', project: 'co', title: 'Fix login redirect', column: 'merge', phase: 'working', holder: 'none', yourTurn: 'Look at the screenshots, then merge', state: { yourTurn: { reason: 'user' } }, userLabel: 'Merge' } as unknown as Card
const reads: string[] = []
const boards: string[] = []
const stale = Promise.withResolvers<void>()
const fresh = Promise.withResolvers<void>()
registerEndpoint('/api/pm/board', e => { boards.push(e.path); return { projects: [], cards: [] } })
registerEndpoint('/api/pm/archived', async (e) => {
  const id = String(getQuery(e).id)
  reads.push(id)
  if (id === 'CO-9') return { card: null }
  if (id === 'OLD-7') return { card: { ...card, id: 'CO-7', shown: 'NEW-7', title: 'Archived fix', archived: 1, phase: 'done' } }
  if (id === 'CO-8') {
    const first = reads.filter(v => v === id).length === 1
    await (first ? stale : fresh).promise
    return { card: { ...card, id, title: first ? 'Old state' : 'New state' } }
  }
  return { card: { ...card, id } }
})

it('shows each task line as its live card, and a tap opens its sheet', async () => {
  md('')
  const html = marked.parse('Here:\n\n```wherdr\ntask CO-4\ntask CO-9\n```\n\n```wherdr\nmerge CO-4\n```', { breaks: true, gfm: true, async: false }) as string
  const w = await mountSuspended(ChatMarkdown, { props: { typing: null, html }, attrs: { class: 'md' } })
  expect(w.find('.md-body').classes()).toContain('md')
  await expect.poll(() => w.find('[data-task="CO-4"] .handle-title').exists()).toBe(true)
  const row = w.find('.chat-task[data-task="CO-4"]')
  expect([row.find('.handle-title').text(), row.find('.handle-label').text(), row.find('.handle-action').text()]).toEqual(['Fix login redirect', 'Merge', 'Look at the screenshots, then merge'])
  await expect.poll(() => w.find('.chat-task[data-task="CO-9"]').text()).toBe('CO-9 · Not on the board')
  expect(boards).toEqual([])
  expect(w.find('pre code').text()).toBe('merge CO-4') // a line it does not know: plain code
  await row.find('.handle-row').trigger('click')
  await expect.poll(() => useRouter().currentRoute.value.fullPath).toBe('/?task=CO-4')
  w.unmount()
  await useRouter().replace('/')
}, 40000)

it('shares a visible task poll, follows an archived alias and stops refreshing previous ids', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  reads.length = 0
  const a = await mountSuspended(ChatTaskCard, { props: { id: 'OLD-7' } })
  const b = await mountSuspended(ChatTaskCard, { props: { id: 'OLD-7' } })
  try {
    await vi.waitFor(() => expect(b.text()).toContain('Archived fix'))
    expect(reads).toEqual(['OLD-7'])
    hidden.mockReturnValue(true)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reads).toEqual(['OLD-7'])
    hidden.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() => expect(reads).toEqual(['OLD-7', 'OLD-7']))
    a.unmount()
    await b.setProps({ id: 'CO-6' })
    await vi.waitFor(() => expect(b.text()).toContain('Fix login redirect'))
    taskChanged()
    await vi.waitFor(() => expect(reads.slice(2)).toEqual(['CO-6', 'CO-6']))
    b.unmount()
    taskChanged()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reads.slice(2)).toEqual(['CO-6', 'CO-6'])
  } finally {
    if (a.exists()) a.unmount()
    if (b.exists()) b.unmount()
    hidden.mockRestore()
    vi.useRealTimers()
  }
})

it('discards an answer from before an action and coalesces the follow-up read', async () => {
  const w = await mountSuspended(ChatTaskCard, { props: { id: 'CO-8' } })
  const count = () => reads.filter(v => v === 'CO-8').length
  await expect.poll(count).toBe(1)
  taskChanged()
  await nextTick()
  taskChanged()
  await nextTick()
  stale.resolve()
  await expect.poll(count).toBe(2)
  expect(w.text()).toContain('Loading')
  fresh.resolve()
  await expect.poll(() => w.text()).toContain('New state')
  expect(count()).toBe(2)
  w.unmount()
})
