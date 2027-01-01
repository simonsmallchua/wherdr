// What the page keeps and posts for performance tracking (app/utils/perfProbe.ts):
// already through the allow list, and only what was measured for the choice in use.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const MARK = 'zqmarkerzq'
type Probe = typeof import('~/utils/perfProbe')
let probe: Probe
let clock = 0
let hidden = false
let answer: unknown
let bodies: { choice: string, events: Record<string, unknown>[] }[] = []
const listeners: [EventTarget, string, EventListenerOrEventListenerObject][] = []

beforeEach(async () => {
  clock = 1000; hidden = false; answer = {}; bodies = []
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { fn(); return 0 })
  vi.stubGlobal('fetch', vi.fn(async (_url: string, o: RequestInit) => { bodies.push(JSON.parse(String(o.body))); return Response.json(answer) }))
  // Another probe (the app's own) must not hear these, nor this one the next test's.
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target)
    vi.spyOn(target, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject | null) => { if (fn) { listeners.push([target, type, fn]); add(type, fn) } })
  }
  vi.resetModules()
  probe = await import('~/utils/perfProbe')
  probe.watchPage(() => {})
})
afterEach(() => {
  for (const [target, type, fn] of listeners.splice(0)) target.removeEventListener(type, fn)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const leave = async () => {
  hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  await new Promise(r => setTimeout(r))
  hidden = false
  clock += 10
}
const kinds = () => bodies.map(b => [b.choice, b.events.map(e => e.kind)])
const fail = (error: unknown) => window.dispatchEvent(new ErrorEvent('error', { error, cancelable: true }))

describe('a change of destination', () => {
  it('drops what is held and what is under way', async () => {
    probe.setPerf({ id: 'local', age: 0 })
    probe.perfStart('conversation_open')()
    const reply = probe.perfStart('reply_confirmed')
    clock += 50
    probe.setPerf({ id: 'other', age: 0 })
    reply()
    await leave()
    expect(bodies).toEqual([])
    probe.perfStart('conversation_open')()
    await leave()
    expect(kinds()).toEqual([['other', ['conversation_open']]])
  })

  it('made in another tab: learnt from the answer, nothing from before crosses over', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      probe.setPerf({ id: 'local', age: 0 })
      probe.perfStart('conversation_open')()
      const reply = probe.perfStart('reply_confirmed')
      clock += 50
      answer = { choice: { id: 'other', age: 5 } }
      // The page's own report, in the foreground.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(kinds()).toEqual([['local', ['conversation_open']]])
      reply()
      probe.perfStart('reply_shown')()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(kinds().slice(1)).toEqual([['other', ['reply_shown']]])
    } finally { vi.useRealTimers() }
  })

  it('before the server has said: only what started since its choice was made', async () => {
    probe.perfStart('page_load', 0)()
    probe.perfStart('conversation_open', 900)()
    probe.setPerf({ id: 'other', age: 200 })
    await leave()
    expect(kinds()).toEqual([['other', ['conversation_open']]])
    probe.setPerf(null)
    probe.perfStart('reply_shown')()
    await leave()
    expect(bodies).toHaveLength(1)
  })
})

it('an error keeps no name, text or query string of its own, even in what is posted', async () => {
  probe.setPerf({ id: 'other', age: 0 })
  const root = `${location.origin}/_nuxt/`
  const at = (file: string) => `Error: x\n    at run (${root}${file}:1:2)`
  fail(Object.assign(new Error(MARK), { name: MARK, stack: at(`app.js?${MARK}`) }))
  fail(Object.assign(new Error('x'), { name: 'TypeError', stack: at('app.js') }))
  await leave()
  expect(JSON.stringify(bodies)).not.toContain(MARK)
  expect(bodies[0]!.events).toMatchObject([{ kind: 'error', type: 'Error' }, { kind: 'error', type: 'TypeError', where: 'app/app.js:1:2' }])
  expect(bodies[0]!.events[0]).not.toHaveProperty('where')
})
