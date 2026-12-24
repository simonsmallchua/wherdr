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
