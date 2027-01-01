import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { getQuery, setResponseStatus } from 'h3'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import CoordinatorUsageSheet from '~/components/CoordinatorUsageSheet.vue'
import UsageHistory from '~/components/UsageHistory.vue'
import { usageHistoryDaysSetting } from '~/composables/useCoordinators'
import type { UsageTop } from '#shared/pm/usageHistory'

const step = 300_000
const top: UsageTop[] = [
  { id: 'WEB-1', task: true, title: 'Update the homepage', machine: 'host-a', mb: 2048, mbPeak: 4096, cpuHours: 1, coresPeak: 2 },
  { id: 'DEMO', machine: 'host-a & b', mb: 1024, mbPeak: 2048, cpuHours: 8, coresPeak: 3 },
  { id: 'DEMO', machine: 'laptop', mb: 512, mbPeak: 1024 },
]
const requests: unknown[] = []
let fail = false, empty = false
let delayedTask: Promise<void> | undefined
const now = vi.fn(() => ({ lines: [], apart: [] }))
registerEndpoint('/api/pm/usage', now)
registerEndpoint('/api/pm/usage-history', async (e) => {
  const query = getQuery(e)
  requests.push(query)
  if (query.id === 'WEB-1' && delayedTask) await delayedTask
  if (fail) { setResponseStatus(e, 400); return { error: 'History unavailable' } }
  // Half hours with a break: the reading at 11:55, then the one at 12:25.
  if (query.range === '7d' && query.id === 'DEMO') return { from: 0, to: step * 24, step: step * 6, top, points: [5, 11].map(i => ({ at: step * i, to: step * (i + 1), mb: 1024, mbPeak: 2048 })) }
  const points = query.id ? [1, 2, 4, 5, 7].map(i => ({ at: step * i, to: step * (i + 1), mb: 1024, mbPeak: 2048, cores: 1, coresPeak: 3 })) : []
  return { from: 123, to: step * 8, step, top: empty ? [] : top, points }
})
let w: VueWrapper
afterEach(() => {
  w?.unmount()
  vi.useRealTimers()
  now.mockClear()
  delayedTask = undefined
  usageHistoryDaysSetting.value = 0
  requests.length = 0
  fail = empty = false
  document.body.innerHTML = ''
})

it('does not offer or read history by default, and stops showing it when switched off', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  w = await mountSuspended(CoordinatorUsageSheet, { props: { open: true, project: 'DEMO', name: 'Demo' }, attachTo: document.body })
  const sheet = () => document.querySelector('[data-testid="usage-sheet"]')!
  await vi.waitFor(() => expect(sheet()?.textContent).toContain('Nothing is running.'))
  expect(sheet().textContent).not.toContain('History')
  usageHistoryDaysSetting.value = 7
  await vi.waitFor(() => expect(sheet().textContent).toContain('History'))
  expect(requests).toEqual([])
  sheet().querySelector<HTMLElement>('[data-value="history"]')!.click()
  await vi.waitFor(() => expect(sheet().textContent).toContain('Used the most'))
  expect(sheet().textContent).not.toContain('30 days')
  await vi.advanceTimersByTimeAsync(30_000)
  expect(now).toHaveBeenCalledTimes(1)
  usageHistoryDaysSetting.value = 0
  await vi.waitFor(() => expect(sheet().textContent).toContain('Nothing is running.'))
  expect(sheet().textContent).not.toContain('History')
  expect(now).toHaveBeenCalledTimes(2)
})

it('charts the coordinator’s highest peak, breaks the lines at gaps and reads a gap from the keyboard', async () => {
  usageHistoryDaysSetting.value = 14
  w = await mountSuspended(UsageHistory, { props: { project: 'DEMO' } })
  await vi.waitFor(() => expect(w.findAll('svg[role="img"]')).toHaveLength(2))
  expect(requests).toEqual([{ range: '24h' }, { range: '24h', id: 'DEMO', machine: 'host-a & b' }])
  expect(w.get('h3').text()).toContain('host-a & b')
  expect(w.text()).toContain('kept 14 days')
  for (const svg of w.findAll('svg[role="img"]')) {
    expect(svg.findAll('rect')).toHaveLength(2)
    expect(svg.get('path').attributes('d').match(/[ML]/g)).toEqual(['M', 'L', 'M', 'L'])
  }
  await w.get('svg').trigger('keydown', { key: 'ArrowLeft' })
  expect(w.get('[aria-live]').text()).toContain('No reading')
  await w.get('svg').trigger('keydown', { key: 'ArrowLeft' })
  expect(w.get('[aria-live]').text()).toContain('Average 1.0 GB, 1.0 cores · Peak 2.0 GB, 3.0 cores')
})

it('never joins two points across a break in wider steps', async () => {
  usageHistoryDaysSetting.value = 7
  w = await mountSuspended(UsageHistory, { props: { project: 'DEMO' } })
  await w.get('[data-value="7d"]').trigger('click')
  await vi.waitFor(() => expect(w.get('svg[role="img"]').findAll('rect')).toHaveLength(4))
  expect(w.get('svg[role="img"]').findAll('path').map(p => p.attributes('d') ?? '').join('')).toBe('')
  await w.get('svg').trigger('keydown', { key: 'ArrowLeft' })
  expect(w.get('[aria-live]').text()).toContain('No reading')
  await w.get('svg').trigger('keydown', { key: 'ArrowLeft' })
  expect(w.get('[aria-live]').text()).toContain('Average 1.0 GB')
})

it('changes the ranking, charts another task and keeps it when the period changes', async () => {
  usageHistoryDaysSetting.value = 30
  w = await mountSuspended(UsageHistory, { props: { project: 'DEMO' } })
  const rows = () => w.findAll('button.row')
  await vi.waitFor(() => expect(rows()[0]?.text()).toContain('WEB-1'))
  await w.get('[data-value="cores"]').trigger('click')
  expect(rows()[0]!.text()).toContain('host-a & b')
  expect(rows()[0]!.text()).toContain('8.0')
  expect(rows()[2]!.text()).toContain('–')
  await w.get('[data-value="mb"]').trigger('click')
  expect(rows()[0]!.text()).toContain('WEB-1')
  await rows()[0]!.trigger('click')
  await vi.waitFor(() => expect(w.get('h3').text()).toContain('Update the homepage'))
  expect(requests.at(-1)).toEqual({ range: '24h', id: 'WEB-1', machine: 'host-a' })
  expect(rows()[0]!.attributes('aria-pressed')).toBe('true')
  await w.get('[data-value="30d"]').trigger('click')
  await vi.waitFor(() => expect(requests.at(-1)).toEqual({ range: '30d', id: 'WEB-1', machine: 'host-a' }))
  usageHistoryDaysSetting.value = 7
  await vi.waitFor(() => expect(requests.at(-1)).toEqual({ range: '24h', id: 'WEB-1', machine: 'host-a' }))
  expect(w.text()).not.toContain('30 days')
})

it('keeps the previous chart while loading and ignores a task that answers after the newer selection', async () => {
  usageHistoryDaysSetting.value = 7
  const gate = Promise.withResolvers<void>()
  delayedTask = gate.promise
  w = await mountSuspended(UsageHistory, { props: { project: 'DEMO' } })
  await vi.waitFor(() => expect(w.get('h3').text()).toContain('host-a & b'))
  try {
    await w.findAll('button.row')[0]!.trigger('click')
    await vi.waitFor(() => expect(requests.at(-1)).toEqual({ range: '24h', id: 'WEB-1', machine: 'host-a' }))
    expect(w.get('h3').text()).toContain('host-a & b')
    await w.findAll('button.row')[2]!.trigger('click')
    await vi.waitFor(() => expect(w.get('h3').text()).toContain('laptop'))
  } finally { gate.resolve() }
  await flushPromises()
  expect(w.get('h3').text()).toContain('laptop')
  expect(w.get('button.row[aria-pressed="true"]').text()).toContain('laptop')
})

it('retries a failed read, distinguishes no data, then falls back to the first entry for another period', async () => {
  usageHistoryDaysSetting.value = 7
  fail = true
  w = await mountSuspended(UsageHistory, { props: { project: 'NEW' } })
  await vi.waitFor(() => expect(w.text()).toContain('History unavailable'))
  fail = false
  empty = true
  await w.get('[role="alert"] button').trigger('click')
  await vi.waitFor(() => expect(w.text()).toContain('No readings in this period.'))
  empty = false
  await w.get('[data-value="7d"]').trigger('click')
  await vi.waitFor(() => expect(w.get('h3').text()).toContain('WEB-1'))
  expect(requests.at(-1)).toEqual({ range: '7d', id: 'WEB-1', machine: 'host-a' })
})
