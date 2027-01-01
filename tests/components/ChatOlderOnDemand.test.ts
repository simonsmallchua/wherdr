// A conversation opens with its newest blocks and adds the older ones when the
// reader scrolls up to them, not by itself. When the live connection comes back
// (the phone woke), the transcript is read again at once, even while a read sent
// before it still hangs.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import ChatView from '~/components/ChatView.vue'
import { eventsOpen, herdrState } from '~/composables/useHerdr'
import type { ChatItem, Pane } from '#shared/types'

vi.mock('~/utils/offlineCache', () => ({ readChat: vi.fn(async () => null), saveChat: vi.fn(), touchChat: vi.fn() }))

const pane: Pane = { id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'idle', title: null, cwd: '/home/user/acme-shop', agentSession: 'sess-1' }
const message = (i: number): ChatItem => ({ role: 'user', text: `Message ${i}.`, ts: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() })
let items: ChatItem[] = []
let hang = false
let reads = 0
// happy-dom lays nothing out: each block shown counts for 100 px.
let px = 100
// The page's idle moments, taken by hand until nothing asks for one.
let idle: (() => void)[] = []
async function idleUntilDone() {
  for (let f = idle.shift(); f; f = idle.shift()) { f(); await flushPromises() }
}
const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get')

beforeEach(() => {
  items = Array.from({ length: 120 }, (_, i) => message(i))
  hang = false
  reads = 0
  px = 100
  height.mockImplementation(function (this: HTMLElement) { return this.querySelectorAll('.msg-user').length * px })
  idle = []
  vi.stubGlobal('requestIdleCallback', (f: () => void) => idle.push(f))
  vi.stubGlobal('fetch', vi.fn((path: string) => {
    if (!path.startsWith('/api/chat?')) return Promise.resolve(Response.json({}))
    reads++
    if (hang) return new Promise(() => {})
    return Promise.resolve(Response.json({ available: true, file: '/home/user/s.jsonl', token: `t${items.length}`, start: 0, items }))
  }))
})
afterEach(() => { vi.unstubAllGlobals(); herdrState.value = { ok: false, workspaces: [], panes: [] }; eventsOpen.value = false })

async function mount() {
  herdrState.value = { ok: true, workspaces: [], panes: [pane] }
  eventsOpen.value = true
  const w = await mountSuspended(ChatView, { props: { pane, localQueued: [] }, global: { stubs: { UTooltip: { template: '<slot />' } } } })
  await expect.poll(() => w.text()).toContain('Message 119.')
  return w
}

it('leaves the older messages out until the reader scrolls up to them', async () => {
  const w = await mount()
  try {
    await idleUntilDone()
    const opened = w.findAll('.msg-user').length
    expect(opened).toBeLessThanOrEqual(30)
    await w.find('.chat').trigger('wheel', { deltaY: -40 })
    ;(w.find('.chat').element as HTMLElement).scrollTop = 1000
    await w.find('.chat').trigger('scroll')
    await expect.poll(() => w.findAll('.msg-user').length).toBe(opened + 20)
  } finally { w.unmount() }
})

it('adds older messages by itself only while there is too little to scroll', async () => {
  px = 25 // 30 blocks: 750 px, too little to scroll up to the rest
  const w = await mount()
  try {
    await idleUntilDone()
    const shown = w.findAll('.msg-user').length
    expect(shown * px).toBeGreaterThanOrEqual(1500)
    expect(shown).toBeLessThan(120)
  } finally { w.unmount() }
})

it('reads the conversation again when the live connection is back, a read still hanging', async () => {
  const w = await mount()
  try {
    hang = true
    eventsOpen.value = false
    await w.setProps({ pane: { ...pane, preview: 'wakes up' } }) // the read sent while the network is down
    const before = reads
    await nextTick()
    hang = false
    items = [...items, message(120)]
    eventsOpen.value = true
    await expect.poll(() => w.text(), { timeout: 900 }).toContain('Message 120.')
    expect(reads - before).toBeLessThanOrEqual(2)
  } finally { w.unmount() }
})
