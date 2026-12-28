import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const sendNotification = vi.fn()
vi.mock('web-push', () => ({
  default: {
    generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
    setVapidDetails: () => {},
    sendNotification: (...args: unknown[]) => sendNotification(...args),
  },
}))

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherdr-push-'))
let push: typeof import('../server/utils/push')

beforeAll(async () => {
  process.env.DATA_DIR = dir
  process.env.APP_URL = 'https://wherdr.example/'
  vi.resetModules()
  push = await import('../server/utils/push')
  push.initVapid()
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const sub = (endpoint: string): import('../server/utils/push').PushSub =>
  ({ endpoint, keys: { p256dh: 'k', auth: 'a' }, lang: 'fr', addedAt: '2026-01-01T00:00:00.000Z' })

describe('envoi Web Push', () => {
  it('keeps a subscription saved during sending and marks the expired device instead of dropping it', async () => {
    await push.writeSubs([sub('https://push.example/dead'), sub('https://push.example/live')])
    sendNotification.mockImplementation(async (s: { endpoint: string }) => {
      if (s.endpoint.endsWith('/dead')) {
        // A new device subscribes while sending is in progress.
        await push.writeSubs([...await push.readSubs(), sub('https://push.example/new')])
        throw Object.assign(new Error('gone'), { statusCode: 410, body: 'secret provider body' })
      }
    })
    expect(await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/' })).toBe(1)
    const subs = await push.readSubs()
    expect(subs.map(s => s.endpoint)).toEqual(['https://push.example/dead', 'https://push.example/live', 'https://push.example/new'])
    expect(subs.map(s => s.last?.status)).toEqual(['expired', 'ok', undefined])
    expect(subs[0]!.last!.code).toBe(410)
    expect(fs.readFileSync(path.join(dir, 'push.json'), 'utf8')).not.toContain('secret provider body')
    // An expired device is not tried again.
    sendNotification.mockClear()
    sendNotification.mockResolvedValue(undefined)
    expect(await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/' })).toBe(2)
    expect(sendNotification.mock.calls.map(c => (c[0] as { endpoint: string }).endpoint)).not.toContain('https://push.example/dead')
  })

  it('records each device\'s own result: one success does not hide another failure', async () => {
    await push.writeSubs([sub('https://push.example/a'), sub('https://push.example/b'), sub('https://push.example/c')])
    sendNotification.mockReset()
    sendNotification.mockImplementation(async (s: { endpoint: string }) => {
      if (s.endpoint.endsWith('/b')) throw Object.assign(new Error('forbidden'), { statusCode: 403 })
      if (s.endpoint.endsWith('/c')) throw Object.assign(new Error('reset'), { code: 'ECONNRESET' })
    })
    expect(await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/' })).toBe(1)
    const views = push.pushDeviceViews(await push.readSubs(), 'https://push.example/b')
    expect(views.map(v => [v.last?.status, v.last?.code, v.current])).toEqual([['ok', undefined, false], ['rejected', 403, true], ['network', undefined, false]])
    expect(views.every(v => /^[0-9a-f]{16}$/.test(v.id))).toBe(true)
    expect(JSON.stringify(views)).not.toContain('push.example')
    // A later success on b replaces its failure without touching c.
    sendNotification.mockReset()
    sendNotification.mockResolvedValue(undefined)
    await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/' }, s => s.endpoint.endsWith('/b'))
    expect((await push.readSubs()).map(s => s.last?.status)).toEqual(['ok', 'ok', 'network'])
  })

  it('drops a device expired for longer than the keep delay', () => {
    const now = Date.parse('2026-06-01T00:00:00Z')
    const old = { ...sub('https://push.example/old'), last: { at: '2026-04-01T00:00:00.000Z', status: 'expired' as const, code: 410 } }
    const recent = { ...sub('https://push.example/recent'), last: { at: '2026-05-30T00:00:00.000Z', status: 'expired' as const, code: 410 } }
    expect(push.recordDeliveries([old, recent], new Map(), now).map(s => s.endpoint)).toEqual(['https://push.example/recent'])
  })

  it('sends each device its language, English by default', async () => {
    const en = { ...sub('https://push.example/en'), lang: 'en' as const }
    const old = { ...sub('https://push.example/old'), lang: undefined as unknown as 'en' }
    await push.writeSubs([sub('https://push.example/fr'), en, old])
    const got: Record<string, { title: string, body: string, titleFr?: string }> = {}
    sendNotification.mockReset()
    sendNotification.mockImplementation(async (s: { endpoint: string }, body: string) => { got[s.endpoint.split('/').pop()!] = JSON.parse(body) })
    const { title, titleFr } = push.agentNotificationTitle('blocked', 'Claude')
    expect(await push.pushSend({ title, titleFr, body: 'Run it?', tag: 'x', url: '/' })).toBe(3)
    expect(got.fr!.title).toBe('Claude attend ta réponse')
    expect(got.en!.title).toBe('Claude needs your input')
    expect(got.old!.title).toBe('Claude needs your input')
    expect(got.en!.body).toBe('Run it?')
    expect(got.fr!.titleFr).toBeUndefined()
  })

  it('Do not disturb drops every notification, whatever the notification rules allowed', async () => {
    await push.writeSubs([sub('https://push.example/a'), { ...sub('https://push.example/b'), quiet: { until: null } }])
    sendNotification.mockReset()
    sendNotification.mockResolvedValue(undefined)
    expect(await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/' })).toBe(1)
    await push.writeGlobalQuiet({ until: null })
    expect(await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/' })).toBe(0)
    // The explicit test notification still goes through.
    expect(await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/' }, undefined, true)).toBe(2)
    await push.writeGlobalQuiet(null)
  })

  it('Private notifications: every push shows one generic line, no user text, title or link', async () => {
    await push.writeSubs([sub('https://push.example/a')])
    const sent: string[] = []
    sendNotification.mockReset()
    sendNotification.mockImplementation(async (_s: unknown, body: string) => { sent.push(body) })
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ v: 1, settings: { privateNotifications: '1' } }))
    const secret = { title: 'laptop · Fix login', titleFr: 'Corriger', body: 'Open https://login.example/x?code=1', bodyFr: 'Ouvre', tag: 'pane-w1:p1', url: '/#/a/w1%3Ap1', badge: 2 }
    expect(await push.pushSend(secret)).toBe(1)
    expect(JSON.parse(sent[0]!)).toEqual({ title: 'wherdr', body: 'An agent needs you', tag: 'pane-w1:p1', url: '/', private: true })
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ v: 1, settings: {} }))
    await push.pushSend(secret)
    expect(JSON.parse(sent[1]!).body).toBe(secret.bodyFr)
  })
})

describe('tracked Web Push', () => {
  it('orders sends by invocation, without letting the push provider replace a new alert with a late send', async () => {
    await push.writeSubs([sub('https://push.example/first'), sub('https://push.example/second')])
    sendNotification.mockReset()
    const oldDone = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const messages = new Map<string, Array<{ tag: string, alert: { issued: number, scope: string }, badge: number }>>()
    sendNotification.mockImplementation(async (s, raw) => {
      const message = JSON.parse(raw)
      const list = messages.get(s.endpoint) ?? []
      if (!messages.has(s.endpoint)) messages.set(s.endpoint, list)
      list.push(message)
      if (s.endpoint.endsWith('/first') && message.badge === 1) {
        started.resolve()
        await oldDone.promise
      }
    })
    const send = (turn: number) => push.pushSend({
      title: 'Agent needs you', body: 'Work', tag: 'pane-terminal-private', url: '/#/a/terminal', badge: turn,
      source: { kind: 'question', key: 'terminal-private', turn },
    })
    const old = send(1)
    await started.promise
    try {
      expect(await send(2)).toBe(2)
    } finally {
      oldDone.resolve()
    }
    expect(await old).toBe(2)
    for (const [, raw, opts] of sendNotification.mock.calls) {
      expect(JSON.parse(raw).source).toBeUndefined()
      expect(JSON.parse(raw).tag).not.toContain('terminal-private')
      expect(opts.topic).toBeUndefined()
    }
    const [newer, older] = messages.get('https://push.example/second')!
    expect([newer!.badge, older!.badge]).toEqual([2, 1])
    expect(newer!.tag).toBe(older!.tag)
    expect(newer!.alert.issued).toBeGreaterThan(older!.alert.issued)
    expect(newer!.alert.issued).toBe(messages.get('https://push.example/first')![1]!.alert.issued)
    expect(newer!.alert.scope).not.toBe(messages.get('https://push.example/first')![1]!.alert.scope)
  })

  it('orders new tickets after a restart and suppresses private badge and decision preview metadata', async () => {
    await push.writeSubs([sub('https://push.example/phone')])
    sendNotification.mockReset()
    sendNotification.mockResolvedValue(undefined)
    const payload = { title: 'Review decisions', titleFr: 'Décisions', body: 'Open reviews', bodyFr: 'En attente',
      tag: 'pm-decisions', url: '/#/review', badge: 9,
      private: true as const, source: { kind: 'decisions' as const }, summary: { count: 9, revision: 'old' } }
    await push.pushSend(payload)
    const old = JSON.parse(sendNotification.mock.calls[0]![1])
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 120_000)
    try {
      // Reload only to simulate losing the process's in-memory issuance order.
      vi.resetModules()
      push = await import('../server/utils/push')
      push.initVapid()
      await push.pushSend(payload)
    } finally {
      clock.mockRestore()
    }
    const current = JSON.parse(sendNotification.mock.calls[1]![1])
    expect(current.alert.issued).toBeGreaterThan(old.alert.issued)
    expect(current.tag).toBe(old.tag)
    expect(current).toMatchObject({ title: 'wherdr', body: 'An agent needs you', url: '/', private: true })
    expect(current).not.toHaveProperty('summary')
    expect(current).not.toHaveProperty('badge')
    expect(current.summaryRevision).toBe(old.summaryRevision)
    expect(current.summaryRevision).not.toBe('old')
    const resolve = () => ({ state: 'summary' as const, count: 9, revision: 'old' })
    expect(await push.reconcilePushTray('https://push.example/phone', [{ alert: old.alert }], () => resolve))
      .toEqual({ items: [{ state: 'summary', count: 9, revision: current.summaryRevision }] })
  })

  it('uses the current private setting for tracked pushes and existing summary statuses', async () => {
    const device = sub('https://push.example/phone')
    await push.writeSubs([device])
    sendNotification.mockReset()
    sendNotification.mockResolvedValue(undefined)
    const settings = path.join(dir, 'settings.json')
    const payload = { title: 'Review decisions', titleFr: 'Décisions', body: 'Open reviews', bodyFr: 'En attente',
      tag: 'pm-decisions', url: '/#/review', badge: 9, source: { kind: 'decisions' as const },
      summary: { count: 9, revision: 'open' } }
    expect(await push.pushSend(payload)).toBe(1)
    const visible = JSON.parse(sendNotification.mock.calls[0]![1])
    const resolve = vi.fn(() => ({ state: 'summary' as const, ...payload.summary }))
    const items = [{ alert: visible.alert }]
    const status = { state: 'summary', ...visible.summary }
    fs.writeFileSync(settings, JSON.stringify({ v: 1, settings: { privateNotifications: '1' } }))
    try {
      expect(await push.reconcilePushTray(device.endpoint, items, () => resolve))
        .toEqual({ items: [{ ...status, private: true }] })
      expect(await push.pushSend(payload)).toBe(1)
      const redacted = JSON.parse(sendNotification.mock.calls[1]![1])
      expect(redacted).toEqual({
        title: 'wherdr', body: 'An agent needs you', url: '/', private: true, tag: visible.tag,
        alert: { ...visible.alert, issued: expect.any(Number), token: expect.any(String) },
        summaryRevision: status.revision,
      })
      items.push({ alert: redacted.alert })
    } finally {
      fs.writeFileSync(settings, JSON.stringify({ v: 1, settings: {} }))
    }
    expect(await push.reconcilePushTray(device.endpoint, items, () => resolve)).toEqual({ items: [status, status] })
    expect(resolve).toHaveBeenLastCalledWith(payload.source)
  })

  it('resolves only authenticated alerts for the currently registered device and fails unknown when authority is unreadable', async () => {
    const first = sub('https://push.example/first')
    const second = sub('https://push.example/second')
    await push.writeSubs([first, second])
    sendNotification.mockReset()
    sendNotification.mockResolvedValue(undefined)
    await push.pushSend({
      title: 'Agent needs you', body: 'Work', tag: 'pane-terminal-private', url: '/#/a/terminal',
      source: { kind: 'question', key: 'terminal-private', turn: 1 },
    })
    const item = (i: number) => ({ alert: JSON.parse(sendNotification.mock.calls[i]![1]).alert })
    const firstItem = item(0)
    const secondItem = item(1)
    const invalid = { alert: { ...firstItem.alert, issued: firstItem.alert.issued - 1 } }
    const legacy = { tag: 'pm-decisions', url: '/#/review', kind: 'question', key: 'forged' }
    const resolver = vi.fn(async (input: unknown) => {
      if (input && typeof input === 'object' && !('kind' in input)) throw new Error('unreadable')
      return { state: 'resolved' as const }
    })
    const factory = () => resolver
    expect(await push.reconcilePushTray(first.endpoint, [firstItem, secondItem, invalid, legacy], factory))
      .toEqual({ items: [{ state: 'resolved' }, { state: 'foreign' }, { state: 'unknown' }, { state: 'unknown' }] })
    expect(resolver).toHaveBeenCalledTimes(2)
    expect(resolver).toHaveBeenCalledWith({ kind: 'question', key: 'terminal-private', turn: 1 })
    expect(resolver).toHaveBeenCalledWith({ tag: 'pm-decisions', url: '/#/review' })
    resolver.mockClear()
    await push.writeSubs([second])
    expect(await push.reconcilePushTray(first.endpoint, [firstItem, legacy], factory))
      .toEqual({ items: [{ state: 'foreign' }, { state: 'unknown' }] })
    fs.writeFileSync(path.join(dir, 'push.json'), '{"subs":[')
    expect(await push.reconcilePushTray(second.endpoint, [secondItem], factory)).toEqual({ items: [{ state: 'unknown' }] })
    expect(resolver).not.toHaveBeenCalled()
  })

  it('does not return authority state when the registered device was removed during reconciliation', async () => {
    const device = sub('https://push.example/phone')
    await push.writeSubs([device])
    sendNotification.mockReset()
    sendNotification.mockResolvedValue(undefined)
    await push.pushSend({ title: 'Review', body: 'Work', tag: 'pm-decisions', url: '/#/review', source: { kind: 'decisions' } })
    const item = { alert: JSON.parse(sendNotification.mock.calls[0]![1]).alert }
    const reply = await push.reconcilePushTray(device.endpoint, [item], () => async () => {
      await push.writeSubs([])
      return { state: 'summary', count: 2, revision: 'open' }
    })
    expect(reply).toEqual({ items: [{ state: 'foreign' }] })
  })
})

describe('Web Push after Lock all devices', () => {
  it('sends nothing to a subscription saved under an earlier lock generation, and removes it', async () => {
    const { auth } = await import('../server/utils/http')
    auth._db().credentials.push({ id: 'k1', publicKey: 'x', counter: 0, transports: [], name: 'iPhone', createdAt: '2026-01-01T00:00:00.000Z' })
    const cookie = auth._sessionCookie({ headers: {} }).split(';')[0]!
    const before = auth.generation()
    // Subscribed while unlocked; an untagged one comes from an earlier version.
    await push.writeSubs([{ ...sub('https://push.example/phone'), gen: before }, sub('https://push.example/legacy')])
    sendNotification.mockReset()
    sendNotification.mockResolvedValue(undefined)
    expect(await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/', source: { kind: 'decisions' } })).toBe(2)
    const saved = { alert: JSON.parse(sendNotification.mock.calls[0]![1]).alert }
    const legacy = { alert: JSON.parse(sendNotification.mock.calls[1]![1]).alert }

    auth.lockAll({ headers: { cookie } })
    expect(auth.generation()).not.toBe(before)
    const resolve = vi.fn(() => ({ state: 'resolved' as const }))
    expect(await push.reconcilePushTray('https://push.example/phone', [saved], () => resolve)).toEqual({ items: [{ state: 'foreign' }] })
    expect(await push.reconcilePushTray('https://push.example/legacy', [legacy], () => resolve)).toEqual({ items: [{ state: 'foreign' }] })
    expect(resolve).not.toHaveBeenCalled()
    sendNotification.mockClear()
    // Even when the subscription is still on disk (saved by a request under way).
    expect(await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/' }, undefined, true)).toBe(1)
    expect(sendNotification.mock.calls.map(c => (c[0] as { endpoint: string }).endpoint)).toEqual(['https://push.example/legacy'])
    expect((await push.readSubs()).map(s => s.endpoint)).toEqual(['https://push.example/legacy'])

    // The Lock all devices route drops every subscription, untagged ones included.
    expect(await push.dropAllSubs()).toBe(1)
    sendNotification.mockClear()
    expect(await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/' }, undefined, true)).toBe(0)
    expect(sendNotification).not.toHaveBeenCalled()
    // Once unlocked again, the device subscribes under the new generation.
    await push.writeSubs([{ ...sub('https://push.example/phone'), gen: auth.generation() }])
    expect(await push.pushSend({ title: 't', body: 'b', tag: 'x', url: '/' }, undefined, true)).toBe(1)
  })
})

describe('subscriptions file', () => {
  it('devices subscribing at the same time all stay listed', async () => {
    await push.writeSubs([])
    await Promise.all(['a', 'b', 'c'].map(n => push.updateSubs(all => [...all, sub(`https://push.example/${n}`)])))
    expect((await push.readSubs()).map(s => s.endpoint).sort()).toEqual(['a', 'b', 'c'].map(n => `https://push.example/${n}`))
  })
  it('an unreadable file is never written over with an empty list', async () => {
    const file = path.join(dir, 'push.json')
    fs.writeFileSync(file, '{"subs":[{"endpoint":"https://push.example/a"')
    await expect(push.dropAllSubs()).rejects.toThrow()
    await expect(push.updateSubs(all => all)).rejects.toThrow()
    expect(fs.readFileSync(file, 'utf8')).toBe('{"subs":[{"endpoint":"https://push.example/a"')
    expect(await push.readSubs()).toEqual([])
  })
})
