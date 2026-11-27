import { expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SessionMetadata from '~/components/SessionMetadata.vue'
import type { Pane } from '#shared/types'

const pane: Pane = { id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'omp', name: 'agent', label: null, status: 'idle', title: '', cwd: '/', agentSession: null }

it('shows only available session role and actual model, and updates when they change', async () => {
  const wrapper = await mountSuspended(SessionMetadata, { props: { pane: { ...pane, role: 'worker' } } })
  try {
    expect(wrapper.text()).toBe('')
    await wrapper.setProps({ pane: { ...pane, agentRole: 'scout', model: { id: 'model-a', label: 'Model A' } } })
    expect(wrapper.text()).toContain('Agent role: scout')
    expect(wrapper.text()).toContain('Model: Model A')
    await wrapper.setProps({ pane: { ...pane, model: { id: 'model-b', label: 'Model B' } } })
    expect(wrapper.text()).not.toContain('scout')
    expect(wrapper.text()).toContain('Model: Model B')
    await wrapper.setProps({ pane })
    expect(wrapper.text()).toBe('')
  } finally { wrapper.unmount() }
})
