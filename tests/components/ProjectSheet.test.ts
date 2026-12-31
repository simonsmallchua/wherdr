import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ProjectSheet from '~/components/ProjectSheet.vue'
import type { Project } from '#shared/pm/project'

const project = { key: 'API', name: 'acme-api', machine: '', path: '~/project', base: 'main', addedAt: 1 } as Project
afterEach(() => { vi.unstubAllGlobals() })

it('closes from the close cross, shown beside the options menu', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ workflow: null, log: [] }), { headers: { 'content-type': 'application/json' } })))
  const w = await mountSuspended(ProjectSheet, { props: { project, tab: 'general' }, global: { stubs: { ProjectMachines: true, ProjectShownIn: true } }, attachTo: document.body })
  try {
    const close = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('.hw-sheet-close')
      expect(el).not.toBeNull()
      return el!
    })
    expect(close.previousElementSibling?.querySelector('.space-menu')).not.toBeNull()
    close.click()
    await vi.waitFor(() => expect(w.emitted('close')).toHaveLength(1))
  } finally { w.unmount() }
})

it('a workspace member chooses for its own wakes, and Default clears its choice', async () => {
  const posts: Record<string, unknown>[] = []
  const member = { ...project, workspace: 'CO', stopWoken: true } as Project
  vi.stubGlobal('fetch', vi.fn(async (_: unknown, init?: RequestInit) => {
    if (init?.body) posts.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({ project: member, workflow: null, log: [] }), { headers: { 'content-type': 'application/json' } })
  }))
  const w = await mountSuspended(ProjectSheet, { props: { project: member, tab: 'autopilot' }, global: { stubs: { ProjectMachines: true, ProjectShownIn: true } }, attachTo: document.body })
  try {
    const picker = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="member-stop-woken"]')
      expect(el).not.toBeNull()
      return el!
    })
    const choices = [...picker.querySelectorAll<HTMLElement>('button, input')]
    expect(choices).toHaveLength(3)
    choices[2]!.click()
    await vi.waitFor(() => expect(posts.some(x => x.stopWoken === false)).toBe(true), { timeout: 4000 })
    choices[0]!.click()
    await vi.waitFor(() => expect(posts.some(x => x.stopWoken === null)).toBe(true), { timeout: 4000 })
  } finally { w.unmount() }
})

// Remove rebuildable folders after: where there is a git repository of its own, saved as a number at the top level.
it.each<[string, Partial<Project>, boolean]>([
  ['a repository', {}, true],
  ['a workspace member', { workspace: 'CO' }, true],
  ['a workspace', { kind: 'workspace' }, false],
  ['a folder without git', { git: false } as Partial<Project>, false],
])('%s: offers to remove rebuildable folders after a delay only with a repository, and saves the delay and Off', async (_what, more, shown) => {
  const posts: Record<string, unknown>[] = [], own = { ...project, ...more } as Project
  vi.stubGlobal('fetch', vi.fn(async (_: unknown, init?: RequestInit) => {
    if (init?.body) posts.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({ project: own, workflow: null, log: [], local: ['main'] }), { headers: { 'content-type': 'application/json' } })
  }))
  const w = await mountSuspended(ProjectSheet, { props: { project: own, tab: 'general' }, global: { stubs: { ProjectMachines: true, ProjectShownIn: true, ProjectFollow: true } }, attachTo: document.body })
  try {
    await vi.waitFor(() => expect(document.querySelector('[data-testid="pm-archive-after"]')).not.toBeNull())
    const picker = () => w.findAllComponents({ name: 'USelect' }).find(s => s.vm.$attrs['data-testid'] === 'pm-rebuildable-cleanup-after')
    expect(!!picker()).toBe(shown)
    if (!shown) return
    for (const days of [7, 0]) {
      picker()!.vm.$emit('update:modelValue', String(days))
      await vi.waitFor(() => expect(posts.at(-1)).toMatchObject({ key: 'API', rebuildableCleanupAfter: days }), { timeout: 4000 })
    }
  } finally { w.unmount() }
})
