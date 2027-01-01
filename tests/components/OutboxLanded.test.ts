// A "Not sent" record whose message is in the conversation goes, from memory
// and from the storage the tabs share (WHR-627).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DELIVERED_TTL_MS } from '#shared/delivery'
import type { ChatItem } from '#shared/types'

const T0 = Date.parse('2026-01-01T10:00:00Z')
const KEY = 'outbox:p1'
const record = (id: string, text: string, extra = {}) => ({ id, text, at: T0, state: 'failed', local: true, ...extra })
const user = (text: string): ChatItem => ({ role: 'user', text, ts: new Date(T0 + 2000).toISOString() })
const load = async () => {
  vi.resetModules()
  return await import('~/composables/useOutbox')
}
const storedIds = () => (JSON.parse(localStorage.getItem(KEY) || '[]') as { id: string }[]).map(q => q.id)

describe('outboxLanded', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); vi.doUnmock('~/composables/useActions') })

  it('deletes a delivered record from memory and storage, keeps one that is not there', async () => {
    localStorage.setItem(KEY, JSON.stringify([record('w-a', 'delivered'), record('w-b', 'not delivered')]))
    const o = await load()
    o.outboxLanded('p1', [user('delivered')])
    expect(o.outboxFor('p1').map(q => q.id)).toEqual(['w-b'])
    expect(storedIds()).toEqual(['w-b'])
  })

  it('a message sending at the reload goes once the transcript shows it', async () => {
    localStorage.setItem(KEY, JSON.stringify([record('w-a', 'delivered', { unsure: true })]))
    const o = await load()
    o.outboxLanded('p1', [user('delivered')])
    expect(useDraft('p1').text).toBe('')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('reload and an unconfirmed Retry both retain the original id, never a fresh draft', async () => {
    localStorage.setItem(KEY, JSON.stringify([record('w-before', 'yes', { unsure: true, at: Date.now() })]))
    const o = await load()
    // load() recreates the draft module too.
    const { useDraft } = await import('~/composables/useDraft')
    const sent: string[] = []
    vi.stubGlobal('fetch', async (_url: string, opts: RequestInit) => {
      sent.push(JSON.parse(String(opts.body)).client_id)
      return Response.json({ code: 'delivery_unconfirmed', unconfirmed: true }, { status: 409 })
    })
    try {
      expect(o.outboxFor('p1')).toMatchObject([{ id: 'w-before', text: 'yes', lost: true, state: 'failed' }])
      o.outboxLanded('p1', [])
      await expect(o.outboxRetry(undefined, 'p1', 'w-before')).rejects.toMatchObject({ code: 'delivery_unconfirmed' })
      expect(o.outboxFor('p1')).toMatchObject([{ id: 'w-before', text: 'yes', lost: true, state: 'failed' }])
      expect(storedIds()).toEqual(['w-before'])
      expect(sent).toEqual(['w-before'])
      expect(useDraft('p1').text).toBe('')
    } finally { vi.unstubAllGlobals() }
  })

  it('does not offer a new send after a reload lost the response but the server has the id', async () => {
    const saved = { unsure: true, at: Date.now() }
    localStorage.setItem(KEY, JSON.stringify([record('w-one', 'yes', saved), record('w-two', 'later', saved)]))
    const o = await load()
    // load() resets modules: read the same state and drafts as the reloaded outbox.
    const { herdrState } = await import('~/composables/useHerdr')
    const { useDraft } = await import('~/composables/useDraft')
    const pane = { id: 'p1', workspace: 'w1', tab: 't1', tabLabel: null, agent: 'codex' as const, name: null, label: null, status: 'idle' as const, title: null, cwd: '/tmp/demo', agentSession: null, delivered: ['w-one'], queued: [{ id: 'w-two', text: 'later', state: 'held' as const }] }
    herdrState.value = { ok: true, workspaces: [], panes: [pane] }
    o.outboxSync('p1', pane, true)
    o.outboxLanded('p1', [])
    expect(useDraft('p1').text).toBe('')
    expect(o.outboxFor('p1')).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'w-two', state: 'held' }), expect.objectContaining({ id: 'w-one', settledAt: expect.any(Number) })]))
    expect(storedIds()).toEqual(['w-two'])
  })

  it('a message sending at the reload that another tab found already never goes back to the field', async () => {
    localStorage.setItem(KEY, JSON.stringify([record('w-a', 'found elsewhere', { unsure: true })]))
    const o = await load()
    localStorage.removeItem(KEY)
    o.outboxLanded('p1', [])
    expect(useDraft('p1').text).toBe('')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('a tab that loaded a record does not write it back once another tab removed it', async () => {
    localStorage.setItem(KEY, JSON.stringify([record('w-a', 'delivered')]))
    const o = await load()
    // The other tab found it in the conversation.
    localStorage.removeItem(KEY)
    // This tab saves the conversation again.
    o.outboxAdd('p1', { id: 'w-c', text: 'run', at: T0 + 5000 } as never)
    expect(storedIds()).toEqual([])
    expect(o.outboxFor('p1').map(q => q.id)).toEqual(['w-c'])
  })

  it('a second tab never restores nor removes a message another live tab is sending; that tab does after its reload', async () => {
    localStorage.setItem('outbox-tabs', JSON.stringify({ 'w-taba': Date.now() }))
    localStorage.setItem(KEY, JSON.stringify([record('w-a', 'sending in tab A', { unsure: true, tab: 'w-taba' })]))
    const o = await load()
    o.outboxLanded('p1', [])
    o.outboxAdd('p1', { id: 'w-c', text: 'run', at: T0 + 5000 } as never)
    expect(useDraft('p1').text).toBe('')
    expect(storedIds()).toEqual(['w-a'])
    // A page opened from tab A (window.open, a duplicated tab) inherits its id: it takes a new one.
    sessionStorage.setItem('outbox-tab', 'w-taba')
    const copy = await load()
    copy.outboxLanded('p1', [])
    expect(sessionStorage.getItem('outbox-tab')).not.toBe('w-taba')
    expect(storedIds()).toEqual(['w-a'])
    // Tab A reloads: its page went away (pagehide released its id), the same
    // id comes back and takes its record back (into its field).
    localStorage.setItem('outbox-tabs', JSON.stringify({}))
    sessionStorage.setItem('outbox-tab', 'w-taba')
    const a = await load()
    dispatchEvent(new Event('pagehide'))
    expect(JSON.parse(localStorage.getItem('outbox-tabs')!)).not.toHaveProperty('w-taba')
    a.outboxLanded('p1', [])
    expect(a.outboxFor('p1')).toMatchObject([{ id: 'w-a', state: 'failed', lost: true }])
    expect(storedIds()).toEqual(['w-a'])
  })

  // The server is asked for the id's receipt first (WHR-858).
  it('a send answered by a proxy 502 is Not confirmed, not Not sent, unless its receipt says typed', async () => {
    vi.doMock('~/composables/useActions', async () => {
      const { ApiError } = await import('~/composables/useHerdr')
      return { sendMessage: async () => { throw new ApiError('HTTP 502', 502) } }
    })
    let delivery = 'unknown'
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string) => { asked.push(url); return Response.json({ delivery }) })
    const o = await load()
    await expect(o.outboxSend(undefined, 'p1', 'hi')).rejects.toBeTruthy()
    expect(o.outboxFor('p1')).toMatchObject([{ text: 'hi', state: 'failed', local: true, lost: true }])
    expect(asked[0]).toMatch(/^\/api\/delivery\?pane_id=p1&client_id=w-/)
    delivery = 'sent'
    await expect(o.outboxSend(undefined, 'p2', 'typed')).resolves.toBeNull()
    expect(o.outboxFor('p2')).toMatchObject([{ text: 'typed' }])
    expect(o.outboxFor('p2')[0]).not.toHaveProperty('local')
    delivery = 'queued'
    await o.outboxSend(undefined, 'p3', 'wait')
    expect(o.outboxFor('p3')).toMatchObject([{ text: 'wait', state: 'held' }])
    vi.unstubAllGlobals()
  })

  it('a lost HTTP response and inconclusive receipt leave Retry using the same client id', async () => {
    const o = await load()
    const ids: string[] = []
    const reads: string[] = []
    vi.stubGlobal('fetch', async (path: string, opts: RequestInit) => {
      if (path.startsWith('/api/delivery?')) {
        reads.push(path)
        return Response.json({ delivery: 'unknown', reply: 'unknown' })
      }
      ids.push(JSON.parse(String(opts.body)).client_id)
      if (ids.length === 1) throw new TypeError('Connection reset')
      return Response.json({ ok: true, delivered: true })
    })
    try {
      await expect(o.outboxSend(undefined, 'p1', 'yes')).rejects.toThrow('Connection reset')
      const [id] = storedIds()
      expect(reads).toEqual([`/api/delivery?pane_id=p1&client_id=${id}`])
      await o.outboxRetry(undefined, 'p1', id!)
      expect(ids).toEqual([id, id])
      expect(o.outboxFor('p1')).toMatchObject([{ id, text: 'yes', settledAt: expect.any(Number) }])
      expect(storedIds()).toEqual([])
    } finally { vi.unstubAllGlobals() }
  })

  it('never sends a Retry once the server may have forgotten the id, page left open', async () => {
    localStorage.setItem(KEY, JSON.stringify([record('w-old', 'yes', { unsure: true, at: Date.now() })]))
    const o = await load()
    const sent = vi.fn()
    vi.stubGlobal('fetch', sent)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DELIVERED_TTL_MS })
    try {
      await expect(o.outboxRetry(undefined, 'p1', 'w-old')).resolves.toBeNull()
      expect(sent).not.toHaveBeenCalled()
      expect(o.outboxFor('p1')).toMatchObject([{ id: 'w-old', text: 'yes', lost: true, expired: true }])
      expect(storedIds()).toEqual(['w-old'])
      expect(o.outboxDrop('p1', 'w-old')).toBe('yes')
      expect(storedIds()).toEqual([])
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('a send answered 200 with a body that is not JSON fails, as maybe sent', async () => {
    const { api } = await import('~/composables/useHerdr')
    vi.stubGlobal('fetch', async () => new Response('<html>proxy</html>', { status: 200 }))
    await expect(api('/api/input', {}, undefined, true)).rejects.toMatchObject({ unanswered: true })
    await expect(api('/api/input', {})).resolves.toEqual({})
    vi.unstubAllGlobals()
  })
})
