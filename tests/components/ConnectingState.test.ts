import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h, ref, watch } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ChoicesPanel from '~/components/ChoicesPanel.vue'
import Composer from '~/components/Composer.vue'
import ConnectingTag from '~/components/ConnectingTag.vue'
import OfflineNote from '~/components/OfflineNote.vue'
import { connecting, herdrState, leaveEvents, linkShown, liveNow, locked, netDown, noteNoNetwork, offlineView, reconnecting, recoverEvents, showLock, start } from '~/composables/useHerdr'
import { outboxFor, outboxSend } from '~/composables/useOutbox'
import { useDraft } from '~/composables/useDraft'
import { setOfflineAccess } from '~/utils/offlineAccess'
import type { HerdrState, Pane } from '#shared/types'

// Opening the app, or coming back to it: "Connecting…" over the last known state,
// offline only once it cannot connect in the foreground.
const pane = (over: Partial<Pane> = {}): Pane => ({ id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'pi', name: null, label: null, status: 'idle', title: null, cwd: '/home/user/demo', agentSession: null, ...over })
const state = (over: Partial<Pane> = {}): HerdrState => ({ ok: true, ready: true, workspaces: [], panes: [pane(over)] })

const saved = vi.hoisted(() => ({ home: null as unknown }))
vi.mock('~/utils/offlineCache', async original => ({
  ...await original<object>(), readHome: async () => saved.home, saveHome: vi.fn(), clearOffline: vi.fn(),
}))

const sockets: FakeSocket[] = []
const last = () => sockets.at(-1)!
class FakeSocket {
  readyState = 0
  sent: string[] = []
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  onclose?: (() => void) | null
  constructor() { sockets.push(this) }
  send(d: string) { this.sent.push(d) }
  close() { this.readyState = 3; this.onclose?.() }
  push(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }) }
  live(s = state()) { this.readyState = 1; this.onopen?.(); this.push(s) }
}

let hidden = false
let onLine = true
let status: () => Promise<Response>
const prompts: { text: string, client_id: string }[] = []
// What the server says is in the pane, when asked before a send.
let conversation: () => Promise<Response>
const inFile = (file: string) => () => Promise.resolve(Response.json({ available: true, file }))
const unlocked = () => Promise.resolve(Response.json({ enabled: true, unlocked: true, now: Date.now(), expiresAt: Date.now() + 3600_000 }))
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const hide = () => { hidden = true; leaveEvents() }
// visibilitychange, pageshow, focus, resume
const comeBack = () => { hidden = false; for (let i = 0; i < 4; i++) void recoverEvents() }
const offline = () => [netDown.value, offlineView.value, connecting.value]
const OFFLINE = [true, true, false], CONNECTING = [false, false, true], LIVE = [false, false, false]

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onLine)
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('fetch', vi.fn((url: string, opts?: RequestInit) => {
    if (url.startsWith('/api/auth/status')) return status()
    if (url === '/api/prompt') prompts.push(JSON.parse(String(opts!.body)))
    if (url.startsWith('/api/chat?')) return conversation()
    return Promise.resolve(Response.json({}))
  }))
  showLock()
  locked.value = false
  hidden = false; onLine = true; status = unlocked; saved.home = null; conversation = inFile('a.jsonl')
  sockets.length = 0; prompts.length = 0
  setOfflineAccess({ enabled: true, expiresAt: Date.now() + 3600_000 })
})
afterEach(() => {
  showLock()
  locked.value = false
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const open = async () => { await start({ resume: true }); last().live(); await wait(2000); expect(offline()).toEqual(LIVE) }

describe('back in the foreground', () => {
  beforeEach(open)

  it('a cut marks the last state stale without closing the send gate; a new socket alone is not fresh', async () => {
    last().close()
    expect(reconnecting.value).toBe(true)
    expect(liveNow.value).toBe(true)
    await wait(600)
    last().readyState = 1
    last().onopen?.()
    last().push({ type: 'pong' })
    expect(reconnecting.value).toBe(true)
    last().push(state({ title: 'Fresh' }))
    expect(reconnecting.value).toBe(false)
  })

  it('hidden longer than the wait, its socket closed: connecting, never offline, one new attempt', async () => {
    hide()
    last().close()
    await wait(60_000)
    expect(netDown.value).toBe(false)
    last().readyState = 3
    const before = sockets.length
    comeBack()
    expect(offline()).toEqual(CONNECTING)
    expect(linkShown.value).toBe(true)
    expect(herdrState.value.panes).toHaveLength(1)
    expect(sockets).toHaveLength(before + 1)
    await wait(4000)
    expect(offline()).toEqual(CONNECTING)
    last().live()
    expect(offline()).toEqual(LIVE)
  })

  it('a socket stuck connecting from before is replaced at once, only once', async () => {
    hide()
    last().close()
    await wait(600)
    const stuck = last()
    expect(stuck.readyState).toBe(0)
    const before = sockets.length
    comeBack()
    expect(stuck.readyState).toBe(3)
    expect(sockets).toHaveLength(before + 1)
  })

  it('an offline bar up before the page was hidden starts a new wait, then says offline again', async () => {
    last().close()
    await wait(3000)
    expect(offline()).toEqual(OFFLINE)
    hide()
    await wait(1000)
    comeBack()
    expect(offline()).toEqual(CONNECTING)
    await wait(4900)
    expect(offline()).toEqual(CONNECTING)
    await wait(200)
    expect(offline()).toEqual(OFFLINE)
  })

  it('a timer overdue after a freeze starts the wait anew instead of saying offline', async () => {
    last().close()
    // Frozen with no event at all: the clock moved, the timer fires late.
    vi.setSystemTime(Date.now() + 60_000)
    await wait(2500)
    expect(offline()).toEqual(CONNECTING)
    last().live()
    expect(offline()).toEqual(LIVE)
  })

  it('a healthy socket is kept: live again as soon as it answers', async () => {
    const ws = last()
    hide()
    await wait(60_000)
    comeBack()
    expect(liveNow.value).toBe(false)
    expect(ws.sent.filter(d => d.includes('ping'))).toHaveLength(1)
    ws.push({ type: 'pong' })
    expect(offline()).toEqual(LIVE)
    expect(sockets).toHaveLength(1)
  })

  it('no network: offline at once, connecting when it is back', async () => {
    onLine = false
    noteNoNetwork()
    expect(offline()).toEqual(OFFLINE)
    hide()
    comeBack()
    expect(offline()).toEqual(OFFLINE)
    onLine = true
    await wait(2000)
    void recoverEvents()
    expect(offline()).toEqual(CONNECTING)
  })

  it('the network back at once starts a new wait, on a silent open socket too', async () => {
    onLine = false
    noteNoNetwork()
    await wait(700)
    expect(offline()).toEqual(OFFLINE)
    onLine = true
    void recoverEvents()
    expect(offline()).toEqual(CONNECTING)
    await wait(1700)
    expect(sockets).toHaveLength(2)
    last().live()
    expect(offline()).toEqual(LIVE)
  })

  it.each([['focus', async () => { await wait(1500); void recoverEvents() }], ['return to the foreground', async () => { hide(); await wait(1500); comeBack() }]])('a %s while still offline does not lose the network\'s return', async (_, meanwhile) => {
    onLine = false
    noteNoNetwork()
    await meanwhile()
    expect(offline()).toEqual(OFFLINE)
    await wait(100)
    onLine = true
    void recoverEvents()
    expect(offline()).toEqual(CONNECTING)
  })

  it('an open socket delivering what waited since before the return is not live until it answers', async () => {
    const ws = last()
    hide()
    await wait(60_000)
    comeBack()
    ws.push(state({ title: 'Old' }))
    expect(offline()).toEqual(CONNECTING)
    expect(reconnecting.value).toBe(true)
    ws.push({ type: 'pong' })
    expect(offline()).toEqual(LIVE)
    expect(reconnecting.value).toBe(false)
  })

  it('a server restart announced before the return keeps its longer hold', async () => {
    last().push({ type: 'restarting' })
    last().close()
    expect(offline()).toEqual(LIVE)
    hide()
    comeBack()
    await wait(10_000)
    expect(netDown.value).toBe(false)
  })

  it('a session the server says is locked hides everything', async () => {
    status = () => Promise.resolve(Response.json({ enabled: true, unlocked: false }))
    hide()
    comeBack()
    last().close()
    await flushPromises()
    expect(locked.value).toBe(true)
    expect(herdrState.value.panes).toEqual([])
    expect(connecting.value).toBe(false)
  })
})

describe('cold start', () => {
  beforeEach(() => { saved.home = { at: Date.now() - 60_000, state: state() } })

  it.each([[200, false], [800, true]])('live after %i ms: "Connecting…" shown=%s', async (ms, shown) => {
    const w = await mountSuspended(ConnectingTag)
    await start({ resume: true })
    expect(offline()).toEqual(CONNECTING)
    expect(herdrState.value.panes).toHaveLength(1)
    expect(reconnecting.value).toBe(false)
    await wait(ms)
    expect(w.find('[data-testid="connecting"]').exists()).toBe(shown)
    last().live()
    await wait(400)
    expect(w.find('[data-testid="connecting"]').exists()).toBe(false)
    expect(offline()).toEqual(LIVE)
    w.unmount()
  })

  it('the server\'s empty startup frame is not the live state', async () => {
    await start({ resume: true })
    last().live({ ok: false, ready: false, error: 'starting…', workspaces: [], panes: [] })
    last().push({ type: 'pong' })
    expect(offline()).toEqual(CONNECTING)
    expect(herdrState.value.panes).toHaveLength(1)
    last().push(state())
    expect(offline()).toEqual(LIVE)
  })

  it('unreachable: offline after the wait, with the state kept on this device', async () => {
    status = () => Promise.reject(new TypeError('Failed to fetch'))
    await start({ resume: true })
    await wait(4900)
    expect(offline()).toEqual(CONNECTING)
    await wait(200)
    expect(offline()).toEqual(OFFLINE)
    expect(herdrState.value.panes).toHaveLength(1)
  })

  it.each([['open but silent', 1], ['still connecting', 0]])('Retry replaces a socket %s, at once and once', async (_, readyState) => {
    await start({ resume: true })
    const stuck = last()
    if (readyState) { stuck.readyState = 1; stuck.onopen?.() }
    await wait(5100)
    expect(offline()).toEqual(OFFLINE)
    expect(reconnecting.value).toBe(false)
    const w = await mountSuspended(OfflineNote)
    const before = sockets.length
    await w.find('.offline-retry').trigger('click')
    expect(offline()).toEqual(CONNECTING)
    expect(reconnecting.value).toBe(true)
    expect([sockets.length - before, stuck.readyState]).toEqual([1, 3])
    last().live()
    expect(offline()).toEqual(LIVE)
    w.unmount()
  })

  it('Retry without any network stays offline', async () => {
    await start({ resume: true })
    onLine = false
    noteNoNetwork()
    const w = await mountSuspended(OfflineNote)
    await w.find('.offline-retry').trigger('click')
    expect(offline()).toEqual(OFFLINE)
    w.unmount()
  })

  it('past the offline lease and unreachable: locked, nothing shown', async () => {
    setOfflineAccess({ enabled: true, expiresAt: Date.now() - 1 })
    status = () => Promise.reject(new TypeError('Failed to fetch'))
    await start({ resume: true })
    expect(locked.value).toBe(true)
    expect(herdrState.value.panes).toEqual([])
  })
})

describe('while connecting', () => {
  const compose = async (p = pane(), shownFile: string | null = 'a.jsonl') => {
    await start({ resume: true })
    last().live(state(p))
    await wait(2000)
    hide()
    last().close()
    comeBack()
    const live = ref(p)
    const Host = defineComponent(() => {
      watch(herdrState, (s) => { const now = s.panes.find(x => x.id === p.id); if (now) live.value = now })
      return () => h(Composer, { pane: live.value, paneId: p.id, shownFile, sendKeys: async () => {} })
    })
    const w = await mountSuspended(Host)
    const send = async (text?: string) => {
      if (text !== undefined) await w.find('textarea').setValue(text)
      await w.find('button.prompt-send').trigger('click')
    }
    const marked = () => w.find('[data-testid="sends-once-connected"]').exists()
    return { w, send, marked, draft: useDraft(p.id) }
  }

  it('the message stays in the field, marked, with no record, then leaves exactly once', async () => {
    const { w, send, marked, draft } = await compose()
    await send('First')
    await send() // the same tap twice
    await wait(3000)
    expect([draft.text, marked(), prompts.length, outboxFor('w1:p1').length]).toEqual(['First', true, 0, 0])
    last().live()
    await wait(100)
    last().live()
    await wait(5000)
    expect(prompts.map(p => p.text)).toEqual(['First'])
    expect([draft.text, marked()]).toEqual(['', false])
    w.unmount()
  })

  it.each([
    ['a later tap', async (c: Awaited<ReturnType<typeof compose>>) => { await wait(700); await c.send() }, 'Fix the cache'],
    ['the mark', async (c: Awaited<ReturnType<typeof compose>>) => { await c.w.find('[data-testid="sends-once-connected"]').trigger('click') }, 'Fix the cache'],
    ['an edit', async (c: Awaited<ReturnType<typeof compose>>) => { await c.w.find('textarea').setValue('Fix the cache and') }, 'Fix the cache and'],
  ])('%s cancels it', async (_, cancel, left) => {
    const c = await compose()
    await c.send('Fix the cache')
    await cancel(c)
    expect(c.marked()).toBe(false)
    last().live()
    await wait(2000)
    expect(prompts).toHaveLength(0)
    expect(c.draft.text).toBe(left)
    c.draft.text = ''
    c.w.unmount()
  })

  it.each([
    ['offline', async () => { await wait(5100); expect(netDown.value).toBe(true) }],
    ['an agent now waiting for an answer', async () => last().live(state({ status: 'blocked', prompt: { question: 'Go?', options: [{ label: 'Yes' }] } as never }))],
    ['another agent there', async () => last().live(state({ agent: 'claude' }))],
    ['another session there', async () => last().live(state({ agentSession: 'other' }))],
    ['another conversation, which the state does not tell', async () => { conversation = inFile('b.jsonl'); last().live() }],
    ['no conversation found', async () => { conversation = () => Promise.resolve(Response.json({ available: false })); last().live() }],
    ['the conversation unreadable', async () => { conversation = () => Promise.reject(new TypeError('Failed to fetch')); last().live() }],
    ['herdr-core unreadable', async () => last().live({ ...state(), ok: false, error: 'down' })],
  ])('then %s: not sent, the text is still in the field', async (_, then) => {
    const { w, send, marked, draft } = await compose()
    await send('Fix the cache')
    await then()
    await wait(100)
    expect([draft.text, marked()]).toEqual(['Fix the cache', false])
    last().live()
    await wait(5000)
    expect(prompts).toHaveLength(0)
    draft.text = ''
    w.unmount()
  })

  it.each([
    ['cancelled', async (c: Awaited<ReturnType<typeof compose>>) => { await c.w.find('[data-testid="sends-once-connected"]').trigger('click') }, 0],
    ['another agent arriving', async () => { last().push(state({ agent: 'claude' })) }, 0],
    ['cut and back', async () => { hide(); last().close(); comeBack(); await wait(100); last().live(); await wait(100) }, 1],
    ['cut and back on another conversation', async () => { hide(); last().close(); comeBack(); await wait(100); conversation = inFile('b.jsonl'); last().live() }, 0],
  ])('%s while the server checks the conversation: %s', async (_, meanwhile, sent) => {
    const c = await compose()
    await c.send('Fix the cache')
    const answers: (() => void)[] = []
    conversation = () => new Promise((done) => { answers.push(() => done(Response.json({ available: true, file: 'a.jsonl' }))) })
    last().live()
    await wait(100)
    expect([answers.length, c.marked(), prompts.length]).toEqual([1, true, 0])
    await meanwhile(c)
    for (let i = 0; i < answers.length; i++) { answers[i]!(); await wait(100) }
    await wait(2000)
    expect(prompts).toHaveLength(sent)
    expect(c.draft.text).toBe(sent ? '' : 'Fix the cache')
    c.draft.text = ''
    c.w.unmount()
  })

  it('behind a send still going, the conversation is checked once that send is done', async () => {
    const { w, send, draft, marked } = await compose()
    const answer = Promise.withResolvers<void>()
    const usual = fetch
    vi.stubGlobal('fetch', async (url: string, opts?: RequestInit) => {
      const res = usual(url, opts)
      if (url === '/api/prompt') await answer.promise
      return res
    })
    const earlier = outboxSend(pane(), 'w1:p1', 'Earlier')
    await send('Later')
    last().live()
    await wait(100)
    conversation = inFile('b.jsonl')
    answer.resolve()
    await earlier
    await wait(100)
    expect([prompts.map(p => p.text), draft.text, marked()]).toEqual([['Earlier'], 'Later', false])
    draft.text = ''
    w.unmount()
  })

  it('with no known conversation on screen the message does not wait', async () => {
    const { w, send, marked, draft } = await compose(pane(), null)
    await send('Fix the cache')
    expect([draft.text, marked()]).toEqual(['Fix the cache', false])
    last().live()
    await wait(2000)
    expect(prompts).toHaveLength(0)
    draft.text = ''
    w.unmount()
  })

  it('leaving the conversation drops the mark and keeps the draft', async () => {
    const { w, send, draft } = await compose()
    await send('Fix the cache')
    w.unmount()
    last().live()
    await wait(5000)
    expect(prompts).toHaveLength(0)
    expect(draft.text).toBe('Fix the cache')
    draft.text = ''
  })

  it('a typed answer is refused and the choices are disabled until the live state', async () => {
    const prompt = { question: 'Go?', options: [{ label: 'Yes' }, { label: 'No' }] } as never
    const { w, send, marked, draft } = await compose(pane({ status: 'blocked', prompt }))
    const c = await mountSuspended(ChoicesPanel, { props: { paneId: 'w1:p1', prompt } })
    await send('Yes')
    expect([draft.text, marked()]).toEqual(['Yes', false])
    expect(c.find('.choices-list button').attributes('disabled')).toBeDefined()
    last().live(state({ status: 'blocked', prompt }))
    await wait(100)
    expect(c.find('.choices-list button').attributes('disabled')).toBeUndefined()
    expect(prompts).toHaveLength(0)
    draft.text = ''
    w.unmount(); c.unmount()
  })
})
