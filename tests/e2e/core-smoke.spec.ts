import { test, expect, type WebSocketRoute } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, hit44, startCore } from './core'
import { pdfSession } from './pdfAuth.mjs'

test('stale sleep and parallel-attempt requests cannot act', async ({ request }) => {
  // By the time an old Check delivery action arrives, a different message awaits Send again.
  const replacement = { texts: ['new message'], why: 'not typed', at: 2 }
  let record = ''
  const core = await startCore(undefined, async (data) => {
    const dir = join(data, 'projects', 'coordinators')
    await mkdir(dir, { recursive: true })
    record = join(dir, 'DEMO.json')
    await writeFile(record, JSON.stringify({ project: 'DEMO', terminal: fixture.inventory.terminals[0]!.address, undelivered: replacement }))
  })
  try {
    const headers = { cookie: `hw_session=${pdfSession()}`, origin: core.url }
    let paneId: string | undefined
    await expect.poll(async () => {
      const response = await request.get(core.url + '/api/state', { headers })
      if (!response.ok()) return undefined
      const { panes } = await response.json()
      paneId = panes.find((pane: { coreAddress: string }) => pane.coreAddress === fixture.inventory.terminals[0]!.address)?.id
      return paneId
    }).toBeTruthy()
    for (const route of ['sleep', 'wake']) {
      const response = await request.post(`${core.url}/api/${route}`, { headers, data: { pane_id: paneId } })
      expect(response.status()).toBe(503)
      expect(await response.json()).toEqual({ error: 'Unavailable with herdr-core' })
    }
    const staleOptions = [
      ['task-start', { attempts: [{}, {}] }],
      ['answer', { attempt: 'b', at: 1, text: 'Proceed' }],
      ['permission', { attempt: 'b', at: 1, allow: true }],
    ] as const
    for (const [route, options] of staleOptions) {
      const response = await request.post(`${core.url}/api/pm/${route}`, { headers, data: { id: 'DEMO-1', ...options } })
      expect(response.status()).toBe(400)
      expect(await response.json()).toMatchObject({ code: 'bad_input' })
    }
    const check = await request.post(`${core.url}/api/pm/coordinator-check`, { headers, data: { project: 'DEMO' } })
    expect(await check.json()).toMatchObject({ code: 'not_found' })
    expect(JSON.parse(readFileSync(record, 'utf8')).undelivered).toEqual(replacement)
    expect(core.calls.filter(call => call.method === 'terminal.run' || call.method === 'terminal.send')).toEqual([])
  } finally {
    await core.stop()
  }
})

// v3 journey on core agents (CI on pull requests to v3): the home loads from the
// fake core, the agent opens, a file attached from the conversation is put on its
// machine, the phone key bar's navigation keys reach core by the names terminal.keys
// accepts (home, pageup…, not v2 Herdr's CSI bytes), and the terminal attaches.
// An idle Devin then keeps Conversation visible without a terminal overlay.
// Coming back to the app there, its connection cut meanwhile and the first state late,
// shows "Connecting…" over the conversation, never the offline bar.
// Merges the former core-attach and core-keybar specs: same agent, same opening steps.
// Also runs on webkit-phone (playwright.config.ts): the events WebSocket must open and
// deliver a state frame there, since iOS Safari can reject a handshake Chromium accepts.
// Startup-banner/reload steps formerly in this core-smoke journey are covered by
// AppVersionStartup.test.ts and serviceWorkerNavigation.test.ts at cheaper levels.
test('core smoke: home, conversation attach and key bar, terminal attach', async ({ page }, testInfo) => {
  const terminal = fixture.inventory.terminals[0]!
  // Core's own idle report, and the footer a real Devin shows (model · mode, a
  // ctrl+o hint, no quota line).
  const devin = { ...terminal, address: 'host-a/t8', name: 'devin-idle-agent', template: 'devin', argv: ['devin', '-r', 'devin-idle'], status: { state: 'idle', app: 'devin' } }
  const idle = readFileSync(new URL('../fixtures/devin-idle-edits.txt', import.meta.url), 'utf8')
  const transcript = Buffer.from(JSON.stringify({ schema_version: 'ATIF-v1.7', session_id: 'devin-idle', steps: [{ step_id: 1, source: 'agent', message: 'Saved Devin reply' }] }))
  const file = '/home/user/.local/share/devin/cli/transcripts/devin-idle.json'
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
    : call.method === 'doc.get' ? { value: call.params.on ? null : { spaces: [{ id: 'sp1', name: 'Demo', folder: '/workspace/demo', tabs: [{ id: 'tbA', name: 'Main' }] }] }, version: 1 }
    : call.method === 'terminal.put' ? { path: `/remote/${call.params.name}` }
    : call.method === 'terminal.keys' ? { status: null, turn: 0 }
    : undefined)
  // Agents in the latest state frame of /ws/events (pongs and settings messages have no panes).
  let eventsPanes = -1
  page.on('websocket', (ws) => {
    if (!new URL(ws.url()).pathname.endsWith('/ws/events')) return
    ws.on('framereceived', ({ payload }) => {
      try {
        const data = JSON.parse(String(payload))
        if (Array.isArray(data?.panes)) eventsPanes = data.panes.length
      } catch { /* not JSON */ }
    })
  })
  try {
    // The delivery read is behind the API guard.
    expect((await page.request.get(core.url + '/api/delivery')).status()).toBe(401)
    await core.open(page)
    // Worker policies come from their own script responses. Keep the ORT
    // permission off the page, and prove Nitro applies this exact route rule.
    const gpuWorker = await page.request.get(core.url + '/workers/dictation-webgpu-worker.js')
    expect(gpuWorker.status()).toBe(200)
    expect(gpuWorker.headers()['content-type']).toContain('javascript')
    expect(gpuWorker.headers()['content-security-policy']?.match(/script-src ([^;]+)/)?.[1])
      .toBe("'self' 'wasm-unsafe-eval'")
    const html = await page.request.get(core.url)
    expect(html.headers()['content-security-policy']).not.toContain('wasm-unsafe-eval')
    expect(html.headers()['content-security-policy']).not.toContain("'unsafe-eval'")
    await expect.poll(() => eventsPanes, { message: '/ws/events opens and sends a state frame with the agent' }).toBeGreaterThan(0)
    await expect(page.locator('.home-version')).toHaveText(/^wherdr v3$/i)
    await page.getByRole('button', { name: /review-agent/ }).first().click()
    await expect(page).toHaveURL(/#\/(a|t)\//)
    await expect(page.locator('.agent-top')).toBeVisible()
    const toChat = page.getByRole('button', { name: 'Conversation', exact: true })
    if (await toChat.count() && await toChat.getAttribute('aria-pressed') === 'false') await toChat.click()

    // '+' → file: the path lands in the message, on the agent's own pane.
    await page.getByTestId('attach-any').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
    await expect.poll(() => core.calls.filter(c => c.method === 'terminal.put').map(c => c.params.terminal)).toContain(terminal.address)
    await expect(page.getByText('notes.txt')).toBeVisible()
    expect(page.url()).toMatch(/s[0-9a-z]+:p/)
    await expect(page.getByText('Invalid pane')).toHaveCount(0)

    // Key bar from the conversation (no terminal attached): one key proves the chain
    // button → /api/input → terminal.keys. Every key's name is checked lower, in
    // tests/keybarKeys.test.ts and tests/core-input.test.ts.
    await page.getByRole('button', { name: 'Show or hide terminal keys', exact: true }).click()
    const bar = page.getByRole('group', { name: 'Terminal function keys', exact: true })
    const response = page.waitForResponse(r => r.url().endsWith('/api/input') && r.request().method() === 'POST')
    await bar.getByRole('button', { name: 'PgUp', exact: true }).click()
    expect((await response).status()).toBe(200)
    expect(core.calls.filter(c => c.method === 'terminal.keys').map(c => c.params.keys)).toEqual([['pageup']])

    // The terminal view attaches the live terminal.
    await page.getByRole('button', { name: 'Terminal', exact: true }).click()
    await expect.poll(() => core.framed.filter(c => c.method === 'terminal.attach').map(c => c.params.terminal)).toContain(terminal.address)
    await expect(page.locator('.xterm')).toBeVisible()

    // Core reports this Devin idle. Its ordinary field must keep Conversation
    // visible, rather than mounting the fallback terminal after its debounce.
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await page.getByRole('button', { name: /devin-idle-agent/ }).first().click()
    if (await toChat.count() && await toChat.getAttribute('aria-pressed') === 'false') await toChat.click()
    const reply = page.locator('article').getByText('Saved Devin reply', { exact: true })
    await expect(reply).toBeVisible()
    await expect(page.getByRole('button', { name: 'Photo, file, paste, commands', exact: true })).toBeEnabled()
    await expect.poll(async () => {
      const state = await (await page.request.get(core.url + '/api/state')).json()
      return state.panes.find((p: { coreAddress: string }) => p.coreAddress === devin.address)?.interaction
    }).toBe('input')

    // Routed from here only: the steps above need the browser's own handshake.
    let holding = false
    let events: WebSocketRoute | undefined
    const held: (() => void)[] = []
    await page.routeWebSocket(/\/ws\/events$/, (ws) => {
      events = ws
      ws.connectToServer().onMessage((message) => {
        if (holding) held.push(() => ws.send(message))
        else ws.send(message)
      })
    })
    await page.reload()
    await expect(reply).toBeVisible()
    const attach = page.getByRole('button', { name: 'Photo, file, paste, commands', exact: true })
    await expect(attach).toBeEnabled()
    const connecting = page.getByTestId('connecting')
    await expect(connecting).toHaveCount(0)
    const visibility = (state: 'hidden' | 'visible') => page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }, state)
    await visibility('hidden')
    holding = true
    await events!.close()
    // Longer than a cut on screen takes to say offline.
    await page.waitForTimeout(3000)
    await expect(page.locator('.offline-note')).toHaveCount(0)
    await visibility('visible')
    await expect(connecting).toBeVisible()
    await expect(reply).toBeVisible()
    await expect(page.locator('.offline-note')).toHaveCount(0)
    await expect.poll(() => held.length).toBeGreaterThan(0)
    holding = false
    for (const deliver of held.splice(0)) deliver()
    await expect(connecting).toHaveCount(0)
    await expect(page.locator('.offline-note')).toHaveCount(0)
    await expect(attach).toBeEnabled()

    await page.clock.install()
    await page.clock.fastForward(1000)
    await expect(page.locator('.interactive-terminal')).toHaveCount(0)
    await expect(page.locator('.interactive-terminal-reopen')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('devin-idle-phone.png') })
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(reply).toBeVisible()
    await expect(page.locator('.interactive-terminal')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('devin-idle-computer.png') })

    // Lose the HTTP answer *after* the server typed it. With live receipts
    // delayed too and the read inconclusive, Retry must reuse the original ID.
    holding = true
    const ids: string[] = []
    await page.route('**/api/prompt', async (route) => {
      ids.push(route.request().postDataJSON().client_id)
      if (ids.length > 1) return route.continue()
      const accepted = await route.fetch()
      expect(accepted.ok()).toBe(true)
      await route.abort('connectionreset')
    })
    const checked: (string | null)[] = []
    await page.route('**/api/delivery?*', (route) => {
      checked.push(new URL(route.request().url()).searchParams.get('client_id'))
      return route.fulfill({ json: { delivery: 'unknown', reply: 'unknown' } })
    })
    const text = 'Review the latest change'
    await page.locator('textarea:visible').first().fill(text)
    await page.locator('button.prompt-send:visible').click()
    const tag = page.locator('.queued-tag')
    await expect(tag).toContainText('Not confirmed')
    await tag.getByRole('button', { name: 'Retry' }).click()
    await expect(tag).toHaveText('Sent')
    expect(ids).toEqual([expect.stringMatching(/^w-/), ids[0]])
    expect(checked).toEqual([ids[0]])
    expect(core.calls.filter(c => c.method === 'terminal.send').map(c => c.params.text)).toEqual([text])

    // Reload while the next send is in flight. A long absence must not erase it
    // or offer to type it again after its receipt could have expired.
    holding = false
    const interrupted = 'Keep this reply across a long absence'
    const { promise: paused, resolve: release } = Promise.withResolvers<void>()
    await page.route('**/api/prompt', async (route) => {
      await paused
      await route.abort()
    })
    const pending = page.waitForRequest('**/api/prompt')
    await page.locator('textarea:visible').first().fill(interrupted)
    await page.locator('button.prompt-send:visible').click()
    await pending
    await page.clock.setSystemTime(new Date(Date.now() + 4 * 86400_000))
    try { await page.reload() } finally { release() }
    await expect(reply).toBeVisible()
    await expect(page.getByText(interrupted, { exact: true })).toBeVisible()
    await expect(tag).toContainText('Not confirmed · check the conversation')
    await expect(tag.getByRole('button', { name: 'Retry' })).toHaveCount(0)
    for (const [width, height] of [[390, 844], [1440, 900]] as const) {
      await page.setViewportSize({ width, height })
      await expect(tag.getByRole('button', { name: 'Cancel' })).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath(`interrupted-${width}.png`) })
    }
    await tag.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.locator('textarea:visible').first()).toHaveValue(interrupted)
    expect(core.calls.filter(c => c.method === 'terminal.send').map(c => c.params.text)).toEqual([text])

    // Wake again, this time leaving before the connection recovers. A
    // focused composer and the notice must not consume the first Back tap.
    await page.setViewportSize({ width: 390, height: 844 })
    await visibility('hidden')
    holding = true
    await events!.close()
    await page.clock.fastForward(3000)
    await visibility('visible')
    await page.clock.fastForward(1500)
    await expect(connecting).toBeVisible()
    const composer = page.locator('.composer textarea:visible')
    await composer.tap()
    await expect(composer).toBeFocused()
    const back = page.getByRole('button', { name: 'Back', exact: true })
    await hit44(back)
    await back.tap()
    await expect(page.locator('#home')).toBeVisible()
  } finally {
    await core.stop()
  }
})
