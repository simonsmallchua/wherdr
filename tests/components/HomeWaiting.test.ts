import { afterEach, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import HomeView from '~/components/HomeView.vue'
import { cachedAt, eventsOpen, herdrState, socketWake } from '~/composables/useHerdr'
import { homeListReady } from '~/composables/useHomeLoad'
import { machineBarSaved } from '~/composables/useMachineBar'
import { homeGroupBy } from '~/composables/useCoordinators'
import { taskAgents } from '~/composables/useTaskAgents'
import type { AgentWaiting } from '#shared/agentWaiting'
import type { TaskAgent } from '#shared/pm/taskAgents'
import type { MachineInfo, Pane } from '#shared/types'

const minute = 60_000
const now = new Date('2026-01-02T12:00:00Z').getTime()
const wait = (kind: AgentWaiting['kind'], elapsed: number, detail?: string): AgentWaiting => ({ kind, since: now - elapsed * minute, expiresAt: now + 10 * minute, detail })
const pane = (n: number, extra?: Partial<Pane>): Pane => ({
  id: `w${n}:p1`, coreAddress: `t${n}`, workspace: `w${n}`, tab: `w${n}:t1`, tabLabel: null, agent: 'claude', name: null, label: `Agent ${n}`,
  status: 'idle', title: null, cwd: null, agentSession: null, ...extra,
})
const machine = (key: string, status: MachineInfo['status'] = 'online'): MachineInfo => ({ key, label: key || 'Server', local: key === '', status, error: null, session: 'default' })
function publish(panes: Pane[], machines?: MachineInfo[]) {
  herdrState.value = {
    ok: true, panes, machines,
    workspaces: [...new Map(panes.map((p, i) => [p.workspace, { id: p.workspace, number: i + 1, label: `Space ${i + 1}`, status: null, worktree: false, machine: p.machine }])).values()],
  }
}

let taskAnswer: Record<string, TaskAgent> = {}
registerEndpoint('/api/pm/agents', () => taskAnswer)
registerEndpoint('/api/pm/coordinators', () => [])
registerEndpoint('/api/quotas', () => ({}))
const pass = { template: '<div><slot /></div>' }
let view: Awaited<ReturnType<typeof mountSuspended>> | undefined
async function mountHome() {
  homeListReady.value = true
  eventsOpen.value = true
  view = await mountSuspended(HomeView, { global: { stubs: { UContextMenu: pass, UTooltip: pass, AlfredRow: true, NeedsYouCard: true, ReviewCard: true, CoordinatorsSection: true } } })
  return view
}
afterEach(() => {
  view?.unmount()
  view = undefined
  herdrState.value = { ok: false, panes: [], workspaces: [] }
  cachedAt.value = null
  eventsOpen.value = false
  homeListReady.value = false
  machineBarSaved.value = null
  homeGroupBy.value = 'status'
  taskAnswer = {}
  taskAgents.value = {}
  vi.useRealTimers()
})

it('shows consecutive non-task waits and their elapsed time, then moves each to its actual status', async () => {
  vi.setSystemTime(now)
  const a = pane(1, { externalWait: wait('ci', 2) })
  const b = pane(2, { externalWait: wait('dependency', 5, 'EX-1') })
  const ready = pane(3, { preview: 'Waiting for CI' })
  publish([a, b, ready])
  const w = await mountHome()
  const waitingText = () => w.findAll('.state-group.waiting [data-testid="card-external-wait"]').map(l => l.text())
  const count = () => w.get('[data-testid="home-count-waiting"] b').text()
  expect(w.get('.state-group.waiting .group-name').text()).toBe('Waiting')
  expect(waitingText()).toEqual(['CI checks pending · 2 min', 'Waiting for EX-1 · 5 min'])
  expect(count()).toBe('2')
  expect(w.find('.state-group.ready [data-pane="w3:p1"]').exists()).toBe(true)

  // Reconnecting wakes the existing clock even though neither agent has moved.
  vi.setSystemTime(now + 2 * minute)
  socketWake.value++
  await nextTick()
  expect(waitingText()).toEqual(['CI checks pending · 4 min', 'Waiting for EX-1 · 7 min'])

  const changed = { ...b, externalWait: wait('event', 0, 'Approval posted') }
  publish([{ ...a, status: 'working' }, changed, ready])
  await nextTick()
  expect(w.find('.state-group.working [data-pane="w1:p1"]').exists()).toBe(true)
  expect(waitingText()).toEqual(['Waiting for an external event: Approval posted · 2 min'])
  expect(count()).toBe('1')

  const prompt = { question: 'Allow this operation?', cursor: 0, options: [{ label: 'Allow', hint: null }] }
  publish([{ ...a, status: 'working' }, { ...changed, status: 'blocked', prompt }, ready])
  await nextTick()
  expect(w.get('.state-group.blocked .group-name').text()).toBe('Your turn')
  expect(w.get('.state-group.blocked [data-pane="w2:p1"]').text()).toContain(prompt.question)
  expect(w.find('.state-group.waiting').exists()).toBe(false)
  expect(count()).toBe('0')

  publish([pane(1, { status: 'done' }), changed, ready])
  await nextTick()
  expect(count()).toBe('1')
  vi.setSystemTime(now + 10 * minute)
  socketWake.value++
  await nextTick()
  expect(w.findAll('.state-group.ready [data-pane]')).toHaveLength(3)
  expect(count()).toBe('0')
})

it('distinguishes a parked agent of unknown kind from an ordinary shell in the same workspace', async () => {
  vi.setSystemTime(now)
  const a = pane(1, { agent: null, externalWait: wait('ci', 2) })
  const b = pane(2, { agent: null, status: null, workspace: a.workspace, tab: a.tab })
  publish([a, b])
  const w = await mountHome()
  expect(w.get('.state-group.waiting [data-pane="w1:p1"] [data-testid="card-external-wait"]').text()).toBe('CI checks pending · 2 min')
  expect(w.find('.state-group.ready [data-pane="w2:p1"]').exists()).toBe(true)

  vi.setSystemTime(now + 10 * minute)
  socketWake.value++
  await nextTick()
  expect(w.find('.state-group.waiting').exists()).toBe(false)
  expect(w.findAll('.state-group.ready .space-card')).toHaveLength(1)
})

it('counts one row per task and chooses the most urgent member on the current machine tab', async () => {
  vi.setSystemTime(now)
  const a = pane(1, { machine: '' })
  const b = pane(2, { machine: 'laptop', status: 'working' })
  const task = { task: 'EX-1', shown: 'EX-1', title: 'Fix login', role: 'dev' } as const
  taskAnswer = { t1: { ...task, externalWait: wait('review', 3) }, t2: { ...task, role: 'review' } }
  taskAgents.value = taskAnswer
  publish([a, b], [machine(''), machine('laptop')])
  const w = await mountHome()
  const count = (state: string) => w.get(`[data-testid="home-count-${state}"] b`).text()
  expect(count('working')).toBe('1')
  expect(count('waiting')).toBe('0')
  expect(w.get('.state-group.working [data-pane="w2:p1"] [data-testid="card-external-wait"]').text()).toBe('Review pending · 3 min')
  expect(w.get('[data-bar-id="*"] .machine-bar-count').text()).toBe('1')

  await w.get('[data-bar-id=""]').trigger('click')
  expect(count('working')).toBe('0')
  expect(count('waiting')).toBe('1')
  expect(w.find('.state-group.waiting [data-pane="w1:p1"]').exists()).toBe(true)

  await w.get('[data-bar-id="*"]').trigger('click')
  publish([a, { ...b, status: 'blocked' }], [machine(''), machine('laptop', 'offline')])
  await nextTick()
  const group = w.get('.state-group.waiting [data-pane="w1:p1"]')
  expect(group.text()).toContain('Offline · laptop')
  expect(group.findAll('[data-testid="card-external-wait"]')).toHaveLength(1)
  expect(count('waiting')).toBe('1')
  expect(count('blocked')).toBe('0')

  taskAnswer = { ...taskAnswer, t1: { ...task, needsYou: true } }
  taskAgents.value = taskAnswer
  await nextTick()
  expect(w.find('.state-group.blocked [data-pane="w1:p1"]').exists()).toBe(true)
  expect(count('waiting')).toBe('0')
  expect(count('blocked')).toBe('1')
})

it('grouped by project, keeps a waiting task under its project in its own status', async () => {
  vi.setSystemTime(now)
  homeGroupBy.value = 'project'
  const task = { task: 'EX-1', shown: 'EX-1', title: 'Fix login', role: 'dev' } as const
  taskAnswer = { t1: { ...task, externalWait: wait('ci', 3) }, t2: { ...task, task: 'EX-2', shown: 'EX-2', needsYou: true } }
  taskAgents.value = taskAnswer
  publish([pane(1), pane(2), pane(3, { externalWait: wait('event', 4) })])
  const w = await mountHome()
  const project = w.findAll('.state-group.project').find(g => g.find('[data-pane="w1:p1"]').exists())!
  expect(project.findAll('[data-testid="agent-status"]').map(h => h.text())).toEqual(['Your turn1', 'Waiting1'])
  expect(project.get('.status-group.waiting [data-pane="w1:p1"] [data-testid="card-external-wait"]').text()).toBe('CI checks pending · 3 min')
  expect(project.find('.status-group.blocked [data-pane="w2:p1"]').exists()).toBe(true)
  expect(w.findAll('.status-group.waiting [data-pane]')).toHaveLength(2)
})
