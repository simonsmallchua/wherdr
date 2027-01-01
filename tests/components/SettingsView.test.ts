// SettingsView sections, in one file: each component test file pays the first
// mount of the Nuxt app again.
import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import { useRouter } from '#app'
import { readBody } from 'h3'
import { cleanSettings, SYNCED_SETTINGS, type SettingsPatch } from '#shared/settings'
import SettingsView from '~/components/SettingsView.vue'
import ShortcutsSheet from '~/components/ShortcutsSheet.vue'
import ShortcutsReference from '~/components/ShortcutsReference.vue'
import { shortcutBindings, shortcutKbds } from '~/composables/useShortcuts'
import { customThemes } from '~/composables/useTheme'
import { themeById } from '~/utils/themes'
import { coarse, conversationToolActions, defaultViewMode, desk, encryptedText, reducedMotion, sidePanelRoom, smoothTouchScrolling, typewriterSpeed } from '~/composables/useHerdr'
import { settingsSync } from '~/composables/useSyncedSettings'

const global = { stubs: { UTooltip: { template: '<span><slot /></span>' } } }
const original = {
  desk: desk.value, coarse: coarse.value, mode: defaultViewMode.value, smooth: smoothTouchScrolling.value,
  encrypted: encryptedText.value, motion: reducedMotion.value, speed: typewriterSpeed.value,
}
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  desk.value = original.desk
  sidePanelRoom.value = false
  coarse.value = original.coarse
  defaultViewMode.value = original.mode
  encryptedText.value = original.encrypted
  reducedMotion.value = original.motion
  typewriterSpeed.value = original.speed
  smoothTouchScrolling.value = original.smooth
  await nextTick()
  localStorage.removeItem('smoothTouchScrolling')
})

it('Conversation Display: offers Tool actions and syncs the selected value', async () => {
  desk.value = true
  const key = 'conversationToolActions'
  const saved = localStorage.getItem(key)
  const posts: { settings: SettingsPatch, migrate: boolean }[] = []
  const unregister = registerEndpoint('/api/settings', {
    method: 'POST',
    handler: async (e) => {
      posts.push(await readBody(e))
      // Keep the other settings as they were; a POST returns the entire map.
      const settings = cleanSettings(Object.fromEntries(SYNCED_SETTINGS.map(k => [k, localStorage.getItem(k)])))
      return { settings }
    },
  })
  settingsSync.receive({ [key]: null })
  const w = await mountSuspended(SettingsView, { route: '/settings?section=conversation&tab=display', global })
  try {
    const group = w.get('#conversation-panel-display').findAll('.settings-group').find(g => g.get('h3').text() === 'Tool actions')!
    expect(group.isVisible()).toBe(true)
    expect(group.findAll('[data-slot="label"]').map(label => label.text())).toEqual(['Full', 'Compact', 'None'])
    const radios = group.findAll('[role="radio"]')
    expect(radios[0]!.attributes('aria-checked')).toBe('true')

    for (const [index, value] of [[1, 'compact'], [2, 'none'], [0, 'full']] as const) {
      await radios[index]!.trigger('click')
      expect(radios[index]!.attributes('aria-checked')).toBe('true')
      expect(await settingsSync.flush()).toBe(true)
      expect(posts.pop()).toEqual({ settings: { [key]: value }, migrate: false })
    }

    for (const fallback of ['unrecognized', null]) {
      settingsSync.receive({ [key]: 'none' })
      await nextTick()
      expect(radios[2]!.attributes('aria-checked')).toBe('true')
      settingsSync.receive({ [key]: fallback })
      await nextTick()
      expect(radios[0]!.attributes('aria-checked')).toBe('true')
    }

    // A receiving tab hears about the shared copy only after it was written.
    localStorage.setItem(key, 'compact')
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: 'compact', storageArea: localStorage }))
    await nextTick()
    expect(radios[1]!.attributes('aria-checked')).toBe('true')

    // The server broadcast can also arrive before the storage event.
    localStorage.setItem(key, 'none')
    settingsSync.receive({ [key]: 'none' })
    await nextTick()
    expect(radios[2]!.attributes('aria-checked')).toBe('true')

    localStorage.removeItem(key)
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue: 'none', storageArea: localStorage }))
    await nextTick()
    expect(radios[0]!.attributes('aria-checked')).toBe('true')

    expect(await settingsSync.flush()).toBe(true)
    expect(posts).toEqual([])
  } finally {
    w.unmount()
    settingsSync.receive({ [key]: saved })
    unregister()
  }
})

it('Conversation Display: Notices starts on Compacted and syncs Expanded', async () => {
  desk.value = true
  const key = 'conversationNotices'
  const saved = localStorage.getItem(key)
  settingsSync.receive({ [key]: null })
  const posts: { settings: SettingsPatch }[] = []
  const unregister = registerEndpoint('/api/settings', {
    method: 'POST',
    handler: async (e) => {
      posts.push(await readBody(e))
      return { settings: cleanSettings(Object.fromEntries(SYNCED_SETTINGS.map(k => [k, localStorage.getItem(k)]))) }
    },
  })
  const w = await mountSuspended(SettingsView, { route: '/settings?section=conversation&tab=display', global })
  try {
    const group = w.get('#conversation-panel-display').findAll('.settings-group').find(g => g.get('h3').text() === 'Notices')!
    const options = group.findAll('.hw-seg [data-value]')
    expect(options.map(o => o.text())).toEqual(['Compacted', 'Expanded'])
    expect(group.get('.hw-seg-desc').text()).toContain('One line per notice.')
    await options[1]!.trigger('click')
    expect(group.get('.hw-seg-desc').text()).toBe('Show each notice in full.')
    expect(await settingsSync.flush()).toBe(true)
    expect(posts.pop()!.settings).toEqual({ [key]: 'expanded' })
  } finally {
    w.unmount()
    settingsSync.receive({ [key]: saved })
    unregister()
  }
})

it('keeps bound collections intact when the server repeats their stored value', () => {
  const raw = localStorage.getItem('customThemes')
  settingsSync.receive({ customThemes: raw })
  const themes = customThemes.value
  settingsSync.receive({ customThemes: raw })
  expect(customThemes.value).toBe(themes)
})

for (const device of ['desktop', 'phone', 'tablet']) {
  it(`offers the shared pane preference in Conversation on ${device}`, async () => {
    desk.value = device !== 'phone'
    coarse.value = device !== 'desktop'
    defaultViewMode.value = 'chat'
    const router = useRouter()
    // Desktop enters through the former Desktop query, which redirects to Conversation.
    const w = await mountSuspended(SettingsView, { route: `/settings?section=${device === 'desktop' ? 'desktop' : 'conversation'}`, global })
    try {
      if (device === 'desktop') {
        // The desktop layout can render a fallback before the redirect finishes.
        await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/settings?section=conversation'))
        await vi.waitFor(() => expect(w.findAll('.settings-group').find(g => g.text().includes('Default pane view'))!.isVisible()).toBe(true))
      }
      const group = w.findAll('.settings-group').find(g => g.text().includes('Default pane view'))!
      expect(group.isVisible()).toBe(true)
      await group.find('[data-value="term"]').trigger('click')
      expect(defaultViewMode.value).toBe('term')
      const nav = w.get('.settings-nav')
      expect(nav.text()).not.toContain('Desktop')
      expect(nav.text().includes('Shortcuts')).toBe(device === 'desktop')
    } finally { w.unmount() }
  })
}

it('shows the same reference component in Settings and the shortcut sheet', async () => {
  desk.value = true
  coarse.value = false
  const w = await mountSuspended(SettingsView, { route: '/settings?section=shortcuts', global })
  const sheet = await mountSuspended(ShortcutsSheet, { global: { stubs: { AppSheet: { template: '<div><slot /></div>' } } } })
  try {
    expect(w.getComponent(ShortcutsReference).isVisible()).toBe(true)
    expect(w.getComponent(ShortcutsReference).findAll('.shortcut-row')).toHaveLength(22)
    expect(sheet.findComponent(ShortcutsReference).exists()).toBe(true)
  } finally { w.unmount(); sheet.unmount() }
})

it('Shortcuts: Change records new keys, refuses a conflict, Reset and Reset all go back', async () => {
  desk.value = true
  coarse.value = false
  shortcutBindings.value = {}
  const w = await mountSuspended(SettingsView, { route: '/settings?section=shortcuts', global })
  const row = (label: string) => w.findAll('.shortcut-row').find(r => r.text().startsWith(label))!
  const button = (label: string, text: string) => row(label).findAll('button').find(b => b.text() === text)
  const mod = /Macintosh|Mac OS X|iPhone|iPad/.test(navigator.userAgent) ? 'metaKey' : 'ctrlKey'
  const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  try {
    expect(row('Stop the agent').text()).toContain('Reserved')
    expect(button('Stop the agent', 'Change')).toBeUndefined()
    await button('Notes', 'Change')!.trigger('click')
    press({ key: 'f', code: 'KeyF', [mod]: true })
    await nextTick()
    expect(row('Notes').text()).toContain('Already used by “Search this conversation”')
    press({ key: 'j', code: 'KeyJ', [mod]: true, altKey: true })
    await nextTick()
    expect(shortcutKbds('notes')).toEqual(['meta', 'alt', 'J'])
    expect(row('Notes').text()).toContain('Default:')
    await button('Notes', 'Reset')!.trigger('click')
    expect(shortcutKbds('notes')).toEqual(['meta', 'alt', 'P'])
    shortcutBindings.value = { settings: { mods: ['alt'], key: 'k' } }
    await nextTick()
    await w.findAll('button').find(b => b.text() === 'Reset all')!.trigger('click')
    expect(shortcutBindings.value).toEqual({})
  } finally { w.unmount(); shortcutBindings.value = {} }
})

it('Terminal: smooth touch scrolling defaults to off and the switch persists across remounts', async () => {
  expect(smoothTouchScrolling.value).toBe(false)
  const mount = () => mountSuspended(SettingsView, { route: '/settings?section=terminal', global })
  let w = await mount()
  const row = () => w.findAll('.settings-toggle').find(r => r.text().includes('Smooth touch scrolling (beta)'))!
  try {
    expect(row().text()).toContain('Experimental')
    expect(row().get('[role="switch"]').attributes('aria-checked')).toBe('false')
    await row().get('[role="switch"]').trigger('click')
    expect(localStorage.getItem('smoothTouchScrolling')).toBe('1')
    w.unmount()
    w = await mount()
    expect(row().get('[role="switch"]').attributes('aria-checked')).toBe('true')
    await row().get('[role="switch"]').trigger('click')
    expect(localStorage.getItem('smoothTouchScrolling')).toBe('0')
  } finally { w.unmount() }
})

it('Conversation: the preview opens under Show me, plays, replays encrypted from glyphs to the plain reply, and hides', async () => {
  desk.value = true
  reducedMotion.value = false
  typewriterSpeed.value = 'slow'
  encryptedText.value = true
  // Control animation frames without faking the timers Nuxt needs to mount.
  let frame: FrameRequestCallback | undefined
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { frame = undefined })
  const w = await mountSuspended(SettingsView, { route: '/settings?section=conversation', global })
  try {
    const toggle = w.find('.encrypted-toggle [role="switch"]')
    expect(toggle.attributes('aria-checked')).toBe('true')
    // Folded by default; Show me opens it and plays it once.
    const fold = w.find('[data-testid="settings-preview-toggle"]')
    expect(fold.text()).toBe('Show me')
    expect(w.find('.typing-sample').exists()).toBe(false)
    await fold.trigger('click')
    expect(fold.text()).toBe('Hide')
    now += 1000
    frame?.(now)
    await nextTick()
    expect(w.find('.typing-sample .tw-trail [data-g]').exists()).toBe(true)
    // Finish the initial preview so this check requires the setting to replay it.
    now += 30_000
    frame?.(now)
    await nextTick()
    now += 1
    await toggle.trigger('click')
    expect(toggle.attributes('aria-checked')).toBe('false')
    now += 1
    await toggle.trigger('click')
    expect(toggle.attributes('aria-checked')).toBe('true')
    now += 1000
    frame?.(now)
    await nextTick()
    const preview = w.find('.typing-sample')
    const glyphs = preview.findAll('.tw-trail [data-g]')
    expect(glyphs.length).toBeGreaterThan(0)
    expect(glyphs[0]!.attributes('data-g')).toMatch(/^\S$/u)
    now += 30_000
    frame?.(now)
    await nextTick()
    expect(preview.findAll('.tw-trail [data-g]')).toHaveLength(0)
    expect(preview.text()).toContain('Found the cause: the cache was never invalidated after an update.')
    expect(preview.text()).toContain('All tests pass.')
    await fold.trigger('click')
    expect(fold.text()).toBe('Show me')
    expect(w.find('.typing-sample').exists()).toBe(false)
  } finally { w.unmount() }
})

it('Machines has its own section; Agents holds Pace, which ?section=pacing still opens', async () => {
  desk.value = true
  coarse.value = false
  const w = await mountSuspended(SettingsView, { route: '/settings?section=pacing', global })
  try {
    const nav = w.get('.settings-nav').findAll('.settings-nav-item').map(b => b.text())
    expect(nav.slice(nav.indexOf('Agents'), nav.indexOf('Agents') + 2)).toEqual(['Agents', 'Machines'])
    expect(nav).not.toContain('Pace')
    const agents = w.findAll('.settings-section').find(s => s.find('[data-testid="offered-agents"]').exists())!
    const shown = (el: { element: Element }) => (el.element as HTMLElement).style.display !== 'none'
    expect(shown(agents)).toBe(true)
    expect(agents.get('#settings-pace').text()).toContain('Pace')
    expect(agents.find('.core-machines').exists()).toBe(false)
    const machines = w.get('[data-testid="settings-machines"]')
    expect(shown(machines)).toBe(false)
    await useRouter().replace('/settings?section=machines')
    await vi.waitFor(() => expect(shown(machines)).toBe(true))
    expect(machines.find('.core-machines').exists()).toBe(true)
    expect(shown(agents)).toBe(false)
  } finally { w.unmount() }
})

it('Wide computer: Settings open beside the conversation, on the linked section, and close', async () => {
  desk.value = true
  coarse.value = false
  sidePanelRoom.value = true
  const router = useRouter()
  const w = await mountSuspended(SettingsView, { props: { panel: true }, route: '/a/w1:p1', global })
  const path = () => router.currentRoute.value.fullPath
  const shown = (el: { element: Element }) => (el.element as HTMLElement).style.display !== 'none'
  try {
    // A link to a section, from the conversation: the panel opens on it, the conversation stays.
    await router.push('/settings?section=pacing')
    await vi.waitFor(() => expect(path()).toBe('/a/w1:p1?section=pacing'))
    const agents = w.findAll('.settings-section').find(s => s.find('#settings-pace').exists())!
    await vi.waitFor(() => expect(shown(agents)).toBe(true))
    expect(w.get('#settings').classes()).toContain('settings-panel')
    // Icon rail (a narrow panel, main.css container query): every icon names its section,
    // on hover and to screen readers; the toggle under it shows the names, kept on the device.
    for (const b of w.findAll('.settings-nav-item')) {
      expect(b.attributes('title')).toBeTruthy()
      expect(b.attributes('aria-label')).toBe(b.attributes('title'))
    }
    const toggle = w.get('.settings-rail-toggle')
    expect(toggle.attributes('aria-pressed')).toBe('false')
    await toggle.trigger('click')
    expect(w.get('.settings-nav').classes()).toContain('rail-labels')
    expect(toggle.attributes('aria-pressed')).toBe('true')
    expect(localStorage.getItem('settingsRailLabels')).toBe('1')
    await toggle.trigger('click')
    expect(w.get('.settings-nav').classes()).not.toContain('rail-labels')
    expect(localStorage.getItem('settingsRailLabels')).toBe('0')
    localStorage.removeItem('settingsRailLabels')
    // Another section stays in the panel.
    await w.findAll('.settings-nav-item').find(b => b.attributes('title') === 'Terminal')!.trigger('click')
    await vi.waitFor(() => expect(path()).toBe('/a/w1:p1?section=terminal'))
    // Escape closes it first, before the conversation's own Escape (Stop on a working agent,
    // registered earlier); the listener sits nearer the target so it would run first otherwise.
    let conversationGotEscape = false
    const stop = (e: KeyboardEvent) => { conversationGotEscape = true; e.preventDefault() }
    document.body.addEventListener('keydown', stop)
    try {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await vi.waitFor(() => expect(path()).toBe('/a/w1:p1'))
      expect(conversationGotEscape).toBe(false)
    } finally { document.body.removeEventListener('keydown', stop) }
    // The gear (a plain /settings) opens it again; the close button closes it.
    await router.push('/settings')
    await vi.waitFor(() => expect(path()).toBe('/a/w1:p1?section=appearance'))
    await w.get('button[aria-label="Close settings"]').trigger('click')
    await vi.waitFor(() => expect(path()).toBe('/a/w1:p1'))
    // "Open full page" keeps today's page.
    await router.push('/settings?section=about')
    await vi.waitFor(() => expect(path()).toBe('/a/w1:p1?section=about'))
    await w.get('button[aria-label="Open full page"]').trigger('click')
    await vi.waitFor(() => expect(path()).toBe('/settings?section=about'))
  } finally { w.unmount() }
})

it('Conversation: tabs split Display, Dictation and Read aloud, the tab kept in the URL', async () => {
  desk.value = true
  coarse.value = false
  const router = useRouter()
  const w = await mountSuspended(SettingsView, { route: '/settings?section=conversation&tab=dictation', global })
  try {
    const shown = (sel: string) => (w.get(sel).element as HTMLElement).style.display !== 'none'
    const panels = () => ['#conversation-panel-display', '#conversation-panel-dictation', '#conversation-panel-read-aloud'].filter(shown)
    const tabs = () => w.findAll('[role="tab"]').filter(b => b.attributes('id')?.startsWith('conversation-tab-'))
    expect(tabs().map(b => b.text())).toEqual(['Display', 'Dictation', 'Read aloud'])
    expect(panels()).toEqual(['#conversation-panel-dictation'])
    expect(tabs()[1]!.attributes('aria-selected')).toBe('true')
    await tabs()[2]!.trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/settings?section=conversation&tab=read-aloud'))
    await vi.waitFor(() => expect(panels()).toEqual(['#conversation-panel-read-aloud']))
    // No tab, or an unknown one: Display.
    await router.replace('/settings?section=conversation&tab=nope')
    await vi.waitFor(() => expect(panels()).toEqual(['#conversation-panel-display']))
    expect(w.get('#conversation-panel-display').text()).toContain('Default pane view')
  } finally { w.unmount() }
})

it('points at a target: opens its tab, highlights it until a click, and says so politely', async () => {
  desk.value = true
  coarse.value = false
  const w = await mountSuspended(SettingsView, { route: '/settings?section=conversation&tab=display&target=conversation.typewriter', global })
  try {
    const el = w.get('[data-ui-target="conversation.typewriter"]')
    await vi.waitFor(() => expect(el.classes()).toContain('ui-halo'))
    expect(el.attributes('aria-describedby')).toBe('ui-target-note')
    expect(w.get('#ui-target-note').text()).toBe('Pointing to Typewriter')
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(el.classes()).not.toContain('ui-halo')
  } finally { w.unmount() }
})

it('Appearance: a long custom theme name sits beside its Edit button, ellipsized with the full name in a title', async () => {
  const label = 'My very long custom theme name'
  customThemes.value = [{ ...themeById('gruvbox')!, id: 'custom-long', label, group: 'custom' }]
  const w = await mountSuspended(SettingsView, { route: '/settings?section=appearance', global })
  try {
    const row = w.get('.theme-custom')
    const name = row.get('.theme-label')
    expect(name.text()).toBe(label)
    expect(name.attributes('title')).toBe(label)
    expect(row.find('[data-testid="theme-edit"]').exists()).toBe(true)
    // Built-in rows keep their plain name.
    expect(w.findAll('.theme-grid > .theme-opt .theme-label')).toHaveLength(0)
  }
  finally { w.unmount(); customThemes.value = [] }
})

it('Conversation preview: shows the selected Tool actions mode as an omp group', async () => {
  desk.value = true
  const saved = conversationToolActions.value
  const w = await mountSuspended(SettingsView, { route: '/settings?section=conversation&tab=display', global })
  try {
    await w.get('[data-testid="settings-preview-toggle"]').trigger('click')
    const tools = () => w.find('[data-testid="preview-tools"]')
    // Full: the group with its rows, no disclosure.
    conversationToolActions.value = 'full'
    await nextTick()
    expect(tools().findAll('.omp-tool')).toHaveLength(3)
    expect(tools().find('[data-testid="preview-tools-toggle"]').exists()).toBe(false)
    // Compact: only the header, expandable and collapsible.
    conversationToolActions.value = 'compact'
    await nextTick()
    expect(tools().find('.omp-console-head').text()).toContain('3 actions')
    expect(tools().findAll('.omp-tool')).toHaveLength(0)
    const toggle = tools().get('[data-testid="preview-tools-toggle"]')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(tools().findAll('.omp-tool')).toHaveLength(3)
    await toggle.trigger('click')
    expect(tools().findAll('.omp-tool')).toHaveLength(0)
    // None: the group is gone, the sample reply stays.
    conversationToolActions.value = 'none'
    await nextTick()
    expect(tools().exists()).toBe(false)
    expect(w.find('.typing-sample').exists()).toBe(true)
  } finally { conversationToolActions.value = saved; w.unmount() }
})

it('Appearance: Show memory and CPU usage on coordinators is on by default and syncs off', async () => {
  settingsSync.receive({ coordinatorUsage: null })
  const posts: { settings: SettingsPatch }[] = []
  const unregister = registerEndpoint('/api/settings', {
    method: 'POST',
    handler: async (e) => {
      posts.push(await readBody(e))
      return { settings: cleanSettings(Object.fromEntries(SYNCED_SETTINGS.map(k => [k, localStorage.getItem(k)]))) }
    },
  })
  const w = await mountSuspended(SettingsView, { route: '/settings?section=appearance', global })
  try {
    const row = w.findAll('.settings-toggle').find(r => r.find('b').text() === 'Show memory and CPU usage on coordinators')!
    const toggle = row.get('[role="switch"]')
    expect(toggle.attributes('aria-checked')).toBe('true')
    await toggle.trigger('click')
    expect(await settingsSync.flush()).toBe(true)
    expect(posts.pop()!.settings).toMatchObject({ coordinatorUsage: '0' })
  } finally {
    w.unmount()
    settingsSync.receive({ coordinatorUsage: null })
    unregister()
  }
})

it('Appearance: Usage history is off by default, syncs its days, and goes with the usage switch', async () => {
  settingsSync.receive({ coordinatorUsage: null, usageHistoryDays: null })
  const posts: { settings: SettingsPatch }[] = []
  const unregister = registerEndpoint('/api/settings', {
    method: 'POST',
    handler: async (e) => {
      posts.push(await readBody(e))
      return { settings: cleanSettings(Object.fromEntries(SYNCED_SETTINGS.map(k => [k, localStorage.getItem(k)]))) }
    },
  })
  const w = await mountSuspended(SettingsView, { route: '/settings?section=appearance', global })
  try {
    const choice = () => w.find('[data-testid="usage-history-setting"]')
    const chosen = () => choice().findAll('[data-value]').filter(b => b.attributes('data-state') === 'on').map(b => b.text())
    expect(chosen()).toEqual(['Off'])
    await choice().get('[data-value="14"]').trigger('click')
    expect(chosen()).toEqual(['14 days'])
    expect(await settingsSync.flush()).toBe(true)
    expect(posts.pop()!.settings).toMatchObject({ usageHistoryDays: '14' })
    await choice().get('[data-value="0"]').trigger('click')
    expect(await settingsSync.flush()).toBe(true)
    expect(posts.pop()!.settings).toMatchObject({ usageHistoryDays: null })
    settingsSync.receive({ coordinatorUsage: '0' })
    await nextTick()
    expect(choice().exists()).toBe(false)
  } finally {
    w.unmount()
    settingsSync.receive({ coordinatorUsage: null, usageHistoryDays: null })
    unregister()
  }
})
