import { test, expect, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, startCore } from './core'
import { common, company } from '../../shared/pm/examples'
import type { CoreTerminal } from '../../shared/coreInventory'

// The board on the built server: tasks saved by the engine show in their columns,
// the reviewer's live state comes from herdr-core, and the step's button in the
// task sheet moves a task out of Your turn. Columns (also per project), indicators
// and badges are covered lower, in tests/components/BoardView.test.ts.
// Long enough to overflow any sidebar row that does not shrink or ellipsize.
const LONG = 'merged-on-bitbucket-check-develop-before-closing-the-release-branch'

test('board: Your turn, the reviewer\'s state and the step button', async ({ page }) => {
  const terminal = fixture.inventory.terminals[0]!
  const step = (at: number, more = {}) => ({ at, started: true, proofs: {}, rounds: {}, ...more })
  const core = await startCore(call =>
    call.method === 'terminal.list' ? { ...fixture.inventory, terminals: [{ ...terminal, labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbA' } }, { ...terminal, address: 'host-a/t8', name: LONG, labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbA' } }] }
    : call.method === 'doc.get' ? { value: call.params.on ? null : { spaces: [{ id: 'sp1', name: 'Demo', folder: '/workspace/demo', tabs: [{ id: 'tbA', name: 'Main' }] }] }, version: 1 }
    : undefined, async (data) => {
    const dir = join(data, 'projects')
    const json = (file: string, v: unknown) => writeFile(join(dir, file), JSON.stringify(v))
    await mkdir(join(dir, 'templates'), { recursive: true })
    await mkdir(join(dir, 'tasks'))
    await mkdir(join(dir, 'runs'))
    await json('pm.json', { v: 1, enabled: true })
    await json('projects.json', { v: 1, projects: [
      { key: 'CO', name: 'Company', machine: '', path: '/workspace/demo', template: 'company', addedAt: 1 },
      { key: 'CM', name: 'Studies', machine: '', path: '/workspace/other', template: 'common', addedAt: 1 },
    ] })
    await json('templates/company.json', company)
    // A long step button: the board's Your turn card shows it as its badge.
    const long = (st: { id: string }) => (st.id === 'pick' ? { ...st, userLabel: `Create these tasks ${LONG}` } : st)
    await json('templates/common.json', { ...common, taskTypes: { ...common.taskTypes, 'feature-split': { steps: common.taskTypes['feature-split']!.steps.map(long) } } })
    const task = (id: string, type: string, s: unknown) => ({ id, project: id.split('-')[0], title: `Task ${id}: ${LONG}`, description: 'What to do.', type, state: 'working', step: s, createdAt: 1 })
    await json('tasks/CO-1.json', { ...task('CO-1', 'feature', step(2)), links: [{ label: 'PR', url: 'https://example.com/pr/1' }] })
    await json('tasks/CM-1.json', task('CM-1', 'feature-split', step(1, { yourTurn: { reason: 'user', badge: `Create these tasks ${LONG}` } })))
    await json('runs/r1.json', { id: 'r1', task: 'CO-1', role: 'reviewer', program: 'codex', model: 'm', machine: '', worktree: '/w', branch: 'task/CO-1', instructions: '/i', terminal: terminal.address, attempt: 1, state: 'running', startedAt: 1 })
  })
  try {
    // The sidebar never scrolls sideways: every row shrinks or ellipsizes (phone and computer).
    await core.open(page, '/')
    const list = page.locator('#home .scroll')
    await expect(page.getByTestId('tasks-to-review')).toBeVisible()
    await mkdir('.shots', { recursive: true })
    for (const size of [{ width: 390, height: 664 }, { width: 320, height: 700 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size)
      await expect.poll(() => list.evaluate((el) => {
        const right = el.getBoundingClientRect().right
        const out = [...el.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > right + 0.5).map(e => `${e.tagName}.${e.className}`)
        return { scroll: el.scrollWidth - el.clientWidth, out: out.slice(0, 12) }
      })).toEqual({ scroll: 0, out: [] })
      await page.screenshot({ path: `.shots/sidebar-${size.width}.png` })
    }
    await page.setViewportSize({ width: 390, height: 664 })
    const { promise: pending, resolve: finish } = Promise.withResolvers<void>()
    await page.route('**/api/pm/board?view=summary&cards=done', async route => {
      await pending
      await route.continue()
    }, { times: 1 })
    await core.open(page, '/#/board')
    await expect(page.getByTestId('board-loading')).toBeVisible()
    await page.screenshot({ path: '.shots/board-opening.png' })
    finish()
    await expect(page.getByTestId('board-loading')).toHaveCount(0)
    const card = (id: string) => page.locator(`#board [data-task="${id}"]`)
    await expect(page.locator('[data-lane="your-turn"]').locator('[data-task="CM-1"]')).toContainText('Create these tasks')
    await expect(card('CO-1').getByTestId('holder-state')).toHaveAttribute('aria-label', /^Reviewer: /)
    await expect(card('CM-1').getByTestId('holder-state')).toHaveCount(0)
    await page.screenshot({ path: `.shots/board-${test.info().project.name}.png` })

    await card('CM-1').click()
    await expect(page.locator('[data-tab="todo"]')).toHaveAttribute('aria-selected', 'true') // waiting for the user: it opens on To do
    await page.locator('[data-tab="plan"]').click()
    await expect(page.getByTestId('task-plan').locator('[aria-current="step"]')).toContainText('pick')
    await page.screenshot({ path: `.shots/board-sheet-${test.info().project.name}.png` })
    await page.locator('[data-tab="todo"]').click()
    await page.getByTestId('step-user').click()
    await expect(page.locator('[data-lane="done"]').locator('[data-task="CM-1"]')).toBeVisible()

    // A fresh launch has no previous in-app page.
    const direct = await page.context().newPage()
    await core.open(direct, '/#/board')
    await direct.getByTestId('board').getByLabel('Back', { exact: true }).tap()
    await expect(direct.locator('#home')).toBeVisible()
    await direct.close()
  } finally {
    await core.stop()
  }
})

test('Home groups verified waits without hiding resumed work or intervention', async ({ page, browser }, testInfo) => {
  const now = Date.now()
  const waitLabel = (kind: 'ci' | 'event', since: number, detail?: string) => ({
    'wherdr.wait': JSON.stringify({ kind, since, expiresAt: now + 30 * 60_000, turn: 4, detail }),
  })
  const terminal = (id: string, name: string, state: string, labels: Record<string, string> = {}): CoreTerminal => ({
    ...fixture.inventory.terminals[0]!, address: `host-a/${id}`, name, labels,
    status: { state, app: 'codex' }, status_ms: now, turn: 4,
  })
  const ci = terminal('t7', 'Release pipeline', 'idle', waitLabel('ci', now - 150_000))
  const event = terminal('t8', `Release report ${LONG}`, 'idle', waitLabel('event', now - 240_000, `Partner build ${LONG.repeat(2)}`))
  const terminals = [ci, event, terminal('t9', 'Implementation', 'working'), terminal('t10', 'Completed work', 'done')]
  let seq = () => 1
  const core = await startCore((call) => {
    if (call.method === 'doc.get') return { value: null, version: 0 }
    if (call.method === 'terminal.list') return { ...fixture.inventory, terminals }
    if (call.method === 'events.subscribe') return { seq: seq(), terminals }
  }, data => writeFile(join(data, 'settings.json'), JSON.stringify({ v: 1, settings: { themeMode: 'system' } })))
  seq = core.seq

  const group = (view: Page, key: string) => view.locator(`#home .state-group.${key}`)
  const row = (view: Page, name: string) => view.locator('#home [data-pane]').filter({ hasText: name })
  const ciRow = (view: Page) => row(view, 'Release pipeline')
  const ciReason = (view: Page) => ciRow(view).getByTestId('card-external-wait')
  const changeStatus = (state: string, msg?: string) => {
    ci.status = { state, app: 'codex', msg }
    ci.status_ms = Date.now()
    core.event({ type: 'status', terminal: ci.address, data: { status: ci.status, status_ms: ci.status_ms } })
  }

  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false,
    locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block',
  })
  try {
    for (const [device, view] of [['iphone-13', page], ['desktop', await desktop.newPage()]] as const) {
      await view.clock.install({ time: now })
      await view.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
      await core.open(view)
      const waiting = group(view, 'waiting')
      await expect(waiting.getByRole('heading')).toContainText('Waiting')
      await expect(waiting.locator('[data-pane]')).toHaveCount(2)
      await expect(view.getByTestId('home-count-waiting')).toContainText('2')
      await expect(ciReason(view)).toHaveText('CI checks pending · 2 min')
      const longWait = row(view, 'Release report').getByTestId('card-external-wait')
      await expect(longWait).toContainText('Partner build')
      await expect(longWait.getByTestId('card-external-wait-age')).toContainText('4 min')
      await expect(group(view, 'working').getByText('Implementation', { exact: true })).toBeVisible()
      await expect(group(view, 'ready').getByText('Completed work', { exact: true })).toBeVisible()

      for (const mode of ['light', 'dark'] as const) {
        await view.emulateMedia({ colorScheme: mode })
        await expect(view.locator('html')).toHaveAttribute('data-mode', mode)
        await expect.poll(() => view.locator('#home .scroll').evaluate(list => {
          const { left, right } = list.getBoundingClientRect()
          const titles = [...list.querySelectorAll('.state-group > .subgroup-title > span:first-child')]
          const edges = titles.map(title => title.getBoundingClientRect().left)
          const cards = [...list.querySelectorAll('.state-group [data-pane], .state-group [data-testid="card-external-wait"]')]
          const ages = [...list.querySelectorAll<HTMLElement>('[data-testid="card-external-wait-age"]')]
          return {
            misaligned: Math.max(...edges) - Math.min(...edges) > 0.5,
            scroll: list.scrollWidth - list.clientWidth,
            ageClipped: ages.some(age => age.scrollWidth > age.clientWidth ||
              age.getBoundingClientRect().right > age.closest('[data-testid="card-external-wait"]')!.getBoundingClientRect().right + 0.5),
            clipped: cards.some(card => {
              const box = card.getBoundingClientRect()
              return box.left < left - 0.5 || box.right > right + 0.5
            }),
          }
        })).toEqual({ misaligned: false, scroll: 0, ageClipped: false, clipped: false })
        const name = `home-waiting-${device}-${mode}.png`
        const path = testInfo.outputPath(name)
        await view.screenshot({ path, animations: 'disabled' })
        await testInfo.attach(name, { path, contentType: 'image/png' })
      }
    }

    await page.clock.fastForward(60_000)
    await expect(ciReason(page)).toHaveText('CI checks pending · 3 min')
    await page.reload()
    await expect(ciReason(page)).toHaveText('CI checks pending · 3 min')

    const subscriptions = () => core.calls.filter(call => call.method === 'events.subscribe').length
    const before = subscriptions()
    event.labels = waitLabel('event', now - 90_000, 'Release window opens')
    core.dropEvents()
    await expect.poll(subscriptions).toBeGreaterThan(before)
    await expect(row(page, 'Release report').getByTestId('card-external-wait')).toHaveText(/Release window opens · 2 min/)
    await expect(ciReason(page)).toHaveText('CI checks pending · 3 min')

    changeStatus('working')
    await expect(group(page, 'working')).toContainText('Release pipeline')
    await expect(ciReason(page)).toHaveCount(0)
    await expect(page.getByTestId('home-count-waiting')).toContainText('1')

    changeStatus('idle')
    await expect(ciReason(page)).toHaveText('CI checks pending · 3 min')
    changeStatus('blocked', 'Approve the release?')
    const attention = group(page, 'blocked')
    await expect(attention.getByRole('heading')).toContainText(/Needs you|Your turn/)
    await expect(attention).toContainText('Release pipeline')
    await expect(ciReason(page)).toHaveCount(0)

    // The following completed turn makes the old declaration stale even while its lease is live.
    ci.turn = 5
    core.event({ type: 'turn', terminal: ci.address, data: { turn: ci.turn, status_ms: Date.now() } })
    changeStatus('done')
    await expect(group(page, 'ready')).toContainText('Release pipeline')
    await expect(ciReason(page)).toHaveCount(0)

    ci.state = 'finished'
    core.event({ type: 'finished', terminal: ci.address })
    await expect(ciRow(page)).toHaveCount(0)
  } finally {
    await desktop.close()
    await core.stop()
  }
})
