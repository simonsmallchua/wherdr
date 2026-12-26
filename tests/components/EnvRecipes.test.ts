import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { envMachine } from '~/composables/useEnvironments'
import EnvRecipes from '~/components/EnvRecipes.vue'

const file = (path: string, text: string) => ({ path, text, mode: '100755', size: 1 })
const view = (r: object) => ({ base: 'main', commit: 'abcdef0123', recipes: [{ name: 'docker', errors: [], hash: 'h1', files: [file('create', 'one\ntwo'), file('list', 'ls')], ...r }] })
afterEach(() => { vi.unstubAllGlobals() })

async function mount(answers: [number, object][], props = {}) {
  const calls: [string, unknown][] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/settings') return new Response(String(init?.body)) // what was sent is saved
    calls.push([url, init?.body && JSON.parse(String(init.body))])
    const [status, body] = answers.shift()!
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }))
  const w = await mountSuspended(EnvRecipes, { props: { project: 'WEB', ...props } })
  const press = async (id: string) => { await w.get(`[data-testid="${id}"]`).trigger('click'); await flushPromises() }
  return { w, calls, press, state: () => w.get('[data-testid="env-state"]').text() }
}

it('reads nothing before it is asked, then shows every file and sends the yes for what it showed', async () => {
  const { w, calls, press, state } = await mount([[200, view({})], [200, view({ approved: 1 })]])
  expect(calls).toEqual([])
  await press('env-read')
  expect(state()).toBe('Needs your approval')
  expect(w.findAll('details[open]').map(d => d.get('pre').text())).toEqual(['one\ntwo', 'ls'])
  await press('env-approve')
  expect(calls[1]).toEqual(['/api/pm/env-approve', { key: 'WEB', name: 'docker', hash: 'h1' }])
  expect(state()).toContain('Approved')
  expect(w.find('[data-testid="env-approve"]').exists()).toBe(false)
})

it('once approved, reads at once and opens only what changed; changed again under the yes, shows it anew', async () => {
  const was = [file('create', 'one'), file('list', 'ls')]
  const { w, press, state } = await mount([[200, view({ was })], [200, []], [400, { error: 'The recipe changed since it was shown', code: 'changed' }], [200, view({ was, hash: 'h2', files: [file('create', 'three'), file('list', 'ls')] })]], { auto: true })
  await flushPromises()
  expect(state()).toBe('Changed since your approval')
  expect(w.findAll('details[open]').map(d => d.attributes('data-file'))).toEqual(['create'])
  expect(w.get('pre .add').text()).toBe('+ two')
  await press('env-approve')
  expect(w.get('[role="alert"]').text()).toContain('changed since it was shown')
  expect([state(), w.get('pre .add').text()]).toEqual(['Changed since your approval', '+ three'])
})

it('holds the lines of a file only while it is open, in one element however many', async () => {
  const { w, press } = await mount([[200, view({ approved: 1, files: [file('create', '\n'.repeat(5000)), file('list', 'ls')] })]])
  await press('env-read')
  expect([w.findAll('details').length, w.findAll('pre').length]).toEqual([2, 0])
  const d = w.get('[data-file="create"]')
  ;(d.element as HTMLDetailsElement).open = true
  await d.trigger('toggle')
  expect([w.findAll('pre').length, d.findAll('pre span').length]).toEqual([1, 1])
  ;(d.element as HTMLDetailsElement).open = false
  await d.trigger('toggle')
  expect(w.findAll('pre').length).toBe(0)
})

it('a base branch not on origin: says where it comes from, leads to its setting, a recipe with errors takes no yes', async () => {
  const { w, press } = await mount([[400, { error: 'The base branch staging is not on origin', code: 'no_base' }], [200, view({ hash: undefined, errors: [{ path: 'list', message: 'missing' }] })]], { inherits: 'Shop' })
  await press('env-read')
  expect(w.get('[role="alert"]').text()).toMatch(/staging is not on origin.*comes from Shop/)
  for (const id of ['env-base', 'env-read']) await press(id)
  expect(w.emitted('base')).toHaveLength(1)
  expect(w.get('[data-testid="env-errors"]').text()).toBe('list: missing')
  expect(w.find('[data-testid="env-approve"]').exists()).toBe(false)
})

it('Check recipe waits for a computer, sends what it showed, and follows it to the end', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    envMachine.value = undefined
    const c = { id: 'ab', recipe: 'docker', machine: '', at: 1, state: 'creating' }
    const { w, calls, press } = await mount([[200, view({ approved: 1 })], [200, [c]], [200, [{ ...c, state: 'destroying', stuck: 'no link', next: 2 }]], [200, [{ ...c, state: 'gone', error: 'create failed', unlimited: ['disk'] }]]])
    const button = () => w.get('[data-testid="env-check"]'), said = () => w.get('[data-testid="env-check-state"]').text()
    await press('env-read')
    expect(button().attributes('disabled')).toBeDefined()
    envMachine.value = ''
    await flushPromises()
    await press('env-check')
    expect(calls.at(-1)).toEqual(['/api/pm/env-check', { key: 'WEB', name: 'docker', hash: 'h1' }])
    expect([said(), button().attributes('disabled') !== undefined]).toEqual([expect.stringContaining('Making an environment'), true])
    await vi.advanceTimersByTimeAsync(2000)
    expect(said()).toMatch(/ab is not removed.*no link/)
    await vi.advanceTimersByTimeAsync(2000)
    expect(said()).toMatch(/Check failed.*Nothing is left there.*create failed.*Not limited by this recipe: disk/)
    expect(button().attributes('disabled')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(4)
  } finally { envMachine.value = undefined; vi.useRealTimers() }
})
