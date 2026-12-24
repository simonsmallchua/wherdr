import { test, expect, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, startCore, type Call } from './core'

// A project's settings on the built server: a project added from an example
// gets its own workflow, a branch protected in the Guards tab is saved, and a
// coordinator's proposal is accepted from the Workflow tab, guards kept. The New
// sheet's form and each tab are covered lower, in
// tests/components (NewProject, ProjectsSettings, ProjectWorkflow).
const b64 = (s: string) => Buffer.from(s).toString('base64')
// The folder checks run as shell scripts on the machine (server/utils/pmFolder.ts).
const exec = (call: Call) => {
  const script = String(call.params?.argv?.[2] ?? '')
  const out = script.includes('$HOME') ? '/workspace' : script.includes('echo dir') ? 'dir\ngit' : script.includes('git -C') ? 'git' : ''
  return { code: 0, stdout: b64(out) }
}
const api = (page: Page, url: string, body?: unknown) => page.evaluate(async ([url, body]) => {
  const r = await fetch(url as string, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
  return r.json()
}, [url, body] as const)

// No sheet scrolls sideways (docs/design.md): every open sheet and its body
// is exactly as wide as its content, on the phone and on a computer.
const sizes = [{ width: 390, height: 664 }, { width: 1440, height: 900 }]
const sideScroll = (page: Page) => page.locator('.hw-sheet').evaluateAll(sheets => sheets
  .flatMap(s => [s, ...s.querySelectorAll('[data-slot="body"]')])
  .map(e => e.scrollWidth - e.clientWidth).filter(d => d > 0))

test('project settings: added from an example, a branch protected, a proposal accepted', async ({ page }) => {
  let data = ''
  const core = await startCore(call => (call.method === 'machine.exec' ? exec(call) : undefined), async (dir) => {
    data = dir
    await mkdir(join(dir, 'projects'), { recursive: true })
    await writeFile(join(dir, 'projects', 'pm.json'), JSON.stringify({ v: 1, enabled: true }))
  })
  // A new hash only: reload, so the page reads the projects again.
  const sheet = async (tab: string) => { await page.goto(`${core.url}/#/settings?section=projects&project=WEB&tab=${tab}`); await page.reload() }
  try {
    await core.open(page, '/#/settings?section=projects')
    await expect(page.getByTestId('pm-empty')).toBeVisible()
    // What the New sheet sends for a git folder and the example "vibe". Tried
    // again until the server has read its machines from the core (else
    // "unknown machine"); a refused add changes nothing.
    await expect.poll(() => api(page, '/api/pm/project', { key: 'WEB', name: 'Web', machine: '', path: '/workspace/web', template: 'example:vibe', plain: true }))
      .toMatchObject({ project: { key: 'WEB', from: { template: 'vibe' } } })
    await sheet('general')
    await expect(page.getByTestId('pm-from')).toContainText('Based on: vibe v1')
    await mkdir('.shots', { recursive: true })
    for (const size of sizes) {
      await page.setViewportSize(size)
      await expect.poll(() => sideScroll(page)).toEqual([])
      await page.screenshot({ path: `.shots/project-general-${size.width}.png` })
    }
    await page.setViewportSize(sizes[0]!)

    await page.locator('[data-tab="guards"]').click()
    await page.getByLabel('Branch to protect').fill('release')
    await page.getByTestId('guard-add-button').click()
    await expect(page.getByTestId('guard-chip').filter({ hasText: 'release' })).toBeVisible()
    await expect.poll(async () => (await api(page, '/api/pm/project?key=WEB')).workflow.guards.protected).toEqual(['main', 'release']) // saved at once
    const { workflow } = await api(page, '/api/pm/project?key=WEB')
    await page.screenshot({ path: `.shots/project-guards-${test.info().project.name}.png` })

    // The coordinator's `template edit`, as it is stored: the diff against this version.
    const proposal = { template: { ...workflow, instructions: 'Run the tests first.' }, diff: '-  "instructions": "Commit small, clear commits.",\n+  "instructions": "Run the tests first.",', at: Date.now(), base: workflow.version, said: 'Run the tests first' }
    await mkdir(join(data, 'projects', 'coordinators'), { recursive: true })
    await writeFile(join(data, 'projects', 'coordinators', 'WEB.json'), JSON.stringify({ project: 'WEB', tokenHash: '', proposal }))
    await sheet('workflow')
    await page.getByTestId('workflow-proposal-review').click()
    await expect(page.getByTestId('proposal-review')).toBeVisible()
    for (const size of sizes) {
      await page.setViewportSize(size)
      await expect.poll(() => sideScroll(page)).toEqual([])
    }
    await page.getByTestId('proposal-accept').click()
    await expect(page.getByTestId('workflow-proposal')).toHaveCount(0)
    const after = (await api(page, '/api/pm/project?key=WEB')).workflow
    expect(after).toMatchObject({ instructions: 'Run the tests first.', version: workflow.version + 1, guards: { protected: ['main', 'release'] } })
  } finally {
    await core.stop()
  }
})

// The stop after 2 min at rest is covered lower (tests/pmCoordinatorRest.test.ts).
test('a wake starts a stopped coordinator, and opening its conversation makes it the user\'s', async ({ page }) => {
  let data = ''
  const old = 'host-a/t1', woken = { ...fixture.inventory.terminals[0]!, name: 'web-coordinator', template: 'claude', argv: ['claude'], status: { state: 'idle', app: 'claude' } }
  const record = () => join(data, 'projects', 'coordinators', 'WEB.json')
  const saved = async () => JSON.parse(await readFile(record(), 'utf8'))
  let up = false
  const core = await startCore((call) => {
    const gone = call.params?.terminal === old
    if (call.method === 'machine.exec') return exec(call)
    if (call.method === 'terminal.list') return { ...fixture.inventory, terminals: up ? [woken] : [] }
    if (call.method === 'terminal.run') { up = true; return { address: woken.address } }
    if (call.method === 'terminal.get') return gone ? { state: 'finished', reason: 'killed', finished_ms: 1000 } : { state: 'live', status: { state: 'idle' } }
    if (call.method === 'terminal.read') return { text: '' }
    return undefined
  }, async (dir) => {
    data = dir
    await mkdir(join(dir, 'projects', 'coordinators'), { recursive: true })
    await writeFile(join(dir, 'projects', 'pm.json'), JSON.stringify({ v: 1, enabled: true }))
    await writeFile(join(dir, 'projects', 'projects.json'), JSON.stringify({ v: 1, projects: [{ key: 'WEB', name: 'Web', machine: '', path: '/workspace/web', git: false, addedAt: 1 }] }))
    await writeFile(join(dir, 'projects', 'coordinators', 'WEB.json'), JSON.stringify({ project: 'WEB', tokenHash: '', terminal: old, ran: { program: 'claude' } }))
  })
  const runs = () => core.calls.filter(c => c.method === 'terminal.run')
  try {
    await core.open(page, '/#/settings?section=projects')
    const setting = page.getByTestId('pm-stop-woken')
    await expect(setting).toHaveAttribute('aria-checked', 'false')
    await setting.click()
    await expect(setting).toHaveAttribute('aria-checked', 'true')
    await expect.poll(async () => JSON.stringify(await api(page, '/api/settings'))).toContain('"stopWokenCoordinators":"1"')

    await page.goto(`${core.url}/#/settings?section=projects&project=WEB&tab=autopilot`)
    await page.getByTestId('autopilot-tab-activity').click()
    await page.getByTestId('autopilot-run-now').click()
    await expect.poll(() => runs().length).toBe(1)
    expect(runs()[0]!.params.line).toContain('--continue')
    await expect.poll(async () => (await saved()).wokenBy?.terminal).toBe(woken.address)

    await page.goto(core.url)
    await page.reload()
    await page.getByRole('button', { name: /web-coordinator|Web/ }).first().click()
    await expect.poll(async () => (await saved()).wokenBy).toBeUndefined()
    expect((await saved()).terminal).toBe(woken.address)
    expect(core.calls.filter(c => c.method === 'terminal.kill' && c.params.terminal === woken.address)).toEqual([])
  } finally {
    await core.stop()
  }
})
