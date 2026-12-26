// herdr-core, Claude: text left unsent in Claude's input box shows in the
// conversation as "Not sent" with Send now / Clear; Claude's queue gets Send now.
import { afterEach, describe, expect, it } from 'vitest'
import { readBody, setResponseStatus } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import ChatView from '~/components/ChatView.vue'
import { connecting, herdrState } from '~/composables/useHerdr'
import type { Pane } from '#shared/types'

// Claude's own queue, set by a test.
let queue: { text: string, ts: string }[] = []
registerEndpoint('/api/chat', () => ({ available: true, token: 'unsent', file: '/tmp/demo/transcript.jsonl', items: [{ role: 'user', text: 'Write the release notes.', ts: '2026-01-01T00:00:00Z' }], queue }))
const calls: Record<string, unknown>[] = []
let started = true
// Set by a test to hold or fail the answer.
let answer: (() => Promise<unknown>) | null = null
registerEndpoint('/api/draft', { method: 'POST', handler: async (event) => {
  calls.push(await readBody(event))
  const r = answer ? await answer() : { ok: true, started }
  if ((r as { code?: string }).code) setResponseStatus(event, 409)
  return r
} })

const base: Pane = { id: 'core:t2', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'idle', title: null, cwd: '/tmp/demo', agentSession: null, coreAddress: 'local/t2' }

async function mount(pane: Pane) {
  herdrState.value = { ok: true, workspaces: [], panes: [pane] }
  const w = await mountSuspended(ChatView, { props: { pane, localQueued: [] } })
  await expect.poll(() => w.find('.chat').text()).toContain('Write the release notes.')
  return w
}

describe('text left unsent in Claude’s input', () => {
  afterEach(() => { queue = []; calls.length = 0; started = true; answer = null; herdrState.value = { ok: false, workspaces: [], panes: [] } })

  it.each([{ queueSendNow: 'Next' }, { draft: { text: 'Left there', lines: 1 } }] as Partial<Pane>[])('while connecting its actions wait for the live state: %o', async (over) => {
    connecting.value = true
    const w = await mount({ ...base, ...over })
    try {
      const buttons = () => w.findAll('.unsent-actions button')
      expect(buttons().length).toBeGreaterThan(0)
      expect(buttons().every(b => b.attributes('disabled') !== undefined)).toBe(true)
      connecting.value = false
      await nextTick()
      expect(buttons().every(b => b.attributes('disabled') === undefined)).toBe(true)
      expect(calls).toHaveLength(0)
    } finally { connecting.value = false; w.unmount() }
  })

  it('shows the text as not sent, and sends or clears it', async () => {
    const w = await mount({ ...base, draft: { text: 'Summarise the README.\nKeep it short.', lines: 2 } })
    try {
      const box = w.find('[data-testid="unsent-input"]')
      expect(box.text()).toContain('Summarise the README.')
      expect(box.find('.unsent-text').text()).toBe('Summarise the README.\nKeep it short.')
      expect(box.text()).toContain('Not sent — still in Claude’s input')
      const [send, clear] = box.findAll('button')
      expect(send!.text()).toContain('Send now')
      expect(clear!.text()).toContain('Clear')
      await clear!.trigger('click')
      await expect.poll(() => calls.length).toBe(1)
      await send!.trigger('click')
      await expect.poll(() => calls.length).toBe(2)
      // Sent, but the screen still shows the text: Clear waits too.
      expect(clear!.attributes('disabled')).toBeDefined()
      expect(calls).toEqual([
        { pane_id: 'core:t2', action: 'clear', text: 'Summarise the README.\nKeep it short.' },
        { pane_id: 'core:t2', action: 'send', text: 'Summarise the README.\nKeep it short.' },
      ])
    } finally { w.unmount() }
  })

  it('still being submitted by the server (a photo becoming an image): on its way, never "Not sent", no actions', async () => {
    const w = await mount({ ...base, sending: true, draft: { text: 'look at this\n~/files/2026-01-01T10-00-00-000Z-a1b2c3.png', lines: 2 } })
    try {
      const box = w.find('[data-testid="unsent-input"]')
      expect(box.find('[data-testid="unsent-sending"]').text()).toBe('Sending… adding the photo')
      expect(box.text()).not.toContain('Not sent')
      expect(box.findAll('button')).toHaveLength(0)
    } finally { w.unmount() }
  })

  it('a multi-line message Claude shows as "[Pasted text #N]": the user’s own text, and the end of the send shows live (WHR-472)', async () => {
    const own = 'Three things to check:\nthe header\nthe menu\nthe list\n/srv/core/files/t2/2026-01-01T10-00-00-000Z-a1b2c3.png'
    const draft = { text: '[Pasted text #12 +3 lines]', lines: 1 }
    const w = await mount({ ...base, sending: true, inputText: own, draft })
    try {
      const box = () => w.find('[data-testid="unsent-input"]')
      expect(box().find('.unsent-text').text()).toBe('Three things to check:\nthe header\nthe menu\nthe list')
      expect(box().find('[data-testid="unsent-sending"]').text()).toBe('Sending… adding the photo')
      // The server gave up: the same field, no longer sending, without leaving the conversation.
      await w.setProps({ pane: { ...base, inputText: own, draft } })
      await expect.poll(() => box().text()).toContain('Not sent — still in Claude’s input')
      expect(box().find('[data-testid="unsent-sending"]').exists()).toBe(false)
      // Still the user's text, not the stand-in.
      expect(box().find('.unsent-text').text()).toBe('Three things to check:\nthe header\nthe menu\nthe list')
    } finally { w.unmount() }
  })

  it('its photos show above the bubble as on a sent message, never as text', async () => {
    const name = '2026-01-01T10-00-00-000Z-a1b2c3.png'
    // Sent by wherdr: the stored photo, also while the field only shows its tag.
    const w = await mount({ ...base, inputText: `look at this\n/srv/core/files/t2/${name}`, draft: { text: '[Image #1]look at this', lines: 1 } })
    try {
      const box = () => w.find('[data-testid="unsent-input"]')
      expect(box().find('.msg-atts img').attributes('src')).toBe(`/uploads/${name}`)
      expect(box().find('.unsent-text').text()).toBe('look at this')
      // Typed on the computer, photos only: one tile each, no text bubble.
      await w.setProps({ pane: { ...base, draft: { text: '[Image #1] [Image #2]', lines: 1 } } })
      await expect.poll(() => box().findAll('.thumb-missing')).toHaveLength(2)
      expect(box().find('.msg-atts img').exists()).toBe(false)
      expect(box().find('.msg-no-text').exists()).toBe(true)
    } finally { w.unmount() }
  })

  it('Send now for Claude’s queue: loading at once, one send, until the queue is taken', async () => {
    let release!: () => void
    answer = () => new Promise(r => { release = () => r({ ok: true }) })
    const w = await mount({ ...base, status: 'working', queueSendNow: true })
    try {
      expect(w.find('[data-testid="unsent-input"]').exists()).toBe(false)
      const btn = () => w.find('[data-testid="queue-send-now"]')
      await btn().trigger('click')
      await btn().trigger('click')
      expect(btn().attributes('disabled')).toBeDefined()
      expect(btn().find('.spin').exists()).toBe(true)
      await expect.poll(() => calls).toEqual([{ pane_id: 'core:t2', action: 'send-queued' }])
      release()
      // Answered, but the screen still shows the queue: still loading.
      await new Promise(r => setTimeout(r, 50))
      expect(btn().attributes('disabled')).toBeDefined()
      await w.setProps({ pane: { ...base, status: 'working' } })
      await expect.poll(() => btn().exists()).toBe(false)
      expect(calls).toHaveLength(1)
    } finally { w.unmount() }
  })

  it('a card note wherdr queued in Claude: its row tagged "From the card" above Send now, never a lone Send now (WHR-550)', async () => {
    queue = [{ text: 'From the card: Applied: Autopilot (off → on)', ts: '2026-01-01T00:01:00Z' }]
    const w = await mount({ ...base, status: 'working', queueSendNow: true })
    try {
      await expect.poll(() => w.find('[data-testid="queued-note"]').exists()).toBe(true)
      const note = w.find('[data-testid="queued-note"]')
      expect(note.find('.msg-wake[data-kind="card"]').text()).toBe('From the card')
      expect(note.text()).toContain('Applied: Autopilot (off → on)')
      expect(note.text()).toContain('sent when it finishes')
      expect(w.find('.msg-pending').exists()).toBe(false)
      expect(w.find('[data-testid="queue-send-now"]').exists()).toBe(true)
    } finally { w.unmount() }
  })

  it('a failed Send now says why under the message and can be tried again', async () => {
    answer = async () => ({ error: 'Claude’s input has changed — check the current screen.', code: 'stale' })
    const w = await mount({ ...base, draft: { text: 'Summarise the README.', lines: 1 } })
    try {
      const send = () => w.find('[data-testid="unsent-input"]').findAll('button')[0]!
      await send().trigger('click')
      await expect.poll(() => w.find('[data-testid="send-error"]').exists()).toBe(true)
      expect(w.find('[data-testid="send-error"]').text()).toBe('Not sent: Claude’s input has changed. Try again')
      expect(send().attributes('disabled')).toBeUndefined()
    } finally { w.unmount() }
  })

  it('nothing without a draft', async () => {
    const w = await mount(base)
    try {
      expect(w.find('[data-testid="unsent-input"]').exists()).toBe(false)
      expect(w.find('[data-testid="queue-send-now"]').exists()).toBe(false)
    } finally { w.unmount() }
  })
})
