import { expect, test, type Page } from '@playwright/test'
import { fixture, hit44, startCore } from './core'

const back = (page: Page) => page.getByRole('button', { name: 'Back', exact: true })
const identity = (page: Page) => page.getByRole('button', { name: /^Panes and tabs,/ })

test('phone Back skips a vanished menu after reload', async ({ page }) => {
  const core = await startCore()
  try {
    await core.open(page)
    await page.getByRole('button', { name: /review-agent/ }).first().tap()
    await page.locator('.agent-top').getByRole('button', { name: 'Options', exact: true }).tap()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.reload()
    await expect(identity(page)).toContainText('review-agent')
    await expect(page.getByRole('dialog')).toBeHidden()
    await back(page).tap()
    await expect(page.locator('#home')).toBeVisible()
  } finally {
    await core.stop()
  }
})

test('a restored menu marker without its history cannot swallow Back or send it outside the app', async ({ context }) => {
  const core = await startCore()
  try {
    // A restored notification may have no previous document or an unrelated
    // one, not the conversation the persisted marker claims is underneath.
    for (const outside of [false, true]) {
      const page = await context.newPage()
      if (outside) await page.goto('data:text/html,<title>Outside</title>')
      await page.addInitScript(() => {
        history.replaceState({ current: location.hash.slice(1), position: 2, back: '/', wherdrSheet: 1 }, '')
      })
      await core.open(page, '/#/a/demo')
      await page.locator('#btnBack').tap()
      await expect(page.locator('#home')).toBeVisible()
      await expect(page).toHaveURL(`${core.url}/#/`)
      await page.close()
    }
  } finally {
    await core.stop()
  }
})

test('an ignored window traversal cannot swallow the next real Back', async ({ page }) => {
  const core = await startCore()
  try {
    await core.open(page, '/#/a/demo')
    await page.locator('#btnBack').waitFor()
    await page.clock.install()
    await page.evaluate(() => {
      // Chrome retained the marker but only Home is actually behind us.
      history.replaceState({ ...history.state, wherdrSheet: 1 }, '')
      history.go = () => { delete (history as Partial<History>).go }
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await page.clock.fastForward(600)
    await page.goBack()
    await expect(page.locator('#home')).toBeVisible()
  } finally {
    await core.stop()
  }
})

test('phone gesture after waking on a Settings link with missing history stays in the app', async ({ page }) => {
  const core = await startCore()
  try {
    await core.open(page, '/#/settings?section=phone')
    await hit44(back(page))
    await page.evaluate(() => {
      history.replaceState(null, '')
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await page.goBack()
    await expect(page.locator('#settings .settings-nav')).toBeVisible()
    await back(page).tap()
    await expect(page.locator('#home')).toBeVisible()
  } finally {
    await core.stop()
  }
})

async function openPair(page: Page) {
  const first = fixture.inventory.terminals[0]!
  const second = { ...first, address: 'host-a/t8', name: 'build-agent' }
  const terminals = [first, second].map(t => ({ ...t, labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbA' } }))
  const core = await startCore(call =>
    call.method === 'terminal.list' ? { ...fixture.inventory, terminals }
    : call.method === 'doc.get' ? { value: call.params.on ? null : { spaces: [{ id: 'sp1', name: 'Demo', folder: '/workspace/demo', tabs: [{ id: 'tbA', name: 'Main' }] }] }, version: 1 }
    : undefined)
  try {
    await core.open(page)
    await page.getByRole('button', { name: /review-agent/ }).first().tap()
    await expect(identity(page)).toContainText(first.name)
    return { core, first, second, previous: page.url() }
  } catch (error) {
    await core.stop()
    throw error
  }
}

test('phone Back retraces a notification hash or goes Home on a fresh launch', async ({ page }) => {
  const { core, first, second, previous } = await openPair(page)
  try {
    const { panes } = await (await page.request.get(`${core.url}/api/state`)).json()
    const { id } = panes.find((p: { coreAddress: string }) => p.coreAddress === second.address)
    // A notification can change the hash without a router push, or open a fresh window.
    const hash = `#/a/${encodeURIComponent(id)}`
    await page.evaluate(hash => { location.hash = hash }, hash)
    await expect(identity(page)).toContainText(second.name)
    await back(page).tap()
    await expect(page).toHaveURL(previous)
    await expect(identity(page)).toContainText(first.name)

    const direct = await page.context().newPage()
    // A restored tab can retain plausible router metadata but have no
    // reachable same-origin predecessor. It must not leave the app.
    await direct.addInitScript(() => {
      history.replaceState({ current: location.hash.slice(1), position: 0, back: '/board' }, '')
    })
    await core.open(direct, `/${hash}`)
    await expect(identity(direct)).toContainText(second.name)
    await back(direct).tap()
    await expect(direct.locator('#home')).toBeVisible()
    await direct.close()
  } finally {
    await core.stop()
  }
})

test('phone Back after sheets, menu and search: a quick double tap stops at the previous conversation', async ({ page }) => {
  const { core, first, second, previous } = await openPair(page)
  try {
    // The identity sheet navigates while closing. Neither it nor subsequent
    // menu/search dismissals should leave another stop on this conversation.
    await identity(page).tap()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: /build-agent/ }).tap()
    await expect(identity(page)).toContainText(second.name)
    await page.locator('.agent-top').getByRole('button', { name: 'Options', exact: true }).tap()
    await expect(dialog).toBeVisible()
    await page.goBack()
    await expect(dialog).toBeHidden()
    await expect(identity(page)).toContainText(second.name)
    await page.keyboard.press('Control+k')
    await dialog.getByRole('button', { name: 'Cancel' }).tap()
    await expect(dialog).toBeHidden()
    const button = back(page)
    await hit44(button)
    // Touch the same point twice, without locator actionability waits for a
    // pending navigation or a newly rendered header between the two taps.
    const box = (await button.boundingBox())!
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.touchscreen.tap(x, y)
    await page.touchscreen.tap(x, y)
    await expect(identity(page)).toContainText(first.name)
    await expect(page).toHaveURL(previous)
    // One forward traversal must reach the second conversation, not the first.
    await page.goForward()
    await expect(identity(page)).toContainText(second.name)
  } finally {
    await core.stop()
  }
})
