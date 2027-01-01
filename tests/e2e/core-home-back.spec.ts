import { expect, test } from '@playwright/test'
import { fixture, startCore } from './core'

// Closing a window on Home with the phone's Back gesture is not a return to Home:
// what was saved when Home was last left must not be applied again.
test('phone Back gesture closing search on Home keeps its scroll position and machine tab', async ({ page }) => {
  // Enough agents on two machines for each tab's list to scroll.
  const terminals = ['host-a', 'host-b'].flatMap(machine => Array.from({ length: 20 }, (_, i) => (
    { ...fixture.inventory.terminals[0]!, address: `${machine}/t${i}`, name: `${machine} agent ${i}` })))
  const core = await startCore(call =>
    call.method === 'terminal.list' ? { ...fixture.inventory, terminals }
    : call.method === 'machine.list' ? { machines: ['host-a', 'host-b'].map(name => ({ name, state: 'connected' })) }
    : undefined)
  try {
    await core.open(page)
    // The list of a tab switch slides out while the next one slides in: one left means done.
    const list = page.locator('#home .scroll')
    const scrollTop = async () => {
      await expect(list).toHaveCount(1)
      return list.evaluate(el => el.scrollTop)
    }
    // A machine's tab shows initials; its accessible name starts with its full name.
    const tab = (name: string) => page.locator('#home .machine-bar').getByRole('button', { name: new RegExp(`^${name}\\b`) })
    await expect(tab('All')).toHaveAttribute('aria-pressed', 'true')
    await expect(tab('host-b')).toBeVisible()

    // Leave Home scrolled down, and return to it there.
    await page.locator('#home [data-pane]').last().tap()
    await expect(page.locator('#home')).toBeHidden()
    await page.getByRole('button', { name: 'Back', exact: true }).tap()
    await expect(page.locator('#home')).toBeVisible()
    await expect.poll(scrollTop).toBeGreaterThan(0)

    const searchThenBack = async () => {
      await expect(list).toHaveCount(1)
      await list.evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }))
      await expect.poll(scrollTop).toBe(0)
      await page.keyboard.press('Control+k')
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await page.waitForFunction(() => history.state?.wherdrSheet === 1)
      await page.goBack()
      // Removed, not only hidden: the closing transition is over, and so is any
      // navigation the gesture started. Two frames let a late scroll land.
      await expect(dialog).toHaveCount(0)
      await page.waitForFunction(() => !history.state?.wherdrSheet)
      await page.evaluate(() => {
        const { promise, resolve } = Promise.withResolvers<void>()
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        return promise
      })
    }

    await searchThenBack()
    expect(await scrollTop()).toBe(0)

    // Another tab than the one Home was left on.
    await tab('host-b').tap()
    await expect(tab('host-b')).toHaveAttribute('aria-pressed', 'true')
    await searchThenBack()
    await expect(list).toHaveCount(1)
    await expect(tab('host-b')).toHaveAttribute('aria-pressed', 'true')
    expect(await scrollTop()).toBe(0)
  } finally {
    await core.stop()
  }
})
