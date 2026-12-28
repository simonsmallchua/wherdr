import { expect, test } from '@playwright/test'
import { REVIEW_LINK } from '../../shared/appLinks'
import { startPushTrayFixture } from './pushTrayFixture'

// Use Chromium's notification center, not the host's system permission or tray.
test.use({ serviceWorkers: 'allow', launchOptions: { args: ['--disable-features=NativeNotifications'] } })

interface PushWorker {
  registration: ServiceWorkerRegistration
  PushEvent: new (type: string, init: { data: string }) => Event
}

test('phone tray follows desktop decisions and core events without reviving old alerts', async ({ browser, context, page }) => {
  const { core, endpoint, a, b, stamp, alert } = await startPushTrayFixture()
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  try {
    await context.grantPermissions(['notifications'], { origin: core.url })
    await core.open(page)
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    const worker = context.serviceWorkers()[0]!
    // Fake only the push service's endpoint; showNotification and
    // getNotifications below are Chromium's actual registration methods.
    await worker.evaluate((endpoint) => {
      const reg = (self as unknown as PushWorker).registration
      Object.defineProperty(reg.pushManager, 'getSubscription', { value: async () => ({ endpoint }) })
    }, endpoint)
    await expect.poll(core.coreEventsReady).toBe(true)
    const tray = () => worker.evaluate(async () => (await (self as unknown as PushWorker).registration.getNotifications()).map(n => ({
      title: n.title, body: n.body, tag: n.tag, silent: n.silent, url: n.data?.url,
    })).sort((x, y) => x.title.localeCompare(y.title)))
    const push = (payload: object) => worker.evaluate(async (json) => {
      let work: Promise<unknown> | undefined
      const event = new (self as unknown as PushWorker).PushEvent('push', { data: json })
      Object.defineProperty(event, 'waitUntil', { value: (promise: Promise<unknown>) => { work = promise } })
      self.dispatchEvent(event)
      await work
    }, JSON.stringify(payload))
    const question = (terminal: typeof a, at: number) =>
      alert({ kind: 'question', key: terminal.address, turn: terminal.turn, created: terminal.created_ms, stamp: at })
    const old = { alert: question(a, stamp), title: 'First question', body: 'Choose', url: '/#/a/1', tag: 'pane-1' }
    await push(old)
    await push({ alert: question(b, stamp), title: 'wherdr', body: 'An agent needs you', url: '/', tag: 'pane-2', private: true })
    // A notification already in Chrome's tray when this worker took over.
    await worker.evaluate(async (url) => {
      const reg = (self as unknown as PushWorker).registration
      await reg.showNotification('9 decisions wait for you', { body: 'Old preview', tag: 'pm-decisions', data: { url } })
    }, `/${REVIEW_LINK}`)
    await page.evaluate(() => navigator.serviceWorker.controller?.postMessage({ type: 'push-tray-changed' }))
    await expect.poll(async () => (await tray()).map(n => n.title)).toEqual(['2 decisions wait for you', 'First question', 'wherdr'])

    const computer = await desktop.newPage()
    await core.open(computer, '/#/board')
    await computer.locator('[data-task="DEMO-1"]').click()
    await computer.getByTestId('step-user').click()
    await expect.poll(async () => (await tray()).find(n => n.title === '1 decision waits for you')).toMatchObject({ body: '', silent: true })

    // herdr-app on another computer answered the first request; the same pane
    // may immediately need a different answer. The other pane is untouched.
    core.event({ type: 'status', terminal: a.address, data: { state: 'working', status_ms: stamp + 1 } })
    await expect.poll(async () => (await tray()).map(n => n.title)).toEqual(['1 decision waits for you', 'wherdr'])
    core.event({ type: 'status', terminal: a.address, data: { state: 'blocked', status_ms: stamp + 2 } })
    await expect.poll(async () => (await (await page.request.get(`${core.url}/api/state`)).json()).panes.some((p: { coreAddress?: string, status: string }) => p.coreAddress === a.address && p.status === 'blocked')).toBe(true)
    const next = { ...old, alert: question(a, stamp + 2), title: 'Next question' }
    await push(next)
    await push(old)
    await expect.poll(tray).toEqual([
      expect.objectContaining({ title: '1 decision waits for you', silent: true, body: '' }),
      expect.objectContaining({ title: 'Next question' }),
      expect.objectContaining({ title: 'wherdr', url: '/', body: 'An agent needs you' }),
    ])

    // A private summary can close at zero, but never expose a current count.
    await worker.evaluate(async () => {
      const reg = (self as unknown as PushWorker).registration
      await reg.showNotification('wherdr', { body: 'An agent needs you', tag: 'pm-decisions', data: { url: '/' } })
    })
    const last = await computer.request.post(`${core.url}/api/pm/step-user`, { headers: { Origin: core.url }, data: { id: 'DEMO-2' } })
    expect(last.ok()).toBe(true)
    await expect.poll(async () => (await tray()).map(n => n.title)).toEqual(['Next question', 'wherdr'])
    await worker.evaluate(async (tag) => {
      const reg = (self as unknown as PushWorker).registration
      for (const notice of await reg.getNotifications({ tag })) notice.close()
    }, (await tray()).find(n => n.title === 'Next question')!.tag)
    await push(next)
    await expect.poll(async () => (await tray()).map(n => n.title)).toEqual(['wherdr'])
  } finally {
    await desktop.close()
    await core.stop()
  }
})
