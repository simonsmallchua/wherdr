import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createApp, createRouter, toNodeListener } from 'h3'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { coreRouteAllowed } from '../shared/coreRoutes'
import { NOTIFICATION_EVENTS, type NotificationEvent } from '../shared/notificationRules'
import type { Auth } from '../server/utils/auth'
import type * as Push from '../server/utils/push'

const sendNotification = vi.fn()
vi.mock('web-push', () => ({
  default: {
    generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
    setVapidDetails: () => {},
    sendNotification: (...args: unknown[]) => sendNotification(...args),
  },
}))

const data = mkdtempSync(path.join(tmpdir(), 'wherdr-example-'))
const route = '/api/push/example'
const settingsUrl = '/#/settings?section=notifications'
let server: http.Server
let base: string
let push: typeof Push
let auth: Auth
let now = Date.now()
const passkey = { id: 'k1', publicKey: 'key', counter: 0, transports: [], name: 'Phone', createdAt: '2026-01-01T00:00:00.000Z' }

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', data)
  vi.stubEnv('APP_URL', 'https://wherdr.example/')
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  // The push modules read DATA_DIR during import, so set the isolated directory first.
  const httpHelpers = await import('../server/utils/http')
  auth = httpHelpers.auth
  push = await import('../server/utils/push')
  push.initVapid()
  const { default: handler } = await import('../server/api/push/example.post')
  const app = createApp().use(createRouter().post(route, handler))
  server = http.createServer(toNodeListener(app))
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  if (server) {
    const closed = Promise.withResolvers<void>()
    server.close(() => closed.resolve())
    await closed.promise
  }
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(data, { recursive: true, force: true })
})

const settings = (values: Record<string, string>) =>
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ v: 1, settings: values }))
const sub = (name: string) => ({ endpoint: `https://push.example/${name}`, keys: { p256dh: 'k', auth: 'a' },
  lang: 'en' as const, addedAt: '2026-01-01T00:00:00.000Z' })
const cookie = (since = now) => auth._sessionCookie({ headers: {} }, now, since).split(';')[0]!
const post = (body: unknown, session = cookie(), origin = base) => fetch(`${base}${route}`, {
  method: 'POST', headers: { origin, cookie: session, 'content-type': 'application/json' }, body: JSON.stringify(body),
})

beforeEach(async () => {
  now += 120_000
  sendNotification.mockReset().mockResolvedValue(undefined)
  auth._db().credentials = [passkey]
  settings({})
  await push.writeGlobalQuiet(null)
  await push.writeSubs([sub('desktop'), { ...sub('phone'), lang: 'fr', quiet: { until: null } }])
})

it('sends all six examples to every active device even with all switches off and Do not disturb on', async () => {
  expect(coreRouteAllowed(route, 'POST')).toBe(true)
  settings({ notificationRules: JSON.stringify({ version: 3, default: { level: 'none', custom: [], events: [] }, exceptions: [] }) })
  await push.writeGlobalQuiet({ until: null })
  const results = await Promise.all(NOTIFICATION_EVENTS.map(type => post({ type }).then(async response => [response.status, await response.json()])))
  expect(results).toEqual(NOTIFICATION_EVENTS.map(() => [200, { sent: 2, failed: 0 }]))
  const copy: Record<NotificationEvent, [string, string]> = {
    ask: ['DEMO-43: Which port should it use?', 'Update the demo dashboard'],
    review: ['DEMO-43: Review screenshots', 'Update the demo dashboard'],
    stuck: ['DEMO-43: Stopped, continue?', 'Stopped by the coordinator'],
    finished: ['Demo dashboard: Finished', 'Demo agent · demo machine'],
    'task-finished': ['DEMO-43: Worker finished', 'Update the demo dashboard'],
    scheduled: ['DEMO-43: Automation finished', 'Update the demo dashboard'],
  }
  const expected = NOTIFICATION_EVENTS.map(type => {
    const [title, body] = copy[type]
    return { title, body: `Example: ${body}`, tag: `example-${type}`, url: settingsUrl }
  })
  for (const name of ['desktop', 'phone']) {
    const got = sendNotification.mock.calls.filter(([device]) => device.endpoint.endsWith(`/${name}`)).map(([, message]) => JSON.parse(message))
    expect(got).toHaveLength(6)
    expect(got).toEqual(expect.arrayContaining(expected))
  }
})

it('uses generic private copy with the example marker and safe link, without changing real private alerts', async () => {
  settings({ privateNotifications: '1' })
  expect((await post({ type: 'review' })).status).toBe(200)
  expect(await push.pushSend({ title: 'Unpublished task', body: 'Unpublished question', tag: 'pm-decisions', url: '/#/board', badge: 2 })).toBe(1)
  expect(sendNotification.mock.calls.map(([, message]) => JSON.parse(message))).toEqual([
    { title: 'wherdr', body: 'Example: An agent needs you', tag: 'example-review', url: settingsUrl },
    { title: 'wherdr', body: 'Example: An agent needs you', tag: 'example-review', url: settingsUrl },
    { title: 'wherdr', body: 'An agent needs you', tag: 'pm-decisions', url: '/', private: true },
  ])
})

it('requires an actual session even when the app is unlocked without any passkey', async () => {
  auth._db().credentials = []
  expect(auth.isUnlocked({ headers: {} })).toBe(true)
  expect((await post({ type: 'ask' }, '')).status).toBe(401)
  auth._db().credentials = [passkey]
  const revoked = cookie()
  auth.lockAll({ headers: { cookie: revoked } })
  expect((await post({ type: 'ask' }, revoked)).status).toBe(401)
  expect((await post({ type: 'ask' }, cookie(), 'https://other.example')).status).toBe(403)
  expect((await post({ type: 'ask' }, cookie(), '')).status).toBe(403)
  for (const body of [null, {}, { type: 'unknown' }, { type: '__proto__' }, { type: ['ask'] }]) {
    expect((await post(body)).status).toBe(400)
  }
  expect(sendNotification).not.toHaveBeenCalled()
})

it('throttles repeats across owner sessions while in flight and during cooldown', async () => {
  const sending = Promise.withResolvers<void>()
  const delivery = Promise.withResolvers<void>()
  sendNotification.mockImplementationOnce(() => { sending.resolve(); return delivery.promise })
  const first = post({ type: 'ask' })
  await sending.promise
  try {
    now += 120_000 // still in flight after any configured cooldown
    expect((await post({ type: 'ask' }, cookie(now - 1))).status).toBe(429)
  } finally { delivery.resolve() }
  expect(await (await first).json()).toEqual({ sent: 2, failed: 0 })
  expect((await post({ type: 'ask' }, cookie(now - 2))).status).toBe(429)
  expect(sendNotification).toHaveBeenCalledTimes(2)
  now += 120_000
  expect(await (await post({ type: 'ask' })).json()).toEqual({ sent: 2, failed: 0 })
})

it('reports actual attempts, including partial and complete failure', async () => {
  sendNotification.mockImplementationOnce(async () => {
    // This device was saved after the first attempt began; it is not part of this send.
    await push.updateSubs(all => [...all, sub('new')])
    throw Object.assign(new Error('rejected'), { statusCode: 403 })
  })
  expect(await (await post({ type: 'stuck' })).json()).toEqual({ sent: 1, failed: 1 })
  sendNotification.mockRejectedValue(new Error('offline'))
  expect(await (await post({ type: 'finished' })).json()).toEqual({ sent: 0, failed: 3 })
})

it('reports no devices when the list is empty or only has expired or stale subscriptions', async () => {
  await push.writeSubs([])
  expect(await (await post({ type: 'task-finished' })).json()).toEqual({ sent: 0, failed: 0 })
  const inactive = [
    { ...sub('expired'), last: { at: new Date().toISOString(), status: 'expired' as const, code: 410 } },
    { ...sub('stale'), gen: 'old-lock-generation' },
  ]
  await push.writeSubs(inactive)
  expect(await (await post({ type: 'scheduled' })).json()).toEqual({ sent: 0, failed: 0 })
  expect(sendNotification).not.toHaveBeenCalled()
  expect(await push.readSubs()).toEqual(inactive)
})

it('reports unavailable Web Push as an error rather than no devices', async () => {
  vi.stubEnv('APP_URL', 'http://wherdr.example/')
  push.initVapid()
  try {
    const response = await post({ type: 'review' })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'Web Push is not configured', code: 'unreachable' })
    expect(sendNotification).not.toHaveBeenCalled()
  } finally {
    vi.stubEnv('APP_URL', 'https://wherdr.example/')
    push.initVapid()
  }
})
