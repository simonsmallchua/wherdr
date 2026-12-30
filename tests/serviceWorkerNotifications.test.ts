import { afterEach, describe, expect, it, vi } from 'vitest'

const origin = 'https://example.test'
const scope = 'a'.repeat(22)
const id = 'b'.repeat(22)
const tag = `wherdr-${scope}-${id}`
const review = '/#/review'
const endpoint = 'https://push.example.test/endpoint'
const subscription = (url = endpoint, key = 1): Pick<PushSubscription, 'endpoint' | 'getKey'> => ({
  endpoint: url, getKey: () => Uint8Array.of(key).buffer,
})
const occurrenceA = 'A'.repeat(22)
const occurrenceB = 'B'.repeat(22)
const occurrenceC = 'C'.repeat(22)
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
  const subscribe = vi.fn(async (): Promise<Pick<PushSubscription, 'endpoint' | 'getKey'> | null> => subscription())
  const lookup = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ scope, items: [active] }))
  const reply = (...items: unknown[]) => { lookup.mockResolvedValueOnce(Response.json({ scope, items })) }
  const start = async () => {
    const events = new Map<string, (event: unknown) => void>()
    vi.stubGlobal('caches', caches)
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body))
      return !request.items.length && !request.views ? Response.json({ scope, items: [] }) : lookup(url, init)
    })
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
    function dispatch(type: string, data: unknown, ports?: { postMessage: (data: unknown) => void; close: () => void }[]) {
      let result: Promise<unknown> | undefined
      events.get(type)!({ data, ports, waitUntil: (work: Promise<unknown>) => { result = work } })
      return result
    }
    async function request(data: unknown) {
      let reply: unknown
      await dispatch('message', data, [{ postMessage: (data) => { reply = data }, close: () => {} }])
      return reply
    }
    const bind = () => request({ type: 'push-tray-binding' })
    const boundView = (binding: unknown, ...views: unknown[]) => request({ type: 'push-tray-viewed', binding, views })
    return {
      push: (payload: unknown) => dispatch('push', { json: () => payload }),
      reconcile: () => dispatch('message', { type: 'push-tray-changed' }),
      bind, boundView,
      view: async (...views: unknown[]) => boundView(await bind(), ...views),
    }
  }
  return { shown, show, badge, lookup, reply, start, subscribe }
}

afterEach(() => vi.unstubAllGlobals())

describe('service worker notification tray', () => {
  it('displays examples without reconciling or changing real alerts or their badge', async () => {
    const h = harness()
    const w = await h.start()
    await w.push(message(3, { badge: 8 }))
    const real = h.shown.get(tag)
    expect(real?.title).toBe('Agent needs you')
    expect(h.badge.mock.calls).toEqual([[8]])
    h.lookup.mockClear()
    h.subscribe.mockClear()
    h.badge.mockClear()
    // This resolution must wait for regular reconciliation, not an example push.
    h.reply(resolved)
    const url = '/#/settings?section=notifications'
    await w.push({ title: 'DEMO-43: Which port should it use?', body: 'Example: Update the demo dashboard', tag: 'example-ask', url,
      alert: alert(4), badge: 1 })
    await w.push({ title: 'wherdr', body: 'Example: An agent needs you', tag: 'example-review', url })
    await w.push({ title: 'DEMO-43: Wrong target', body: 'Example: Update the demo dashboard', tag: 'example-review', url: '/#/review' })
    expect(h.shown.get('example-ask')).toMatchObject({
      title: 'DEMO-43: Which port should it use?', body: 'Example: Update the demo dashboard', data: { url },
    })
    expect(h.shown.get('example-ask')?.data).toEqual({ url })
    expect(h.shown.get('example-review')).toMatchObject({ title: 'wherdr', body: 'Example: An agent needs you', data: { url } })
    expect(h.shown.get(tag)).toBe(real)
    expect(h.lookup).not.toHaveBeenCalled()
    expect(h.subscribe).not.toHaveBeenCalled()
    expect(h.badge).not.toHaveBeenCalled()
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
    expect(h.shown.has('example-ask')).toBe(true)
    expect(h.shown.has('example-review')).toBe(true)
  })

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

  it('closes only the viewed occurrence and blocks its delayed replay even after restart', async () => {
    const h = harness()
    const w = await h.start()
    const otherId = 'c'.repeat(22)
    const otherTag = `wherdr-${scope}-${otherId}`
    h.reply({ ...active, occurrence: occurrenceA })
    await w.push(message(11, { occurrence: occurrenceA }))
    h.reply({ ...active, occurrence: occurrenceA }, { ...active, occurrence: occurrenceB })
    await w.push(message(12, { alert: alert(12, otherId), occurrence: occurrenceB }))
    h.lookup.mockResolvedValueOnce(Response.json({
      scope, viewed: [occurrenceA], items: [{ ...active, occurrence: occurrenceA }, { ...active, occurrence: occurrenceB }],
    }))
    await w.view({ kind: 'stall', key: 'task-a', occurrence: 'stall-1' })
    expect(h.shown.has(tag)).toBe(false)
    expect(h.shown.has(otherTag)).toBe(true)

    const restarted = await h.start()
    h.lookup.mockRejectedValueOnce(new Error('offline'))
    await restarted.push(message(13, { occurrence: occurrenceA }))
    expect(h.shown.has(tag)).toBe(false)
    h.reply({ ...active, occurrence: occurrenceB }, { ...active, occurrence: occurrenceC })
    await restarted.push(message(14, { occurrence: occurrenceC, title: 'A newer request' }))
    expect(h.shown.get(tag)?.title).toBe('A newer request')
  })

  it('records an exact detail viewed before a notification reaches the tray', async () => {
    const h = harness()
    const w = await h.start()
    const view = { kind: 'finished', key: 'agent-a', created: 1, turn: 2 }
    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceA], items: [] }))
    await w.view(view)
    expect(JSON.parse(String(h.lookup.mock.calls[0]?.[1].body))).toEqual({ endpoint, expectedScope: scope, items: [], views: [view] })
    h.reply({ ...active, occurrence: occurrenceA })
    await w.push(message(15))
    expect(h.shown.has(tag)).toBe(false)
  })

  it('acknowledges only the submitted occurrences the server confirms after a receipt timeout', async () => {
    const h = harness()
    const w = await h.start()
    const stalled = { kind: 'stall', key: 'task-a', occurrence: 'stall-1' }
    const changed = { ...stalled, occurrence: 'stall-2' }
    const binding = await w.bind()
    h.lookup.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
    expect(await w.boundView(binding, stalled, changed)).toEqual({})
    h.reply(active)
    await w.push(message(1))
    expect(JSON.parse(String(h.lookup.mock.calls[1]?.[1].body))).not.toHaveProperty('views')
    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceA], acceptedViews: [0], items: [active] }))
    expect(await w.boundView(binding, stalled, changed)).toEqual({ accepted: [0] })
  })

  it('rejects a previously bound view after the authenticated scope or subscription keys change', async () => {
    const h = harness()
    const w = await h.start()
    const binding = await w.bind()
    const view = { kind: 'stall', key: 'task-a', occurrence: 'stall-1' }
    h.lookup.mockResolvedValueOnce(Response.json({ scope: 'z'.repeat(22), items: [] }))
    expect(await w.boundView(binding, view)).toEqual({ stale: true })
    expect(JSON.parse(String(h.lookup.mock.calls[0]?.[1].body))).toMatchObject({ expectedScope: scope, views: [view] })

    const sent = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    h.lookup.mockImplementationOnce(async () => { sent.resolve(); return response.promise })
    const inFlight = w.boundView(binding, view)
    await sent.promise
    const queued = w.boundView(binding, view)
    h.subscribe.mockResolvedValue(subscription(endpoint, 2))
    response.resolve(Response.json({ scope, viewed: [occurrenceA], acceptedViews: [0], items: [] }))
    expect(await inFlight).toEqual({ stale: true })
    expect(await queued).toEqual({ stale: true })
    expect(h.lookup).toHaveBeenCalledTimes(2)
  })

  it('does not carry a viewed occurrence or its effects across registration scopes', async () => {
    const h = harness()
    const w = await h.start()
    h.reply({ ...active, occurrence: occurrenceB })
    await w.push(message(15, { occurrence: occurrenceB }))
    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceA], items: [{ ...active, occurrence: occurrenceB }] }))
    await w.view({ kind: 'question', key: 'agent-a', created: 1, turn: 2, stamp: 3 })

    const nextScope = 'd'.repeat(22)
    const nextTag = `wherdr-${nextScope}-${id}`
    h.subscribe.mockResolvedValue(subscription(`${endpoint}/new`))
    h.lookup.mockResolvedValueOnce(Response.json({
      scope: nextScope, items: [resolved, { ...active, occurrence: occurrenceA }],
    }))
    await w.push(message(16, { alert: { ...alert(16), scope: nextScope }, occurrence: occurrenceA, title: 'New registration' }))
    expect(h.shown.get(nextTag)?.title).toBe('New registration')
    expect(h.shown.has(tag)).toBe(true)
  })

  it('does not revive the revision last displayed by a silent correction after dismissal and restart', async () => {
    const h = harness()
    const w = await h.start()
    h.reply(summary(2, 'old'))
    await w.push(message(16, { url: review, summary: { count: 2, revision: 'old' } }))
    h.reply(summary(3, 'corrected'))
    await w.reconcile()
    expect(h.show.mock.calls.at(-1)?.[1]).toMatchObject({ silent: true, renotify: false })
    h.shown.delete(tag)

    const restarted = await h.start()
    h.reply(summary(3, 'corrected'))
    await restarted.push(message(17, { url: review, summary: { count: 3, revision: 'corrected' } }))
    expect(h.shown.has(tag)).toBe(false)
    h.reply(summary(4, 'new'))
    await restarted.push(message(18, { url: review, title: 'A new decision', summary: { count: 4, revision: 'new' } }))
    expect(h.shown.get(tag)?.title).toBe('A new decision')
  })

  it('shows only the unseen surviving decisions from a delayed first batch without its previews', async () => {
    const h = harness()
    const w = await h.start()
    h.reply({ ...summary(2, 'current'), members: [occurrenceB, occurrenceC], batchMembers: [occurrenceB] })
    await w.push(message(19, { url: review, title: 'Old count', body: 'Old previews', badge: 2, summary: { count: 2, revision: 'old' } }))
    expect(h.shown.get(tag)).toMatchObject({ title: '1 decision waits for you', body: '' })
    expect(h.badge).not.toHaveBeenCalled()

    h.reply({ ...summary(2, 'current'), members: [occurrenceB, occurrenceC] })
    await w.reconcile()
    expect(h.shown.get(tag)?.title).toBe('1 decision waits for you')
    h.shown.delete(tag)
    const restarted = await h.start()
    h.reply({ ...summary(2, 'current'), members: [occurrenceB, occurrenceC], batchMembers: [occurrenceC] })
    await restarted.push(message(20, { url: review, title: '2 decisions wait for you', body: 'New decision', summary: { count: 2, revision: 'current' } }))
    expect(h.shown.get(tag)).toMatchObject({ title: '1 decision waits for you', body: '' })
  })

  it.each([
    { dismissed: false, during: 'still visible' },
    { dismissed: true, during: 'dismissed during lookup' },
  ])('only carries the delayed partial summary if it is $during', async ({ dismissed }) => {
    const h = harness()
    const w = await h.start()
    const first = { ...summary(2, 'a-b'), members: [occurrenceA, occurrenceB] }
    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceA], items: [] }))
    await w.view({ kind: 'decision', key: 'decision-a' })
    h.reply({ ...first, batchMembers: first.members })
    await w.push(message(19, { url: review, summary: summary(2, 'a-b') }))
    expect(h.shown.get(tag)).toMatchObject({ title: '1 decision waits for you', body: '' })

    const current = { ...summary(3, 'a-b-c'), members: [occurrenceA, occurrenceB, occurrenceC] }
    h.lookup.mockImplementationOnce(async () => {
      if (dismissed) h.shown.delete(tag)
      return Response.json({ scope, items: [{ ...current, batchMembers: first.members }, { ...current, batchMembers: [occurrenceC] }] })
    })
    await w.push(message(20, { url: review, title: '3 decisions wait for you', body: 'New decision preview', badge: 3, summary: summary(3, 'a-b-c') }))
    expect.soft(h.shown.get(tag)).toMatchObject({ title: dismissed ? '1 decision waits for you' : '2 decisions wait for you', body: '' })
    expect(h.badge).not.toHaveBeenCalled()

    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceC], items: [current] }))
    await w.view({ kind: 'decision', key: 'decision-c' })
    if (dismissed) {
      expect(h.shown.has(tag)).toBe(false)
    } else {
      expect(h.shown.get(tag)).toMatchObject({ title: '1 decision waits for you', body: '' })
      expect(h.show.mock.calls.at(-1)?.[1]).toMatchObject({ silent: true, renotify: false })
    }
  })

  it.each([
    { fresh: false, description: 'only covered' },
    { fresh: true, description: 'both covered and new' },
  ])('does not revive a dismissed corrected decision when a rebased batch has $description members', async ({ fresh }) => {
    const h = harness()
    const w = await h.start()
    const occurrenceD = 'D'.repeat(22)
    h.reply({ ...summary(3, 'b-c-d'), members: [occurrenceB, occurrenceC, occurrenceD], batchMembers: [occurrenceB] })
    await w.push(message(19, { url: review, summary: summary(2, 'a-b') }))
    expect(h.shown.get(tag)).toMatchObject({ title: '1 decision waits for you', body: '' })
    h.shown.delete(tag)

    const restarted = await h.start()
    const surviving = fresh ? [occurrenceB, occurrenceD] : [occurrenceB]
    h.reply({ ...summary(surviving.length, 'smaller'), members: surviving, batchMembers: surviving })
    await restarted.push(message(20, { url: review, title: '3 decisions wait for you', body: 'Old decision previews', summary: summary(3, 'b-c-d') }))
    if (fresh) {
      expect(h.shown.get(tag)).toMatchObject({ title: '1 decision waits for you', body: '' })
    } else {
      expect(h.shown.has(tag)).toBe(false)
    }
  })

  it('silently adds unread decisions from an older batch without rolling back a newer delivery', async () => {
    const h = harness()
    const w = await h.start()
    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceA], items: [] }))
    await w.view({ kind: 'decision', key: 'decision-4' })

    const current = { ...summary(3, '4-5-6'), members: [occurrenceA, occurrenceB, occurrenceC] }
    const newest = { ...current, batchMembers: [occurrenceC] }
    const newestAlert = { ...alert(26), token: 'y'.repeat(48) }
    h.reply(newest)
    await w.push(message(26, { alert: newestAlert, url: review, summary: summary(3, '4-5-6') }))
    expect(h.shown.get(tag)).toMatchObject({ title: '1 decision waits for you', body: '' })

    const older = message(24, {
      url: '/#/decisions', body: 'Outdated previews', badge: 2, summary: summary(2, '4-5'),
    })
    h.reply(newest, current)
    await w.push(older)
    expect(h.shown.get(tag)?.title).toBe('1 decision waits for you')
    expect(h.show).toHaveBeenCalledTimes(1)

    h.reply(newest, { ...current, batchMembers: [occurrenceA, occurrenceB] })
    await w.push(older)
    expect(h.shown.get(tag)).toMatchObject({ title: '2 decisions wait for you', body: '', data: { alert: newestAlert, url: review } })
    expect(h.show.mock.calls.at(-1)?.[1]).toMatchObject({ silent: true, renotify: false })
    expect(h.badge).not.toHaveBeenCalled()

    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceC], items: [newest] }))
    await w.view({ kind: 'decision', key: 'decision-6' })
    expect(h.shown.get(tag)).toMatchObject({ title: '1 decision waits for you', body: '', data: { alert: newestAlert } })

    h.shown.delete(tag)
    const restarted = await h.start()
    await restarted.push(message(25, { title: 'Superseded alert', badge: 9 }))
    expect(h.shown.has(tag)).toBe(false)
    expect(h.badge).not.toHaveBeenCalled()
  })

  it.each([false, true])('silently shows an unread older batch after reading the newer one (private: %s)', async (hidden) => {
    const h = harness()
    const w = await h.start()
    const current = { ...summary(3, '4-5-6'), members: [occurrenceA, occurrenceB, occurrenceC] }
    const newest = { ...current, batchMembers: [occurrenceC] }
    const newer = message(26, { url: review, summary: summary(3, '4-5-6') })
    const older = message(24, {
      url: review, body: 'Outdated previews', badge: 2, summary: summary(2, '4-5'),
    })
    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceA], items: [] }))
    await w.view({ kind: 'decision', key: 'decision-4' })
    h.reply(newest)
    await w.push(newer)
    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceC], items: [newest] }))
    await w.view({ kind: 'decision', key: 'decision-6' })
    expect(h.shown.has(tag)).toBe(false)

    const restarted = await h.start()
    for (const status of [unknown, { state: 'foreign' }, current]) {
      h.reply(status)
      await restarted.push(older)
      expect(h.shown.has(tag)).toBe(false)
    }
    h.reply({ ...current, batchMembers: [occurrenceA, occurrenceB], ...(hidden && { private: true }) })
    await restarted.push(older)
    expect.soft(h.shown.get(tag)).toMatchObject(hidden
      ? { title: 'wherdr', body: 'An agent needs you', data: { url: '/', private: true } }
      : { title: '1 decision waits for you', body: '' })
    expect.soft(h.show.mock.calls.at(-1)?.[1]).toMatchObject({ silent: true, renotify: false })
    expect(h.badge).not.toHaveBeenCalled()
    const displayed = h.shown.get(tag)
    if (hidden) expect(displayed?.data).not.toHaveProperty('summary')

    h.reply(newest)
    await restarted.push(newer)
    expect(h.shown.get(tag)).toBe(displayed)
    const replayed = await h.start()
    h.shown.delete(tag)
    await replayed.push(message(25, { title: 'Superseded alert', badge: 9 }))
    expect(h.shown.has(tag)).toBe(false)
    h.reply({ ...current, batchMembers: [occurrenceA, occurrenceB] })
    await replayed.push(older)
    expect(h.shown.has(tag)).toBe(false)
    expect(h.show).toHaveBeenCalledTimes(2)
  })

  it('keeps only already delivered legacy members after reversed deliveries cover the summary', async () => {
    const h = harness()
    const w = await h.start()
    const full = { ...summary(2, '4-5'), members: [occurrenceA, occurrenceB] }
    const first = { ...full, batchMembers: [occurrenceA] }
    const second = { ...full, batchMembers: [occurrenceB] }
    const alert5 = alert(25)
    h.reply(second)
    await w.push(message(25, { url: review, summary: summary(2, '4-5') }))
    expect(h.shown.get(tag)?.title).toBe('1 decision waits for you')

    h.reply(second, first)
    await w.push(message(24, { url: review, summary: summary(1, '4') }))
    expect(h.shown.get(tag)).toMatchObject({ title: '2 decisions wait for you', data: { alert: alert5 } })

    const grown = { ...summary(3, '4-5-6'), members: [occurrenceA, occurrenceB, occurrenceC] }
    h.reply({ ...grown, batchMembers: second.batchMembers })
    await w.reconcile()
    expect.soft(h.shown.get(tag)).toMatchObject({ title: '2 decisions wait for you', body: '', data: { alert: alert5 } })
    expect.soft(h.show.mock.calls.at(-1)?.[1]).toMatchObject({ silent: true, renotify: false })
    h.shown.delete(tag)

    const restarted = await h.start()
    h.reply({ ...summary(2, '5-6'), members: [occurrenceB, occurrenceC], batchMembers: [occurrenceC] })
    await restarted.push(message(26, { url: review, body: 'Outdated previews', summary: summary(3, '4-5-6') }))
    expect(h.shown.get(tag)).toMatchObject({ title: '1 decision waits for you', body: '' })
    expect(h.show).toHaveBeenCalledTimes(4)
  })

  it('shrinks a legacy group silently when an individual decision arrives and never revives its dismissed replay', async () => {
    const h = harness()
    const w = await h.start()
    const full = { ...summary(2, 'original'), members: [occurrenceA, occurrenceB] }
    h.reply({ ...full, batchMembers: full.members })
    await w.push(message(24, { url: review, title: '2 decisions wait for you', summary: summary(2, 'original') }))
    const otherId = 'c'.repeat(22)
    const otherTag = `wherdr-${scope}-${otherId}`
    const exact = message(25, { alert: alert(25, otherId), title: 'DEMO-3: Which port?', occurrence: occurrenceC, url: '/#/board?task=DEMO-3' })
    h.reply({ ...summary(2, 'changed'), members: [occurrenceB, occurrenceC], batchMembers: [occurrenceB] }, { ...active, occurrence: occurrenceC })
    await w.push(exact)
    expect(h.shown.get(tag)?.title).toBe('1 decision waits for you')
    expect(h.show.mock.calls.at(-2)?.[1]).toMatchObject({ silent: true, renotify: false })
    expect(h.shown.get(otherTag)?.title).toBe('DEMO-3: Which port?')
    h.shown.delete(otherTag)
    const restarted = await h.start()
    h.reply({ ...summary(1, 'cleared'), members: [occurrenceC], batchMembers: [] })
    await restarted.push(exact)
    expect(h.shown.size).toBe(0)
    expect(h.show).toHaveBeenCalledTimes(3)
  })

  it('does not notify for a delayed batch when its only surviving decision was viewed without acting', async () => {
    const h = harness()
    const w = await h.start()
    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceB], items: [] }))
    await w.view({ kind: 'decision', key: 'decision-b' })
    h.reply({ ...summary(2, 'current'), members: [occurrenceB, occurrenceC], batchMembers: [occurrenceB] })
    await w.push(message(19, { url: review, summary: { count: 2, revision: 'old' } }))
    expect(h.shown.has(tag)).toBe(false)
  })

  it('silently removes just the viewed decision from a visible summary and closes it after the last view', async () => {
    const h = harness()
    const w = await h.start()
    const current = { ...summary(2, 'current'), members: [occurrenceA, occurrenceB] }
    h.reply({ ...current, batchMembers: current.members })
    await w.push(message(19, { url: review, title: '2 decisions wait for you', body: 'Two previews', summary: { count: 2, revision: 'current' } }))
    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceA], items: [current] }))
    await w.view({ kind: 'decision', key: 'decision-a' })
    expect(h.show.mock.calls.at(-1)).toEqual(['1 decision waits for you', expect.objectContaining({ silent: true, body: '' })])
    h.lookup.mockResolvedValueOnce(Response.json({ scope, viewed: [occurrenceB], items: [current] }))
    await w.view({ kind: 'decision', key: 'decision-b' })
    expect(h.shown.has(tag)).toBe(false)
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

  it('keeps a summary delivered while its decisions could not be read until those are settled', async () => {
    const h = harness()
    const w = await h.start()
    h.reply(unknown)
    await w.push(message(20, { url: review, title: '2 decisions wait for you', summary: summary(2, 'sent') }))
    // Another decision counts now: the revision is not the one sent.
    const members = [occurrenceA, occurrenceB, occurrenceC]
    h.reply({ ...summary(3, 'now'), members })
    await w.reconcile()
    expect(h.shown.get(tag)?.title).toBe('2 decisions wait for you')
    h.reply({ ...summary(3, 'now'), members, batchMembers: [occurrenceA, occurrenceB], batchSize: 2 })
    await w.reconcile()
    expect(h.shown.get(tag)?.title).toBe('2 decisions wait for you')
    h.reply({ ...summary(2, 'later'), members: [occurrenceB, occurrenceC], batchMembers: [occurrenceB] })
    await w.reconcile()
    expect(h.shown.get(tag)?.title).toBe('1 decision waits for you')
    h.reply({ ...summary(1, 'last'), members: [occurrenceC], batchMembers: [] })
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
  })

  it('keeps the count of a summary whose batch held only its new decisions, until none is open', async () => {
    const h = harness()
    const w = await h.start()
    h.reply(unknown)
    await w.push(message(20, { url: review, title: '3 decisions wait for you', body: 'Which port?', summary: summary(3, 'sent') }))
    const sent = h.shown.get(tag)
    const open = [occurrenceA, occurrenceB, occurrenceC, 'D'.repeat(22)]
    h.reply({ ...summary(4, 'now'), members: open, batchMembers: [occurrenceC], batchSize: 1 })
    await w.reconcile()
    // Its new decision is settled: which others it counts is still not known.
    h.reply({ ...summary(3, 'later'), members: open.filter(id => id !== occurrenceC), batchMembers: [], batchSize: 1 })
    await w.reconcile()
    expect(h.shown.get(tag)).toBe(sent)
    h.reply(summary(0, 'none'))
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
  })

  it('redacts a summary whose decisions are not known, without losing what it was sent for', async () => {
    const h = harness()
    const w = await h.start()
    h.reply(unknown)
    await w.push(message(20, { url: review, title: '2 decisions wait for you', body: 'Which port?', summary: summary(2, 'sent') }))
    const members = [occurrenceA, occurrenceB, occurrenceC]
    h.reply({ ...summary(3, 'now'), members, private: true })
    await w.reconcile()
    expect(h.shown.get(tag)).toMatchObject({ title: 'wherdr', body: 'An agent needs you', data: { url: '/', private: true } })
    expect(h.show.mock.calls.at(-1)?.[1]).toMatchObject({ silent: true, renotify: false })
    h.reply({ ...summary(3, 'now'), members, private: true })
    await w.reconcile()
    expect(h.show).toHaveBeenCalledTimes(2)
    // The revision it was sent for is back: its two decisions are known from now on.
    h.reply({ ...summary(2, 'sent'), members: [occurrenceA, occurrenceB], private: true })
    await w.reconcile()
    h.reply({ ...summary(2, 'later'), members: [occurrenceB, occurrenceC], private: true })
    await w.reconcile()
    expect(h.shown.get(tag)).toMatchObject({ title: 'wherdr', body: 'An agent needs you' })
    h.reply({ ...summary(1, 'last'), members: [occurrenceC], private: true })
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
  })

  it.each([
    ['the revision it was sent for', { ...summary(2, 'sent'), members: [occurrenceA, occurrenceB] }],
    ['its whole batch', { ...summary(3, 'now'), members: [occurrenceA, occurrenceB, occurrenceC], batchMembers: [occurrenceA, occurrenceB], batchSize: 2 }],
  ])('remembers the decisions of a summary once %s tells them, after the batch expired', async (_name, known) => {
    const h = harness()
    const w = await h.start()
    h.reply(unknown)
    await w.push(message(20, { url: review, title: '2 decisions wait for you', body: 'Which port?', summary: summary(2, 'sent') }))
    h.reply(known)
    await w.reconcile()
    expect(h.shown.get(tag)).toMatchObject({ title: '2 decisions wait for you', body: known.revision === 'sent' ? 'Which port?' : '' })
    expect(h.show.mock.calls.at(-1)?.[1]).toMatchObject({ silent: true, renotify: false })
    h.reply(known)
    await w.reconcile()
    expect(h.show).toHaveBeenCalledTimes(2)
    const restarted = await h.start()
    h.reply({ ...summary(2, 'later'), members: [occurrenceB, occurrenceC] })
    await restarted.reconcile()
    expect(h.shown.get(tag)?.title).toBe('1 decision waits for you')
    h.reply({ ...summary(1, 'last'), members: [occurrenceC] })
    await restarted.reconcile()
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

  it('can redact an existing scoped summary and closes the redacted notice at zero', async () => {
    const h = harness()
    const w = await h.start()
    h.reply(summary(1, 'a'))
    await w.push(message(22, { url: review, title: '1 decision waits for you', body: 'Sensitive preview', summary: { count: 1, revision: 'a' } }))
    h.reply({ ...summary(1, 'a'), private: true })
    await w.reconcile()
    expect(h.shown.get(tag)).toMatchObject({ title: 'wherdr', body: 'An agent needs you', data: expect.objectContaining({ url: '/', private: true }) })
    h.reply(resolved)
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
  })

  it('leaves an unscoped legacy summary untouched by a replacement registration and rejects an unproven stale batch', async () => {
    const h = harness()
    const w = await h.start()
    const current = summary(1, 'current')
    h.reply(current)
    await w.push(message(23, { url: review, title: 'Stale', badge: 3, summary: { count: 3, revision: 'old' } }))
    expect(h.shown.has(tag)).toBe(false)
    expect(h.badge).not.toHaveBeenCalled()
    await h.show('2 decisions wait for you', { tag: 'pm-decisions', data: { url: review } })
    h.reply(current)
    await w.push(message(24, { url: review, title: '1 decision waits for you', summary: { count: 1, revision: 'current' } }))
    expect(h.shown.has(tag)).toBe(true)
    h.lookup.mockImplementationOnce(async (_url, request) => {
      const query = JSON.parse(String(request.body))
      return Response.json({ scope, items: query.items.map(() => resolved) })
    })
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
    expect(h.shown.get('pm-decisions')?.title).toBe('2 decisions wait for you')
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
      return Response.json({ scope, items: [summary(2, 'b')] })
    })
    await w.reconcile()
    expect(h.shown.has(tag)).toBe(false)
    await w.push(message(31))
    h.lookup.mockImplementationOnce(async () => {
      await h.show('Replacement', { tag, data: { alert: alert(32), url: '/#/a/agent' } })
      return Response.json({ scope, items: [resolved] })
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
