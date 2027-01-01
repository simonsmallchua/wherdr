// WHR-618: a task with no screenshots of a step shows its folder's shots/.
import { expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { getQuery } from 'h3'
import UiShowShots from '~/components/UiShowShots.vue'

const reads: string[] = []
registerEndpoint('/api/pm/archived', (e) => {
  reads.push(e.path.split('?')[1] ?? '')
  return { card: { id: getQuery(e).id, plan: [{ id: 'work' }], state: {} } }
})
const gallery = Promise.withResolvers<void>()
registerEndpoint('/api/pm/shots-folder', async (e) => {
  if (getQuery(e).task === 'WEB-4') {
    await gallery.promise
    return { files: ['new.png'], cut: false }
  }
  return { files: ['home.png', 'phone/home.png'], cut: false }
})

it('shows the folder\'s images as a gallery, loaded one by one', async () => {
  const w = await mountSuspended(UiShowShots, { props: { task: 'WEB-3' } })
  await vi.waitFor(() => expect(w.findAll('[data-testid="ui-show-folder"] img')).toHaveLength(2))
  const img = w.findAll('img')[1]!
  expect(img.attributes('src')).toBe('/api/pm/shots-folder?task=WEB-3&file=phone%2Fhome.png')
  expect(img.attributes('loading')).toBe('lazy')
  expect(w.text()).toContain('phone/home.png')
  expect(reads).toEqual(['id=WEB-3'])
  await w.setProps({ task: 'WEB-4' })
  await expect.poll(() => w.text()).toContain('Open WEB-4')
  expect(w.find('img').exists()).toBe(false)
  gallery.resolve()
  await expect.poll(() => w.text()).toContain('new.png')
  w.unmount()
})
