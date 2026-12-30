import { expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import HomeView from '~/components/HomeView.vue'
import { alfred, coordinators, coordinatorsLoaded } from '~/composables/useCoordinators'
import { eventsOpen, herdrState } from '~/composables/useHerdr'
import { homeFirstLoad, homeListReady } from '~/composables/useHomeLoad'
import { machineBarCoordinators, machineBarSaved, machineGroups } from '~/composables/useMachineBar'
import type { CoordinatorView } from '#shared/pm/coordinator'
import type { MachineInfo, Pane } from '#shared/types'

const studio = '*group:studio'
const machine = (key: string, label: string): MachineInfo => ({ key, label, local: key === '', status: 'online', error: null, session: 'default' })
const pane = (workspace: string, machine: string, status: Pane['status'], coreAddress?: string): Pane => ({
  id: `${workspace}:p1`, workspace, tab: `${workspace}:t1`, machine, status, coreAddress,
  tabLabel: null, agent: 'claude', name: null, label: null, title: null, cwd: '/tmp/demo', agentSession: null,
})

registerEndpoint('/api/alfred', () => ({ name: 'Alfred', program: 'claude', ran: 'claude', terminal: 'host/t1' }))
registerEndpoint('/api/pm/coordinators', (): CoordinatorView[] => [
  { project: 'RUN', name: 'Running project', terminal: 'laptop/t2', agent: { program: 'claude' }, machines: ['', 'laptop'], paused: ['laptop'] },
  { project: 'STOP', name: 'Stopped project', terminal: 'host/t3', ran: { program: 'claude' }, machines: ['', 'laptop'] },
  { project: 'OLD', name: 'Stale project', terminal: 'laptop/t4', agent: { program: 'claude' }, machines: ['', 'laptop'] },
])
registerEndpoint('/api/pm/handle', () => [])
registerEndpoint('/api/pm/agents', () => ({}))
registerEndpoint('/api/quotas', () => ({}))
registerEndpoint('/api/update', () => ({}))

it('shows and counts Home coordinators on the tabs where their panes run, not where their projects are placed', async () => {
  const panes = [
    pane('w1', '', 'blocked', 'host/t1'),
    pane('w2', 'laptop/review', 'working', 'laptop/t2'),
    pane('w3', 'laptop/archive', 'blocked', 'laptop/t4'),
    pane('w4', '', 'idle'),
  ]
  herdrState.value = {
    ok: true,
    panes,
    machines: [
      machine('', 'Server'), machine('laptop', 'Laptop'),
      { ...machine('laptop/review', 'Review'), baseKey: 'laptop', session: 'review' },
      { ...machine('laptop/archive', 'Archive'), baseKey: 'laptop', session: 'archive', status: 'offline' },
    ],
    workspaces: panes.map((p, i) => ({ id: p.workspace, machine: p.machine, label: `Space ${i + 1}`, number: i + 1, status: null, worktree: false })),
  }
  eventsOpen.value = true
  machineBarSaved.value = 'laptop'
  // Badges leave coordinators out by default; this test is about where the ones it counts sit.
  machineBarCoordinators.value = true
  machineGroups.value = [{ id: studio, name: 'Studio', machines: ['laptop'] }]

  const pass = { template: '<div><slot /></div>' }
  const w = await mountSuspended(HomeView, {
    attachTo: document.body,
    global: { stubs: { UContextMenu: pass, UTooltip: pass, HomeSetupHint: true, LoginIncidentBanner: true } },
  })
  try {
    const tab = (id: string) => w.get(`[data-bar-id="${id}"]`)
    const rows = () => w.findAll('[data-testid="coordinator-row"]')
    const names = () => rows().map(row => row.get('[data-testid="coordinator-name"]').text()).sort()
    const stats = () => w.findAll('.stats .stat b').map(b => b.text())
    const badge = (id: string) => tab(id).get('.machine-bar-count').text()
    const hasAlfred = () => w.find('[data-testid="alfred"]').exists()

    await vi.waitFor(() => expect(w.get('[data-testid="home-sections"]').isVisible()).toBe(true))
    // The initial selection hides Alfred's row, not the load that opens Home.
    await tab('*').trigger('click')
    expect(w.get('[data-testid="alfred-name"]').text()).toBe('Alfred')
    expect(names()).toEqual(['Running project', 'Stale project', 'Stopped project'])
    // With the count on: Alfred, the running project and the ordinary agent count on All.
    expect(badge('*')).toBe('3')
    // Working, needs you, waiting, ready.
    expect(stats()).toEqual(['1', '1', '0', '1'])

    const shownOn = async (id: string) => {
      await tab(id).trigger('click')
      expect(tab(id).attributes('aria-pressed')).toBe('true')
      return { badge: badge(id), stats: stats(), coordinators: names(), alfred: hasAlfred() }
    }
    expect.soft(await shownOn('')).toEqual({ badge: '2', stats: ['1', '0', '0', '1'], coordinators: [], alfred: true })
    const laptop = { badge: '1', stats: ['0', '1', '0', '0'], coordinators: ['Running project'], alfred: false }
    expect.soft(await shownOn('laptop')).toEqual(laptop)
    expect.soft(await shownOn(studio)).toEqual(laptop)

    await tab('').trigger('click')
    expect(tab('').attributes('aria-pressed')).toBe('true')
    machineGroups.value = []
    herdrState.value = {
      ok: true,
      machines: [machine('', 'Server')],
      panes: [panes[3]!],
      workspaces: herdrState.value.workspaces.filter(workspace => workspace.machine === ''),
    }
    await w.vm.$nextTick()

    expect(w.find('[data-bar-id="*"]').exists()).toBe(true)
    expect(tab('').attributes('aria-pressed')).toBe('true')
    expect(tab('*').attributes('aria-pressed')).toBe('false')
    expect(hasAlfred()).toBe(false)
    expect(names()).toEqual([])

    await tab('*').trigger('click')
    expect(w.find('[data-bar-id="*"]').exists()).toBe(false)
    expect(w.get('[data-testid="alfred"]').text()).toContain('Not started')
    const stopped = rows().find(row => row.get('[data-testid="coordinator-name"]').text() === 'Stopped project')!
    expect(stopped.text()).toContain('Stopped')
    await stopped.trigger('click')
    await vi.waitFor(() => expect(document.querySelector('[data-testid="coordinator-stopped-resume"]')?.textContent).toContain('Resume the conversation'))
    expect(document.querySelector('[data-testid="coordinator-stopped-new"]')?.textContent).toContain('New conversation')
  } finally {
    w.unmount()
    await flushPromises()
    document.body.innerHTML = ''
    herdrState.value = { ok: false, workspaces: [], panes: [] }
    eventsOpen.value = false
    machineBarSaved.value = null
    machineGroups.value = []
    machineBarCoordinators.value = false
    alfred.value = null
    coordinators.value = []
    coordinatorsLoaded.value = false
    homeListReady.value = false
    Object.assign(homeFirstLoad, { alfred: 'pending', coordinators: 'pending', handle: 'pending', agents: 'pending', quotas: 'pending' })
  }
})
