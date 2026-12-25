import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import AgentView from '~/components/AgentView.vue'
import ChatView from '~/components/ChatView.vue'
import { lightboxSet, lightboxSrc } from '~/composables/useUi'
import { conversationNotices, conversationToolActions, eventsOpen, herdrState } from '~/composables/useHerdr'
import type { ChatItem, Pane } from '#shared/types'
import { parseLines } from '../../server/utils/transcripts'
import ompErrors from '../fixtures/omp-errors.jsonl?raw'
import devinAtif from '../fixtures/devin-atif-v1.7-real.json'
import { parseDevin } from '../../server/utils/devinTranscripts'
import { fmtDateTime, fmtTime } from '~/utils/format'
import { messageId } from '#shared/reference'

const pane: Pane = { id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'omp', name: null, label: null, status: 'blocked', title: null, cwd: '/tmp/demo', agentSession: null }
let items: ChatItem[] = []
registerEndpoint('/api/chat', () => ({ available: true, token: 'rendering', file: '/tmp/demo/transcript.jsonl', items }))

describe('conversation rendering', () => {
  afterEach(() => {
    conversationToolActions.value = 'full'
    conversationNotices.value = 'compact'
    eventsOpen.value = false
    lightboxSrc.value = null
    lightboxSet.value = []
    herdrState.value = { ok: false, workspaces: [], panes: [] }
  })

  it('renders the saved Devin checkpoint while the process works on its next turn', async () => {
    const working = { ...pane, agent: 'devin', status: 'working' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [working] }
    items = parseDevin(devinAtif.steps)
    const w = await mountSuspended(ChatView, {
      props: { pane: working, localQueued: [] },
      global: { stubs: { UTooltip: { template: '<slot />' } } },
    })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('all 12 tests pass')
      expect(w.findAll('.msg-user')).toHaveLength(2)
      expect(w.find('.chat').text()).not.toContain('System instructions')
      expect(w.find('.chat').text()).toContain('npm test')
      // The first historical turn is finished; the tail is still working.
      const order = [...w.find('.chat').element.querySelectorAll('.msg-user, .turn-end')]
        .map(el => el.classList.contains('turn-end') ? 'finished' : 'user')
      expect(order).toEqual(['user', 'finished', 'user'])
    } finally { w.unmount() }
  })

  it('folds a PR monitor notice to one line in Compacted, whole in Expanded, whatever Tool actions is', async () => {
    const idle: Pane = { ...pane, status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    const url = 'https://github.com/acme/shop/pull/12'
    items = parseLines([
      { customType: 'pr-monitor', content: `[PR Monitor] [acme/shop#12](${url}) — "Save orders — faster" — MERGED\n- CI: passing (3/3)\n- Monitor stopped: PR merged` },
      { customType: 'irc:incoming', content: '<irc>\nIncoming IRC message from agent `Main` (progress; its reply follows later):\n\nPlease rebase.\nThen run the tests.\n</irc>' },
      { customType: 'advisor', content: '', details: { notes: [{ severity: 'concern', note: 'First finding.' }, { note: 'Second finding.' }] } },
      // DOMPurify on happy-dom drops the first inline node: the link is checked mid-line.
      { customType: 'launch-completion', content: `Preview of [acme/shop#12](${url}) exited.` },
      { customType: 'async-notify', content: '<system-notice>\nBackground job bg_2 (npm run dev) is still running. Its output matched /ready/:\nready on port 3000\n</system-notice>' },
    ].map((d, i) => JSON.stringify({ type: 'custom_message', display: true, timestamp: `2026-01-01T00:00:0${i}Z`, ...d })).join('\n'), 'omp')
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] } })
    try {
      await expect.poll(() => w.findAll('.msg-notice')).toHaveLength(5)
      const notice = (i: number) => w.findAll('.msg-notice')[i]!
      for (const mode of ['none', 'compact', 'full'] as const) {
        conversationToolActions.value = mode
        conversationNotices.value = 'expanded'
        await nextTick()
        expect(notice(0).get('.msg-notice-head').text()).toBe('PR monitor')
        expect(notice(0).get('.msg-notice-body').text()).toContain('CI: passing (3/3)')
        expect(w.find('.msg-notice-line').exists()).toBe(false)

        conversationNotices.value = 'compact'
        await nextTick()
        expect(notice(0).get('.msg-notice-line').text()).toBe('PR monitoracme/shop#12— "Save orders — faster"— MERGED')
        expect(notice(0).get('.msg-notice-state').text()).toBe('— MERGED')
        // The number is outside the part a narrow line shortens.
        expect(notice(0).get('.msg-notice-repo').text()).toBe('acme/shop')
        expect(notice(0).get('.msg-notice-pr').attributes('href')).toBe(url)
        expect(notice(3).get('.msg-notice-first a').attributes('href')).toBe(url)
        expect(notice(0).find('.msg-notice-body').exists()).toBe(false)
        // An agent message shows who wrote and what, not omp's header.
        expect(notice(1).text()).toBe('Agent messageMain: Please rebase.')
        expect(notice(4).text()).toBe('Job outputBackground job bg_2 (npm run dev) is still running. Its output matched /ready/:')
        // Advisor findings are never folded.
        expect(notice(2).text()).toContain('First finding.')
        expect(notice(2).text()).toContain('Second finding.')
      }

      // A link opens its page, it does not unfold the notice.
      await notice(3).get('a').trigger('click')
      expect(notice(3).find('.msg-notice-body').exists()).toBe(false)
      // Selecting the line's text does not open it; a plain click does.
      document.body.append(w.element)
      window.getSelection()!.selectAllChildren(notice(0).get('.msg-notice-first').element)
      await notice(0).get('.msg-notice-line').trigger('click')
      expect(notice(0).find('.msg-notice-body').exists()).toBe(false)
      window.getSelection()!.removeAllRanges()
      await notice(0).get('.msg-notice-line').trigger('click')
      expect(notice(0).get('.msg-notice-toggle').attributes('aria-expanded')).toBe('true')
      expect(notice(0).get('.msg-notice-body').text()).toContain('Monitor stopped: PR merged')
      await notice(0).get('.msg-notice-toggle').trigger('click')
      expect(notice(0).find('.msg-notice-body').exists()).toBe(false)

      // Search reaches the text of a folded notice.
      await w.setProps({ search: true })
      await w.get('.search-bar input').setValue('then run the tests')
      await expect.poll(() => w.get('.search-count').text()).toBe('1/1')
      expect(notice(1).get('.msg-notice-toggle').attributes()).toMatchObject({ 'aria-expanded': 'true', 'aria-label': 'Agent message: Show less' })
      expect(notice(1).get('.msg-notice-toggle').html()).toContain('chevron-up')
      // Show less during a search leaves it folded after.
      await notice(1).get('.msg-notice-toggle').trigger('click')
      await w.get('.search-bar input').setValue('')
      await expect.poll(() => notice(1).get('.msg-notice-toggle').attributes('aria-expanded')).toBe('false')
      expect(notice(1).find('.msg-notice-body').exists()).toBe(false)
    } finally { w.unmount() }
  })

  it.each(['omp', 'claude'] as const)('%s: shows a message sent with hc send as a notice, the user\'s quote of one as theirs', async (kind) => {
    const idle: Pane = { ...pane, agent: kind, status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    const say = (text: string, i: number) => JSON.stringify({ type: kind === 'omp' ? 'message' : 'user', timestamp: `2026-01-01T00:00:0${i}Z`, message: { role: 'user', content: [{ type: 'text', text }] } })
    const photo = '/home/user/.cache/herdr-web/uploads/1700000000000-abcdef.png'
    items = parseLines([
      '<hc from="t7">## Rebase first\n\nThen **run** the tests.</hc>',
      'What is <hc from="t7">this</hc>?',
      `<hc from="host-b/t9">${photo}</hc>`,
    ].map(say).join('\n'), kind)
    items[0]!.sender = { name: 'SHOP-12', role: 'worker' }
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] }, global: { stubs: { UTooltip: { template: '<slot />' } } } })
    try {
      await expect.poll(() => w.findAll('.msg-notice')).toHaveLength(2)
      const notice = (i: number) => w.findAll('.msg-notice')[i]!
      expect(w.findAll('.msg-user').map(b => b.text())).toEqual(['What is <hc from="t7">this</hc>?'])
      expect(notice(0).get('.msg-notice-from').text()).toBe('SHOP-12 worker:')
      expect(notice(0).get('.msg-notice-first').text()).toBe('Rebase first')
      expect(notice(0).get('.msg-stamp').attributes('title')).toBe(fmtDateTime(items[0]!.ts!))
      expect(notice(0).text()).not.toContain('Then run')
      expect(notice(1).get('.msg-notice-from').text()).toBe('host-b/t9:')
      expect(notice(1).get('.msg-notice-first').text()).toBe('Photo')
      // Its time shows the full date, it does not open the message.
      await notice(0).get('.msg-stamp').trigger('click')
      expect(notice(0).find('.msg-notice-body').exists()).toBe(false)
      await notice(0).get('.msg-notice-line').trigger('click')
      expect(notice(0).get('.msg-notice-body').text()).toContain('Then run the tests.')
      expect(notice(0).get('.msg-notice-from').text()).toBe('SHOP-12 worker')

      conversationNotices.value = 'expanded'
      await nextTick()
      expect(notice(0).get('.msg-notice-head').text()).toContain('SHOP-12 worker')
      expect(notice(0).find('.msg-notice-body strong').exists()).toBe(true)
      expect(notice(1).findAll('.msg-atts img')).toHaveLength(1)
    } finally { w.unmount() }
  })

  it('shows a long agent message whole in Expanded, with Copy and Reply once open', async () => {
    const idle: Pane = { ...pane, id: 'w1:p7', status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    const text = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`).join('\n')
    items = [{ role: 'notice', name: 'hc', from: 't7', text, ts: '2026-01-01T00:00:00Z' }]
    const draft = useDraft(idle.id)
    draft.text = ''
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] }, attachTo: document.body, global: { stubs: { UTooltip: { template: '<slot />' } } } })
    try {
      await expect.poll(() => w.findAll('.msg-notice')).toHaveLength(1)
      const notice = () => w.get('.msg-notice')
      expect(notice().find('.msg-reply').exists()).toBe(false)
      await notice().get('.msg-notice-line').trigger('click')
      expect(notice().find('[aria-label="Copy message"]').exists()).toBe(true)
      await notice().get('.msg-reply').trigger('click')
      expect(draft.text).toContain('Line 1')
      // The quote names it, so a tap on it leads back.
      expect(draft.text).toContain(messageId(items[0]!))

      conversationNotices.value = 'expanded'
      await nextTick()
      expect(notice().classes()).not.toContain('long')
      expect(notice().find('.msg-shell-more').exists()).toBe(false)
      expect(notice().find('.msg-reply').exists()).toBe(true)
    } finally { w.unmount(); draft.text = '' }
  })

  it('keeps an agent message\'s full date inside a phone, its time a full touch target', () => {
    // The styles that make it so (the test DOM does no layout).
    const css = readFileSync(resolve(__dirname, '../../app/assets/css/main.css'), 'utf8')
    expect(/^\.msg-notice \.msg-stamp \{([^}]*)\}/m.exec(css)?.[1]).toMatch(/white-space: normal/)
    expect(/^ {2}\.msg-notice \.msg-stamp \{([^}]*)\}/m.exec(css)?.[1]).toMatch(/min-width: 44px; max-width: \d+%; min-height: 44px/)
  })

  it('ends the turn before the new day when another agent\'s message starts it', async () => {
    const idle: Pane = { ...pane, status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'user', text: 'Go', ts: new Date(2026, 0, 1, 23, 50).toISOString() },
      { role: 'assistant', text: 'Done.', ts: new Date(2026, 0, 1, 23, 55).toISOString() },
      { role: 'notice', name: 'hc', from: 't7', text: 'Next', ts: new Date(2026, 0, 2, 0, 5).toISOString() },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] }, global: { stubs: { UTooltip: { template: '<slot />' } } } })
    try {
      await expect.poll(() => w.findAll('.msg-notice')).toHaveLength(1)
      const order = [...w.element.querySelectorAll('.turn-end, .day-sep, .msg-notice')].map(e => e.classList[0])
      expect(order).toEqual(['turn-end', 'day-sep', 'msg-notice'])
    } finally { w.unmount() }
  })

  it('keeps a pending action live in Full and preserves its approval controls in None', async () => {
    const waiting: Pane = {
      ...pane,
      prompt: { question: 'Allow this command?', cursor: 0, options: [{ label: 'Allow', hint: null }, { label: 'Deny', hint: null }] },
    }
    eventsOpen.value = true
    herdrState.value = { ok: true, workspaces: [], panes: [waiting] }
    items = [
      { role: 'user', text: 'Check the build folder.', ts: '2026-01-01T00:00:00Z' },
      // Pending omp calls already carry their console view before any tool result.
      { role: 'tool', text: 'ls build', name: 'Bash', ts: '2026-01-01T00:00:01Z', omp: { title: 'Bash', target: 'ls build', intent: 'Checking the build folder' } },
    ]
    const w = await mountSuspended(AgentView, { props: { paneId: waiting.id, embedded: true, selectedMode: 'chat' } })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('Check the build folder.')
      const message = w.find('.msg-user .msg-fold')
      expect(message.element.textContent).toBe('Check the build folder.')
      expect(message.isVisible()).toBe(true)
      expect(w.find('.tools.omp-console.live').isVisible()).toBe(true)
      expect(w.find('.omp-console .omp-tool-cmd').text()).toBe('ls build')
      expect(w.findAll('.turn-end')).toHaveLength(0)

      conversationToolActions.value = 'compact'
      await nextTick()
      expect(w.get('[data-testid="tool-summary"]').text()).toMatch(/^omp\s*1 actions\s*Command$/)
      expect(w.find('.tools.omp-console.live').exists()).toBe(true)
      expect(w.find('.omp-tool').exists()).toBe(false)

      conversationToolActions.value = 'none'
      await nextTick()
      expect(w.find('.tools').exists()).toBe(false)
      expect(w.findAll('.turn-end')).toHaveLength(0)
      expect(w.get('.choices-q').text()).toBe('Allow this command?')
      expect(w.findAll('.choices-list button .l').map(x => x.text())).toEqual(['Allow', 'Deny'])
      expect(w.get('.choices-list button').isVisible()).toBe(true)
      expect(w.get('.choices-list button').attributes('disabled')).toBeUndefined()
    } finally { w.unmount() }
  })

  it('keeps one OMP preview through Full folding, Compact disclosure, and None', async () => {
    const idle = { ...pane, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'tool', text: '', ts: '2026-01-01T00:00:00Z', ref: 'image-line', images: 1, toolPending: false, omp: { title: 'Read', target: 'login.png' } },
      { role: 'tool', text: '', ts: '2026-01-01T00:00:01Z', toolPending: true, omp: { title: 'Bash', target: 'ls' } },
      ...['git status', 'npm test'].map((target, i): ChatItem => ({ role: 'tool', text: '', ts: `2026-01-01T00:00:0${i + 2}Z`, toolPending: false, omp: { title: 'Bash', target, out: 'ok' } })),
      { role: 'assistant', text: 'The login button is clipped.', ts: '2026-01-01T00:00:04Z' },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('The login button is clipped.')
      const consoleBlock = w.find('.omp-console')
      expect(consoleBlock.find('.omp-console-more').isVisible()).toBe(true)
      expect(consoleBlock.findAll('.omp-tool')).toHaveLength(3)
      expect(consoleBlock.text()).not.toContain('read login.png')
      const thumbs = consoleBlock.findAll('.tool-thumbs .msg-img')
      expect(thumbs).toHaveLength(1)
      const src = thumbs[0]!.attributes('src')!
      expect(src).toMatch(/^\/api\/chat\/image\?pane=/)
      await thumbs[0]!.trigger('click')
      expect(lightboxSrc.value).toBe(src)
      expect(lightboxSet.value).toEqual([src])

      await consoleBlock.get('.omp-console-more').trigger('click')
      expect(consoleBlock.findAll('.omp-tool')).toHaveLength(4)

      conversationToolActions.value = 'compact'
      await nextTick()
      const summary = w.get('[data-testid="tool-summary"]')
      expect(summary.text()).toMatch(/^omp\s*4 actions/)
      expect(summary.attributes('aria-expanded')).toBe('false')
      expect(w.findAll('.omp-console')).toHaveLength(1)
      expect(w.find('.omp-tool').exists()).toBe(false)
      expect(w.findAll('.tool-thumbs .msg-img')).toHaveLength(1)

      await summary.trigger('click')
      expect(summary.attributes('aria-expanded')).toBe('true')
      expect(w.findAll('.omp-tool')).toHaveLength(4)
      expect(w.find('.omp-console-more').exists()).toBe(false)
      expect(w.findAll('.tool-thumbs .msg-img')).toHaveLength(1)

      await summary.trigger('click')
      conversationToolActions.value = 'full'
      await nextTick()
      expect(w.get('.omp-console-more').attributes('aria-expanded')).toBe('true')
      expect(w.findAll('.tool-thumbs .msg-img')).toHaveLength(1)

      conversationToolActions.value = 'none'
      await nextTick()
      expect(w.find('.tools').exists()).toBe(false)
      const preview = w.findAll('.tool-thumbs .msg-img')
      expect(preview).toHaveLength(1)
      expect(preview[0]!.attributes('src')).toBe(src)
    } finally { w.unmount() }
  })

  it('counts only finished OMP calls and names the unfinished call even after a later result arrives', async () => {
    const target = 'draft.txt'
    const active: Pane = { ...pane, status: 'working', ompActivity: { step: `Read ${target}`, since: null } }
    herdrState.value = { ok: true, workspaces: [], panes: [active] }
    conversationToolActions.value = 'compact'
    const read: ChatItem = { role: 'tool', name: 'Read', text: target, ts: '2026-01-01T00:00:02Z', toolPending: true, omp: { title: 'Read', target } }
    const bash: ChatItem = { role: 'tool', name: 'Bash', text: 'pwd', ts: '2026-01-01T00:00:02Z', toolPending: false, omp: { title: 'Bash', target: 'pwd' } }
    items = [
      { role: 'user', text: 'Check the draft.', ts: '2026-01-01T00:00:00Z' },
      { role: 'notice', name: 'error', error: true, text: 'The provider did not respond.', ts: '2026-01-01T00:00:01Z' },
      read,
      bash,
    ]
    const w = await mountSuspended(ChatView, {
      props: { pane: active, localQueued: [] },
      global: { stubs: { UTooltip: { template: '<slot />' } } },
    })
    try {
      const summary = () => w.get('[data-testid="tool-summary"]')
      await expect.poll(() => w.find('[data-testid="tool-summary"]').exists()).toBe(true)
      expect(summary().text()).toMatch(/^omp\s*2 actions\s*Read$/)
      expect(summary().attributes('aria-expanded')).toBe('false')
      expect(w.get('.chat-status').text()).toContain('OMP is working…')
      expect(w.get('.msg-error-text').text()).toBe('The provider did not respond.')
      expect(w.find('.chat').text()).not.toContain(target)

      items = [
        ...items.slice(0, -2),
        { ...read, toolPending: false, error: true, omp: { title: 'Read', target, out: 'File not found.' } },
        bash,
      ]
      const finishing = { ...active, preview: 'Handling the result' }
      herdrState.value = { ok: true, workspaces: [], panes: [finishing] }
      await w.setProps({ pane: finishing })
      await expect.poll(() => summary().text()).toMatch(/^omp\s*2 actions\s*Tool failed$/)
      expect(w.get('.omp-console').classes()).not.toContain('live')
      expect(w.get('.chat-status').text()).toContain('OMP is working…')
      expect(summary().attributes('aria-expanded')).toBe('false')
      expect(w.find('.omp-tool').exists()).toBe(false)
      expect(w.findAll('.msg-error')).toHaveLength(1)
      expect(w.find('.chat').text()).not.toContain('File not found.')

      await summary().trigger('click')
      expect(w.get('.omp-tool.err .omp-tool-cmd').text()).toBe(`read ${target}`)
      expect(w.find('.omp-tool-out').exists()).toBe(false)
      await w.get('.omp-tool.err .omp-tool-head').trigger('click')
      expect(w.get('.omp-tool-out pre').text()).toBe('File not found.')
    } finally { w.unmount() }
  })

  it('shows a collapsed OMP group as one disclosure header with its total time', async () => {
    const idle = { ...pane, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    conversationToolActions.value = 'compact'
    const call = (second: number, target: string, ms: number): ChatItem => ({
      role: 'tool', name: 'Bash', text: target, toolPending: false, ts: `2026-01-01T00:00:0${second}Z`,
      omp: { title: 'Bash', target, ms, out: 'ok' },
    })
    items = [call(0, 'du -sh build', 50), call(1, 'du -sh src', 40), call(2, 'du -sh docs', 40)]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] } })
    try {
      await expect.poll(() => w.findAll('.omp-console')).toHaveLength(1)
      const head = w.get('[data-testid="tool-summary"]')
      expect(w.findAll('[data-testid="tool-summary"]')).toHaveLength(1)
      expect(w.findAll('.omp-console-head')).toHaveLength(1)
      expect(w.text()).not.toContain('tools used')
      expect(head.element.tagName).toBe('BUTTON')
      expect(head.text()).toMatch(/^omp\s*3 actions\s*Σ 0\.13s$/)
      expect(head.attributes('aria-expanded')).toBe('false')
      expect(w.find('.omp-tool').exists()).toBe(false)
      expect(w.text()).not.toContain('du -sh')

      await head.trigger('click')
      expect(head.attributes('aria-expanded')).toBe('true')
      expect(w.findAll('.omp-tool')).toHaveLength(3)
      expect(w.findAll('.omp-console-head')).toHaveLength(1)

      await head.trigger('click')
      expect(head.attributes('aria-expanded')).toBe('false')
      expect(w.find('.omp-tool').exists()).toBe(false)
    } finally { w.unmount() }
  })

  it('keeps the earlier Codex call current until its own result arrives', async () => {
    const active: Pane = { ...pane, agent: 'codex', status: 'working' }
    herdrState.value = { ok: true, workspaces: [], panes: [active] }
    conversationToolActions.value = 'compact'
    const response = (second: number, payload: object) => JSON.stringify({ type: 'response_item', timestamp: `2026-01-01T00:00:0${second}Z`, payload })
    const lines = [
      response(0, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Check the draft.' }] }),
      response(1, { type: 'function_call', name: 'read_file', call_id: 'read', arguments: '{"path":"draft.txt"}' }),
      response(2, { type: 'function_call', name: 'grep_search', call_id: 'grep', arguments: '{"pattern":"theme"}' }),
      response(3, { type: 'function_call_output', call_id: 'grep', output: 'One match.' }),
    ]
    items = parseLines(lines.join('\n'), 'codex')
    const w = await mountSuspended(ChatView, { props: { pane: active, localQueued: [] } })
    try {
      const summary = () => w.get('[data-testid="tool-summary"]')
      await expect.poll(() => w.find('[data-testid="tool-summary"]').exists()).toBe(true)
      expect(summary().text()).toMatch(/^Read\s*· 1 tool used$/)
      expect(summary().get('.tool-leading').classes()).toContain('spin')

      lines.push(response(4, { type: 'function_call_output', call_id: 'read', output: 'Theme: dark.' }))
      items = parseLines(lines.join('\n'), 'codex')
      const finishing = { ...active, preview: 'Reviewing the draft' }
      herdrState.value = { ok: true, workspaces: [], panes: [finishing] }
      await w.setProps({ pane: finishing })
      await expect.poll(() => summary().text()).toBe('2 tools used')
      expect(summary().get('.tool-leading').classes()).not.toContain('spin')
      expect(summary().attributes('aria-expanded')).toBe('false')
      expect(w.get('.chat').text()).not.toContain('draft.txt')
    } finally { w.unmount() }
  })

  it('keeps user commands, replies, job notifications, and working status in None', async () => {
    const command = 'printf agent-only'
    const active: Pane = { ...pane, status: 'working', ompActivity: { step: command, since: null } }
    herdrState.value = { ok: true, workspaces: [], panes: [active] }
    items = [
      { role: 'bash', text: 'printf user-only', out: 'user-only', ts: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Checking now.', ts: '2026-01-01T00:00:01Z' },
      { role: 'job', text: '', job: { tool: 'bash', id: 'bg_demo', out: 'Background output.' }, ts: '2026-01-01T00:00:02Z' },
      { role: 'tool', name: 'Bash', text: command, ts: '2026-01-01T00:00:03Z', omp: { title: 'Bash', target: command, out: 'Agent-only output.' } },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: active, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.omp-job').exists()).toBe(true)
      expect(w.get('.chat-status').text()).toContain(command)
      await w.get('.omp-job-head').trigger('click')
      await w.get('.omp-run .omp-tool-head').trigger('click')
      expect(w.get('.omp-job pre').text()).toBe('Background output.')

      conversationToolActions.value = 'none'
      await nextTick()
      expect(w.get('.chat-status').text()).toContain('OMP is working…')
      expect(w.get('.omp-run pre').text()).toBe('user-only')
      expect(w.get('.omp-run .omp-tool-cmd').text()).toBe('printf user-only')
      expect(w.get('.msg-ai').text()).toContain('Checking now.')
      expect(w.get('.omp-job-head').text()).toContain('Background job completed')
      expect(w.get('.omp-job-head').attributes('aria-expanded')).toBeUndefined()
      expect(w.find('.tools:not(.omp-run)').exists()).toBe(false)
      expect(w.find('.chat').text()).not.toMatch(/printf agent-only|Agent-only output|Background output/)
    } finally { w.unmount() }
  })

  it('summarizes each contiguous Claude group with one disclosure and no duplicate preview', async () => {
    const idle: Pane = { ...pane, agent: 'claude', status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'tool', name: 'Read', text: 'draft.png', ref: 'image-line', images: 1, ts: '2026-01-01T00:00:00Z', toolPending: false },
      ...['first.txt', 'second.txt', 'third.txt'].map((text, i): ChatItem => ({ role: 'tool', name: 'Read', text, ts: `2026-01-01T00:00:0${i + 1}Z`, toolPending: false })),
      { role: 'assistant', text: 'Draft inspected.', ts: '2026-01-01T00:00:04Z' },
      { role: 'tool', name: 'Read', text: 'other.txt', ts: '2026-01-01T00:00:05Z', toolPending: false },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.tool.group .tool-trigger').exists()).toBe(true)
      expect(w.get('.tool.group .tool-trigger').attributes('aria-expanded')).toBe('false')
      expect(w.findAll('.tool-thumbs .msg-img')).toHaveLength(1)

      conversationToolActions.value = 'compact'
      await nextTick()
      const summaries = w.findAll('[data-testid="tool-summary"]')
      expect(summaries.map(x => x.text())).toEqual(['4 tools used', '1 tool used'])
      expect(w.find('.chat').text()).not.toMatch(/draft\.png|third\.txt|other\.txt/)
      expect(w.findAll('.tool-thumbs .msg-img')).toHaveLength(1)

      await summaries[0]!.trigger('click')
      expect(summaries[0]!.attributes('aria-expanded')).toBe('true')
      expect(summaries[1]!.attributes('aria-expanded')).toBe('false')
      expect(w.findAll('.tool-suffix').map(x => x.text())).toEqual(['draft.png', 'first.txt', 'second.txt', 'third.txt'])
      expect(w.findAll('.tool-thumbs .msg-img')).toHaveLength(1)

      conversationToolActions.value = 'full'
      await nextTick()
      expect(w.get('.tool.group .tool-trigger').attributes('aria-expanded')).toBe('false')
      await w.get('.tool.group .tool-trigger').trigger('click')
      expect(w.get('.tool.group .tool-trigger').attributes('aria-expanded')).toBe('true')
      expect(w.findAll('.tool-thumbs .msg-img')).toHaveLength(1)

      conversationToolActions.value = 'none'
      await nextTick()
      expect(w.find('.tools').exists()).toBe(false)
      expect(w.findAll('.tool-thumbs .msg-img')).toHaveLength(1)
      expect(w.get('.msg-ai').text()).toContain('Draft inspected.')
    } finally { w.unmount() }
  })

  it('steps through Claude tool and reply matches without changing any disclosures', async () => {
    const idle: Pane = { ...pane, agent: 'claude', status: 'idle' }
    const filename = 'color-mode.ts'
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      ...[`drafts/${filename}`, 'notes.md', 'index.ts', `src/${filename}`].map((text, i): ChatItem => ({ role: 'tool', name: 'Read', text, ts: `2026-01-01T00:00:0${i}Z`, toolPending: false })),
      { role: 'assistant', text: `Check \`${filename}\` again.`, ts: '2026-01-01T00:00:04Z' },
      { role: 'tool', name: 'Read', text: `examples/${filename}`, ts: '2026-01-01T00:00:05Z', toolPending: false },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.msg-ai').exists()).toBe(true)
      const count = () => w.get('.search-count').text()
      const searchAndStep = async () => {
        await w.setProps({ search: true })
        await w.get('.search-bar input').setValue(filename)
        await expect.poll(count).toBe('4/4')
        for (const position of ['3/4', '2/4', '1/4', '4/4']) {
          await w.get('button[aria-label="Previous"]').trigger('click')
          expect(count()).toBe(position)
        }
        await w.get('button[aria-label="Next"]').trigger('click')
        expect(count()).toBe('1/4')
      }

      await searchAndStep()
      const full = w.get('.tool.group .tool-trigger')
      expect(full.attributes('aria-expanded')).toBe('false')
      await full.trigger('click')
      expect(full.attributes('aria-expanded')).toBe('true')
      expect(count()).toBe('1/4') // Full's last-action preview doesn't add a second hit.

      conversationToolActions.value = 'compact'
      await nextTick()
      expect(count()).toBe('1/4')
      await w.setProps({ search: false })
      await searchAndStep()
      expect(w.findAll('[data-testid="tool-summary"]').map(s => s.attributes('aria-expanded'))).toEqual(['false', 'false'])
      expect(w.get('.chat').text()).not.toContain(`src/${filename}`)

      conversationToolActions.value = 'none'
      await nextTick()
      expect(count()).toBe('1/4')
      await w.setProps({ search: false })
      await searchAndStep()
      expect(w.find('.tools').exists()).toBe(false)
      expect(w.get('.chat').text()).not.toMatch(/(?:drafts|src|examples)\/color-mode\.ts/)
      expect(w.get('.msg-ai').text()).toContain(filename)
    } finally { w.unmount() }
  })

  it('finds OMP target and output text in None without counting its raw path twice', async () => {
    const idle: Pane = { ...pane, status: 'idle' }
    const target = 'build-notes.txt', path = `/tmp/demo/${target}`
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    conversationToolActions.value = 'none'
    items = [
      { role: 'tool', name: 'Read', text: path, ts: '2026-01-01T00:00:00Z', toolPending: false, omp: { title: 'Read', target } },
      { role: 'tool', name: 'Bash', text: 'ls', ts: '2026-01-01T00:00:00Z', toolPending: false, omp: { title: 'Bash', target: 'ls', out: target } },
      { role: 'assistant', text: 'Done.', ts: '2026-01-01T00:00:01Z' },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [], search: true } })
    try {
      await expect.poll(() => w.find('.msg-ai').exists()).toBe(true)
      const input = w.get('.search-bar input')
      await input.setValue(target)
      await expect.poll(() => w.get('.search-count').text()).toBe('2/2')
      await input.setValue(path)
      await expect.poll(() => w.get('.search-count').text()).toBe('1/1')
      expect(w.get('.chat').text()).not.toContain(target)
    } finally { w.unmount() }
  })

  it('finds background job output once without opening or losing the notification', async () => {
    const idle = { ...pane, status: 'idle' as const }
    const output = 'artifact accepted'
    const wall = '0.71s'
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'job', text: '', job: { tool: 'bash', id: 'bg_artifact', out: output }, ms: 710, ts: '2026-01-01T00:00:00Z' },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [], search: true } })
    try {
      await expect.poll(() => w.find('.omp-job').exists()).toBe(true)
      const input = w.get('.search-bar input')
      const count = () => w.get('.search-count').text()
      const head = w.get('.omp-job-head')
      await input.setValue(output)
      await expect.poll(count).toBe('1/1')
      expect(head.attributes('aria-expanded')).toBe('false')
      expect(w.find('.omp-job pre').exists()).toBe(false)

      await head.trigger('click')
      expect(w.get('.omp-job pre').text()).toBe(output)
      expect(count()).toBe('1/1')
      await input.setValue('artifact')
      await expect.poll(count).toBe('2/2') // Job ID and output are separate fields.
      await input.setValue('Output')
      await expect.poll(count).toBe('1/1')

      conversationToolActions.value = 'compact'
      await nextTick()
      expect(w.get('.omp-job pre').text()).toBe(output)
      expect(count()).toBe('1/1')
      await head.trigger('click')
      expect(w.find('.omp-job pre').exists()).toBe(false)
      expect(count()).toBe('no results') // The output label only matches while visible.
      await input.setValue(output)
      await expect.poll(count).toBe('1/1')
      await head.trigger('click')
      expect(w.get('.omp-job pre').text()).toBe(output)

      conversationToolActions.value = 'none'
      await nextTick()
      expect(w.get('.chat').text()).not.toContain(output)
      expect(head.attributes('aria-expanded')).toBeUndefined()
      expect(count()).toBe('1/1')
      await input.setValue('artifact')
      await expect.poll(count).toBe('2/2')

      conversationToolActions.value = 'full'
      await nextTick()
      expect(head.attributes('aria-expanded')).toBe('true')
      expect(head.get('.omp-job-wall').text()).toBe(wall)
      expect(w.get('.omp-job .omp-tool-out-right').text()).toBe(`wall ${wall}`)
      await input.setValue(wall)
      await expect.poll(count).toBe('1/1')

      conversationToolActions.value = 'compact'
      await nextTick()
      expect(head.attributes('aria-expanded')).toBe('true')
      expect(count()).toBe('1/1')

      conversationToolActions.value = 'none'
      await nextTick()
      expect(head.get('.omp-job-wall').text()).toBe(wall)
      expect(w.find('.omp-job .omp-tool-out-right').exists()).toBe(false)
      expect(count()).toBe('1/1')
    } finally { w.unmount() }
  })

  it('finds recorded OMP wall time and a matching group sum without counting repeats', async () => {
    const idle = { ...pane, status: 'idle' as const }
    const wall = '0.71s'
    const call = (second: number, target: string, ms: number): ChatItem => ({
      role: 'tool', name: 'Bash', text: target, toolPending: false, ts: `2026-01-01T00:00:0${second}Z`,
      omp: { title: 'Bash', target, ms, out: 'Usage report ready.' },
    })
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      call(0, 'du -sh build', 710),
      { role: 'assistant', text: 'Checking one more thing.', ts: '2026-01-01T00:00:01Z' },
      call(2, 'du -sh src', 320),
      call(3, 'du -sh docs', 390),
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [], search: true } })
    try {
      await expect.poll(() => w.findAll('.omp-console')).toHaveLength(2)
      const count = () => w.get('.search-count').text()
      expect(w.findAll('.omp-console-total').map(total => total.text())).toEqual([`Σ ${wall}`, `Σ ${wall}`])
      expect(w.get('.omp-tool-wall').text()).toBe(wall)
      await w.get('.search-bar input').setValue(wall)
      await expect.poll(count).toBe('2/2')
      await w.get('button[aria-label="Previous"]').trigger('click')
      expect(count()).toBe('1/2')
      await w.get('.omp-tool-head').trigger('click')
      expect(w.get('.omp-tool-out-right').text()).toBe(wall)
      expect(count()).toBe('1/2')

      conversationToolActions.value = 'compact'
      await nextTick()
      expect(w.find('.omp-tool-wall').exists()).toBe(false)
      expect(count()).toBe('1/2')
      await w.get('[data-testid="tool-summary"]').trigger('click')
      expect(w.get('.omp-tool-wall').text()).toBe(wall)
      expect(count()).toBe('1/2')

      conversationToolActions.value = 'none'
      await nextTick()
      expect(w.get('.chat').text()).not.toContain(wall)
      expect(count()).toBe('1/2')
      conversationToolActions.value = 'full'
      await nextTick()
      expect(count()).toBe('1/2')
    } finally { w.unmount() }
  })

  it('opens the full output of a local "/" command from its one-line summary', async () => {
    const idle = { ...pane, agent: 'claude' as const, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'cmd', text: '/context → claude-opus · 45k/200k tokens (22%)', ts: '2026-01-01T00:00:00Z', out: 'Context Usage\nclaude-opus · 45k/200k tokens (22%)\nSystem prompt: 3k tokens\nMessages: 40k tokens' },
      { role: 'cmd', text: '/cost → Total cost: $0.12', ts: '2026-01-01T00:00:01Z' },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('/cost → Total cost: $0.12')
      // Nothing more to say: a plain line, not a button.
      expect(w.findAll('div.msg-system').map(x => x.text())).toContain('/cost → Total cost: $0.12')
      const line = w.find('.msg-cmd button.msg-system')
      expect(line.text()).toContain('/context')
      expect(line.attributes('aria-expanded')).toBe('false')
      expect(w.find('.msg-cmd pre').exists()).toBe(false)
      await line.trigger('click')
      expect(line.attributes('aria-expanded')).toBe('true')
      expect(w.find('.msg-cmd pre').text()).toBe('Context Usage\nclaude-opus · 45k/200k tokens (22%)\nSystem prompt: 3k tokens\nMessages: 40k tokens')
      await line.trigger('click')
      expect(w.find('.msg-cmd pre').exists()).toBe(false)
    } finally { w.unmount() }
  })
  it('keeps a scheduled prompt folded while rendering its Markdown on demand', async () => {
    const idle = { ...pane, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'notice', name: 'scheduled', text: '**Check deployment**', ts: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Deployment is green.', ts: '2026-01-01T00:00:01Z' },
    ]
    const w = await mountSuspended(ChatView, {
      props: { pane: idle, localQueued: [] },
      global: { stubs: { UTooltip: { template: '<slot />' } } },
    })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('Deployment is green.')
      const notice = w.find('.msg-notice.scheduled')
      expect(notice.classes()).toContain('long')
      expect(notice.classes()).not.toContain('open')
      expect(notice.find('.msg-notice-body strong').text()).toBe('Check deployment')
      expect(w.findAll('.msg-user-wrap')).toHaveLength(0)
      const toggle = notice.find('button.msg-shell-more')
      expect(toggle.attributes('aria-expanded')).toBe('false')
      await toggle.trigger('click')
      expect(toggle.attributes('aria-expanded')).toBe('true')
      expect(notice.classes()).toContain('open')
    } finally { w.unmount() }
  })

  it('shows omp errors between the check-ins and actions, each once, in plain text', async () => {
    const idle = { ...pane, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    // The conversation as the server reads it from omp's session file.
    items = parseLines(ompErrors, 'omp', 0, '/home/user')
    const w = await mountSuspended(ChatView, {
      props: { pane: idle, localQueued: [] },
      global: { stubs: { UTooltip: { template: '<slot />' } } },
    })
    try {
      await expect.poll(() => w.findAll('.msg-error').length).toBe(4)
      const errors = w.findAll('.msg-error')
      expect(errors.map(e => e.find('.msg-notice-head').text())).toEqual(['Error', 'Error', 'Error', 'Error'])
      const texts = errors.map(e => e.find('.msg-error-text').text())
      expect(texts[0]).toContain('You have reached your specified API usage limits.')
      expect(texts[1]).toContain('rate_limit_error')
      expect(texts[2]).toBe('Retry budget exhausted after 2 retries: Anthropic stream stalled while waiting for the next event')
      expect(texts[3]).toContain('Your credit balance is too low to access the Anthropic API.')
      // Raw provider JSON stays as written (no Markdown).
      expect(errors[0]!.find('.msg-error-text').element.textContent).toMatch(/^400 \{"type":"error"/)
      // Check-ins and actions are still there, around the errors.
      expect(w.findAll('.msg-user')).toHaveLength(5)
      expect(w.find('.omp-console .omp-tool-cmd').text()).toBe('tools/tasks.sh list')
      expect(w.find('.msg-ai').text()).toContain('Checking the board.')
      expect(w.findAll('.msg-system').map(s => s.text())).toEqual(expect.arrayContaining(['Retried after an error', 'Interrupted']))
      // Order: each error right after the check-in that hit it.
      const order = [...w.find('.chat').element.querySelectorAll('.msg-user, .msg-error')].map(el => el.classList.contains('msg-error') ? 'E' : 'A')
      expect(order.join('')).toBe('AEAEAEAAE')
    } finally { w.unmount() }
  })

  it('shows the time under agent replies, with the day for an earlier one', async () => {
    const idle = { ...pane, agent: 'claude' as const, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    const y = new Date()
    y.setDate(y.getDate() - 1)
    y.setHours(21, 39, 0, 0)
    const now = new Date().toISOString()
    items = [
      { role: 'user', text: 'Is the build green?', ts: y.toISOString() },
      { role: 'assistant', text: 'Checking.', ts: y.toISOString() },
      { role: 'assistant', text: 'Yes, all green.', ts: y.toISOString() },
      { role: 'user', text: 'Ship it.', ts: now },
      { role: 'assistant', text: 'Shipped.', ts: now },
    ]
    const w = await mountSuspended(ChatView, {
      props: { pane: idle, localQueued: [] },
      global: { stubs: { UTooltip: { template: '<slot />' } } },
    })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('Shipped.')
      // A reply mid-turn: its time in its action row, with the day.
      const mid = w.find('.msg-actions .msg-stamp')
      expect(mid.text()).toBe(`Yesterday ${fmtTime(y.toISOString())}`)
      expect(mid.attributes('title')).toBe(fmtDateTime(y.toISOString()))
      // The last reply: its time on the end-of-turn line; tapped, the full date.
      const last = w.findAll('.turn-end .msg-stamp').at(-1)!
      expect(last.text()).toBe(fmtTime(now))
      await last.trigger('click')
      expect(last.text()).toBe(fmtDateTime(now))
    } finally { w.unmount() }
  })
})
