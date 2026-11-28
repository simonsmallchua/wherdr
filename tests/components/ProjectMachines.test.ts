// The project sheet's Machines block: configured clones, readiness and pause
// controls, and Home and offline fallback for new tasks.
import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { readBody, setResponseStatus } from 'h3'
import ProjectMachines from '~/components/ProjectMachines.vue'
import { herdrState } from '~/composables/useHerdr'
import type { Project } from '#shared/pm/project'
import { machineNow, type MachineView } from '#shared/pm/placement'
import { WEIGHT_DEFAULTS, type Weight } from '#shared/pm/weight'
import type { MachineInfo } from '#shared/types'
import { pick, selectLabels } from '../helpers/select'

const homeButton = 'button[data-testid="pm-set-home"]'
const homeBadge = '[data-testid="pm-machine-home"]'

const posts: [string, Record<string, unknown>][] = []
let updateError = ''
registerEndpoint('/api/pm/project-update', { method: 'POST', handler: async (e) => {
  posts.push(['update', await readBody(e)])
  if (updateError) { setResponseStatus(e, 400); return { error: updateError } }
  return {}
} })
// Laptop is a Mac: its room is macOS's available estimate, by its pressure.
registerEndpoint('/api/machine/memory', () => ({ machines: [{ key: 'a', mem: { total: 18432, available: 8479, swapTotal: 0, swapFree: 0, pressure: 'normal' } }] }))
registerEndpoint('/api/pm/project-machine-check', { method: 'POST', handler: async (e) => { posts.push(['check', await readBody(e)]); return { items: [], at: 1, refused: 'gh login: not logged in' } } })

let live: unknown = { machines: [], next: null }
registerEndpoint('/api/pm/project-machines', () => live)

const m = (key: string, label: string, status: MachineInfo['status'] = 'online') => ({ key, label, local: !key, status, error: null }) as MachineInfo
const mountMachines = (project: Project, workspace?: string) => mountSuspended(ProjectMachines, {
  props: { project, workspace }, global: { stubs: { UTooltip: { template: '<slot />' } } },
})
let w: Awaited<ReturnType<typeof mountSuspended>> | null = null
afterEach(() => { w?.unmount(); w = null; posts.length = 0; updateError = ''; live = { machines: [], next: null } })

it('adds a connected machine with its clone, shows its check, and removes one', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [], machines: [m('', 'Host'), m('a', 'Laptop'), m('b', 'Builder'), m('c', 'Away', 'offline')] }
  const project = { key: 'WEB', name: 'Web', machine: '', path: '~/project', machines: ['', 'a'], clones: { a: '~/web' } } as Project
  const b = w = await mountMachines(project)
  expect(b.get('[data-testid="pm-machine-anchor"]').get(homeButton).get(homeBadge).text()).toMatch(/^home$/i)
  await vi.waitFor(() => expect(b.find('[data-testid="pm-machine-memory"]').text()).toBe('pressure normal, ≈8.3 GB available of 18.0 GB'))
  expect(b.findAll('[data-testid="pm-machine-ready"]').map(x => x.text())).toEqual(['Not checked yet'])
  await b.setProps({ ready: { a: '' } })
  expect(b.find('[data-testid="pm-machine-ready"]').text()).toBe('Ready')
  expect(selectLabels(b, 'pm-machine-pick')).toEqual(['Builder'])

  await pick(b, 'pm-machine-pick', 'b')
  await b.find('[data-testid="pm-machine-clone"]').setValue('~/project')
  await b.find('form').trigger('submit')
  await vi.waitFor(() => expect(posts).toEqual([
    ['update', { key: 'WEB', machines: ['a', 'b'], clones: { b: '~/project' } }],
    ['check', { key: 'WEB', machine: 'b' }],
  ]))
  expect(b.emitted('changed')).toHaveLength(1)

  await b.setProps({ project: { ...project, machines: ['', 'a', 'b'], clones: { a: '~/web', b: '~/project' } } })
  await vi.waitFor(() => expect(b.findAll('[data-testid="pm-machine-ready"]').map(x => x.text())).toEqual(['Ready', 'Not ready: gh login: not logged in']))
  // Check runs that machine's check again; its answer replaces the last one.
  await b.findAll('[data-testid="pm-machine-check"]')[0]!.trigger('click')
  await vi.waitFor(() => expect(b.findAll('[data-testid="pm-machine-ready"]')[0]!.text()).toBe('Not ready: gh login: not logged in'))
  expect(posts[2]).toEqual(['check', { key: 'WEB', machine: 'a' }])
  await b.findAll('[data-testid="pm-machine-remove"]')[0]!.trigger('click')
  await vi.waitFor(() => expect(posts[3]).toEqual(['update', { key: 'WEB', machines: ['b'], clones: {} }]))
  // Its switch off: paused for the project, its clone kept.
  await b.findAll('[data-testid="pm-machine-on"]')[2]!.trigger('click')
  await vi.waitFor(() => expect(posts[4]).toEqual(['update', { key: 'WEB', paused: ['b'] }]))
  await b.setProps({ project: { ...project, machines: ['', 'a', 'b'], clones: { a: '~/web', b: '~/project' }, paused: ['b'] } })
  expect(b.findAll('[data-testid="pm-machine-paused"]').map(x => x.text())).toEqual(['Paused for this project: no new task starts here'])
})

it('offers Home on eligible rows, keeps an offline Home, and moves only the badge after a save', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [], machines: [
    m('', 'Host', 'offline'), m('a', 'Laptop'), m('b', 'Builder', 'offline'), m('c', 'Paused'),
    m('d', 'No folder'), { ...m('e', 'Session'), session: 'named' }, m('f', 'Not configured'), m('g', 'Connecting', 'connecting'),
  ] }
  const project: Project = { key: 'WEB', name: 'Web', machine: '', path: '~/project', addedAt: 1, machines: ['a', 'b', 'c', 'd', 'e', 'g'],
    clones: { a: '~/web', b: '~/offline-web', c: '~/paused-web', e: '~/session-web', g: '~/connecting-web' }, paused: ['c'], preferredMachine: 'b' }
  const b = w = await mountMachines(project)
  const clone = (label: string) => b.findAll('[data-testid="pm-machine"]').find(row => row.text().startsWith(label))!
  const anchor = b.get('[data-testid="pm-machine-anchor"]')
  const laptop = clone('Laptop')
  const builder = clone('Builder')
  expect(b.findAll(homeButton)).toHaveLength(7)
  expect(anchor.get(homeButton).attributes('aria-label')).toBe('Make Host Home')
  expect(anchor.get(homeButton).attributes('disabled')).toBeUndefined()
  expect(laptop.get(homeButton).attributes('aria-label')).toBe('Make Laptop Home')
  expect(laptop.get(homeButton).attributes('disabled')).toBeUndefined()
  expect(builder.get(homeButton).attributes('aria-label')).toBe('Home: Builder')
  expect(builder.get(homeButton).attributes('disabled')).toBeDefined()
  expect(builder.get(homeButton).get(homeBadge).text()).toMatch(/^home$/i)
  expect(b.findAll(homeBadge)).toHaveLength(1)
  for (const label of ['Paused', 'No folder', 'Session', 'Connecting']) {
    const control = clone(label).get(homeButton)
    expect(control.attributes('aria-label')).toBe(`Make ${label} Home`)
    expect(control.attributes('disabled')).toBeDefined()
  }

  updateError = 'This folder does not exist'
  await laptop.get(homeButton).trigger('click')
  await vi.waitFor(() => expect(b.get('[role="alert"]').text()).toBe(updateError))
  expect(builder.get(homeButton).find(homeBadge).exists()).toBe(true)
  expect(laptop.get(homeButton).find(homeBadge).exists()).toBe(false)
  expect(b.emitted('changed')).toBeUndefined()
  updateError = ''
  await laptop.get(homeButton).trigger('click')
  await vi.waitFor(() => expect(b.emitted('changed')).toHaveLength(1))
  expect(posts).toEqual([
    ['update', { key: 'WEB', preferredMachine: 'a' }],
    ['update', { key: 'WEB', preferredMachine: 'a' }],
  ])
  await b.setProps({ project: { ...project, preferredMachine: 'a' } })
  expect(laptop.get(homeButton).attributes('aria-label')).toBe('Home: Laptop')
  expect(laptop.get(homeButton).attributes('disabled')).toBeDefined()
  expect(laptop.get(homeButton).find(homeBadge).exists()).toBe(true)
  expect(builder.get(homeButton).attributes('aria-label')).toBe('Make Builder Home')
  expect(builder.get(homeButton).attributes('disabled')).toBeDefined()
  expect(builder.get(homeButton).find(homeBadge).exists()).toBe(false)
  expect(anchor.text()).toContain('~/project')
  expect(anchor.find('[data-testid="pm-machine-remove"]').exists()).toBe(false)
  expect(laptop.text()).toContain('~/web')
  expect(laptop.find('[data-testid="pm-machine-remove"]').exists()).toBe(true)
  expect(builder.text()).toContain('~/offline-web')
  expect(builder.find('[data-testid="pm-machine-check"]').exists()).toBe(true)

  await anchor.get(homeButton).trigger('click')
  await vi.waitFor(() => expect(b.emitted('changed')).toHaveLength(2))
  expect(posts[2]).toEqual(['update', { key: 'WEB', preferredMachine: '' }])
  await b.setProps({ project: { ...project, preferredMachine: '' } })
  expect(anchor.get(homeButton).attributes('aria-label')).toBe('Home: Host')
  expect(anchor.get(homeButton).attributes('disabled')).toBeDefined()
  expect(anchor.get(homeButton).find(homeBadge).exists()).toBe(true)
  expect(laptop.get(homeButton).attributes('aria-label')).toBe('Make Laptop Home')
  expect(laptop.get(homeButton).attributes('disabled')).toBeUndefined()
  expect(b.findAll(homeBadge)).toHaveLength(1)
})

it('explains when no eligible Home can replace the saved one', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [], machines: [m('', 'Host'), m('a', 'Anchor'), m('b', 'Away', 'offline')] }
  const project: Project = { key: 'WEB', name: 'Web', machine: 'a', path: '~/project', addedAt: 1,
    machines: ['b'], clones: { b: '~/remote-web' }, paused: ['a'], preferredMachine: 'b' }
  const b = w = await mountMachines(project)
  const anchor = b.get('[data-testid="pm-machine-anchor"]').get(homeButton)
  const away = b.get('[data-testid="pm-machine"]').get(homeButton)
  expect(anchor.attributes('aria-label')).toBe('Make Anchor Home')
  expect(anchor.attributes('disabled')).toBeDefined()
  expect(away.attributes('aria-label')).toBe('Home: Away')
  expect(away.attributes('disabled')).toBeDefined()
  expect(away.find(homeBadge).exists()).toBe(true)
  expect(b.get('[data-testid="pm-home-unavailable"]').text()).toContain('No eligible Home machine')
  expect(selectLabels(b, 'pm-machine-pick')).toEqual(['Host'])
})

it('defaults offline fallback on and lets a member override it or follow its workspace again', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [], machines: [m('', 'Host')] }
  const project: Project = { key: 'WEB', name: 'Web', machine: '', path: '~/project', addedAt: 1, workspace: 'ROOT' }
  const b = w = await mountMachines(project, 'Workspace')
  const toggle = b.get('[data-testid="pm-offline-fallback"]')
  const follow = b.get('[data-testid="pm-follow-offlineFallback"]')
  expect(toggle.attributes('aria-checked')).toBe('true')
  expect(follow.text()).toBe('From Workspace')
  expect(b.find('[data-testid="pm-home-unavailable"]').exists()).toBe(false) // the current Home is still eligible
  await toggle.trigger('click')
  await vi.waitFor(() => expect(b.emitted('changed')).toHaveLength(1))
  expect(posts[0]).toEqual(['update', { key: 'WEB', offlineFallback: false }])
  await b.setProps({ project: { ...project, offlineFallback: false, overrides: ['offlineFallback'] } })
  expect(toggle.attributes('aria-checked')).toBe('false')
  expect(follow.attributes('data-own')).toBe('true')
  await follow.get('[data-testid="pm-follow-use-offlineFallback"]').trigger('click')
  await vi.waitFor(() => expect(b.emitted('changed')).toHaveLength(2))
  expect(posts[1]).toEqual(['update', { key: 'WEB', follow: 'offlineFallback' }])
  await b.setProps({ project })
  expect(toggle.attributes('aria-checked')).toBe('true')
  expect(follow.text()).toBe('From Workspace')
})

// The live view: each machine's card with what it takes now or why not, and the next task's line.
const GB = 1024
const view = (key: string, totalGb: number, freeGb: number, running: Weight[], more: Partial<MachineView> = {}): MachineView => ({
  key, label: key, home: !key, online: true, settings: { minFreeMb: 2 * GB },
  capacity: { cores: 8, total: totalGb * GB, available: freeGb * GB, swapTotal: 0, swapFree: 0, load1: 1.5 },
  running: running.map((w, i) => ({ ...WEIGHT_DEFAULTS[w], weight: w, task: `WEB-${i + 1}` })), ...more,
})

it('shows each machine live: full, paused, offline and free, and where the next task goes', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [], machines: [m('', 'Host'), m('a', 'Laptop'), m('b', 'Builder'), m('c', 'Away', 'offline')] }
  const project = { key: 'WEB', name: 'Web', machine: '', path: '~/project', machines: ['', 'a', 'b', 'c'], clones: { a: '~/web', b: '~/web', c: '~/web' }, paused: ['a'] } as Project
  live = {
    machines: [
      view('', 8, 6, ['standard', 'light'], { settings: { minFreeMb: 2 * GB, maxAgents: 2 } }),
      view('a', 16, 12, ['light'], { paused: true }),
      view('c', 16, 12, [], { online: false, capacity: null }),
      view('b', 32, 28, []),
    ].map(v => machineNow({ ...v, label: v.key || 'Host' })),
    next: { task: 'WEB-7', title: 'Fix the header', weight: 'heavy', on: 'b' },
  }
  const b = w = await mountMachines(project)
  await vi.waitFor(() => expect(b.findAll('[data-testid="machine-takes"]')).toHaveLength(4))
  const takes = b.findAll('[data-testid="machine-takes"]').map(x => x.text())
  expect(takes).toEqual([
    'Takes nothing now: full: 2 agents (cap 2)',
    'Takes nothing now: paused for this project',
    'Takes heavy now',
    'Takes nothing now: offline',
  ])
  expect(b.findAll('[data-testid="machine-load"]').map(x => x.attributes('data-state'))).toEqual(['online', 'paused', 'online', 'offline'])
  expect(b.find('[data-testid="machine-agents"]').text()).toContain('WEB-1')
  expect(b.find('[data-testid="pm-next"]').text()).toContain('Next: WEB-7 (heavy) would go to b')
  live = { machines: [], next: { task: 'WEB-7', title: 'Fix the header', weight: 'heavy', hold: 'Waits for Away (offline)', why: 'Keep the board busy is off' } }
  await b.setProps({ project: { ...project, paused: [] } })
  await vi.waitFor(() => expect(b.find('[data-testid="pm-next"]').text()).toContain('Next: WEB-7 (heavy) waits: Keep the board busy is off'))
  expect(b.find('[data-testid="pm-next"]').text()).toContain('Waits for Away (offline)')
})
