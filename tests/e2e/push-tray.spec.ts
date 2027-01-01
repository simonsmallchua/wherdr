import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { REVIEW_LINK } from '../../shared/appLinks'
import { trayTag, type TrayAlert, type TrayView } from '../../shared/pushTray'
import { savedReply, stallReason, startPushTrayFixture } from './pushTrayFixture'

// Use full Chromium in headless mode: the minimal headless shell denies
// Notification.permission even when its Permissions API reports a grant.
test.use({ channel: 'chromium', serviceWorkers: 'allow', launchOptions: { args: ['--disable-features=NativeNotifications'] } })

interface PushWorker {
  registration: ServiceWorkerRegistration
  PushEvent: new (type: string, init: { data: string }) => Event
  abortedReceipt?: boolean
}

interface PhoneOrigin {
  core: { url: string; open: (page: Page) => Promise<void>; coreEventsReady: () => boolean }
  endpoint: string
  keys: { p256dh: string; auth: string }
}

async function openPhone(context: BrowserContext, page: Page, { core, endpoint, keys }: PhoneOrigin) {
  await context.grantPermissions(['notifications'], { origin: core.url })
  await core.open(page)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  const worker = context.serviceWorkers()[0]!
  expect(await page.evaluate(() => Notification.permission), 'page notification permission').toBe('granted')
  expect(await worker.evaluate(() => Notification.permission), 'worker notification permission').toBe('granted')
  // Fake only the provider endpoint and delivery; Chromium owns show/get/close.
  await worker.evaluate(({ endpoint, keys }) => {
    const reg = (self as unknown as PushWorker).registration
    Object.defineProperty(reg.pushManager, 'getSubscription', {
      value: async () => ({
        endpoint,
        getKey(name: keyof typeof keys) { return new Uint8Array(keys[name]).buffer },
      }),
    })
  }, { endpoint, keys: { p256dh: [...Buffer.from(keys.p256dh, 'base64url')], auth: [...Buffer.from(keys.auth, 'base64url')] } })
  await expect.poll(core.coreEventsReady).toBe(true)
  return {
    tray: () => worker.evaluate(async () => (await (self as unknown as PushWorker).registration.getNotifications()).map(n => ({
      title: n.title, body: n.body, tag: n.tag, silent: n.silent, url: n.data?.url, issued: n.data?.alert?.issued,
    })).sort((x, y) => x.title.localeCompare(y.title))),
    push: (payload: object) => worker.evaluate(async (json) => {
      let work: Promise<unknown> | undefined
      const event = new (self as unknown as PushWorker).PushEvent('push', { data: json })
      Object.defineProperty(event, 'waitUntil', { value: (promise: Promise<unknown>) => { work = promise } })
      self.dispatchEvent(event)
      await work
    }, JSON.stringify(payload)),
    async abortFirstReceipt(key: string) {
      await worker.evaluate((key) => {
        // Drop only the first exact receipt before the origin sees it. The
        // worker still owns all retries and the actual Chromium notifications.
        const sw = self as unknown as PushWorker
        const fetch = self.fetch
        self.fetch = (input, init) => {
          if (typeof input === 'string' && input.endsWith('/api/push/tray') && typeof init?.body === 'string' &&
            JSON.parse(init.body).views?.some((view: { key: string }) => view.key === key)) {
            self.fetch = fetch
            sw.abortedReceipt = true
            return Promise.reject(new DOMException('Synthetic receipt drop', 'AbortError'))
          }
          return fetch.call(self, input, init)
        }
      }, key)
    },
    receiptAborted: () => worker.evaluate(() => (self as unknown as PushWorker).abortedReceipt),
    existing: (title: string, options: NotificationOptions) => worker.evaluate(async ({ title, options }) => {
      await (self as unknown as PushWorker).registration.showNotification(title, options)
    }, { title, options }),
    dismiss: (tag: string) => worker.evaluate(async (tag) => {
      const reg = (self as unknown as PushWorker).registration
      for (const notice of await reg.getNotifications({ tag })) notice.close()
    }, tag),
  }
}

const titles = (rows: { title: string }[]) => rows.map(n => n.title)
const openBoard = (page: Page) => page.getByTestId('home-board').click()
const boardTask = (page: Page, id: number) => page.getByTestId('board').locator(`[data-task="DEMO-${id}"]`)
const closeTask = (page: Page) => page.getByRole('dialog').filter({ has: page.getByTestId('task-sheet') }).locator('button[data-slot="close"]').click()
const notice = (alert: TrayAlert, title: string, url = '/') => ({ alert, title, body: 'An update is waiting', url })

async function showDecision(page: Page, n: number) {
  await boardTask(page, n).click()
  await expect(page.getByTestId('task-badge')).toContainText('Create these tasks')
  await expect(page.getByTestId('task-badge')).toBeInViewport()
}

async function readDecision(page: Page, n: number) {
  const viewed = page.context().waitForEvent('response', {
    timeout: 5000,
    predicate: response => response.url().endsWith('/api/push/tray') &&
      response.request().postDataJSON()?.views?.some((view: TrayView) => view.kind === 'decision' && view.key.startsWith(`["user:DEMO-${n}:`)),
  })
  await showDecision(page, n)
  expect((await (await viewed).json()).acceptedViews).toContain(0)
}

async function resolveDecision(page: Page, origin: string, n: number) {
  const response = await page.request.post(`${origin}/api/pm/step-user`, { headers: { Origin: origin }, data: { id: `DEMO-${n}` } })
  expect(response.ok()).toBe(true)
}

test('phone tray clears exact task and chat reads without answering or consuming newer alerts', async ({ context, page }) => {
  const fixture = await startPushTrayFixture()
  const { core, chat, waiting, stamp, stall, question, finished, chatStatus, questionStatus, resync } = fixture
  const panes = async () => (await (await page.request.get(`${core.url}/api/state`)).json()).panes
  try {
    const phone = await openPhone(context, page, fixture)
    chatStatus('working', stamp - 100)
    await expect.poll(panes).toContainEqual(expect.objectContaining({ coreAddress: chat.address, status: 'working' }))
    chatStatus('done', stamp, 2)
    await expect.poll(panes).toContainEqual(expect.objectContaining({ coreAddress: chat.address, status: 'done', stateSeq: stamp }))
    const oldReply = notice(finished(), 'First reply')
    const taskUpdate = notice(stall(1), 'First task update', '/#/board?task=DEMO-1')
    const other = { ...notice(stall(2), 'wherdr'), private: true, body: 'An agent needs you' }
    await phone.push(taskUpdate)
    await phone.push(other)
    await phone.push(oldReply)
    await phone.push(notice(question(), 'Folder question'))
    const unopened = ['First reply', 'First task update', 'Folder question', 'wherdr']
    expect(titles(await phone.tray())).toEqual(unopened)

    // Simulate a phone resuming with an older notice in Chromium's existing tray.
    const cdp = await context.newCDPSession(page)
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' })
    const stale = stall(3, stamp - 1)
    await phone.existing('Stale task update', { tag: trayTag(stale), data: { url: '/', alert: stale } })
    expect(titles(await phone.tray())).toContain('Stale task update')
    await cdp.send('Page.setWebLifecycleState', { state: 'active' })
    await cdp.detach()
    await expect.poll(async () => titles(await phone.tray())).toEqual(unopened)

    // Opening the board itself and its list of waiting tasks reads nothing.
    await openBoard(page)
    await expect(boardTask(page, 1)).toBeVisible()
    expect(titles(await phone.tray())).toEqual(unopened)
    await phone.abortFirstReceipt('DEMO-1')
    await boardTask(page, 1).click()
    await expect(page.getByTestId('task-stall-update')).toContainText(stallReason)
    await expect(page.getByTestId('task-stall-update')).toBeInViewport()
    await expect.poll(phone.receiptAborted).toBe(true)
    expect(titles(await phone.tray())).toEqual(unopened)

    // Recover while the same detail is still displayed. The other task can
    // receive a push without getting marked read along with the first task.
    await phone.push({ ...other, alert: stall(2) })
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    const afterTaskRead = ['First reply', 'Folder question', 'wherdr']
    await expect.poll(async () => titles(await phone.tray())).toEqual(afterTaskRead)
    await closeTask(page)
    await expect(boardTask(page, 1)).toContainText(stallReason)

    // The phone misses a delivery while the task update is read in the app.
    // The first actual delivery of that exact occurrence must not appear later.
    const viewed = context.waitForEvent('response', response => response.url().endsWith('/api/push/tray') &&
      response.request().postDataJSON()?.views?.some((view: { key: string }) => view.key === 'DEMO-3'))
    await boardTask(page, 3).click()
    await expect(page.getByTestId('task-stall-update')).toContainText(stallReason)
    await expect(page.getByTestId('task-stall-update')).toBeInViewport()
    expect((await viewed).ok()).toBe(true)
    await closeTask(page)
    await phone.push(notice(stall(3), 'Missed task update', '/#/board?task=DEMO-3'))
    expect(titles(await phone.tray())).toEqual(afterTaskRead)
    await page.getByTestId('board').getByRole('link', { name: 'Back', exact: true }).click()

    // Open the conversation in-app after its agent has resumed work. The saved
    // reply, not the current working indicator, proves that the turn was read.
    chatStatus('working', stamp + 1)
    await expect.poll(panes).toContainEqual(expect.objectContaining({ coreAddress: chat.address, status: 'working' }))
    await resync('saved-reply-agent resynced')
    await expect.poll(panes).toContainEqual(expect.objectContaining({
      coreAddress: chat.address, title: 'saved-reply-agent resynced', status: 'working',
      coreFinished: expect.objectContaining({ turn: 2 }),
    }))
    await page.getByRole('button', { name: /saved-reply-agent/ }).first().click()
    const toChat = page.getByRole('button', { name: 'Conversation', exact: true })
    if (await toChat.count() && await toChat.getAttribute('aria-pressed') === 'false') await toChat.click()
    await expect(page.locator('article').getByText(savedReply, { exact: true })).toBeInViewport()
    await expect.poll(async () => titles(await phone.tray())).toEqual(['Folder question', 'wherdr'])
    expect(core.calls).not.toContainEqual(expect.objectContaining({
      method: 'terminal.label', params: expect.objectContaining({ terminal: chat.address }),
    }))
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    // A freshly issued ticket, not an out-of-order redelivery, is suppressed.
    await phone.push(notice(finished(2, stamp), 'Reissued first reply'))
    expect(titles(await phone.tray())).toEqual(['Folder question', 'wherdr'])

    // An unanswered question is still blocked after being viewed, and reading
    // the old reply never consumes the next occurrence in its tray slot.
    chatStatus('done', stamp + 2, 3)
    await expect.poll(panes).toContainEqual(expect.objectContaining({ coreAddress: chat.address, status: 'done', stateSeq: stamp + 2 }))
    await phone.push(notice(finished(), 'Next reply'))
    await phone.push(oldReply)
    expect(titles(await phone.tray())).toEqual(['Folder question', 'Next reply', 'wherdr'])
    async function showQuestion() {
      await page.getByText('folder-question-agent', { exact: true }).click()
      await page.waitForURL(/#\/a\//)
      const terminal = page.getByRole('button', { name: 'Terminal', exact: true })
      if (await terminal.count() && await terminal.getAttribute('aria-pressed') === 'true') await terminal.click()
      await expect(page.locator('.choices-list').getByRole('button', { name: /Trust and continue/ })).toBeInViewport()
    }
    await showQuestion()
    await expect.poll(async () => titles(await phone.tray())).toEqual(['Next reply', 'wherdr'])
    const blocked = { coreAddress: waiting.address, status: 'blocked', coreTurn: waiting.turn }
    expect(await panes()).toContainEqual(expect.objectContaining(blocked))
    await page.getByRole('button', { name: 'Back', exact: true }).click()

    // The bytes on the native screen and the turn are identical, but this is
    // a new question after the agent was working again.
    questionStatus('working', stamp + 3)
    await expect.poll(panes).toContainEqual(expect.objectContaining({ coreAddress: waiting.address, status: 'working' }))
    questionStatus('blocked', stamp + 4)
    await expect.poll(panes).toContainEqual(expect.objectContaining({ ...blocked, stateSeq: stamp + 4 }))
    await phone.push(notice(question(), 'Second folder question'))
    expect(titles(await phone.tray())).toEqual(['Next reply', 'Second folder question', 'wherdr'])
    await showQuestion()
    await expect.poll(async () => titles(await phone.tray())).toEqual(['Next reply', 'wherdr'])
    expect(await panes()).toContainEqual(expect.objectContaining(blocked))
    expect((await phone.tray()).find(n => n.title === 'wherdr')).toMatchObject({ body: 'An agent needs you', url: '/' })
  } finally {
    await core.stop()
  }
})

test('phone tray clears only the decision whose question is read in its conversation', async ({ context, page }) => {
  const fixture = await startPushTrayFixture([4], 10)
  const { core, batch, chat, waiting, chatStatus, stamp } = fixture
  const panes = async () => (await (await page.request.get(`${core.url}/api/state`)).json()).panes as { id: string, coreAddress: string }[]
  const open = async (address: string) => {
    const { id } = (await panes()).find(p => p.coreAddress === address)!
    await page.evaluate(id => { location.hash = `#/a/${encodeURIComponent(id)}` }, id)
    const toChat = page.getByRole('button', { name: 'Conversation', exact: true })
    if (await toChat.count() && await toChat.getAttribute('aria-pressed') === 'false') await toChat.click()
  }
  const card = async () => (await (await page.request.get(`${core.url}/api/pm/board`)).json()).cards.find((c: { id: string }) => c.id === 'DEMO-10')
  try {
    const phone = await openPhone(context, page, fixture)
    chatStatus('working', stamp - 100)
    await expect.poll(panes).toContainEqual(expect.objectContaining({ coreAddress: chat.address, status: 'working' }))
    chatStatus('done', stamp, 2)
    await expect.poll(panes).toContainEqual(expect.objectContaining({ coreAddress: chat.address, coreFinished: expect.objectContaining({ turn: 2 }) }))
    await phone.push(await batch(page, [4, 10], 'DEMO-4 and DEMO-10'))
    expect(titles(await phone.tray())).toEqual(['2 decisions wait for you'])

    // Another agent's question is not this decision.
    await open(waiting.address)
    await expect(page.locator('.choices-list').getByRole('button', { name: /Trust and continue/ })).toBeInViewport()
    expect(titles(await phone.tray())).toEqual(['2 decisions wait for you'])

    const before = await card()
    const reads: string[] = []
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname === '/api/pm/board' || url.pathname === '/api/pm/archived') reads.push(url.pathname + url.search)
    })
    await open(chat.address)
    await expect(page.locator('article').getByText(savedReply, { exact: true })).toBeInViewport()
    await expect.poll(async () => titles(await phone.tray())).toEqual(['1 decision waits for you'])
    expect(reads).toContain('/api/pm/archived?id=DEMO-10')
    expect(reads.some(url => url.startsWith('/api/pm/board'))).toBe(false)
    // Read, not answered: the task still asks the same question.
    expect(await card()).toMatchObject({ asks: before.asks, decisionViews: before.decisionViews })
    expect(core.calls.filter(call => ['terminal.send', 'terminal.keys'].includes(call.method))).toEqual([])
    // Opening a conversation marks its turn seen, nothing else: the agent's report stays.
    for (const { params } of core.calls.filter(call => call.method === 'terminal.label')) expect(Object.keys((params as { labels: object }).labels)).toEqual(['herdr.seen'])
    await page.evaluate(() => { location.hash = '#/' })
    await openBoard(page)
    await showDecision(page, 4)
    await expect.poll(async () => titles(await phone.tray())).toEqual([])
  } finally {
    await core.stop()
  }
})

test('phone tray merges delayed decisions and keeps dismissed members hidden across revisions', async ({ context, page }) => {
  const fixture = await startPushTrayFixture()
  const { core, batch } = fixture
  try {
    const phone = await openPhone(context, page, fixture)
    const legacy = '9 decisions wait for you'
    await phone.existing(legacy, { body: 'Old preview', tag: 'pm-decisions', data: { url: `/${REVIEW_LINK}` } })
    const older = await batch(page, [4, 5], 'DEMO-4 and DEMO-5: original preview')
    const newer = await batch(page, [6], 'DEMO-6: newer preview')
    const legacySummary = expect.objectContaining({ title: legacy, body: 'Old preview', tag: 'pm-decisions' })
    const single = expect.objectContaining({ title: '1 decision waits for you', body: '' })
    await resolveDecision(page, core.url, 4)
    await phone.push(older)
    expect(await phone.tray()).toEqual([single, legacySummary])
    await phone.push(newer)
    expect(await phone.tray()).toEqual([expect.objectContaining({ title: '2 decisions wait for you', body: '' }), legacySummary])

    await openBoard(page)
    await showDecision(page, 6)
    // Viewing the newer decision keeps the older outstanding one in the tray.
    await expect.poll(phone.tray).toEqual([
      expect.objectContaining({ title: '1 decision waits for you', body: '', silent: true }),
      legacySummary,
    ])
    await closeTask(page)
    await showDecision(page, 5)
    await expect.poll(phone.tray).toEqual([legacySummary])
    await closeTask(page)

    const dismissed = await batch(page, [7, 8], 'DEMO-7 and DEMO-8: original preview')
    await resolveDecision(page, core.url, 7)
    await phone.push(dismissed)
    expect(await phone.tray()).toEqual([single, legacySummary])
    await phone.dismiss(trayTag(dismissed.alert))
    expect(titles(await phone.tray())).toEqual([legacy])
    await phone.push(await batch(page, [8], 'DEMO-8: replay of the corrected revision'))
    expect(titles(await phone.tray())).toEqual([legacy])

    // The incoming revision still contains the dismissed member. The server
    // now has different membership; only the genuinely new member can show.
    const mixed = await batch(page, [8, 9], 'DEMO-8 and DEMO-9: delayed mixed preview')
    await resolveDecision(page, core.url, 6)
    await phone.push(mixed)
    expect(await phone.tray()).toEqual([single, legacySummary])
    await showDecision(page, 9)
    await expect.poll(phone.tray).toEqual([legacySummary])
  } finally {
    await core.stop()
  }
})

test('phone tray merges unseen decisions when the older push arrives last', async ({ context, page }) => {
  const fixture = await startPushTrayFixture([4, 5])
  const { core, batch, addDecisionTask } = fixture
  try {
    const phone = await openPhone(context, page, fixture)
    await openBoard(page)
    await readDecision(page, 4)
    await closeTask(page)
    await page.getByTestId('board').getByRole('link', { name: 'Back', exact: true }).click()

    const older = await batch(page, [4, 5], 'DEMO-4 and DEMO-5: original preview')
    await addDecisionTask(6)
    const newer = await batch(page, [6], 'DEMO-6: newer preview')
    const issued = newer.alert.issued
    await phone.push(newer)
    expect(await phone.tray()).toEqual([expect.objectContaining({ title: '1 decision waits for you', body: '', issued })])
    await phone.push(older)
    expect(await phone.tray()).toEqual([expect.objectContaining({ title: '2 decisions wait for you', body: '', issued })])

    await openBoard(page)
    await showDecision(page, 6)
    await expect.poll(phone.tray).toEqual([
      expect.objectContaining({ title: '1 decision waits for you', body: '', silent: true, issued }),
    ])
    await closeTask(page)
    await showDecision(page, 5)
    await expect.poll(phone.tray).toEqual([])
  } finally {
    await core.stop()
  }
})

test('phone tray restores only an unread member when an older push arrives after the tray empties', async ({ context, page }) => {
  const fixture = await startPushTrayFixture([4, 5])
  const { core, batch, addDecisionTask } = fixture
  try {
    const phone = await openPhone(context, page, fixture)
    await openBoard(page)
    await readDecision(page, 4)
    await closeTask(page)
    await page.getByTestId('board').getByRole('link', { name: 'Back', exact: true }).click()

    const older = await batch(page, [4, 5], 'DEMO-4 and DEMO-5: original preview')
    await addDecisionTask(6)
    const newer = await batch(page, [6], 'DEMO-6: newer preview')
    await phone.push(newer)
    expect(titles(await phone.tray())).toEqual(['1 decision waits for you'])
    await openBoard(page)
    await showDecision(page, 6)
    await expect.poll(phone.tray).toEqual([])
    await closeTask(page)

    const unread = expect.objectContaining({ title: '1 decision waits for you', body: '', silent: true })
    await phone.push(older)
    expect(await phone.tray()).toEqual([unread])
    await phone.push(newer)
    expect(await phone.tray()).toEqual([unread])

    await showDecision(page, 5)
    await expect.poll(phone.tray).toEqual([])
  } finally {
    await core.stop()
  }
})

test('phone tray keeps new exact decisions separate and clears only the viewed or advanced wait', async ({ context, page }) => {
  const fixture = await startPushTrayFixture([4, 5])
  const { core, batch, decision, addDecisionTask } = fixture
  try {
    const phone = await openPhone(context, page, fixture)
    const initial = await batch(page, [4, 5], 'Original previews')
    const tag = trayTag(initial.alert)
    await phone.push(initial)
    await addDecisionTask(6)
    await addDecisionTask(7)
    const first = await decision(page, 6)
    const second = await decision(page, 7)
    await phone.push(first)
    await phone.push(second)
    await expect.poll(phone.tray).toEqual([
      expect.objectContaining({ title: '2 decisions wait for you', body: '', silent: true, tag }),
      expect.objectContaining({ title: first.title, tag: trayTag(first.alert) }),
      expect.objectContaining({ title: second.title, tag: trayTag(second.alert) }),
    ])

    await openBoard(page)
    await readDecision(page, 6)
    await expect.poll(async () => titles(await phone.tray())).toEqual(['2 decisions wait for you', second.title])
    await closeTask(page)
    await resolveDecision(page, core.url, 7)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(async () => titles(await phone.tray())).toEqual(['2 decisions wait for you'])
    await phone.push(first)
    expect(titles(await phone.tray())).toEqual(['2 decisions wait for you'])
  } finally {
    await core.stop()
  }
})

test('phone tray does not adopt an undelivered legacy batch into a visible group', async ({ context, page }) => {
  const fixture = await startPushTrayFixture([4, 5])
  const { core, batch, addDecisionTask } = fixture
  try {
    const phone = await openPhone(context, page, fixture)
    const older = await batch(page, [4], 'DEMO-4: older preview')
    const newer = await batch(page, [5], 'DEMO-5: newer preview')
    const tag = trayTag(newer.alert)
    await phone.push(newer)
    expect(titles(await phone.tray())).toEqual(['1 decision waits for you'])
    await phone.push(older)
    expect(titles(await phone.tray())).toEqual(['2 decisions wait for you'])

    await addDecisionTask(6)
    const queued = await batch(page, [6], 'DEMO-6: queued preview')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(phone.tray).toEqual([
      expect.objectContaining({ title: '2 decisions wait for you', body: '', silent: true, tag }),
    ])

    await phone.dismiss(tag)
    expect(await phone.tray()).toEqual([])
    await resolveDecision(page, core.url, 4)
    await phone.push(queued)
    expect(await phone.tray()).toEqual([
      expect.objectContaining({ title: '1 decision waits for you', body: '', tag }),
    ])
  } finally {
    await core.stop()
  }
})
