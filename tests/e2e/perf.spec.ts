// Performance tracking on the built app: marker text in a conversation, its folder,
// a sent message, addresses, query strings, a page error and a forged report never
// reaches the local log, Sentry or another endpoint (a local fake receiver), while
// every measure does. Off, nothing is written or sent. And its times end at the right
// moments: a slow conversation read or a slow, held or lost send shows in them.
import { expect, test } from '@playwright/test'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { hostname, userInfo } from 'node:os'
import { join } from 'node:path'
import { fixture, startCore } from './core'
import type { PerfChange } from '../../shared/perf'

const MARK = 'zqmarkerzq'
const KEY = '0123456789abcdef0123456789abcdef'

test('no content reaches any destination; every measure does', async ({ page }, testInfo) => {
  test.setTimeout(180_000)
  const got: { url: string, headers: string, body: string }[] = []
  const receiver = createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    got.push({ url: req.url!, headers: JSON.stringify(req.headers), body })
    res.end('{}')
  })
  await new Promise<void>(r => receiver.listen(0, '127.0.0.1', r))
  const host = `127.0.0.1:${(receiver.address() as AddressInfo).port}`

  const terminal = fixture.inventory.terminals[0]!
  const devin = { ...terminal, address: 'host-a/t8', name: `${MARK}-agent`, template: 'devin', cwd: `/home/user/${MARK}`, argv: ['devin', '-r', 'devin-idle'], status: { state: 'idle', app: 'devin' } }
  const idle = await readFile(new URL('../fixtures/devin-idle-edits.txt', import.meta.url), 'utf8')
  const transcript = Buffer.from(JSON.stringify({ schema_version: 'ATIF-v1.7', session_id: 'devin-idle', steps: [{ step_id: 1, source: 'agent', message: `Saved reply ${MARK}` }] }))
  const file = '/home/user/.local/share/devin/cli/transcripts/devin-idle.json'
  let data = ''
  const core = await startCore(call =>
    call.method === 'terminal.list' ? { ...fixture.inventory, terminals: [terminal, devin].map(t => ({ ...t, labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbA' } })) }
    : call.method === 'terminal.read' && call.params.terminal === devin.address ? { text: idle }
    : call.method === 'terminal.get' && call.params.terminal === devin.address ? { pid: 42424242, argv: devin.argv }
    : call.method === 'machine.exec' ? (() => {
      const argv = call.params.argv as string[]
      const script = argv[2] || ''
      const stdout = script === 'printf %s "$HOME"' ? Buffer.from('/home/user')
        : argv.includes(file) ? script.includes('tail -c')
          ? transcript.subarray(Number(argv[5]) - 1, Number(argv[5]) - 1 + Number(argv[6]))
          : Buffer.from(`${transcript.length} 1767225601.000000000 1 regular file\n`)
          : Buffer.alloc(0)
      return { code: 0, stdout: stdout.toString('base64'), stderr: '' }
    })()
    : call.method === 'doc.get' ? { value: call.params.on ? null : { spaces: [{ id: 'sp1', name: MARK, folder: `/workspace/${MARK}`, tabs: [{ id: 'tbA', name: MARK }] }] }, version: 1 }
    : call.method === 'terminal.send' ? { status: null, turn: 1 }
    : undefined, async (d) => { data = d })
  const visibility = (state: 'hidden' | 'visible') => page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
  const post = (route: string, body: unknown) => page.evaluate(async ([route, body]) => {
    const r = await fetch(route as string, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: r.status, body: await r.json() }
  }, [route, body] as const)

  // What a user does, with marker text wherever text can be.
  let round = 0
  async function use() {
    round++
    await page.goto(`${core.url}/?${MARK}=${round}`)
    await page.getByRole('button', { name: new RegExp(`${MARK}-agent`) }).first().click()
    const toChat = page.getByRole('button', { name: 'Conversation', exact: true })
    if (await toChat.count() && await toChat.getAttribute('aria-pressed') === 'false') await toChat.click()
    await expect(page.locator('article').getByText(`Saved reply ${MARK}`)).toBeVisible()
    const field = page.locator('.composer textarea')
    await field.fill(`hello ${MARK} ${round}`)
    await expect(page.locator('.prompt-send')).toBeEnabled()
    const sent = page.waitForResponse(r => r.url().endsWith('/api/prompt'))
    await page.locator('.prompt-send').click()
    await sent
    await page.evaluate(async (mark) => {
      for (const path of [`/api/${mark}`, `/api/chat?pane=${mark}`, `/uploads/${mark}.png`, `/${mark}/page`]) await fetch(path)
      setTimeout(() => { throw new TypeError(mark) })
      void Promise.reject(Object.assign(new Error(mark), { name: mark }))
    }, MARK)
    await post('/api/perf/report', { events: [
      { kind: 'page_load', ms: 1, device: MARK, [MARK]: MARK }, { kind: 'request', route: MARK, ms: 1, bytes: 1 },
      { kind: 'page_request', route: `/api/${MARK}`, method: MARK, status: MARK, server_ms: 1, network_ms: 1, device: 'phone', url: MARK },
      { kind: 'error', type: MARK, where: `app/${MARK}.js:1:1`, message: MARK }, MARK, null,
    ] })
    // Away and back: a reconnection, its connection cut meanwhile.
    await visibility('hidden')
    await page.waitForTimeout(100)
    await visibility('visible')
    await page.waitForTimeout(1000)
    await visibility('hidden')
    await page.waitForTimeout(300)
    await visibility('visible')
  }
  const clean = (text: string) => {
    for (const own of [MARK, Buffer.from(MARK).toString('hex'), hostname(), userInfo().username, '127.0.0.1', 'localhost', '/home/', KEY, 'Mozilla']) expect(text).not.toContain(own)
    for (const kind of ['page_load', 'conversation_open', 'reply_shown', 'reply_confirmed', 'reconnect', 'request', 'page_request', 'error', 'test']) expect(text, kind).toContain(`"${kind}"`)
    expect(text).toContain('"/api/chat"')
    expect(text).toContain('"TypeError"')
  }

  try {
    await core.open(page)
    await use()
    expect(got).toEqual([])
    expect(await readdir(data)).not.toContain('perf')

    // Sentry through Settings.
    await page.goto(`${core.url}/#/settings?section=about&target=about.performance`)
    const settings = page.getByTestId('perf-settings')
    await settings.locator('[data-value="sentry"]').click()
    await page.getByTestId('perf-dsn').fill('not a dsn')
    await settings.getByRole('button', { name: 'Save' }).click()
    await expect(settings.getByRole('alert')).toContainText('Sentry DSN')
    expect(got).toEqual([])
    await page.getByTestId('perf-dsn').fill(`http://${KEY}@${host}/42`)
    await settings.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByTestId('perf-saved')).toContainText('••••••••cdef')
    expect(got).toEqual([])
    await settings.getByTestId('perf-test').click()
    await expect(page.getByTestId('perf-sent')).toContainText('wherdr.kind')
    expect(got).toHaveLength(1)
    await settings.getByText('What is recorded').click()
    for (const [name, width, height] of [['phone', 390, 844], ['desktop', 1440, 900]] as const) {
      await page.setViewportSize({ width, height })
      await settings.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath(`perf-${name}.png`) })
      const wide = await page.evaluate(() => document.querySelector('[data-testid="perf-settings"]')!.scrollWidth - document.querySelector('[data-testid="perf-settings"]')!.clientWidth)
      expect(wide, name).toBeLessThanOrEqual(0)
    }
    await page.setViewportSize({ width: 390, height: 844 })

    const choices: [PerfChange | null, string][] = [
      [null, '/api/42/integration/otlp/v1/traces'],
      [{ dest: 'other', endpoint: `http://${host}/otlp`, key: KEY }, '/otlp/v1/traces'],
    ]
    for (const [choice, url] of choices) {
      if (choice) expect((await post('/api/perf', choice)).status).toBe(200)
      got.length = 0
      await use()
      await page.waitForTimeout(500)
      // Delivered: what waits leaves with it.
      expect((await post('/api/perf/test', {})).body.ok).toBe(true)
      await expect.poll(async () => (await (await page.request.get(`${core.url}/api/perf`)).json()).waiting).toBeLessThan(20)
      expect(new Set(got.map(g => g.url))).toEqual(new Set([url]))
      for (const g of got) expect(g.headers).not.toContain(MARK)
      clean(got.map(g => g.body).join('\n'))
    }

    got.length = 0
    expect((await post('/api/perf', { dest: 'local' })).status).toBe(200)
    await use()
    await page.waitForTimeout(500)
    expect((await post('/api/perf/test', {})).body.ok).toBe(true)
    const log = async () => (await Promise.all((await readdir(join(data, 'perf'))).map(f => readFile(join(data, 'perf', f), 'utf8')))).join('')
    await expect.poll(log).toContain('"reply_confirmed"')
    clean(await log())
    expect(got).toEqual([])

    // When each time ends. Every step reports by hiding the page.
    const times = async (kind: string) => (await log()).trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === kind).map(e => e.ms as number)
    const report = async () => {
      await page.waitForTimeout(300)
      const reported = page.waitForResponse('**/api/perf/report')
      await visibility('hidden')
      await reported
      await post('/api/perf/test', {})
    }
    const back = async () => { await visibility('visible'); await expect(page.getByTestId('connecting')).toHaveCount(0) }
    await report()

    // Back up to date once the conversation is read again, not when the socket is.
    const SLOW = 1500
    let n = (await times('reconnect')).length
    await page.route('**/api/chat?*', async (route) => { await new Promise(r => setTimeout(r, SLOW)); await route.continue() })
    await back()
    await expect(page.getByTestId('up-to-date')).toBeVisible()
    await report()
    await page.unroute('**/api/chat?*')
    expect((await times('reconnect')).length).toBe(n + 1)
    expect((await times('reconnect')).at(-1)).toBeGreaterThanOrEqual(SLOW)
    expect((await times('reconnect')).at(-1)).toBeLessThan(SLOW + 1500)

    // The bubble at once; confirmed with the server's answer, as "Sent" shows.
    await back()
    const send = async (text: string, label: string) => {
      await page.locator('.composer textarea').fill(text)
      await page.locator('.prompt-send').click()
      await expect(page.locator('.queued-tag').last()).toContainText(label)
      await report()
    }
    await page.route('**/api/prompt', async (route) => { await new Promise(r => setTimeout(r, SLOW)); await route.continue() })
    n = (await times('reply_shown')).length
    let m = (await times('reply_confirmed')).length
    await send('slow two', 'Sent')
    expect((await times('reply_shown')).length).toBe(n + 1)
    expect((await times('reply_shown')).at(-1)).toBeLessThan(SLOW / 2)
    expect((await times('reply_confirmed')).length).toBe(m + 1)
    expect((await times('reply_confirmed')).at(-1)).toBeGreaterThanOrEqual(SLOW)
    await page.unroute('**/api/prompt')

    // Lost with no receipt, or held by the server: shown, never counted as confirmed.
    m++
    await back()
    await page.route('**/api/delivery?*', route => route.fulfill({ json: { delivery: 'unknown', reply: 'unknown' } }))
    await page.route('**/api/prompt', route => route.abort('connectionreset'))
    await send('lost one', 'Not confirmed')
    await page.unroute('**/api/prompt')
    await back()
    await page.route('**/api/prompt', route => route.fulfill({ json: { queued: { id: route.request().postDataJSON().client_id, text: 'held one', state: 'held' } } }))
    await send('held one', '')
    expect((await times('reply_shown')).length).toBe(n + 3)
    expect((await times('reply_confirmed')).length).toBe(m)
  } finally {
    await core.stop()
    receiver.closeAllConnections()
    await new Promise(r => receiver.close(r))
  }
})
