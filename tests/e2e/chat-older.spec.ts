// A long conversation on a phone: it opens with its newest messages and adds the
// older ones only when the reader scrolls up, without moving what is being read
// (an image that loads late and the next page included); coming back to it, the
// same message is at the same place; search still finds a message not shown yet.
// What a browser alone can tell: real layout, scroll anchoring and wheel scrolling.
import { expect, test, type Page } from '@playwright/test'
import { startCore } from './core'
import type { ChatItem } from '../../shared/types'

const words = (i: number, n: number) => Array.from({ length: n }, (_, k) => `word${(i * 7 + k) % 90}`).join(' ')
const item = (i: number): ChatItem => {
  const ts = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()
  return i % 4 === 0
    ? { role: 'user', text: `Ask ${i}. ${words(i, 12)}`, ts, ...(i % 16 === 0 ? { images: 1, ref: `r${i}` } : {}) }
    : { role: 'assistant', text: `Reply ${i}. ${words(i, 30 + (i * 37) % 90)}\n\n- one\n- two \`src/file${i}.ts\``, ts }
}
const page160 = (from: number) => Array.from({ length: 160 }, (_, i) => item(from + i))
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="500"><rect width="300" height="500"/></svg>'

// The first message in view and its place.
const place = (page: Page) => page.evaluate(() => {
  const top = document.querySelector('.chat')!.getBoundingClientRect().top
  const el = [...document.querySelectorAll('.chat [data-hit-key]')].find(e => e.getBoundingClientRect().bottom > top + 1)!
  return { text: el.textContent!.trim().slice(0, 12), y: Math.round(el.getBoundingClientRect().top - top) }
})
// From now on, the furthest a message in view moved up by itself between two frames.
const watchJumps = (page: Page) => page.evaluate(() => {
  const box = document.querySelector('.chat')!
  const seen = window as unknown as { jump: number }
  seen.jump = 0
  let last = new Map<Element, number>()
  const frame = () => {
    const view = box.getBoundingClientRect()
    const now = new Map<Element, number>()
    for (const e of box.querySelectorAll('[data-hit-key]')) {
      const r = e.getBoundingClientRect()
      if (r.bottom <= view.top || r.top >= view.bottom) continue
      now.set(e, r.top)
      seen.jump = Math.min(seen.jump, r.top - (last.get(e) ?? r.top))
    }
    last = now
    if (box.isConnected) requestAnimationFrame(frame)
  }
  frame()
})
const jump = (page: Page) => page.evaluate(() => (window as unknown as { jump: number }).jump)

test('a long conversation adds older messages on scroll, without a jump', async ({ page }) => {
  const core = await startCore()
  const asked: string[] = []
  let images = 0
  try {
    page.on('request', r => asked.push(new URL(r.url()).pathname))
    await page.route(u => u.pathname === '/api/chat', async (route) => {
      const q = new URL(route.request().url()).searchParams
      await route.fulfill({ json: q.get('before') ? { available: true, file: '/home/user/s.jsonl', start: 0, items: page160(0) }
        : q.get('token') ? { available: true, unchanged: true }
        : { available: true, file: '/home/user/s.jsonl', token: 't', start: 1000, items: page160(160) } })
    })
    // An image arrives once its message has long been in view or above it.
    await page.route(u => u.pathname === '/api/chat/image', async (route) => {
      images++
      await new Promise(resolve => setTimeout(resolve, 400))
      await route.fulfill({ contentType: 'image/svg+xml', body: svg })
    })
    await core.open(page)
    const open = async () => {
      await page.getByRole('button', { name: /review-agent/ }).first().click()
      const toChat = page.getByRole('button', { name: 'Conversation', exact: true })
      if (await toChat.count() && await toChat.getAttribute('aria-pressed') === 'false') await toChat.click()
      await expect(page.getByText(/^Reply 319\./)).toBeVisible()
    }
    await open()
    const rows = page.locator('.chat [data-hit-key]')
    await expect(page.getByText('Reply 303.')).toHaveCount(1)
    const opened = await rows.count()
    expect(opened).toBeLessThanOrEqual(30)

    await watchJumps(page)
    const box = (await page.locator('.chat').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -700)
    await expect.poll(() => rows.count()).toBeGreaterThan(opened)
    await expect.poll(async () => { const a = await place(page); await page.waitForTimeout(600); return JSON.stringify(a) === JSON.stringify(await place(page)) }).toBe(true)
    expect(images).toBeGreaterThan(0)
    expect(await jump(page)).toBeGreaterThan(-3)

    // Away and back: the same message at the same place.
    const before = await place(page)
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await page.getByRole('button', { name: /review-agent/ }).first().click()
    await expect.poll(() => place(page).catch(() => null)).toEqual(before)

    // Up to the next page, asked only now.
    expect(asked.filter(p => p === '/api/chat').length).toBeGreaterThan(0)
    await watchJumps(page)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await expect.poll(async () => { await page.mouse.wheel(0, -2500); return rows.filter({ hasText: /^\s*Reply 159\./ }).count() }, { timeout: 30_000, intervals: [60] }).toBe(1)
    expect(await jump(page)).toBeGreaterThan(-3)
  } finally {
    await core.stop()
  }
})
