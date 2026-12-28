import { afterEach, describe, expect, it, vi } from 'vitest'

const origin = 'https://example.test'
const scope = 'a'.repeat(22)
const id = 'b'.repeat(22)
const tag = `wherdr-${scope}-${id}`
const review = '/#/review'
const endpoint = 'https://push.example.test/endpoint'
const active = { state: 'active' }
const unknown = { state: 'unknown' }
const resolved = { state: 'resolved' }
const summary = (count: number, revision: string) => ({ state: 'summary', count, revision })
const alert = (issued: number, alertId = id) => ({ scope, id: alertId, issued, token: 'x'.repeat(48) })
const message = (issued: number, data: Record<string, unknown> = {}) => ({ title: 'Agent needs you', tag, url: '/#/a/agent', alert: alert(issued), ...data })

function harness() {
  const shown = new Map<string, { title: string, data: unknown, body: string, tag: string, timestamp: number }>()
  const storage = new Map<string, Response>()
  const caches = { open: async () => ({
    match: async (req: Request | string) => storage.get(String(req instanceof Request ? req.url : req))?.clone(),
    put: async (req: Request | string, res: Response) => { storage.set(String(req instanceof Request ? req.url : req), res.clone()) },
  }) }
  let timestamp = 0
  const show = vi.fn(async (title: string, options: NotificationOptions) => {
    shown.set(options.tag!, { title, body: options.body || '', data: options.data, tag: options.tag!, timestamp: ++timestamp })
  })
  const badge = vi.fn(async () => {})
  const subscribe = vi.fn(async (): Promise<{ endpoint: string } | null> => ({ endpoint }))
  const lookup = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ items: [active] }))
  const reply = (...items: unknown[]) => { lookup.mockResolvedValueOnce(Response.json({ items })) }
  const start = async () => {
    const events = new Map<string, (event: unknown) => void>()
    vi.stubGlobal('caches', caches)
    vi.stubGlobal('fetch', lookup)
    vi.stubGlobal('self', {
      __WB_MANIFEST: [], location: new URL(origin),
      navigator: { setAppBadge: badge },
      registration: {
        pushManager: { getSubscription: subscribe }, showNotification: show,
        getNotifications: async (filter?: { tag: string }) => Array.from(shown.values())
          .filter(n => !filter || n.tag === filter.tag)
          .map(n => ({ ...n, close: () => { if (shown.get(n.tag) === n) shown.delete(n.tag) } })),
      },
      addEventListener: (name: string, listen: (event: unknown) => void) => events.set(name, listen),
    })
    vi.resetModules()
    // Evaluate the entry point only after installing this worker's globals.
    await import('../app/service-worker/sw')
    function dispatch(type: string, data: unknown) {
      let result: Promise<unknown> | undefined
      events.get(type)!({ data, waitUntil: (work: Promise<unknown>) => { result = work } })
      return result
    }
    return {
      push: (payload: unknown) => dispatch('push', { json: () => payload }),
      reconcile: () => dispatch('message', { type: 'push-tray-changed' }),
    }
  }
  return { shown, show, badge, lookup, reply, start, subscribe }
}

afterEach(() => vi.unstubAllGlobals())

describe('service worker notification tray', () => {
  it('queries the current subscription for relevant alerts and keeps unrelated or unknown notifications', async () => {
    const h = harness()
    const w = await h.start()
    await h.show('Unrelated', { tag: 'other', data: { url: review } })
    await w.push({ title: 'Older pane alert', tag: 'pane-agent', url: '/#/a/agent' })
    await w.reconcile()
    expect(h.lookup).not.toHaveBeenCalled()
    h.reply(active)
    await w.push(message(3))
    const secondId = 'c'.repeat(22)
    const secondTag = `wherdr-${scope}-${secondId}`
    h.reply(unknown, active)
    await w.push(message(4, { alert: alert(4, secondId), tag: secondTag }))
    h.reply(resolved, unknown)
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
    expect(h.shown.has(secondTag)).toBe(true)
    expect(h.shown.get('other')?.title).toBe('Unrelated')
    expect(h.shown.get('pane-agent')?.title).toBe('Older pane alert')
    const [, request] = h.lookup.mock.calls.at(-1)!
    expect(request).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'same-origin' })
    expect(JSON.parse(String(request.body))).toEqual({ endpoint, items: [{ alert: alert(3) }, { alert: alert(4, secondId) }] })
  })

  it('does not re-create a dismissed newer alert or apply the older badge after restart', async () => {
    const h = harness()
    const w = await h.start()
    await w.push(message(11, { badge: 8 }))
    expect(h.shown.get(tag)?.title).toBe('Agent needs you')
    h.shown.delete(tag)
    const restarted = await h.start()
    await restarted.push(message(10, { title: 'Older', badge: 1 }))
    await restarted.push(message(11, { badge: 1 }))
    expect(h.shown.has(tag)).toBe(false)
    expect(h.badge.mock.calls).toEqual([[8]])
    await restarted.push(message(12, { title: 'New occurrence' }))
    expect(h.shown.get(tag)?.title).toBe('New occurrence')
  })

  it('only refreshes a still-present summary and never puts previews in the correction', async () => {
    const h = harness()
    const w = await h.start()
    h.reply(summary(3, 'a'))
    await w.push(message(20, { url: review, title: '3 decisions wait for you', summary: { count: 3, revision: 'a' } }))
    expect(h.shown.get(tag)).toMatchObject({ title: '3 decisions wait for you', body: '' })
    h.reply(summary(1, 'b'))
    await w.reconcile()
    expect(h.show.mock.calls.at(-1)).toEqual(['1 decision waits for you', expect.objectContaining({ tag, body: '', silent: true, renotify: false, data: expect.objectContaining({ url: review }) })])
    h.reply(summary(1, 'b'))
    await w.reconcile()
    expect(h.show).toHaveBeenCalledTimes(2)
    h.reply(summary(0, 'c'))
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
  })

  it('clears even opted-in preview text when the count stays the same but its revision changes', async () => {
    const h = harness()
    const w = await h.start()
    h.reply(summary(1, 'current'))
    await w.push(message(21, { url: review, title: '1 decision waits for you', body: 'New decision preview', summary: { count: 1, revision: 'current' } }))
    expect(h.shown.get(tag)?.body).toBe('New decision preview')
    h.reply(summary(1, 'changed'))
    await w.reconcile()
    expect(h.shown.get(tag)?.body).toBe('')
  })

  it('never adds a count, preview, deep link or badge to private summaries', async () => {
    const h = harness()
    const w = await h.start()
    const redacted = { title: 'wherdr', body: 'An agent needs you', data: expect.objectContaining({ url: '/' }) }
    h.reply(summary(3, 'a'))
    await w.push(message(22, { private: true, url: review, body: 'Sensitive preview', badge: 3, summaryRevision: 'a' }))
    expect(h.shown.get(tag)).toMatchObject(redacted)
    expect(h.shown.get(tag)?.data).not.toHaveProperty('summary')
    h.reply(summary(1, 'b'))
    await w.reconcile()
    expect(h.shown.get(tag)).toMatchObject(redacted)
    expect(h.show).toHaveBeenCalledTimes(1)
    expect(h.badge).not.toHaveBeenCalled()
    h.reply(summary(1, 'b'), summary(1, 'b'))
    await w.push(message(23, { private: true, summaryRevision: 'old' }))
    expect(h.show).toHaveBeenCalledTimes(1)
    h.reply(summary(0, 'c'))
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
  })

  it('can redact an existing summary and closes a confirmed redacted legacy summary at zero', async () => {
    const h = harness()
    const w = await h.start()
    await h.show('1 decision waits for you', { tag: 'pm-decisions', body: 'Sensitive preview', data: { url: review } })
    h.reply({ ...summary(1, 'a'), private: true })
    await w.reconcile()
    expect(h.shown.get('pm-decisions')).toMatchObject({ title: 'wherdr', body: 'An agent needs you', data: { url: '/', private: true } })
    h.reply(resolved)
    await w.reconcile()
    expect(h.shown.has('pm-decisions')).toBe(false)
  })

  it('does not show a stale summary push and safely migrates a confirmed legacy copy', async () => {
    const h = harness()
    const w = await h.start()
    const current = summary(1, 'current')
    h.reply(current)
    await w.push(message(23, { url: review, title: 'Stale', badge: 3, summary: { count: 3, revision: 'old' } }))
    expect(h.shown.has(tag)).toBe(false)
    expect(h.badge).not.toHaveBeenCalled()
    await h.show('2 decisions wait for you', { tag: 'pm-decisions', data: { url: review } })
    h.reply(current, current)
    await w.push(message(24, { url: review, title: '1 decision waits for you', summary: { count: 1, revision: 'current' } }))
    expect(h.shown.has(tag)).toBe(true)
    expect(h.shown.has('pm-decisions')).toBe(false)
  })

  it('does not pass unsafe click URLs or overwrite unrelated alerts with an old tag', async () => {
    const h = harness()
    const w = await h.start()
    await h.show('Unrelated', { tag: 'same-origin', data: { url: review } })
    await w.push({ tag: 'same-origin', url: `${origin}//external.example.test` })
    expect(h.shown.get('herdr')?.data).toMatchObject({ url: '/' })
    expect(h.shown.get('same-origin')?.title).toBe('Unrelated')
    expect(h.lookup).not.toHaveBeenCalled()
  })

  it('rechecks after a delayed lookup without reviving a dismissed item or closing its replacement', async () => {
    const h = harness()
    const w = await h.start()
    await w.push(message(30, { url: review }))
    h.lookup.mockImplementationOnce(async () => {
      h.shown.delete(tag)
      return Response.json({ items: [summary(2, 'b')] })
    })
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
    await w.push(message(31))
    h.lookup.mockImplementationOnce(async () => {
      await h.show('Replacement', { tag, data: { alert: alert(32), url: '/#/a/agent' } })
      return Response.json({ items: [resolved] })
    })
    await w.reconcile()
    expect(h.shown.get(tag)?.title).toBe('Replacement')
  })

  it('does not display a tracked push without a current, authorized subscription', async () => {
    const h = harness()
    const w = await h.start()
    h.subscribe.mockResolvedValueOnce(null)
    await w.push(message(50, { badge: 1 }))
    expect(h.lookup).not.toHaveBeenCalled()
    h.lookup.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await w.push(message(51, { badge: 1 }))
    expect(h.lookup).toHaveBeenCalledTimes(1)
    expect(h.shown.has(tag)).toBe(false)
    expect(h.badge).not.toHaveBeenCalled()
  })

  it('preserves offline and foreign tray entries without displaying a foreign delivery', async () => {
    const h = harness()
    const w = await h.start()
    h.lookup.mockRejectedValueOnce(new Error('offline'))
    await w.push(message(40))
    h.reply({ state: 'foreign' })
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(true)
    h.reply(unknown, { state: 'foreign' })
    await w.push(message(41, { title: 'Wrong account', badge: 1 }))
    expect(h.shown.get(tag)?.title).toBe('Agent needs you')
    expect(h.badge).not.toHaveBeenCalled()
  })
})
