import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, getCurrentInstance, h, nextTick, shallowRef } from 'vue'
import { UApp } from '#components'
import ChatView from '~/components/ChatView.vue'
import { connecting, herdrState, netDown } from '~/composables/useHerdr'
import { outboxAdd, outboxDrop, outboxFor, outboxPrune, outboxSend, outboxSync } from '~/composables/useOutbox'
import { useDraft } from '~/composables/useDraft'
import type { ChatItem, ChatResponse, Pane } from '#shared/types'

const idle: Pane = { id: 'w1:p7', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'idle', title: null, cwd: '/home/user/demo', agentSession: null }
const items: ChatItem[] = [
  { role: 'user', text: 'Rename the helper.', ts: '2026-01-01T00:00:00Z' },
  { role: 'tool', text: 'src/helper.ts', name: 'Edit', ts: '2026-01-01T00:00:01Z' },
  { role: 'assistant', text: 'Renamed.', ts: '2026-01-01T00:00:05Z' },
]
let reads = 0
const FILE = '/home/user/demo/transcript.jsonl'
const polling = (): ChatResponse => ({ available: true, token: 'polling', file: FILE, start: 0, items })
let reply: () => ChatResponse | Promise<ChatResponse> = polling
registerEndpoint('/api/chat', () => {
  reads++
  return reply()
})
// herdr-core's answer to a message: no record of it, it is typed at once.
registerEndpoint('/api/prompt', { method: 'POST', handler: () => ({ ok: true, started: true }) })

// The pane as the live state hands it to the view: a new object on each push.
const current = shallowRef<Pane>(idle)
// Updates of each component kind while `counting` is on.
const updates = new Map<string, number>()
let counting = false
const countUpdates = { updated() { if (!counting) return; const type = getCurrentInstance()?.type as { name?: string, __name?: string } | undefined; const name = type?.name || type?.__name || '?'; updates.set(name, (updates.get(name) || 0) + 1) } }
async function mountIdle() {
  current.value = idle
  herdrState.value = { ok: true, workspaces: [], panes: [idle] }
  const Host = defineComponent({ render: () => h(UApp, null, () => h(ChatView, { pane: current.value, localQueued: [] })) })
  const w = await mountSuspended(Host, { global: { mixins: [countUpdates] } })
  await expect.poll(() => w.find('.chat').text()).toContain('Renamed.')
  const push = async (pane: Pane) => { current.value = pane; await nextTick() }
  return { w, push, view: () => w.findComponent(ChatView) }
}
// Lets a read in flight finish (its render waits for a frame).
const settle = async () => { await vi.advanceTimersByTimeAsync(50); await flushPromises() }

it('credits only a displayed reply within the completed turn window while the pane is working', async () => {
  const binding = { scope: 'a'.repeat(22), subscription: 'fixture-subscription' }
  const postMessage = vi.fn((message, [reply]: MessagePort[] = []) => {
    if (message.type === 'push-tray-binding') reply!.postMessage(binding)
    if (message.type === 'push-tray-viewed') reply!.postMessage({ accepted: [0] })
    reply?.close()
  })
  const oldWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: Object.assign(new EventTarget(), { controller: { postMessage } }) })
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) { this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
    takeRecords() { return [] }
    unobserve() {}
    disconnect() {}
  })
  const stamp = Date.parse(items.at(-1)!.ts!)
  const completed = { created: stamp - 60_000, turn: 2, startedAt: stamp - 4_000, finishedAt: stamp + 1 }
  const pane = { ...idle, status: 'working' as const, coreAddress: 't7', coreCreated: completed.created, coreTurn: 3 }
  const w = await mountSuspended(ChatView, { attachTo: document.body, props: { pane: { ...pane, coreFinished: { ...completed, turn: 3, startedAt: stamp + 3, finishedAt: stamp + 4 } }, localQueued: [], trayActive: true } })
  try {
    await expect.poll(() => w.find('.chat').text()).toContain('Renamed.')
    expect(postMessage).not.toHaveBeenCalled()

    await w.setProps({ pane: { ...pane, coreFinished: completed }, trayActive: false })
    const { promise: frame, resolve } = Promise.withResolvers<number>()
    requestAnimationFrame(resolve)
    await frame
    expect(postMessage).not.toHaveBeenCalled()

    await w.setProps({ trayActive: true })
    await expect.poll(() => postMessage.mock.calls.map(([message]) => message)).toEqual([
      { type: 'push-tray-binding' },
      { type: 'push-tray-viewed', binding, views: [{ kind: 'finished', key: 't7', created: completed.created, turn: 2 }] },
    ])

    // The task's question is a later message of this turn, not loaded yet.
    postMessage.mockClear()
    const decisionView = { kind: 'decision' as const, key: 'question-1' }
    await w.setProps({ askedReply: { view: decisionView, text: 'Which port?' } })
    const later = Promise.withResolvers<number>()
    requestAnimationFrame(later.resolve)
    await later.promise
    expect(postMessage).not.toHaveBeenCalled()

    // The task's decision can reach the page after the reply is on screen.
    await w.setProps({ askedReply: { view: decisionView, text: items.at(-1)!.text } })
    await expect.poll(() => postMessage.mock.calls.map(([message]) => message)).toEqual([
      { type: 'push-tray-binding' },
      { type: 'push-tray-viewed', binding, views: [decisionView] },
    ])
  } finally {
    w.unmount()
    focus.mockRestore()
    vi.unstubAllGlobals()
    if (oldWorker) Object.defineProperty(navigator, 'serviceWorker', oldWorker)
    else Reflect.deleteProperty(navigator, 'serviceWorker')
  }
})

describe('conversation polling', () => {
  afterEach(() => { vi.useRealTimers(); herdrState.value = { ok: false, workspaces: [], panes: [] } })

  it('keeps the old conversation marked until a fresh read, even when the socket has recovered', async () => {
    const { w } = await mountIdle()
    vi.useFakeTimers()
    const read = Promise.withResolvers<ChatResponse>()
    try {
      netDown.value = true
      await nextTick()
      expect(w.text()).toContain('Offline')
      connecting.value = true
      netDown.value = false
      await vi.advanceTimersByTimeAsync(550)
      expect(w.text()).toContain('Showing older messages')
      reply = () => read.promise
      connecting.value = false
      await settle()
      expect(w.text()).toContain('Updating conversation')
      expect(w.text()).not.toContain('Up to date')
      read.resolve({ available: true, unchanged: true })
      await settle()
      expect(w.text()).toContain('Up to date')
      await vi.advanceTimersByTimeAsync(2000)
      expect(w.text()).not.toContain('Up to date')
    } finally {
      w.unmount()
      reply = polling
      netDown.value = connecting.value = false
    }
  })

  it('re-reads every few seconds when idle, every 1.5 s while working or blocked, and at once on a status or preview change', async () => {
    const { w, push, view } = await mountIdle()
    vi.useFakeTimers()
    try {
      // A preview change re-reads at once, then the idle period applies.
      reads = 0
      await push({ ...idle, preview: 'Renamed.' })
      await settle()
      expect(reads).toBe(1)
      await vi.advanceTimersByTimeAsync(4000)
      expect(reads).toBe(1)
      await vi.advanceTimersByTimeAsync(2000)
      expect(reads).toBe(2)
      await settle()

      // Working: at once, then every 1.5 s.
      reads = 0
      await push({ ...idle, status: 'working' })
      await settle()
      expect(reads).toBe(1)
      await vi.advanceTimersByTimeAsync(1500)
      expect(reads).toBe(2)
      await vi.advanceTimersByTimeAsync(1500)
      expect(reads).toBe(3)
      await settle()

      // Blocked keeps the quick period.
      reads = 0
      await push({ ...idle, status: 'blocked' })
      await settle()
      expect(reads).toBe(1)
      await vi.advanceTimersByTimeAsync(1500)
      expect(reads).toBe(2)
      await settle()

      // Back to idle: one read at once, then nothing before the idle period.
      reads = 0
      await push({ ...idle })
      await settle()
      expect(reads).toBe(1)
      await vi.advanceTimersByTimeAsync(3000)
      expect(reads).toBe(1)
    } finally { w.unmount() }
  })

  it('does not re-read on a push that leaves status and preview as they were', async () => {
    const { w, push } = await mountIdle()
    vi.useFakeTimers()
    try {
      reads = 0
      // 30 pushes in 3 s: each one a new pane object (title, name…), same status and preview.
      for (let i = 0; i < 30; i++) {
        await push({ ...idle, title: `demo ${i}`, name: `run ${i}` })
        await vi.advanceTimersByTimeAsync(100)
      }
      await settle()
      expect(reads).toBe(0)
    } finally { w.unmount() }
  })

  it('stops polling once unmounted', async () => {
    const { w, push, view } = await mountIdle()
    vi.useFakeTimers()
    await push({ ...idle, status: 'working' })
    await settle()
    w.unmount()
    reads = 0
    await vi.advanceTimersByTimeAsync(10000)
    expect(reads).toBe(0)
  })
})

describe('conversation blocks', () => {
  afterEach(() => { herdrState.value = { ok: false, workspaces: [], panes: [] } })

  it('are not rebuilt by a live push that only changes the preview, and are when the agent starts working', async () => {
    const { w, push, view } = await mountIdle()
    const vm = view().vm as unknown as { blocks: { k: string }[] }
    try {
      const before = vm.blocks
      expect(before.some(b => b.k === 'turn')).toBe(true)
      expect(w.findAll('.turn-end')).toHaveLength(1)

      await push({ ...idle, preview: 'Renamed.', title: 'demo' })
      expect(vm.blocks).toBe(before)

      await push({ ...idle, status: 'working' })
      expect(vm.blocks).not.toBe(before)
      expect(vm.blocks.some(b => b.k === 'turn')).toBe(false)
      expect(w.findAll('.turn-end')).toHaveLength(0)
    } finally { w.unmount() }
  })

  it('are not re-rendered by pushes that change neither them nor the status line, nor by a new working verb', async () => {
    const { w, push } = await mountIdle()
    try {
      const pushes = async (make: (i: number) => Pane) => {
        updates.clear()
        counting = true
        for (let i = 0; i < 10; i++) await push(make(i))
        await nextTick()
        counting = false
        return new Map(updates)
      }
      // Before the fix, every push re-rendered every message.
      const quiet = await pushes(i => ({ ...idle, title: `demo ${i}` }))
      expect(quiet.get('UChatMessage') ?? 0).toBe(0)
      await push({ ...idle, status: 'working', activity: 'Thinking' })
      await expect.poll(() => w.find('.claude-verb').exists()).toBe(true)
      const verbs = await pushes(i => ({ ...idle, status: 'working', activity: `Step ${i}` }))
      expect(verbs.get('UChatMessage') ?? 0).toBe(0)
      expect(verbs.get('ChatStatusLine')).toBe(10)
      expect(w.find('.claude-verb').text()).toContain('Step 9')
    } finally { w.unmount() }
  })
})

describe('sent message typed into the agent', () => {
  afterEach(() => { reply = polling; herdrState.value = { ok: false, workspaces: [], panes: [] } })

  // herdr-core keeps no queue: the send answers {ok, started} and the pane
  // never lists the message. With every read of the transcript failing, the
  // bubble went as soon as the send was answered, and the view stayed
  // without the message until a read succeeded.
  it('stays shown while the transcript cannot be read, until it is in it', async () => {
    // After the reads earlier tests made of the same pane (real time).
    const T = Date.now() + 3_600_000
    let clock = T
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    const Host = defineComponent({ render: () => h(UApp, null, () => h(ChatView, { pane: idle, localQueued: outboxFor(idle.id) })) })
    const w = await mountSuspended(Host)
    const vm = w.findComponent(ChatView).vm as unknown as { loadChat: () => Promise<void> }
    const bubbles = () => w.findAll('.msg-pending').filter(b => b.text().includes('Ship the fix')).length
    let id = ''
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('Renamed.')
      reply = () => { throw new Error('read timed out') }
      // Sent from the composer; the server answers without a record and the
      // pane does not list it (AgentView prunes on each pane push).
      expect(await outboxSend(idle, idle.id, 'Ship the fix')).toBe(null)
      id = outboxFor(idle.id)[0]?.id || ''
      clock = T + 1000
      outboxPrune(idle.id, [])
      await expect.poll(bubbles).toBe(1)
      for (let i = 0; i < 4; i++) {
        clock += 15_000
        await vm.loadChat()
        outboxPrune(idle.id, [])
      }
      await expect.poll(() => w.text()).toContain('not up to date')
      expect(bubbles()).toBe(1)
      // The transcript is read again, with the message: one copy, in the conversation.
      clock += 1500
      reply = () => ({ available: true, token: 'tok-2', file: FILE, start: 0, items: [...items, { role: 'user', text: 'Ship the fix', ts: new Date(T + 1500).toISOString() }] })
      await vm.loadChat()
      outboxPrune(idle.id, [])
      await expect.poll(() => w.text()).not.toContain('not up to date')
      expect(outboxFor(idle.id)).toEqual([])
      expect(w.find('.chat').text().split('Ship the fix').length - 1).toBe(1)
    } finally {
      now.mockRestore()
      if (id) outboxDrop(idle.id, id)
      w.unmount()
    }
  })
})

describe('a message held for Codex while it installs', () => {
  const codex = { ...idle, id: 'w1:p9', agent: 'codex' as const, coreAddress: 't9', installing: true }
  const held = { id: 'w-held1', text: 'Hi', state: 'held' as const }
  afterEach(() => { outboxDrop(codex.id, held.id); useDraft(codex.id).text = '' })
  it('survives a failed state, then comes back into the field once Codex is gone', () => {
    outboxAdd(codex.id, held)
    // A connection reset: no panes, state not ok. Nothing changes.
    outboxSync(codex.id, undefined, false)
    expect(outboxFor(codex.id).map(q => q.state)).toEqual(['held'])
    outboxSync(codex.id, { ...codex, queued: [held] }, true)
    outboxSync(codex.id, undefined, true)
    expect(outboxFor(codex.id)).toEqual([])
    expect(useDraft(codex.id).text).toBe('Hi')
  })
  it('keeps the original delivery id when a held send times out, Codex still there', () => {
    outboxAdd(codex.id, held)
    const current = { ...codex, installing: undefined, queued: [{ ...held, state: 'failed' as const, reason: 'unseen' as const }] }
    outboxSync(codex.id, current, true)
    outboxSync(codex.id, current, true)
    expect(outboxFor(codex.id)).toMatchObject([{ id: held.id, text: 'Hi', state: 'failed', local: true, lost: true }])
    expect(useDraft(codex.id).text).toBe('')
  })
})
