// Performance tracking on the built app: marker text in a task, a conversation, its folder,
// a sent message, addresses, query strings, a page error and a forged report never
// reaches the local log, Sentry or another endpoint (a local fake receiver), while
// every measure does. Off, nothing is written or sent. And its times end at the right
// moments: a slow conversation read or a slow, held or lost send shows in them.
import { expect, test } from '@playwright/test'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { hostname, userInfo } from 'node:os'
import { join } from 'node:path'
import { fixture, startCore } from './core'
import type { PerfChange } from '../../shared/perf'
import { company } from '../../shared/pm/examples'

const MARK = 'zqmarkerzq'
const KEY = 'abcdef'.repeat(5) + 'ef'
// How late a slow answer comes.
const SLOW = 1500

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
  // Every report the page itself makes is clean before it leaves the browser.
  // Kept once answered: the server has it.
  const reports: string[] = []
  page.on('response', (r) => { const body = r.url().endsWith('/api/perf/report') && r.request().postData(); if (body && !body.includes('"forged"')) reports.push(body) })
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
    : undefined, async (d) => {
    data = d
    const dir = join(data, 'projects')
    await mkdir(join(dir, 'templates'), { recursive: true })
    await writeFile(join(dir, 'pm.json'), JSON.stringify({ v: 1, enabled: true }))
    await writeFile(join(dir, 'projects.json'), JSON.stringify({ v: 1, projects: [{ key: 'CO', name: MARK, machine: '', path: `/workspace/${MARK}`, template: 'company', addedAt: 1 }] }))
    await writeFile(join(dir, 'templates', 'company.json'), JSON.stringify(company))
  })
  const visibility = (state: 'hidden' | 'visible') => page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
  const post = (route: string, body: unknown) => page.evaluate(async ([route, body]) => {
    const r = await fetch(route as string, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: r.status, body: await r.json() }
  }, [route, body] as const)

  const choice = async () => (await (await page.request.get(`${core.url}/api/perf`)).json()).choice as { id: string, age: number } | null
  // A page loaded right at the choice cannot tell its load came after it, and drops it (setPerf).
  const settled = () => expect.poll(async () => (await choice())!.age).toBeGreaterThan(500)
  // A measure ends in the frame after what it timed: two frames on it is held, and hiding the page sends it.
  async function report(from: number, ...kinds: string[]) {
    await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    await visibility('hidden')
    for (const kind of kinds) await expect.poll(() => reports.slice(from).join('\n'), kind).toContain(`"${kind}"`)
  }
  async function slowly(route: string, during: () => Promise<void>) {
    await page.route(route, async (r) => { await new Promise(done => setTimeout(done, SLOW)); await r.continue() })
    await during()
    await page.unroute(route)
  }
  // The page comes back; its conversation is read slowly, so the page says when it is up to date.
  const comeBack = () => slowly('**/api/chat?*', async () => {
    await visibility('visible')
    await expect(page.getByTestId('up-to-date')).toBeVisible()
  })
  const send = async (text: string, label: string) => {
    await page.locator('.composer textarea').fill(text)
    await page.locator('.prompt-send').click()
    await expect(page.locator('.queued-tag').last()).toContainText(label)
  }
  const openChat = async () => {
    await page.getByRole('button', { name: new RegExp(`${MARK}-agent`) }).first().click()
    const toChat = page.getByRole('button', { name: 'Conversation', exact: true })
    if (await toChat.count() && await toChat.getAttribute('aria-pressed') === 'false') await toChat.click()
    await expect(page.locator('article').getByText(`Saved reply ${MARK}`)).toBeVisible()
  }

  // What a user does, with marker text wherever text can be.
  let round = 0
  async function use(on = true) {
    round++
    const from = reports.length
    // A task added, then read on the board and in its sheet.
    const title = `Task ${MARK} ${round}`
    const added = await page.request.post(`${core.url}/api/pm/task`, { headers: { origin: core.url }, data: { project: 'CO', type: 'feature', title, description: `Do ${MARK}` } })
    expect(added.status()).toBe(200)
    const { task } = await added.json()
    await page.goto(`${core.url}/?${MARK}=${round}#/board`)
    await page.locator(`#board [data-task="${task.id}"]`).click()
    await expect(page.getByText(`Do ${MARK}`).first()).toBeVisible()
    await page.goto(`${core.url}/?${MARK}=${round}-chat`)
    await openChat()
    await send(`hello ${MARK} ${round}`, 'Sent')
    await page.evaluate(async (mark) => {
      for (const path of [`/api/${mark}`, `/api/chat?pane=${mark}`, `/uploads/${mark}.png`, `/${mark}/page`]) await fetch(path)
      const seen = new Promise<void>((done) => {
        let left = 3
        const one = () => { if (!--left) done() }
        addEventListener('error', one)
        addEventListener('unhandledrejection', one)
      })
      setTimeout(() => { throw new TypeError(mark) })
      void Promise.reject(Object.assign(new Error(mark), { name: mark }))
      const error = new Error(mark)
      error.stack = `Error: ${mark}\n    at run (${location.origin}/_nuxt/app.js?${mark}:1:2)`
      void Promise.reject(error)
      await seen
    }, MARK)
    await post('/api/perf/report', { forged: true, choice: (await choice())?.id, events: [
      { kind: 'page_load', ms: 1, device: MARK, [MARK]: MARK }, { kind: 'request', route: MARK, ms: 1, bytes: 1 },
      { kind: 'page_request', route: `/api/${MARK}`, method: MARK, status: MARK, server_ms: 1, network_ms: 1, device: 'phone', url: MARK },
      { kind: 'error', type: MARK, where: `app/${MARK}.js:1:1`, message: MARK }, MARK, null,
    ] })
    await report(from, ...(on ? ['page_load', 'conversation_open', 'reply_shown', 'reply_confirmed', 'error'] : []))
    await comeBack()
    await report(from, ...(on ? ['reconnect'] : []))
    await visibility('visible')
  }
  const KINDS = ['page_load', 'conversation_open', 'reply_shown', 'reply_confirmed', 'reconnect', 'request', 'page_request', 'error', 'test'].map(k => `"${k}"`)
  // All of it delivered: a test that gets through sends what waits.
  async function delivered(text: () => string | Promise<string>, ...also: string[]) {
    expect((await post('/api/perf/test', {})).body.ok).toBe(true)
    await expect.poll(async () => { const now = await text(); return [...KINDS, '"TypeError"', '"/api/chat"', '"/api/pm/board"', '"/api/pm/task"', ...also].filter(k => !now.includes(k)) }, { timeout: 15_000 }).toEqual([])
  }
  const clean = (text: string) => {
    for (const own of [MARK, Buffer.from(MARK).toString('hex'), hostname(), userInfo().username, '127.0.0.1', 'localhost', '/home/', KEY, 'Mozilla']) expect(text).not.toContain(own)
  }

  try {
    await core.open(page)
    await use(false)
    expect(reports).toEqual([])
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
    await expect(page.getByTestId('perf-saved')).toContainText(`••••••••${KEY.slice(-4)}`)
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
    for (const [change, url] of choices) {
      if (change) expect((await post('/api/perf', change)).status).toBe(200)
      await settled()
      got.length = 0
      await use()
      const bodies = () => got.map(g => g.body).join('\n')
      await delivered(bodies)
      expect(new Set(got.map(g => g.url))).toEqual(new Set([url]))
      for (const g of got) expect(g.headers).not.toContain(MARK)
      clean(bodies())
    }

    got.length = 0
    expect((await post('/api/perf', { dest: 'local' })).status).toBe(200)
    await settled()
    await use()
    const log = async () => (await Promise.all((await readdir(join(data, 'perf'))).map(f => readFile(join(data, 'perf', f), 'utf8')))).join('')
    await delivered(log)
    clean(await log())
    expect(got).toEqual([])

    expect(reports.length).toBeGreaterThan(0)
    expect(reports.join('\n')).not.toContain(MARK)

    // Measured for the local log, its report still on the way when another tab chooses
    // another destination: that one never gets it.
    await page.goto(`${core.url}/?again`)
    await openChat()
    const leaving = Promise.withResolvers<string>(), chosen = Promise.withResolvers<void>()
    await page.route('**/api/perf/report', async (route) => { leaving.resolve(route.request().postData()!); await chosen.promise; await route.continue() }, { times: 1 })
    const late = page.waitForResponse('**/api/perf/report')
    await report(reports.length)
    expect(await leaving.promise).toContain('conversation_open')
    expect((await page.request.post(`${core.url}/api/perf`, { headers: { origin: core.url }, data: { dest: 'other' } })).status()).toBe(200)
    chosen.resolve()
    await late
    // Measured after it, so delivered after it: once this one is there, so would it be.
    await page.request.get(`${core.url}/api/health`)
    expect((await post('/api/perf/test', {})).body.ok).toBe(true)
    await expect.poll(() => got.map(g => g.body).join('\n'), { timeout: 15_000 }).toContain('"/api/health"')
    expect(got.map(g => g.body).join('\n')).not.toContain('conversation_open')
    expect((await post('/api/perf', { dest: 'local' })).status).toBe(200)
    await settled()
    await page.goto(`${core.url}/?times`)
    await openChat()

    // When each time ends. Every step reports by hiding the page.
    const times = async (kind: string) => (await log()).trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === kind).map(e => e.ms as number)
    // The next one of its kind, written to the log.
    async function next(kind: string, act: () => Promise<void>) {
      const before = (await times(kind)).length, from = reports.length
      await act()
      await report(from, kind)
      await post('/api/perf/test', {})
      await expect.poll(async () => (await times(kind)).length, { message: kind, timeout: 15_000 }).toBe(before + 1)
      return (await times(kind)).at(-1)!
    }
    const back = async () => { await visibility('visible'); await expect(page.getByTestId('connecting')).toHaveCount(0) }

    // Back up to date once the conversation is read again, not when the socket is.
    await next('conversation_open', async () => {})
    const reconnect = await next('reconnect', comeBack)
    expect(reconnect).toBeGreaterThanOrEqual(SLOW)
    expect(reconnect).toBeLessThan(SLOW + 1500)

    // The bubble at once; confirmed with the server's answer, as "Sent" shows.
    await back()
    const m = (await times('reply_confirmed')).length
    expect(await next('reply_shown', () => slowly('**/api/prompt', () => send('slow two', 'Sent')))).toBeLessThan(SLOW / 2)
    expect((await times('reply_confirmed')).length).toBe(m + 1)
    expect((await times('reply_confirmed')).at(-1)).toBeGreaterThanOrEqual(SLOW)

    // Lost with no receipt, or held by the server: shown, never counted as confirmed.
    await back()
    await page.route('**/api/delivery?*', route => route.fulfill({ json: { delivery: 'unknown', reply: 'unknown' } }))
    await page.route('**/api/prompt', route => route.abort('connectionreset'))
    await next('reply_shown', () => send('lost one', 'Not confirmed'))
    await page.unroute('**/api/prompt')
    await back()
    await page.route('**/api/prompt', route => route.fulfill({ json: { queued: { id: route.request().postDataJSON().client_id, text: 'held one', state: 'held' } } }))
    await next('reply_shown', async () => {
      const answered = page.waitForResponse('**/api/prompt')
      await send('held one', '')
      await answered
    })
    expect((await times('reply_confirmed')).length).toBe(m + 1)
  } finally {
    await core.stop()
    receiver.closeAllConnections()
    await new Promise(r => receiver.close(r))
  }
})
