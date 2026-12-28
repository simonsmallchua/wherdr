import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Push from '../server/utils/push'

// What the server really sends, handed to the service worker's push handler.
const sendNotification = vi.fn()
vi.mock('web-push', () => ({
  default: {
    generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
    setVapidDetails: () => {},
    sendNotification: (...args: unknown[]) => sendNotification(...args),
  },
}))

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherdr-sw-push-'))
const handlers: Record<string, (event: unknown) => void> = {}
const showNotification = vi.fn(async (_title: string, _options: Record<string, unknown>) => {})
const setAppBadge = vi.fn(async (_n: number) => {})
let push: typeof Push
let sendTest: () => Promise<{ sent: number }>

beforeAll(async () => {
  process.env.DATA_DIR = dir
  process.env.APP_URL = 'https://wherdr.example/'
  vi.resetModules()
  // Imported here: these modules read the environment and globals set above when they load.
  push = await import('../server/utils/push')
  push.initVapid()
  vi.stubGlobal('defineApi', (fn: unknown) => fn)
  vi.stubGlobal('pushSend', push.pushSend)
  sendTest = (await import('../server/api/push/test.post')).default as unknown as typeof sendTest
  vi.stubGlobal('self', {
    __WB_MANIFEST: [], location: new URL('https://wherdr.example'),
    registration: { showNotification, getNotifications: async () => [] }, navigator: { setAppBadge },
    addEventListener: (type: string, fn: (event: unknown) => void) => { handlers[type] = fn },
  })
  await import('../app/service-worker/sw')
  sendNotification.mockImplementation(async (_sub: unknown, body: string) => {
    let shown: Promise<unknown> | undefined
    handlers.push!({ data: { json: () => JSON.parse(body), text: () => body }, waitUntil: (work: Promise<unknown>) => { shown = work } })
    await shown
  })
  await push.writeSubs([{ endpoint: 'https://push.example/phone', keys: { p256dh: 'k', auth: 'a' }, lang: 'en', addedAt: '2026-01-01T00:00:00.000Z' }])
})
beforeEach(() => { showNotification.mockClear(); setAppBadge.mockClear() })
afterAll(() => { vi.unstubAllGlobals(); fs.rmSync(dir, { recursive: true, force: true }) })

const images = { icon: '/icons/icon-192.png?v=5', badge: '/icons/badge-96.png' }
const agentPush = { title: 'Claude needs your input', body: 'Run it?', tag: 'pane-1', url: '/#/a/1', badge: 3 }

describe('the notification a push shows', () => {
  it('normal: the app icon, and the one-colour mark for Android\'s status bar', async () => {
    expect(await push.pushSend(agentPush)).toBe(1)
    expect(showNotification.mock.calls).toEqual([['Claude needs your input',
      { body: 'Run it?', tag: 'pane-1', renotify: true, ...images, data: { url: '/#/a/1', delivery: expect.any(String) } }]])
    // The payload's badge is the app icon's count, not an image.
    expect(setAppBadge).toHaveBeenCalledWith(3)
  })

  it('test: the same images', async () => {
    expect(await sendTest()).toEqual({ sent: 1 })
    expect(showNotification.mock.calls).toEqual([['wherdr',
      { body: 'Notifications are working ✓', tag: 'test', renotify: true, ...images, data: { url: '/', delivery: expect.any(String) } }]])
  })

  it('private: the same images', async () => {
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ v: 1, settings: { privateNotifications: '1' } }))
    expect(await push.pushSend(agentPush)).toBe(1)
    expect(showNotification.mock.calls).toEqual([['wherdr',
      { body: 'An agent needs you', tag: 'pane-1', renotify: true, ...images, data: { url: '/', delivery: expect.any(String), private: true } }]])
  })
})

it('the status bar image is white on transparent: Android draws its alpha channel only', () => {
  const png = fs.readFileSync(`server/assets/branding${images.badge}`)
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)]
  expect([width, height]).toEqual([96, 96])
  expect([png[24], png[25]]).toEqual([8, 6]) // 8-bit RGBA
  const length = png.readUInt32BE(33)
  expect(png.toString('latin1', 37, 41)).toBe('IDAT')
  const raw = zlib.inflateSync(png.subarray(41, 41 + length))
  let opaque = 0
  for (let y = 0; y < height; y++) {
    const row = raw.subarray(y * (width * 4 + 1), (y + 1) * (width * 4 + 1))
    expect(row[0]).toBe(0) // saved unfiltered: the bytes are the pixels
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = row.subarray(1 + x * 4, 5 + x * 4)
      expect([r, g, b]).toEqual([255, 255, 255])
      if (a) opaque++
    }
  }
  // A shape, neither empty nor a filled square.
  expect(opaque / (width * height)).toBeGreaterThan(0.1)
  expect(opaque / (width * height)).toBeLessThan(0.5)
})
