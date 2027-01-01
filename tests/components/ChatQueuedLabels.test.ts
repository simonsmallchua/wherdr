// Messages sent while Claude works: "Queued by Claude" while its transcript
// still lists them in its queue; otherwise "Sent" once confirmed, until the
// transcript has them. The rules are decided lower, in
// tests/pendingLabel.test.ts.
import { afterEach, describe, expect, it } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import ChatView from '~/components/ChatView.vue'
import { herdrState } from '~/composables/useHerdr'
import type { ChatItem, ClaudeQueueEntry, Pane } from '#shared/types'

const ONE = 'Add a test for the parser too'
const TWO = 'And update the changelog'
const pane: Pane = { id: 'w1:p7', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'working', title: null, cwd: '/tmp/demo', agentSession: null }
const items: ChatItem[] = [{ role: 'user', text: 'Fix the page title', ts: '2026-01-01T00:00:00Z' }]
let queue: ClaudeQueueEntry[] = []
registerEndpoint('/api/chat', () => ({ available: true, token: `queued-labels-${items.length}`, file: '/tmp/demo/transcript.jsonl', items, queue }))
const sent = [
  { id: 'a', text: ONE, at: Date.now() - 2000, settledAt: Date.now() - 1900 },
  { id: 'b', text: TWO, at: Date.now() - 1000, settledAt: Date.now() - 900 },
]

async function tags(q: ClaudeQueueEntry[], p: Pane, expected: string[], loaders = 0) {
  queue = q
  herdrState.value = { ok: true, workspaces: [], panes: [p] }
  const w = await mountSuspended(ChatView, { props: { pane: p, localQueued: sent } })
  try {
    await expect.poll(() => w.find('.chat').text()).toContain('Fix the page title')
    await expect.poll(() => w.findAll('.queued-list .queued-tag').map(t => t.text())).toEqual(expected)
    expect(w.findAll('.queued-list .queued-tag .spin')).toHaveLength(loaders)
  } finally { w.unmount() }
}

describe('labels of messages sent while Claude works', () => {
  afterEach(() => { herdrState.value = { ok: false, workspaces: [], panes: [] } })

  it('a late paste receipt clears the failed photo even when the transcript has not changed', async () => {
    queue = []
    const at = Date.now()
    const q = { id: 'w-photo', text: `${ONE}\n/x/.cache/herdr-web/uploads/shot.png`, at, state: 'failed' as const, local: true, lost: true }
    items.push({ role: 'user', text: ONE, ts: new Date(at + 100).toISOString(), images: 1 })
    herdrState.value = { ok: true, workspaces: [], panes: [pane] }
    const w = await mountSuspended(ChatView, { props: { pane, localQueued: [q] } })
    try {
      await expect.poll(() => w.findAll('.msg-user-wrap .msg-stamp').length).toBe(2)
      expect(w.find('.queued-tag').text()).toContain('Not confirmed')
      await w.setProps({ pane: { ...pane, unconfirmed: [{ id: q.id, from: at, to: at + 200 }] } })
      expect(w.find('.queued-tag').exists()).toBe(false)
    } finally { items.splice(1); w.unmount() }
  })

  it('still in Claude\'s queue: queued by Claude, not read', async () => {
    await tags([{ text: ONE, ts: '2026-01-01T00:00:01Z' }, { text: TWO, ts: '2026-01-01T00:00:02Z' }], pane,
      ['Queued by Claude · sent when it finishes', 'Queued by Claude · sent when it finishes'])
  })

  it('send answered, Claude idle, not in the transcript yet: sent, without a loader', async () => {
    await tags([], { ...pane, status: 'idle' }, ['Sent', 'Sent'])
  })

  it('shows one bubble from the tap through confirmation, then only the transcript copy', async () => {
    queue = []
    const p = { ...pane, status: 'idle' as const, sending: true, draft: { text: ONE, lines: 1 } }
    herdrState.value = { ok: true, workspaces: [], panes: [p] }
    const w = await mountSuspended(ChatView, { props: { pane: p, localQueued: [{ ...sent[0]!, state: 'sending' as const }] } })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('Fix the page title')
      const bubble = w.find('.queued-list .msg-user-wrap').element
      expect(w.find('.queued-tag').text()).toBe('Sending…')
      expect(w.find('[data-testid="unsent-input"]').exists()).toBe(false)
      await w.setProps({ pane: { ...pane, status: 'idle' }, localQueued: [sent[0]!] })
      expect(w.find('.queued-list .msg-user-wrap').element).toBe(bubble)
      expect(w.find('.queued-tag').text()).toBe('Sent')
      items.push({ role: 'user', text: ONE, ts: new Date().toISOString() })
      await w.setProps({ pane: { ...pane, preview: 'Starting' } })
      await expect.poll(() => w.findAll('.msg-user-wrap .msg-stamp').length).toBe(2)
      expect(w.findAll('.msg-user-wrap')).toHaveLength(2)
      expect(w.find('.queued-tag').exists()).toBe(false)
    } finally { items.splice(1); w.unmount() }
  })
})
