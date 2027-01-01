import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { readBody, setResponseStatus } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import PerfSettings from '~/components/PerfSettings.vue'
import type { PerfChange, PerfDest, PerfStatus } from '#shared/perf'

const KEY = 'abcdef'.repeat(5) + 'ef'
const DSN = `https://${KEY}@sentry.example.invalid/42`
let dest: PerfDest = 'off'
let savedDsn = ''
let posts: PerfChange[] = []
const status = (): PerfStatus => ({
  dest, choice: null, logDir: '/data/perf', logDays: 7, logMb: 20,
  sentry: savedDsn ? { host: 'sentry.example.invalid', project: '42', last4: KEY.slice(-4) } : null,
  other: null, last: null, waiting: 0, dropped: 0,
  example: { local: 'LOCAL EXAMPLE', remote: 'REMOTE EXAMPLE' },
})
registerEndpoint('/api/perf', { method: 'GET', handler: () => status() })
registerEndpoint('/api/perf', { method: 'POST', handler: async (e) => {
  const body = await readBody<PerfChange>(e)
  posts.push(body)
  if (body.dsn === 'nonsense') {
    setResponseStatus(e, 400)
    return { error: 'This DSN is not valid.', code: 'bad_dsn' }
  }
  if (body.dsn) savedDsn = body.dsn
  dest = body.dest
  return status()
} })
registerEndpoint('/api/perf/test', { method: 'POST', handler: () => ({ ok: true, sent: '{"name":"test"}' }) })

beforeEach(() => { dest = 'off'; savedDsn = ''; posts = [] })

async function mount() {
  const w = await mountSuspended(PerfSettings)
  await vi.waitFor(() => expect(w.find('[data-value="off"]').exists()).toBe(true))
  return w
}
const pick = async (w: VueWrapper, value: PerfDest) => {
  await w.get(`[data-value="${value}"]`).trigger('click')
  await flushPromises()
}
const checked = (w: VueWrapper) => w.findAll('[data-value]').filter(b => b.attributes('aria-checked') === 'true' || b.attributes('aria-pressed') === 'true' || b.attributes('data-state') === 'on').map(b => b.attributes('data-value'))
const saveDsn = async (w: VueWrapper, dsn: string) => {
  await w.get('input[type="password"]').setValue(dsn)
  await w.get('form').trigger('submit')
  await flushPromises()
}

describe('PerfSettings', () => {
  it('shows Off by default and posts nothing on mount', async () => {
    const w = await mount()
    expect(checked(w)).toEqual(['off'])
    expect(w.find('form').exists()).toBe(false)
    expect(w.find('[data-testid="perf-test"]').exists()).toBe(false)
    expect(w.get('[data-testid="perf-example"]').text()).toBe('LOCAL EXAMPLE')
    expect(posts).toEqual([])
  })

  it('posts nothing for Sentry without a saved DSN until Save, then shows it masked', async () => {
    const w = await mount()
    await pick(w, 'sentry')
    expect(posts).toEqual([])
    expect(w.get('[data-testid="perf-pending"]').text()).toContain('In use meanwhile: Off.')
    await saveDsn(w, DSN)
    await vi.waitFor(() => expect(w.find('[data-testid="perf-saved"]').exists()).toBe(true))
    expect(posts).toEqual([{ dest: 'sentry', dsn: DSN }])
    expect(w.get('[data-testid="perf-saved"]').text()).toContain(`••••••••${KEY.slice(-4)}`)
    expect(w.html()).not.toContain(DSN)
    expect(w.html()).not.toContain(KEY.slice(0, 16))
  })

  it('shows why a DSN is refused and keeps the destination in use', async () => {
    const w = await mount()
    await pick(w, 'sentry')
    await saveDsn(w, 'nonsense')
    await vi.waitFor(() => expect(w.find('[role="alert"]').text()).toBe('This DSN is not valid.'))
    expect(w.get('[data-testid="perf-pending"]').text()).toContain('In use meanwhile: Off.')
    expect(dest).toBe('off')
    await pick(w, 'off')
    expect(checked(w)).toEqual(['off'])
    expect(w.find('form').exists()).toBe(false)
  })

  it('shows the exact text of a test event', async () => {
    dest = 'local'
    const w = await mount()
    await w.get('[data-testid="perf-test"]').trigger('click')
    await vi.waitFor(() => expect(w.find('[data-testid="perf-sent"]').exists()).toBe(true))
    expect(w.get('[data-testid="perf-sent"]').text()).toBe('{"name":"test"}')
  })
})
