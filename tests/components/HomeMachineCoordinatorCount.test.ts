import { expect, it } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import HomeView from '~/components/HomeView.vue'
import MachineBarSettings from '~/components/MachineBarSettings.vue'
import { alfred, coordinators, coordinatorsLoaded } from '~/composables/useCoordinators'
import { eventsOpen, herdrState } from '~/composables/useHerdr'
import { homeFirstLoad, homeListReady } from '~/composables/useHomeLoad'
import { machineBarCoordinators, machineBarSaved, machineGroups } from '~/composables/useMachineBar'
import type { CoordinatorView } from '#shared/pm/coordinator'
import type { MachineInfo, Pane } from '#shared/types'

const studio = '*group:studio'
const machine = (key: string, label: string, status: MachineInfo['status'] = 'online'): MachineInfo => ({ key, label, local: key === '', status, error: null, session: 'default' })
const pane = (workspace: string, machineKey: string, status: Pane['status'], coreAddress?: string): Pane => ({
  id: `${workspace}:p1`, workspace, tab: `${workspace}:t1`, machine: machineKey, status, coreAddress,
  tabLabel: null, agent: 'claude', name: null, label: null, title: null, cwd: '/tmp/demo', agentSession: null,
})

registerEndpoint('/api/alfred', () => ({ name: 'Alfred', program: 'claude', ran: 'claude', terminal: 'host/t1' }))
registerEndpoint('/api/pm/coordinators', (): CoordinatorView[] => [
  // Mapped to both machines, but its pane runs on the laptop.
  { project: 'RUN', name: 'Running project', terminal: 'laptop/t2', agent: { program: 'claude' }, machines: ['', 'laptop'], paused: ['laptop'] },
  // Mapped to the laptop, stopped (no pane).
  { project: 'STOP', name: 'Stopped project', terminal: 'laptop/t3', ran: { program: 'claude' }, machines: ['laptop'] },
  // Its pane sits on an offline machine: stale.
  { project: 'OLD', name: 'Stale project', terminal: 'devbox/t4', agent: { program: 'claude' }, machines: ['devbox'] },
])
registerEndpoint('/api/pm/handle', () => [])
registerEndpoint('/api/pm/agents', () => ({}))
registerEndpoint('/api/quotas', () => ({}))
registerEndpoint('/api/update', () => ({}))

it('counts live coordinators in the badges only when asked, on their running machine, without touching rows or counters', async () => {
  const panes = [
    pane('w1', '', 'blocked', 'host/t1'), // Alfred, on the server
    pane('w2', 'laptop', 'working', 'laptop/t2'), // RUN's coordinator
    pane('w3', 'devbox', 'blocked', 'devbox/t4'), // stale
    pane('w4', '', 'idle'), // ordinary
    pane('w5', 'laptop', 'working'), // ordinary
  ]
  herdrState.value = {
    ok: true,
    panes,
    machines: [machine('', 'Server'), machine('laptop', 'Laptop'), machine('devbox', 'Devbox', 'offline')],
    workspaces: panes.map((p, i) => ({ id: p.workspace, machine: p.machine, label: `Space ${i + 1}`, number: i + 1, status: null, worktree: false })),
  }
  eventsOpen.value = true
  machineBarSaved.value = null
  machineGroups.value = [{ id: studio, name: 'Studio', machines: ['', 'laptop'] }]
  localStorage.removeItem('machineBarCoordinators')
  machineBarCoordinators.value = false

  const pass = { template: '<div><slot /></div>' }
  const w = await mountSuspended(HomeView, {
    attachTo: document.body,
    global: { stubs: { UContextMenu: pass, UTooltip: pass, HomeSetupHint: true, LoginIncidentBanner: true } },
  })
  try {
    const badges = () => Object.fromEntries(w.findAll('.machine-bar-item').map(i => [i.attributes('data-bar-id'), i.get('.machine-bar-count').text()]))
    const rows = () => w.findAll('[data-testid="coordinator-row"]').map(r => r.get('[data-testid="coordinator-name"]').text()).sort()
    const stats = () => w.findAll('.stats .stat b').map(b => b.text())
    await w.vm.$nextTick()
    await new Promise(r => setTimeout(r, 50))
    await flushPromises()

    const rowsBefore = rows()
    expect(rowsBefore).toEqual(['Running project', 'Stale project', 'Stopped project'])
    const statsBefore = stats()
    // Off by default (no stored preference): ordinary sessions only.
    expect(badges()).toEqual({ '*': '2', '': '1', laptop: '1', devbox: '0', [studio]: '2' })

    machineBarCoordinators.value = true
    await w.vm.$nextTick()
    // Alfred on the server, RUN on the laptop; not stopped, stale or mapped ones.
    expect(badges()).toEqual({ '*': '4', '': '2', laptop: '2', devbox: '0', [studio]: '4' })
    expect(rows()).toEqual(rowsBefore)
    expect(stats()).toEqual(statsBefore)

    machineBarCoordinators.value = false
    await w.vm.$nextTick()
    expect(badges()).toEqual({ '*': '2', '': '1', laptop: '1', devbox: '0', [studio]: '2' })
    expect(rows()).toEqual(rowsBefore)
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

it('puts the coordinator count switch right after the machine tabs switch, off by default and kept as a synced setting', async () => {
  localStorage.removeItem('machineBarCoordinators')
  const w = await mountSuspended(MachineBarSettings)
  const toggles = w.findAll('.settings-toggle b').map(b => b.text())
  expect(toggles.slice(0, 2)).toEqual(['Show the machine tabs', 'Show coordinators in machine count'])
  const sw = w.findAll('.settings-toggle')[1]!.get('[role="switch"]')
  expect(sw.attributes('aria-checked')).toBe('false')
  await sw.trigger('click')
  await w.vm.$nextTick()
  expect(machineBarCoordinators.value).toBe(true)
  await sw.trigger('click')
  expect(machineBarCoordinators.value).toBe(false)
  w.unmount()
})
