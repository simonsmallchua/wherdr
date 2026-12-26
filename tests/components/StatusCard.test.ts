// The quota card an agent (Alfred) shows in a conversation: each window's
// number says it is what is left, as on Home.
import { expect, it } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import StatusCard from '~/components/StatusCard.vue'

it('says left next to each quota number', async () => {
  const resetsAt = Date.now() + 3600000
  registerEndpoint('/api/quotas', () => ({ claude: { at: Date.now(), five: { used: 22, resetsAt, minutes: 300 }, week: { used: 84, resetsAt, minutes: 10080 } }, codex: null }))
  const w = await mountSuspended(StatusCard, { props: { kind: 'quota', arg: 'claude' } })
  await expect.poll(async () => { await flushPromises(); return w.findAll('.status-bar > :last-child').map(e => e.text()) }).toEqual(['78 % left', '16 % left'])
})
