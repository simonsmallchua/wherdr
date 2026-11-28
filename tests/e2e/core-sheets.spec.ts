import { test, expect, type Locator, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startCore } from './core'
import { wherdr } from '../../shared/pm/examples'

// The project sheet (General) and the task sheet (To do at its merge step, three screenshots),
// on the phone and at 1440x900, with long texts: nothing wider than the sheet, no
// sideways scroll, one vertical scroll (the sheet's body) whose end reaches the
// sheet's bottom edge. Only a browser lays
// them out, so this cannot be a component test.
const LONG = 'a-rather-long-name-without-any-space-to-check-that-it-wraps-or-shrinks'
const SHOTS = ['0123456789a1.png', '0123456789a2.png', '0123456789a3.png']
const HOST = 'Fixture workstation'
const BUILDER = 'fixture-build-node-for-projects'
const BUILDER_KEY = Buffer.from(BUILDER).toString('hex')
const PROJECT_PATH = `/workspace/${LONG}/${LONG}`
const CLONE_PATH = `/workspace/clone/${LONG}`

// What breaks the rule: an element past the sheet body's edges, a box that scrolls
// sideways, a box inside the body that scrolls on its own. The phone's row of
// screenshots scrolls sideways on purpose (swipe between them).
const overflows = (page: Page) => page.evaluate(() => {
  const sheet = document.querySelector<HTMLElement>('.hw-sheet')!
  const body = sheet.querySelector<HTMLElement>('[data-slot="body"]')!
  const edge = body.getBoundingClientRect()
  const name = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}[${el.getAttribute('data-testid') ?? ''}]`
  const found: string[] = []
  for (const el of [body, ...body.querySelectorAll('*')]) {
    const row = el.closest('.todo-shots')
    const r = el.getBoundingClientRect()
    if (r.width && !(row && row !== el) && (r.left < edge.left - 1 || r.right > edge.right + 1)) found.push(`wider: ${name(el)}`)
    const cs = getComputedStyle(el)
    if (/auto|scroll/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1 && !row) found.push(`sideways: ${name(el)}`)
    if (el !== body && /auto|scroll/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1) found.push(`inner scroll: ${name(el)}`)
  }
  return found
})

// Scrolled to its end, the sheet's body reaches the sheet's bottom edge (its gap
// and the safe area are padding inside the scroll, not a band over the content),
// and its last element shows in full above that edge.
const bottom = (page: Page) => page.evaluate(() => {
  const sheet = document.querySelector<HTMLElement>('.hw-sheet')!
  const body = sheet.querySelector<HTMLElement>('[data-slot="body"]')!
  body.scrollTop = body.scrollHeight
  const edge = sheet.getBoundingClientRect().bottom - parseFloat(getComputedStyle(sheet).borderBottomWidth)
  const shown = [...body.querySelectorAll('*')].filter(el => el.getBoundingClientRect().height > 0)
  const last = Math.max(...shown.map(el => el.getBoundingClientRect().bottom))
  // `|| 0`: a sub-pixel difference rounds to -0, which toEqual tells from 0.
  return { band: Math.round(edge - body.getBoundingClientRect().bottom) || 0, clipped: last > body.getBoundingClientRect().bottom + 1 }
})

// On the phone To do's buttons are pinned (sticky): scrolled to the middle or the
// end, the bar sits on the sheet's bottom edge, with no body padding under it
// for content to scroll through.
const pinned = (page: Page) => page.evaluate(() => {
  const body = document.querySelector<HTMLElement>('.hw-sheet [data-slot="body"]')!
  const bar = body.querySelector<HTMLElement>('.todo-actions')!
  const gap = (top: number) => { body.scrollTop = top; return Math.round(body.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom) || 0 }
  return { scrolls: body.scrollHeight > body.clientHeight, middle: gap((body.scrollHeight - body.clientHeight) / 2), end: gap(body.scrollHeight), padding: getComputedStyle(body).paddingBottom }
})

// The switch's drawn track is shorter than its hit area. Verify every corner
// of the central 44 px square really reaches the control.
const hit44 = async (control: Locator) => {
  await control.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await expect.poll(() => control.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return [-21.1, 21.1].flatMap(dx => [-21.1, 21.1].flatMap(dy => {
      const target = document.elementFromPoint(x + width / 2 + dx, y + height / 2 + dy)
      return el.contains(target) ? [] : [`${el.getAttribute('data-testid') ?? el.getAttribute('role')} (${x},${y}, ${width}×${height}) missed (${dx},${dy}): ${target?.outerHTML.slice(0, 160)}`]
    }))
  })).toEqual([])
}

test('sheets: no sideways scroll, one scroll, long texts', async ({ page, browser }, info) => {
  // Three made-up screenshots: two of a computer, one of a phone.
  const shot = async (width: number, height: number, hue: number) => {
    const p = await browser.newPage({ viewport: { width, height } })
    await p.setContent(`<body style="margin:0;background:hsl(${hue} 30% 20%);font:40px sans-serif;color:#fff;display:grid;place-items:center;height:100vh">${width}×${height}</body>`)
    const png = await p.screenshot()
    await p.close()
    return png
  }
  const images = [await shot(1440, 900, 260), await shot(1440, 900, 180), await shot(390, 844, 30)]
  const core = await startCore(({ method, params }) => {
    if (method === 'machine.list') return { machines: [{ name: BUILDER, state: 'connected' }] }
    if (method === 'machine.exec' && params?.argv?.[2]?.includes('[ -d "$1" ] || exit 5')) {
      const path = params.on === BUILDER ? CLONE_PATH : params.on === undefined ? PROJECT_PATH : undefined
      return { code: params.argv[4] === path && params.argv[5] === '' && params.argv[6] === '' ? 0 : 3, stdout: '' }
    }
  }, async (data) => {
    await writeFile(join(data, 'machine-label.txt'), HOST)
    const dir = join(data, 'projects')
    const json = (file: string, v: unknown) => writeFile(join(dir, file), JSON.stringify(v))
    for (const d of ['templates', 'tasks', 'runs', 'shots/WH-3']) await mkdir(join(dir, d), { recursive: true })
    await json('pm.json', { v: 1, enabled: true })
    await json('projects.json', { v: 1, projects: [
      { key: 'WH', name: `Project ${LONG}`, machine: '', path: PROJECT_PATH, machines: [BUILDER_KEY], clones: { [BUILDER_KEY]: CLONE_PATH }, template: 'wherdr', base: `feature/${LONG}`, addedAt: 1 },
    ] })
    await json('templates/wherdr.json', { ...wherdr, prefs: { agent: 'claude', model: `model-${LONG}`, reviewAgent: 'codex', reviewModel: `model-${LONG}` } })
    await Promise.all(SHOTS.map((f, i) => writeFile(join(dir, 'shots/WH-3', f), images[i]!)))
    await json('tasks/WH-3.json', {
      id: 'WH-3', project: 'WH', title: `Task ${LONG}`, description: `What to do: ${LONG} ${LONG}`, type: 'visual', state: 'working', createdAt: 1,
      links: [{ label: 'PR', url: `https://example.com/pull/3?${LONG}` }],
      step: { at: 4, started: true, proofs: {}, rounds: { review: 1 }, yourTurn: { reason: 'user', badge: 'Look at the screenshots, then merge' },
        shots: { work: SHOTS.map((file, i) => ({ file, phase: 'after', at: i + 1 })) } },
    })
  })
  // On a computer, the sheets use the room it gives them.
  const wide = async (p: Page, size: string) => {
    if (size === 'desktop') expect(await p.locator('.hw-sheet').evaluate(e => e.getBoundingClientRect().width)).toBeGreaterThanOrEqual(880)
  }
  const check = async (p: Page, size: string) => {
    await core.open(p, '/#/settings?section=projects&project=WH&tab=general')
    await expect(p.locator('[data-testid="pm-setup-copy"], .sheet-form .settings-hint').first()).toBeVisible() // loaded
    await expect(p.getByTestId('pm-save')).toHaveCount(0) // every field saves by itself
    const machines = p.getByTestId('pm-machines')
    const homeScope = 'Applies to new tasks only.'
    const homes = p.getByTestId('pm-set-home')
    const fallback = machines.getByTestId('pm-offline-fallback')
    const anchor = p.getByTestId('pm-machine-anchor')
    const clone = p.getByTestId('pm-machine').filter({ hasText: BUILDER })
    const hostHome = anchor.getByTestId('pm-set-home')
    const cloneHome = clone.getByTestId('pm-set-home')
    const placement = async (hostIsHome: boolean, fallbackOn: boolean) => {
      const [current, alternate] = hostIsHome ? [hostHome, cloneHome] : [cloneHome, hostHome]
      await expect(current).toHaveAccessibleName(`Home: ${hostIsHome ? HOST : BUILDER}`)
      await expect(current).toBeDisabled()
      await expect(current.getByTestId('pm-machine-home')).toBeVisible()
      await expect(alternate).toHaveAccessibleName(`Make ${hostIsHome ? BUILDER : HOST} Home`)
      await expect(alternate).toHaveAccessibleDescription(homeScope)
      await expect(alternate).toBeEnabled()
      await expect(alternate).toHaveText(/^home$/i)
      await expect(alternate.getByTestId('pm-machine-home')).toHaveCount(0)
      await expect(p.getByTestId('pm-machine-home')).toHaveCount(1)
      await expect(fallback).toHaveAttribute('aria-checked', String(fallbackOn))
    }
    await expect(homes).toHaveCount(2)
    await expect(anchor).toContainText(PROJECT_PATH)
    await expect(clone).toContainText(CLONE_PATH)
    const desktop = size === 'desktop'
    const activate = (control: Locator) => desktop ? control.click() : control.tap()
    await placement(true, true)
    await expect(machines.getByText(/applies to new tasks only/i)).toHaveCount(0)
    await expect(fallback).toHaveAccessibleName('Offline fallback')
    const [pickerBox, strategyBox, labelBox, switchBox] = await Promise.all([
      machines.getByTestId('pm-placement').boundingBox(),
      machines.getByTestId('pm-strategy').boundingBox(),
      machines.getByText('Offline fallback', { exact: true }).boundingBox(),
      fallback.boundingBox(),
    ])
    const placementBottom = Math.max(pickerBox!.y + pickerBox!.height, strategyBox!.y + strategyBox!.height)
    expect(Math.min(labelBox!.y, switchBox!.y)).toBeGreaterThanOrEqual(placementBottom)
    expect(switchBox!.x).toBeGreaterThanOrEqual(labelBox!.x + labelBox!.width)
    await hit44(fallback)
    // Both devices take Home to the clone and back to the original host.
    for (const [control, label, hostIsHome] of [[cloneHome, BUILDER, false], [hostHome, HOST, true]] as const) {
      const box = await control.boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
      await hit44(control)
      if (desktop) {
        await control.hover()
        const tooltip = p.locator('[data-slot="text"]').filter({ hasText: `Make ${label} Home` })
        await expect(tooltip).toBeVisible()
        await expect(tooltip).toHaveText(`Make ${label} Home. ${homeScope}`)
      }
      await activate(control)
      await expect(control.getByTestId('pm-machine-home')).toBeVisible()
      await activate(fallback)
      await placement(hostIsHome, hostIsHome)
      await p.reload()
      await placement(hostIsHome, hostIsHome)
    }
    const cloneEnabled = clone.getByTestId('pm-machine-on')
    await activate(cloneEnabled)
    await expect(cloneEnabled).toHaveAttribute('aria-checked', 'false')
    await expect(cloneHome).toHaveAccessibleName(`Make ${BUILDER} Home`)
    await expect(cloneHome).toBeDisabled()
    await expect(hostHome.getByTestId('pm-machine-home')).toBeVisible()
    await activate(cloneEnabled)
    await placement(true, true)
    expect(await overflows(p)).toEqual([])
    await wide(p, size)
    expect(await bottom(p)).toEqual({ band: 0, clipped: false })
    await p.screenshot({ path: `.shots/project-sheet-${size}.png`, animations: 'disabled' })

    await p.goto(`${core.url}/#/board`)
    await p.locator('[data-task="WH-3"]').click()
    await expect(p.locator('[data-tab="todo"]')).toHaveAttribute('aria-selected', 'true')
    await expect(p.getByTestId('shot')).toHaveCount(3)
    await expect.poll(() => p.getByTestId('todo-shots').locator('img').evaluateAll(l => l.every(i => (i as HTMLImageElement).complete))).toBe(true)
    expect(await overflows(p)).toEqual([])
    await wide(p, size)
    expect(await bottom(p)).toEqual({ band: 0, clipped: false })
    await p.screenshot({ path: `.shots/task-sheet-${size}.png`, animations: 'disabled' })
    if (size !== 'desktop') expect(await pinned(p)).toEqual({ scrolls: true, middle: 0, end: 0, padding: '0px' })
  }
  try {
    await mkdir('.shots', { recursive: true })
    await check(page, info.project.name)
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await check(desktop, 'desktop')
    await desktop.close()
  } finally {
    await core.stop()
  }
})
