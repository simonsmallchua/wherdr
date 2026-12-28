import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended as mountNuxt, registerEndpoint } from '@nuxt/test-utils/runtime'
import { getQuery, readBody, setResponseStatus } from 'h3'
import { nextTick } from 'vue'
import ProjectsSettings from '~/components/ProjectsSettings.vue'
import { envMachine } from '~/composables/useEnvironments'
import { appConfig, herdrState, hiddenAgents } from '~/composables/useHerdr'
import { loadCoordinators, stopWokenCoordinators } from '~/composables/useCoordinators'
import { settingsLoaded } from '~/composables/useSyncedSettings'
import { NONE } from '~/utils/selectNone'
import type { CoordinatorView } from '#shared/pm/coordinator'
import type { PmOverview, Project } from '#shared/pm/project'
import type { Prefs } from '#shared/pm/workflow'
import { pick, selectLabels, selectValue } from '../helpers/select'

// These isolated mounts don't have UApp's tooltip provider.
const mountSuspended = (component: typeof ProjectsSettings, options: { props: { active: boolean }, route?: string }) =>
  mountNuxt(component, { ...options, global: { stubs: { UTooltip: { template: '<slot />' } } } })

// A fake server: the same rules as server/utils/pmStore.ts, in memory.
let state: PmOverview
const savedPrefs = new Map<string, Prefs>()
const calls: { url: string, body: Record<string, unknown> }[] = []
const web = (): Project => ({ key: 'WEB', name: 'Web', machine: '', path: '/home/u/src/web', addedAt: 1, from: { template: 'vibe', version: 2 }, visibility: { value: 'public', at: 1, by: 'check' } })
const reset = () => {
  state = { enabled: false, projects: [], templates: [{ id: 'vibe', version: 2 }] }
  savedPrefs.clear()
  calls.length = 0
}
reset()
const post = (url: string, fn: (b: Record<string, unknown>) => unknown) => registerEndpoint(url, {
  method: 'POST',
  handler: async (event) => {
    const body = await readBody(event)
    calls.push({ url, body })
    return fn(body)
  },
})
const edit = (b: Record<string, unknown>, change: Partial<Project>) => {
  state = { ...state, projects: state.projects.map(p => p.key === b.key ? { ...p, ...change } : p) }
  return { project: state.projects.find(p => p.key === b.key) }
}
// The overview's read: held by `gate` (loading), refused while `down`.
let gate: Promise<void> = Promise.resolve()
let down = false
registerEndpoint('/api/pm/overview', async (event) => {
  await gate
  if (!down) return state
  setResponseStatus(event, 503)
  return { error: 'Overview unavailable' }
})
let guards: Record<string, unknown> = { protected: ['main'] } // as saved
registerEndpoint('/api/pm/project', (event) => {
  const key = String(getQuery(event).key)
  const inherited = state.projects.find(p => p.key === key)?.workspace // a member runs its workspace's
  const prefs = savedPrefs.get(key) ?? { agent: 'claude', model: 'sonnet' }
  return { project: state.projects[0], workflow: { id: 'web', steps: [], taskTypes: {}, guards, prefs, worktree: { share: [] } }, log: [], ...(inherited ? { inherited } : {}) }
})
registerEndpoint('/api/pm/branches', () => ({ branches: [], current: 'main', local: ['main'] })) // no origin
// A member's overrides (shared/pm/workspace.ts): a field sent becomes its own; follow gives back the workspace's value.
const SHARED = ['base', 'branchName', 'commitMessage', 'onStateChange', 'archiveAfter', 'deleteBranch', 'instructionsFiles', 'prefs', 'worktree'] as const
const own = (b: Record<string, unknown>) => {
  const p = state.projects.find(x => x.key === b.key)!, ws = state.projects.find(x => x.key === p.workspace)
  if (!ws) return {}
  if (b.follow) return { overrides: (p.overrides ?? []).filter(f => f !== b.follow), [b.follow as string]: ws.shared?.[b.follow as 'base'] }
  return { overrides: [...new Set([...(p.overrides ?? []), ...SHARED.filter(f => b[f] !== undefined)])] }
}
post('/api/pm/enabled', (b) => { state = { ...state, enabled: b.enabled as boolean }; return state })
// Refused while `refuse` is set, as the server does on a bad value.
let refuse = ''
registerEndpoint('/api/pm/project-update', { method: 'POST', handler: async (event) => {
  const b = await readBody(event)
  calls.push({ url: '/api/pm/project-update', body: b })
  if (!refuse) {
    if (b.prefs) savedPrefs.set(b.key, b.prefs)
    return edit(b, { ...own(b), ...(b.name !== undefined ? { name: b.name as string } : {}), ...(b.base !== undefined ? { base: b.base as string } : {}), ...(b.releaseIdleMinutes !== undefined ? { releaseIdleMinutes: b.releaseIdleMinutes as number } : {}), ...(b.throttlePercent !== undefined ? { throttlePercent: b.throttlePercent ?? undefined } : {}), ...(b.branchName !== undefined ? { branchName: b.branchName as string } : {}), ...(b.newKey ? { label: b.newKey as string } : {}), ...(b.stopWoken !== undefined ? { stopWoken: b.stopWoken as boolean ?? undefined } : {}) })
  }
  setResponseStatus(event, 400)
  return { error: refuse }
} })
post('/api/pm/project-guards', (b) => { guards = b.guards as Record<string, unknown>; return {} })
let coordinators: CoordinatorView[] = []
let coordinatorReads = 0
registerEndpoint('/api/pm/coordinators', () => { coordinatorReads++; return coordinators })
let outdated = false
registerEndpoint('/api/pm/template-proposal', { method: 'POST', handler: async (event) => {
  const body = await readBody(event)
  calls.push({ url: '/api/pm/template-proposal', body })
  const current = coordinators.find(c => c.project === body.project)?.proposal
  if (body.proposalId && current?.id !== body.proposalId) {
    setResponseStatus(event, 409)
    return { error: 'This workflow proposal no longer waits for you' }
  }
  coordinators = [{ project: 'WEB', name: 'Web' }] // answered either way: the server drops it
  if (!outdated) return { accepted: true }
  setResponseStatus(event, 409)
  return { error: 'The template changed since this proposal: ask the coordinator to propose again' }
} })
post('/api/pm/project-visibility', b => edit(b, { visibility: { value: b.value as 'private', at: 2, by: 'user' } }))

const inSheet = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)
let mounted: { unmount: () => void } | null = null
afterEach(() => { mounted?.unmount(); mounted = null; reset(); refuse = ''; guards = { protected: ['main'] }; newAgentOpen.value = false; newProjectOpen.value = false; gate = Promise.resolve(); down = false })
const initialConfig = appConfig.value
const initialHiddenAgents = hiddenAgents.value
afterEach(() => { appConfig.value = initialConfig; hiddenAgents.value = initialHiddenAgents })

// WHR-328: while the overview loads, no off switch and no empty list: skeletons,
// the buttons disabled; a failed read shows its error and Try again.
it('loading shows skeletons, then the real values; a failed read shows Try again', async () => {
  let open!: () => void
  gate = new Promise((r) => { open = r })
  state = { ...state, enabled: true, projects: [web()] }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  expect(w.find('[data-testid="pm-switch"]').exists()).toBe(false)
  expect(w.find('[data-testid="skeleton-switch"]').exists()).toBe(true)
  expect(w.findAll('[data-testid="skeleton-row"]')).toHaveLength(3)
  expect(w.get('[data-testid="pm-add"]').attributes('disabled')).toBeDefined()
  expect(w.get('[data-testid="pm-board"]').attributes('disabled')).toBeDefined()
  open()
  await vi.waitFor(() => expect(w.findAll('[data-testid="pm-project"]')).toHaveLength(1))
  expect(w.get('[data-testid="pm-switch"]').attributes('aria-checked')).toBe('true')
  expect(w.find('[data-testid="skeleton-row"]').exists()).toBe(false)
  w.unmount()

  down = true
  const v = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = v
  await vi.waitFor(() => expect(v.get('[data-testid="load-error"]').text()).toContain('Overview unavailable'))
  expect(v.find('[data-testid="pm-switch"]').exists()).toBe(false)
  down = false
  await v.get('[data-testid="load-retry"]').trigger('click')
  await vi.waitFor(() => expect(v.findAll('[data-testid="pm-project"]')).toHaveLength(1))
})

it('switches project management on; Add project opens New › Project, no Set up a project', async () => {
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  await vi.waitFor(() => expect(w.find('[data-testid="pm-switch"]').attributes('disabled')).toBeUndefined())
  expect(w.find('[data-testid="pm-add"]').exists()).toBe(false)

  await w.find('[data-testid="pm-switch"]').trigger('click')
  await vi.waitFor(() => expect(w.find('[data-testid="pm-empty"]').exists()).toBe(true))
  expect(w.find('[data-testid="pm-setup"]').exists()).toBe(false)
  await w.find('[data-testid="pm-add"]').trigger('click')
  expect(newProjectOpen.value && newAgentOpen.value).toBe(true)
  expect(w.find('[data-testid="pm-library"]').exists()).toBe(false)
})

// WHR-243: Alfred's `ui open --target projects.setup` opens Add project's form, not only a halo.
it('the projects.setup target opens New › Project', async () => {
  state = { ...state, enabled: true }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&target=projects.setup' })
  await vi.waitFor(() => expect(newProjectOpen.value && newAgentOpen.value).toBe(true))
})
// Projects off: the halo goes on the switch, the form waits until it is turned on.
it('the projects.setup target with projects off points at the switch, then opens New › Project', async () => {
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&target=projects.setup' })
  mounted = w
  await vi.waitFor(() => expect(w.get('[data-testid="pm-switch"]').attributes('data-ui-target')).toBe('projects.setup'))
  expect(newAgentOpen.value).toBe(false)
  await w.get('[data-testid="pm-switch"]').trigger('click')
  await vi.waitFor(() => expect(newProjectOpen.value && newAgentOpen.value).toBe(true))
  expect(w.get('[data-testid="pm-add"]').attributes('data-ui-target')).toBe('projects.setup')
})

it('opens the project sheet on the URL\'s tab; Guards saves a branch added; General saves only what changed: the name, worktree setup, other projects its coordinator may act on, and the visibility', async () => {
  state = { ...state, enabled: true, projects: [web(), { ...web(), key: 'DOC', name: 'Docs', visibility: undefined }] }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=guards' })
  mounted = w
  await vi.waitFor(() => expect(inSheet('guard-chip')?.textContent).toContain('main'))
  expect(document.body.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab')).toBe('guards')
  const branch = inSheet('guard-add')!.querySelector('input') ?? inSheet('guard-add') as HTMLInputElement
  ;(branch as HTMLInputElement).value = 'develop'
  branch.dispatchEvent(new Event('input'))
  branch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await vi.waitFor(() => expect(calls.shift()?.body).toEqual({ key: 'WEB', guards: { protected: ['main', 'develop'], merge: { protected: 'user', others: 'engine' } } }))
  inSheet('guard-others-user')!.click()
  await vi.waitFor(() => expect(calls.shift()).toEqual({ url: '/api/pm/project-guards', body: { key: 'WEB', guards: { protected: ['main', 'develop'], merge: { protected: 'user', others: 'user' } } } }))

  document.body.querySelector<HTMLElement>('[data-tab="general"]')!.click()
  await vi.waitFor(() => expect(inSheet('pm-from')?.textContent).toContain('Based on: vibe v2'))
  const name = inSheet('pm-name')!.querySelector('input') ?? inSheet('pm-name') as HTMLInputElement
  ;(name as HTMLInputElement).value = 'Website'
  name.dispatchEvent(new Event('input'))
  const copy = inSheet('pm-setup-copy')!.querySelector('textarea') ?? inSheet('pm-setup-copy') as HTMLTextAreaElement
  ;(copy as HTMLTextAreaElement).value = '.env\n config/local.json '
  copy.dispatchEvent(new Event('input'))
  inSheet('pm-reach-add')!.click() // a pick saves at once, with what was typed
  await vi.waitFor(() => expect(document.querySelector('[data-testid="pm-reach-pick-DOC"]')).not.toBeNull())
  document.querySelector<HTMLElement>('[data-testid="pm-reach-pick-DOC"]')!.click()
  await vi.waitFor(() => expect(calls[0]).toEqual({ url: '/api/pm/project-update', body: {
    // Only what changed: the agents left alone are not sent (a member's never become its own).
    key: 'WEB', name: 'Website', reach: [{ project: 'DOC', level: 'read' }],
    worktree: { copy: ['.env', 'config/local.json'], share: [], lockfile: '', command: '', timeout: '' }, // share none kept
  } }))

  await vi.waitFor(() => expect(inSheet('pm-general')!.getAttribute('aria-busy')).toBe('false'))
  inSheet('pm-visibility')!.querySelector<HTMLElement>('[data-value="private"]')!.click()
  await vi.waitFor(() => expect(w.find('[data-testid="pm-public"]').exists()).toBe(false))
  expect(calls[1]).toEqual({ url: '/api/pm/project-visibility', body: { key: 'WEB', value: 'private' } })
})

it('a coordinator\'s proposal: badge on the row and on Workflow, the URL opens its review; answered once, it leaves; an outdated one shows the refusal', async () => {
  for (const old of [false, true]) {
    outdated = old
    state = { ...state, enabled: true, projects: [web()] }
    coordinators = [{ project: 'WEB', name: 'Web', proposal: { diff: '-   "instructions": "a",\n+   "instructions": "b",', at: 1, said: 'Use b' } }]
    const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=workflow&review=1' })
    mounted = w
    await vi.waitFor(() => expect(inSheet('proposal-said')?.textContent).toBe('Use b'))
    expect(w.find('[data-testid="pm-review"]').exists()).toBe(true)
    expect(inSheet('workflow-badge')).not.toBeNull()
    expect([...inSheet('proposal-diff')!.querySelectorAll('.add')].map(x => x.textContent?.trim())).toEqual(['+   "instructions": "b",'])
    inSheet('proposal-accept')!.click()
    await vi.waitFor(() => expect(calls.at(-1)).toEqual({ url: '/api/pm/template-proposal', body: { project: 'WEB', accept: true } }))
    await vi.waitFor(() => expect(inSheet('workflow-badge')).toBeNull())
    expect(w.find('[data-testid="pm-review"]').exists()).toBe(false)
    if (old) expect(inSheet('proposal-review')?.textContent).toContain('The template changed since this proposal')
    mounted.unmount()
    mounted = null
  }
  outdated = false
})

it('a name-only Workflow proposal shows all names and reference intent, and a refresh cannot change what gets answered', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  const scope = 'Current and archived tasks, inherited members, childType and supported automations'
  coordinators = [{ project: 'WEB', name: 'Web', proposal: {
    id: 'rename-1', at: 1, by: 'main', renames: { 'type-1': 'config', 'type-2': 'local' },
    diff: '- "type-1"\n+ "config"',
    template: { id: 'web', taskTypes: { config: { steps: [{ id: 'todo' }] }, local: { steps: [{ id: 'todo' }] } } },
    changes: { all: [
      { field: 'Task type key: type-1', before: 'type-1', after: 'config' },
      { field: 'Task type key: type-2', before: 'type-2', after: 'local' },
      { field: 'References', after: scope },
    ], types: [] },
  } }]
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=workflow' })
  await vi.waitFor(() => expect(inSheet('workflow-proposal-review')).not.toBeNull())
  expect(inSheet('workflow-proposal-accept')).toBeNull()
  expect(inSheet('workflow-proposal-refuse')).toBeNull()
  inSheet('workflow-proposal-review')!.click()
  await vi.waitFor(() => expect(inSheet('proposal-changes')?.textContent).toContain(scope))
  const names = inSheet('proposal-changes')!
  expect([...names.querySelectorAll('del')].map(n => n.textContent)).toEqual(['type-1', 'type-2'])
  expect([...names.querySelectorAll('ins')].map(n => n.textContent)).toEqual(['config', 'local', scope])
  expect(calls).toEqual([])
  const shown = coordinators[0]!
  coordinators = [{ ...shown, proposal: { ...shown.proposal!, id: 'rename-2', renames: { 'type-1': 'elsewhere' }, changes: {
    all: [{ field: 'Task type key: type-1', before: 'type-1', after: 'elsewhere' }], types: [],
  } } }]
  await loadCoordinators()
  await nextTick()
  expect(inSheet('proposal-changes')?.textContent).toContain(scope)
  inSheet('proposal-accept')!.click()
  await vi.waitFor(() => expect(calls.at(-1)).toEqual({ url: '/api/pm/template-proposal', body: { project: 'WEB', accept: true, proposalId: 'rename-1' } }))
  await vi.waitFor(() => expect(inSheet('proposal-review')?.textContent).toContain('This workflow proposal no longer waits for you'))
})

it.each([
  ['lockfile', 'Check the Lockfile setting'],
  ['old-base', 'The last counted task started from an older base'],
  ['stale', 'Run the setup command there again'],
  ['space', '5 GB must stay free'],
] as const)('shows the affected machine and the fix for %s, then clears the warning on the next PM refresh', async (reason, fix) => {
  state = { ...state, enabled: true, projects: [web()], setupInstallWarnings: { WEB: [{ machine: 'host-a', count: 3, reason }] } }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  await vi.waitFor(() => expect(inSheet('pm-setup-no-share')).toBeTruthy())
  expect(inSheet('pm-setup-warning')).toBeNull()
  inSheet('pm-setup-no-share')!.click()
  await vi.waitFor(() => expect(inSheet('pm-setup-warning')?.textContent).toContain('host-a: setup ran instead of sharing 3 times in a row'))
  expect(inSheet('pm-setup-warning')?.textContent).toContain(fix)
  await vi.waitFor(() => expect(inSheet('pm-general')?.getAttribute('aria-busy')).toBe('false'))
  delete state.setupInstallWarnings
  await loadCoordinators()
  await vi.waitFor(() => expect(inSheet('pm-setup-warning')).toBeNull())
})

it('a warning refresh leaves the sheet as it was: another session\'s key and color are not sent back', async () => {
  state = { ...state, enabled: true, projects: [{ ...web(), color: 'red' }] }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  await vi.waitFor(() => expect(inSheet('pm-setup-no-share')).toBeTruthy())
  inSheet('pm-setup-no-share')!.click()
  await vi.waitFor(() => expect(calls).toHaveLength(1))
  await vi.waitFor(() => expect(inSheet('pm-general')?.getAttribute('aria-busy')).toBe('false'))
  state = { ...state, projects: [{ ...web(), label: 'NEW', color: 'blue' }], setupInstallWarnings: { WEB: [{ machine: 'host-a', count: 3, reason: 'space' }] } }
  await loadCoordinators()
  await vi.waitFor(() => expect(inSheet('pm-setup-warning')).toBeTruthy())
  // A refresh fails: said in the sheet, the warning kept; Try again, or the next refresh, clears it.
  const sheetError = () => inSheet('project-panel')!.querySelector('[data-testid="load-error"]')
  for (const recover of [() => (sheetError()!.querySelector('[data-testid="load-retry"]') as HTMLElement).click(), () => loadCoordinators()]) {
    down = true
    await loadCoordinators()
    await vi.waitFor(() => expect(sheetError()?.textContent).toContain('Overview unavailable'))
    expect(inSheet('pm-setup-warning')).toBeTruthy()
    down = false
    await recover()
    await vi.waitFor(() => expect(sheetError()).toBeNull())
    expect(inSheet('pm-setup-warning')).toBeTruthy()
  }
  const name = (inSheet('pm-name')!.querySelector('input') ?? inSheet('pm-name')) as HTMLInputElement
  // Twice: the first save's answer already has the other session's values.
  for (const [i, text] of ['Site', 'Shop'].entries()) {
    name.value = text; name.dispatchEvent(new Event('input')); name.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await vi.waitFor(() => expect(calls).toHaveLength(i + 2))
    expect(calls.at(-1)!.body).toEqual({ key: 'WEB', name: text })
    await vi.waitFor(() => expect(inSheet('pm-general')?.getAttribute('aria-busy')).toBe('false'))
  }
})

// WHR-400: no Save button. A typed field saves after a pause in typing or on
// blur, once, with its latest value; a switch at once; an invalid value is held
// with its message; a refused save shows the server's message and keeps the text.
it('the General tab saves by itself: typed text after a pause or on blur, a switch at once, errors inline', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  await vi.waitFor(() => expect(inSheet('pm-setup-copy')).toBeTruthy(), { timeout: 5000 })
  expect(inSheet('pm-save')).toBeNull()
  expect(inSheet('pm-setup-help')!.compareDocumentPosition(inSheet('pm-setup-copy')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const field = (id: string) => (inSheet(id)!.querySelector('input,textarea') ?? inSheet(id)) as HTMLInputElement
  const type = (id: string, v: string) => { field(id).value = v; field(id).dispatchEvent(new Event('input')) }

  type('pm-setup-command', 'npm')
  type('pm-setup-command', 'npm ci')
  expect(calls).toHaveLength(0) // still typing
  await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 2000 })
  expect((calls[0]!.body.worktree as Record<string, string>).command).toBe('npm ci')
  await vi.waitFor(() => expect(inSheet('pm-setup-command')!.closest('.pm-col')!.querySelector('[data-testid="saved-mark"]')?.textContent).toContain('Saved'))

  type('pm-setup-lockfile', 'yarn.lock')
  field('pm-setup-lockfile').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(calls).toHaveLength(2)) // on blur, no wait
  expect((calls[1]!.body.worktree as Record<string, string>).lockfile).toBe('yarn.lock')

  inSheet('pm-setup-no-share')!.click() // a switch: at once
  await vi.waitFor(() => expect(calls).toHaveLength(3))
  expect((calls[2]!.body.worktree as Record<string, unknown>).share).toBeUndefined()

  type('pm-setup-timeout', '99m') // invalid: shown, not sent
  field('pm-setup-timeout').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(inSheet('pm-general')!.textContent).toContain('Must be a duration up to 10m, like 5m.'))
  expect(calls).toHaveLength(3)
  type('pm-setup-timeout', '5m')

  refuse = 'The branch name template must contain {id}'
  type('pm-branch-name', 'feature/x')
  field('pm-branch-name').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(field('pm-branch-name').closest('.pm-field')!.querySelector('.form-error')?.textContent).toContain(refuse))
  expect(calls.at(-1)!.body.branchName).toBe('feature/x')
  expect((calls.at(-1)!.body.worktree as Record<string, string>).timeout).toBe('5m')
  expect(field('pm-branch-name').value).toBe('feature/x') // kept
  refuse = '' // fixed: saved, nothing left to send on close
  field('pm-branch-name').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(field('pm-branch-name').closest('.pm-field')!.querySelector('.form-error')).toBeNull())
})

it('On state change: Repeat shows with Waits for you, is off by default, and is sent only when ticked', async () => {
  state = { ...state, enabled: true, projects: [{ ...web(), onStateChange: { command: './sync.sh', events: ['done'] } }] }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  await vi.waitFor(() => expect((inSheet('pm-on-state')!.querySelector('input') ?? inSheet('pm-on-state')) as HTMLInputElement).toHaveProperty('value', './sync.sh'), { timeout: 5000 })
  const box = (id: string) => (inSheet(id)!.matches('input,button') ? inSheet(id) : inSheet(id)!.querySelector('input,button')) as HTMLElement
  expect(inSheet('pm-on-state-repeat')).toBeNull() // no Waits for you ticked
  box('pm-on-state-waits').click()
  await vi.waitFor(() => expect(calls).toHaveLength(1))
  expect(calls[0]!.body.onStateChange).toEqual({ command: './sync.sh', events: ['waits', 'done'] }) // unchanged shape
  await vi.waitFor(() => expect(inSheet('pm-on-state-repeat')).toBeTruthy())
  box('pm-on-state-repeat').click()
  await vi.waitFor(() => expect(calls).toHaveLength(2))
  expect(calls[1]!.body.onStateChange).toEqual({ command: './sync.sh', events: ['waits', 'done'], repeatWaits: true })
  box('pm-on-state-waits').click() // Waits for you unticked: the hidden Repeat is not sent
  await vi.waitFor(() => expect(calls).toHaveLength(3))
  expect(calls[2]!.body.onStateChange).toEqual({ command: './sync.sh', events: ['done'] })
})

it('offers Antigravity for workers and saves its agent and model together', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  appConfig.value = { ...appConfig.value, machines: undefined, kinds: ['claude', 'codex', 'agy'] }
  hiddenAgents.value = []
  const options = { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' }
  let w = await mountSuspended(ProjectsSettings, options)
  mounted = w
  const modelField = () => document.body.querySelector<HTMLInputElement>('input[aria-label="Worker model"]')
  await vi.waitFor(() => expect(modelField()?.value).toBe('sonnet'))
  expect(selectLabels(w, 'pm-agent')).toContain('Antigravity')

  const expectSave = async (agent: string, model: string) => {
    await vi.waitFor(() => expect(calls.map(c => c.body)).toEqual([{
      key: 'WEB', prefs: { agent, model, reviewAgent: '', reviewModel: '', reviewFallbackAgent: '', reviewFallbackModel: '' },
    }]))
    await vi.waitFor(() => expect(inSheet('pm-general')?.getAttribute('aria-busy')).toBe('false'))
    calls.length = 0
  }
  await pick(w, 'pm-agent', 'agy')
  await expectSave('agy', 'gemini-4-neon-medium')
  const model = modelField()!
  expect(model.value).toBe('gemini-4-neon-medium')
  const exactModel = 'gemini-custom/Preview:medium'
  model.value = 'gemini-custom'
  model.dispatchEvent(new Event('input'))
  model.value = exactModel
  model.dispatchEvent(new Event('input'))
  await nextTick()
  expect(inSheet('pm-general')?.getAttribute('aria-busy')).toBe('false')
  expect(calls).toHaveLength(0)
  model.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await expectSave('agy', exactModel)

  w.unmount()
  mounted = null
  appConfig.value = { ...appConfig.value, kinds: ['claude', 'codex'] }
  w = await mountSuspended(ProjectsSettings, options)
  mounted = w
  await vi.waitFor(() => expect(modelField()?.value).toBe(exactModel))
  expect(selectLabels(w, 'pm-agent')).toContain('Antigravity') // still configured, no longer offered
  expect(selectValue(w, 'pm-agent')).toBe('agy')
  expect(calls).toHaveLength(0)

  await pick(w, 'pm-agent', 'codex')
  await expectSave('codex', '')
  expect(modelField()?.value).toBe('')
  expect(selectLabels(w, 'pm-agent')).not.toContain('Antigravity')
})

it('keeps an explicitly configured Antigravity model when another setting changes', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  savedPrefs.set('WEB', { agent: 'agy', model: 'gemini-custom' })
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  mounted = w
  await vi.waitFor(() => expect(document.body.querySelector<HTMLInputElement>('input[aria-label="Worker model"]')?.value).toBe('gemini-custom'))
  expect(calls).toHaveLength(0)

  inSheet('pm-delete-branch')!.click()
  await vi.waitFor(() => expect(calls.map(c => c.body)).toEqual([{ key: 'WEB', deleteBranch: false }]))
})

const reviewModelInput = (id: 'pm-review-model' | 'pm-fallback-model') =>
  document.body.querySelector<HTMLInputElement>(`input[data-testid="${id}"], [data-testid="${id}"] input`)
const typeModel = (input: HTMLInputElement, value: string) => {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

it('debounces exact Antigravity reviewer and fallback model IDs and clears them when the program changes', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  appConfig.value = { ...appConfig.value, machines: undefined, kinds: ['claude', 'codex', 'agy'] }
  hiddenAgents.value = []
  let prefs = { agent: 'claude', model: 'sonnet', reviewAgent: 'codex', reviewModel: 'gpt-5', reviewFallbackAgent: '', reviewFallbackModel: '' }
  savedPrefs.set('WEB', prefs)
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  mounted = w
  await vi.waitFor(() => expect(selectValue(w, 'pm-review-agent')).toBe('codex'))

  const expectSave = async (change: Partial<Prefs>) => {
    prefs = { ...prefs, ...change }
    await vi.waitFor(() => expect(calls.map(c => c.body)).toEqual([{ key: 'WEB', prefs }]), { timeout: 2000 })
    await vi.waitFor(() => expect(inSheet('pm-general')?.getAttribute('aria-busy')).toBe('false'))
    calls.length = 0
  }
  expect(selectLabels(w, 'pm-review-agent')).toContain('Antigravity')
  expect(selectLabels(w, 'pm-fallback-agent')).toContain('Antigravity')

  await pick(w, 'pm-review-agent', 'agy')
  await expectSave({ reviewAgent: 'agy', reviewModel: 'gemini-4-neon-medium' })
  const reviewerInput = reviewModelInput('pm-review-model')!
  expect(reviewerInput.getAttribute('aria-label')).toBe('Reviewer model')
  expect(reviewerInput.value).toBe('gemini-4-neon-medium')
  const reviewerModel = 'gemini-custom/Review:medium'
  typeModel(reviewerInput, 'gemini-custom')
  typeModel(reviewerInput, reviewerModel)
  await nextTick()
  expect(inSheet('pm-general')?.getAttribute('aria-busy')).toBe('false')
  expect(calls).toHaveLength(0)
  await expectSave({ reviewModel: reviewerModel })
  expect(reviewerInput.value).toBe(reviewerModel)

  await pick(w, 'pm-fallback-agent', 'agy')
  await expectSave({ reviewFallbackAgent: 'agy', reviewFallbackModel: 'gemini-4-neon-medium' })
  const fallbackInput = reviewModelInput('pm-fallback-model')!
  expect(fallbackInput.getAttribute('aria-label')).toBe('Reviewer fallback model')
  expect(fallbackInput.value).toBe('gemini-4-neon-medium')
  const fallbackModel = 'gemini-custom/Fallback:high'
  typeModel(fallbackInput, 'gemini-custom')
  typeModel(fallbackInput, fallbackModel)
  await nextTick()
  expect(inSheet('pm-general')?.getAttribute('aria-busy')).toBe('false')
  expect(calls).toHaveLength(0)
  await expectSave({ reviewFallbackModel: fallbackModel })
  expect(fallbackInput.value).toBe(fallbackModel)

  await pick(w, 'pm-fallback-agent', 'codex')
  expect(calls).toHaveLength(0)
  const codexFallbackInput = reviewModelInput('pm-fallback-model')!
  expect(inSheet('pm-general')?.textContent).toContain('Set a model for the reviewer fallback.')
  expect(codexFallbackInput.value).toBe('')
  typeModel(codexFallbackInput, 'gpt-5')
  codexFallbackInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await expectSave({ reviewFallbackAgent: 'codex', reviewFallbackModel: 'gpt-5' })

  await pick(w, 'pm-fallback-agent', 'agy')
  await expectSave({ reviewFallbackAgent: 'agy', reviewFallbackModel: 'gemini-4-neon-medium' })
  await pick(w, 'pm-fallback-agent', NONE)
  await expectSave({ reviewFallbackAgent: '', reviewFallbackModel: '' })

  await pick(w, 'pm-review-agent', 'codex')
  await expectSave({ reviewAgent: 'codex', reviewModel: '' })
  expect(reviewModelInput('pm-review-model')?.value).toBe('')
})

it('keeps configured Antigravity review models, defaults away from the worker model, and saves typed same', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  appConfig.value = { ...appConfig.value, machines: undefined, kinds: ['claude', 'agy'] }
  hiddenAgents.value = []
  const worker = { agent: 'agy', model: 'gemini-4-neon-medium' }
  savedPrefs.set('WEB', { ...worker, reviewAgent: 'agy', reviewModel: 'gemini-4-hydrogen-medium', reviewFallbackAgent: 'claude', reviewFallbackModel: 'sonnet' })
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  mounted = w
  await vi.waitFor(() => expect(reviewModelInput('pm-review-model')?.value).toBe('gemini-4-hydrogen-medium'))
  expect(calls).toHaveLength(0)

  await pick(w, 'pm-fallback-agent', 'agy')
  const prefs = { ...worker, reviewAgent: 'agy', reviewModel: 'gemini-4-hydrogen-medium', reviewFallbackAgent: 'agy', reviewFallbackModel: 'gemini-4-hydrogen-medium' }
  await vi.waitFor(() => expect(calls.map(c => c.body)).toEqual([{ key: 'WEB', prefs }]))
  await vi.waitFor(() => expect(inSheet('pm-general')?.getAttribute('aria-busy')).toBe('false'))
  expect(reviewModelInput('pm-fallback-model')?.value).toBe('gemini-4-hydrogen-medium')

  typeModel(reviewModelInput('pm-review-model')!, 'same')
  typeModel(reviewModelInput('pm-fallback-model')!, 'same')
  await vi.waitFor(() => expect(calls.map(c => c.body)).toEqual([
    { key: 'WEB', prefs },
    { key: 'WEB', prefs: { ...prefs, reviewModel: 'same', reviewFallbackModel: 'same' } },
  ]), { timeout: 2000 })
  expect(reviewModelInput('pm-review-model')?.value).toBe('same')
  expect(reviewModelInput('pm-fallback-model')?.value).toBe('same')
})

it('a key saves only on blur, then stays in the field and the badge, and the shared coordinators are read again', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  mounted = w
  await vi.waitFor(() => expect(inSheet('pm-setup-copy')).toBeTruthy())
  const key = inSheet('pm-key')!.querySelector('input') ?? inSheet('pm-key') as HTMLInputElement
  ;(key as HTMLInputElement).value = 'site'
  key.dispatchEvent(new Event('input'))
  await nextTick()
  await new Promise(r => setTimeout(r, 1200))
  expect(calls).toHaveLength(0) // a pause in a key saves nothing: only blur or Enter renames
  const reads = coordinatorReads
  key.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(calls.at(-1)?.body.newKey).toBe('SITE'))
  await vi.waitFor(() => expect(inSheet('pm-general')!.getAttribute('aria-busy')).toBe('false'))
  expect((key as HTMLInputElement).value).toBe('SITE')
  expect(document.body.querySelector('.pm-key-row .project-badge')?.textContent?.trim()).toBe('SITE')
  expect(coordinatorReads).toBeGreaterThan(reads)
})

// WHR-442: past 8 projects in the filter, a search (name, key, path); nothing found says so.
it('shows a search past 8 projects', async () => {
  state = { ...state, enabled: true, projects: Array.from({ length: 8 }, (_, i) => ({ ...web(), key: `P${i}`, name: `Project ${i}`, path: `~/src/p${i}` })) }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  await vi.waitFor(() => expect(w.findAll('[data-testid="pm-project"]')).toHaveLength(8))
  expect(w.find('[data-testid="pm-search"]').exists()).toBe(false)
  w.unmount()

  state = { ...state, projects: [...state.projects, { ...web(), key: 'DOC', name: 'Docs', path: '~/src/handbook' }] }
  const v = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = v
  await vi.waitFor(() => expect(v.findAll('[data-testid="pm-project"]')).toHaveLength(9))
  await v.get('[data-testid="pm-search"] input').setValue('HANDBOOK')
  expect(v.findAll('[data-testid="pm-project"]').map(r => r.text())).toEqual([expect.stringContaining('Docs')])
  await v.get('[data-testid="pm-search"] input').setValue('zzz')
  expect(v.get('[data-testid="pm-none"]').text()).toContain('No project matches.')
})

// WHR-443: Workspaces first, each with its members under it (folded on a tap,
// kept on the device), then the projects outside any workspace; a search hit
// inside a workspace shows under it, the workspace's row with it.
it('groups members under their workspace, folds it, and shows a search hit inside it', async () => {
  localStorage.removeItem('projectsSettingsFolded')
  const ws: Project = { ...web(), key: 'LED', name: 'Ledger', path: '~/work', kind: 'workspace', visibility: undefined }
  const member = (key: string, name: string): Project => ({ ...web(), key, name, path: `~/work/${name.toLowerCase()}`, workspace: 'LED' })
  const others = Array.from({ length: 6 }, (_, i) => ({ ...web(), key: `P${i}`, name: `Project ${i}`, path: `~/src/p${i}` }))
  state = { ...state, enabled: true, projects: [ws, member('API', 'Api'), member('UI', 'Front'), ...others] }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  await vi.waitFor(() => expect(w.findAll('[data-testid="pm-ws"]')).toHaveLength(1))
  const names = (sel: string) => w.findAll(sel).map(r => r.find('.pm-name').text())
  expect(names('[data-testid="pm-ws-members"] [data-testid="pm-project"]')).toEqual(['Api', 'Front'])
  expect(w.findAll('.pm-card').at(1)!.findAll('[data-testid="pm-project"]')).toHaveLength(6) // the projects outside
  expect(w.get('[data-testid="pm-workspace"] .project-badge').text()).toBe('LED')

  await w.get('[data-testid="pm-ws-toggle"]').trigger('click')
  expect(w.get('[data-testid="pm-ws-toggle"]').attributes('aria-expanded')).toBe('false')
  expect(JSON.parse(localStorage.getItem('projectsSettingsFolded')!)).toEqual(['LED'])

  await w.get('[data-testid="pm-search"] input').setValue('front') // folded, opened by the search
  await vi.waitFor(() => expect(names('[data-testid="pm-ws-members"] [data-testid="pm-project"]')).toEqual(['Front']))
  expect(w.get('[data-testid="pm-workspace"]').text()).toContain('Ledger')
  expect(w.get('[data-testid="pm-none"]').text()).toContain('No project matches.')
  await w.get('[data-testid="pm-search"] input').setValue('ledger') // the workspace alone: its members don't match
  await vi.waitFor(() => expect(w.find('[data-testid="pm-ws-members"]').exists()).toBe(false))
  expect(w.findAll('[data-testid="pm-workspace"]')).toHaveLength(1)
  localStorage.removeItem('projectsSettingsFolded')
})

// WHR-479: a member's sheet says, per setting, whether it follows its
// workspace; an edit makes that one field its own, "Use <workspace>'s" gives it back.
it('a member\'s settings follow its workspace one at a time', async () => {
  const ws: Project = { ...web(), key: 'LED', name: 'Ledger', path: '~/work', kind: 'workspace', git: false, shared: { base: 'develop', branchName: 'feat/{id}' }, visibility: undefined }
  const member: Project = { ...web(), key: 'API', name: 'Api', path: '~/work/api', workspace: 'LED', base: 'develop', branchName: 'feat/{id}' } // as the overview gives it: in force
  state = { ...state, enabled: true, projects: [member, ws] }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=API&tab=general' })
  const field = () => (inSheet('pm-branch-name')!.querySelector('input') ?? inSheet('pm-branch-name')) as HTMLInputElement
  await vi.waitFor(() => expect(inSheet('pm-branch-name') && field().value).toBe('feat/{id}'), { timeout: 5000 }) // filled
  const mark = (f: string) => inSheet(`pm-follow-${f}`)!.textContent!.replace(/\s*·\s*/, ' · ').trim()
  expect(inSheet('pm-follow-intro')!.textContent).toBe('Settings come from Ledger unless you change one here.')
  expect(mark('branchName')).toBe('From Ledger')
  expect(mark('base')).toBe('From Ledger')
  await vi.waitFor(() => expect(inSheet('pm-base-missing')?.textContent).toBe('develop not found in this repository: using main'))

  field().value = 'task/{id}'
  field().dispatchEvent(new Event('input'))
  field().dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(mark('branchName')).toBe('Own value · Use Ledger\'s'))
  expect(calls.at(-1)!.body).toEqual({ key: 'API', branchName: 'task/{id}' }) // that field alone
  expect(mark('base')).toBe('From Ledger')

  inSheet('pm-follow-use-branchName')!.click()
  await vi.waitFor(() => expect(mark('branchName')).toBe('From Ledger'))
  expect(calls.at(-1)!.body).toEqual({ key: 'API', follow: 'branchName' })
  await vi.waitFor(() => expect(field().value).toBe('feat/{id}')) // the workspace's again
})

it('the General tab\'s release row: 10 minutes unset, saves a pick alone, keeps it after a reload of the record', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  mounted = w
  await vi.waitFor(() => expect((inSheet('pm-name')!.querySelector('input') ?? inSheet('pm-name') as HTMLInputElement as HTMLInputElement).value).toBe('Web'), { timeout: 5000 })
  expect(selectValue(w, 'pm-release-idle')).toBe('10')
  expect(selectLabels(w, 'pm-release-idle').at(-1)).toBe('Never')
  await pick(w, 'pm-release-idle', '60')
  await vi.waitFor(() => expect(calls.at(-1)).toEqual({ url: '/api/pm/project-update', body: { key: 'WEB', releaseIdleMinutes: 60 } }))
  await pick(w, 'pm-release-idle', 'never')
  await vi.waitFor(() => expect(calls.at(-1)!.body).toEqual({ key: 'WEB', releaseIdleMinutes: 'never' }))
  expect(state.projects[0]!.releaseIdleMinutes).toBe('never')
  w.unmount()

  // Reopened from the stored record.
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  await vi.waitFor(() => expect((inSheet('pm-name')!.querySelector('input') ?? inSheet('pm-name') as HTMLInputElement as HTMLInputElement).value).toBe('Web'), { timeout: 5000 })
  expect(selectValue(mounted as never, 'pm-release-idle')).toBe('never')
})

it('the General tab throttle is off by default, saves by itself, and shows a stored custom percentage', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  const route = '/settings?section=projects&project=WEB&tab=general'
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route })
  mounted = w
  await vi.waitFor(() => expect(inSheet('pm-throttle')?.textContent?.trim()).toBe('Off'), { timeout: 5000 })
  expect(inSheet('pm-throttle')?.getAttribute('aria-label')).toBe('Throttle task starts')
  await pick(w, 'pm-throttle', '90')
  await vi.waitFor(() => expect(calls.at(-1)).toEqual({ url: '/api/pm/project-update', body: { key: 'WEB', throttlePercent: 90 } }))
  expect(state.projects[0]!.throttlePercent).toBe(90)
  w.unmount()

  const saved = await mountSuspended(ProjectsSettings, { props: { active: true }, route })
  mounted = saved
  await vi.waitFor(() => expect(inSheet('pm-throttle')?.textContent?.trim()).toBe('90 % (default)'), { timeout: 5000 })
  await pick(saved, 'pm-throttle', 'off')
  await vi.waitFor(() => expect(calls.at(-1)!.body).toEqual({ key: 'WEB', throttlePercent: null }))
  saved.unmount()

  state.projects[0] = { ...state.projects[0]!, throttlePercent: 87 }
  const reopened = await mountSuspended(ProjectsSettings, { props: { active: true }, route })
  mounted = reopened
  await vi.waitFor(() => expect(inSheet('pm-throttle')?.textContent?.trim()).toBe('87 %'), { timeout: 5000 })
  expect(selectLabels(reopened, 'pm-throttle')).toContain('87 %')
})

it('turns waking stopped coordinators on for every project, off by default, once projects are on', async () => {
  const off = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = off
  await vi.waitFor(() => expect(off.find('[data-testid="pm-switch"]').exists()).toBe(true))
  expect(off.find('[data-testid="pm-stop-woken"]').exists()).toBe(false)
  off.unmount()
  state = { ...state, enabled: true }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  // Before the server's settings are applied: a skeleton, never an off switch.
  settingsLoaded.value = false
  await vi.waitFor(() => expect(w.find('[data-testid="skeleton-switch"]').exists()).toBe(true))
  expect(w.find('[data-testid="pm-stop-woken"]').exists()).toBe(false)
  settingsLoaded.value = true
  await vi.waitFor(() => expect(w.get('[data-testid="pm-stop-woken"]').attributes('aria-checked')).toBe('false'))
  await w.get('[data-testid="pm-stop-woken"]').trigger('click')
  expect(stopWokenCoordinators.value).toBe(true)
  stopWokenCoordinators.value = false
})

it('a workspace member chooses whether its wakes start the stopped coordinator; Default names what it follows', async () => {
  const ws: Project = { key: 'WS', name: 'Work', machine: '', path: '/home/u/src/work', kind: 'workspace', addedAt: 1 }
  state = { ...state, enabled: true, projects: [ws, { ...web(), workspace: 'WS' }] }
  coordinators = [{ project: 'WS', name: 'Work', autopilot: { on: false, goal: '', every: null, events: [], perDay: null, atOnce: null, stopWoken: true } }]
  settingsLoaded.value = true
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=autopilot' })
  mounted = w
  await vi.waitFor(() => expect(inSheet('member-stop-woken')?.textContent).toContain('Default (On)'), { timeout: 5000 })
  expect(inSheet('project-panel')!.textContent).toContain("Work's coordinator handles this project's tasks.")
  expect(inSheet('project-panel')!.textContent).not.toContain('no coordinator yet')
  const pickValue = (v: string) => inSheet('member-stop-woken')!.querySelector<HTMLElement>(`[data-value="${v}"]`)!.click()
  pickValue('off')
  await vi.waitFor(() => expect(calls.at(-1)).toEqual({ url: '/api/pm/project-update', body: { key: 'WEB', stopWoken: false } }))
  pickValue('default')
  await vi.waitFor(() => expect(calls.at(-1)!.body).toEqual({ key: 'WEB', stopWoken: null }))
  // The workspace's coordinator has no choice of its own: wherdr's setting, once it is read.
  coordinators = [{ project: 'WS', name: 'Work' }]
  settingsLoaded.value = false
  await loadCoordinators()
  await vi.waitFor(() => expect(inSheet('member-stop-woken')!.textContent).not.toContain('Default ('))
  settingsLoaded.value = true
  await vi.waitFor(() => expect(inSheet('member-stop-woken')!.textContent).toContain('Default (Off)'))
  coordinators = []
})

it('Environments run on: none by default, a computer that cannot be reached says so and cannot be chosen', async () => {
  const before = herdrState.value
  herdrState.value = { ...before, machines: [{ key: '', label: 'host-a', local: true, status: 'online', error: null }, { key: 'aa', label: 'laptop', local: false, status: 'offline', error: null }] }
  state = { ...state, enabled: true }
  settingsLoaded.value = true
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  const options = () => w.get('[data-testid="pm-env-machine"]').findAll('button').map(b => [b.text(), b.attributes('aria-checked') ?? b.attributes('aria-pressed'), b.attributes('disabled') !== undefined])
  await vi.waitFor(() => expect(options()).toEqual([['None', 'true', false], ['host-a', 'false', false], ['laptop: cannot be reached', 'false', true]]))
  await w.get('[data-testid="pm-env-machine"]').findAll('button')[1]!.trigger('click')
  expect(envMachine.value).toBe('')
  envMachine.value = undefined
  herdrState.value = before
})
