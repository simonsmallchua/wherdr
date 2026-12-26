// A message that did not wake its agent comes back into the field before it wakes without it.
import { afterEach, expect, it, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { Pane } from '../../shared/types'
import { canWake, wakePane } from '~/composables/useWake'
import { useDraft } from '~/composables/useDraft'

const { fetched } = vi.hoisted(() => ({ fetched: vi.fn() }))
mockNuxtImport('api', () => fetched)
vi.mock('~/composables/useHerdr', async original => ({ ...await original<object>(), api: fetched, toast: vi.fn() }))
afterEach(() => { fetched.mockReset() })

const pane = (more: Partial<Pane>) => ({ id: 'w1:p1', sleeps: true, asleep: 'asleep', status: 'idle', ...more }) as Pane

it('is offered to one that sleeps, did not wake, or waits on its way up, not to one of an earlier version', () => {
  for (const p of [pane({}), pane({ asleep: 'failed' }), pane({ asleep: 'waking', status: 'blocked' })]) expect(canWake(p)).toBe(true)
  for (const p of [undefined, pane({ asleep: undefined }), pane({ sleeps: false }), pane({ asleep: 'waking', status: 'working' })]) expect(canWake(p)).toBe(false)
})

it('puts the kept message back in the field once, then says so', async () => {
  fetched.mockImplementation(async (_url: string, body: { kept?: string }) => body.kept === undefined ? { ok: true, kept: 'one\ntwo' } : { ok: true })
  const draft = useDraft('w1:p1')
  draft.text = ''
  await wakePane(pane({ asleep: 'failed' }))
  expect(draft.text).toBe('one\ntwo')
  expect(fetched.mock.calls).toEqual([['/api/wake', { pane_id: 'w1:p1' }], ['/api/wake', { pane_id: 'w1:p1', kept: 'one\ntwo' }]])
  await wakePane(pane({ asleep: 'failed' }))
  expect(draft.text).toBe('one\ntwo')
  fetched.mockResolvedValue({ ok: true })
  await wakePane(pane({}))
  expect(fetched).toHaveBeenCalledTimes(5)
})
