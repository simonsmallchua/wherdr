// The server types a message the app sent once: a Retry of the same id (its
// answer lost) is answered as sent, a restart keeps the memory, and a new
// message with the same long text or uploads asks first.
import { describe, expect, it, vi } from 'vitest'
vi.hoisted(async () => { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/wherdr-delivered-`) })
import { DELIVERED_MAX, checkRepeat, createDelivered, repeatChecked, type DeliveredRecord, type DeliveredStore } from '../server/utils/delivered'
import { DELIVERED_TTL_MS } from '../shared/delivery'
import { coreInput, coreSend, deliveryOutcome, type CoreInputDeps } from '../server/utils/coreInput'
import { createHeld } from '../server/utils/coreHeld'
import { CoreError } from '../server/utils/core'
import type { Pane } from '../shared/types'

const T0 = Date.parse('2026-01-01T10:00:00Z')
const memoryStore = () => {
  let saved: DeliveredRecord[] | null = null
  return { load: () => saved, save: (l: DeliveredRecord[]) => { saved = JSON.parse(JSON.stringify(l)) } } satisfies DeliveredStore
}
const LONG = `please review this change and tell me ${'what is wrong with it '.repeat(10)}`

describe('delivered: the server memory of what it typed', () => {
  it('keeps the ids and texts across a restart, until they expire', () => {
    let now = T0
    const store = memoryStore()
    createDelivered(store, () => now).record('m/t1', 'w-a', LONG)
    const again = createDelivered(store, () => now)
    const d = { pane: () => ({ coreAddress: 'm/t1' }) as Pane, delivered: again }
    expect(deliveryOutcome(d, 't1', 'w-a')).toEqual({ delivery: 'sent', reply: 'unknown', observed_at: T0 })
    expect(again.ids('m/t1')).toEqual(['w-a'])
    expect(again.ids('m/t2')).toEqual([])
    expect(again.sentAt('m/t1', `  ${LONG}\n`)).toBe(T0)
    expect(again.sentAt('m/t2', LONG)).toBeUndefined()
    now = T0 + DELIVERED_TTL_MS
    expect(deliveryOutcome(d, 't1', 'w-a')).toEqual({ delivery: 'unknown', reply: 'unknown' })
    expect(again.sentAt('m/t1', LONG)).toBeUndefined()
  })

  it('lists the sends pasted with no receipt, once over, from their paste to their end or the next paste', () => {
    let now = T0
    const mem = createDelivered(memoryStore(), () => now)
    // Restart mid-send (no end known): never listed.
    mem.begin('m/t1', 'w-d', 'restart mid-send')
    now = T0 + 1000
    mem.begin('m/t1', 'w-a', 'look')
    now = T0 + 30_000
    mem.end('w-a')
    // No margin after its end: a screenshot typed in the terminal a second later is another message.
    expect(mem.pasted('m/t1')).toEqual([{ id: 'w-a', from: T0 + 1000, to: T0 + 30_000 }])
    // Any later paste noted before its end cuts the span, receipt or not.
    now = T0 + 20_000
    mem.begin('m/t1', 'w-c', 'next')
    now = T0 + 40_000
    mem.record('m/t1', 'w-c', 'next')
    expect(mem.pasted('m/t1')).toEqual([{ id: 'w-a', from: T0 + 1000, to: T0 + 20_000 }])
    // Still running: not yet.
    mem.begin('m/t1', 'w-b', 'look again')
    mem.end('w-b')
    expect(mem.pasted('m/t1', id => id === 'w-b').map(s => s.id)).toEqual(['w-a'])
    expect(mem.pasted('m/t2')).toEqual([])
    expect(mem.ids('m/t1')).toEqual(['w-c'])
  })

  it('stays bounded, the oldest go first', () => {
    const mem = createDelivered(memoryStore(), () => T0)
    for (let i = 0; i <= DELIVERED_MAX; i++) mem.record('m/t1', `w-${i}`, `text ${i}`)
    const d = { pane: () => ({ coreAddress: 'm/t1' }) as Pane, delivered: mem }
    expect(deliveryOutcome(d, 't1', 'w-0')).toEqual({ delivery: 'unknown', reply: 'unknown' })
    expect(deliveryOutcome(d, 't1', `w-${DELIVERED_MAX}`)).toMatchObject({ delivery: 'sent' })
    // All listed in the state: a device back after many sends drops its oldest record too.
    expect(mem.ids('m/t1')).toHaveLength(DELIVERED_MAX)
  })

  it('refuses a held message whose text was delivered or already waits there', () => {
    const mem = createDelivered(memoryStore(), () => T0)
    mem.record('m/t1', 'w-a', LONG)
    expect(() => checkRepeat(mem, 'm/t1', LONG, undefined)).toThrow(expect.objectContaining({ code: 'already_sent', at: T0 }))
    expect(() => checkRepeat(mem, 'm/t1', LONG, true)).not.toThrow()
    const held = [{ id: 'w-h', text: `${LONG}!`, at: T0 + 5 }]
    expect(() => checkRepeat(mem, 'm/t2', `${LONG}!`, undefined, held)).toThrow(expect.objectContaining({ at: T0 + 5 }))
    // A short one waiting there too: resent because it did not show, it is not held twice.
    expect(() => checkRepeat(mem, 'm/t2', 'yes ', undefined, [{ id: 'w-y', text: 'yes', at: T0 }])).toThrow(expect.objectContaining({ at: T0 }))
    expect(() => checkRepeat(mem, 'm/t2', 'yes', true, [{ id: 'w-y', text: 'yes', at: T0 }])).not.toThrow()
    expect(() => checkRepeat(mem, 'm/t2', 'yes', undefined)).not.toThrow()
    expect(() => checkRepeat(mem, 'm/t2', 'yes', undefined, [{ id: 'w-y', text: 'yes', at: T0, state: 'failed', reason: 'unseen' }])).not.toThrow()
  })

  it('a Stop forgets only the newest receipt of its text, so an older one still answers its Retry', () => {
    const mem = createDelivered(memoryStore(), () => T0)
    mem.record('m/t1', 'w-old', 'yes')
    mem.record('m/t1', 'w-new', 'yes')
    mem.forget('m/t1', 'yes')
    expect(mem.ids('m/t1')).toEqual(['w-old'])
  })

  it('checks only messages with uploads or a long text', () => {
    expect(repeatChecked('yes')).toBe(false)
    expect(repeatChecked('continue')).toBe(false)
    expect(repeatChecked(LONG)).toBe(true)
    expect(repeatChecked('look\n/x/.cache/herdr-web/uploads/2026-01-01T10-00-00-000Z-a.jpg')).toBe(true)
  })
})

describe('delivered: coreSend with the app id', () => {
  function deps(reply: () => unknown = () => ({ started: true })) {
    const sends: string[] = []
    const d: CoreInputDeps = {
      call: async (method, params: any) => { if (method === 'terminal.send') sends.push(params.text); const r = reply(); if (r instanceof Error) throw r; return r as never },
      pane: id => ({ id, workspace: 'w1', coreAddress: `m/${id}`, agent: 'codex' }) as Pane,
      panes: () => [],
      refresh: () => {},
      turnSettleMs: 0,
      delivered: createDelivered(memoryStore()),
    }
    return { d, sends }
  }

  it('never types the same id twice, also while the first send still runs', async () => {
    const t = deps()
    const [a, b] = await Promise.all([coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: 'w-a' }), coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: 'w-a' })])
    expect(a).toEqual(b)
    expect(await coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: 'w-a' })).toEqual({ ok: true, started: null, delivered: true })
    expect(t.sends).toEqual(['hi'])
    expect(t.d.delivered!.ids('m/t1')).toEqual(['w-a'])
  })

  it('rejects a different target or text during a send, and a different text after it was recorded', async () => {
    const t = deps()
    const request = { pane_id: 't1', text: 'hi', client_id: 'w-scope' }
    const first = coreSend(t.d, request)
    const conflicts = () => [
      coreSend(t.d, { ...request, pane_id: 't2', force: true }),
      coreInput(t.d, { ...request, text: ' hi', keys: ['enter'] }),
    ]
    for (const result of await Promise.allSettled(conflicts())) {
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'delivery_conflict' } })
    }
    await first
    await expect(coreInput(t.d, { ...request, text: ' hi', keys: ['enter'] })).rejects.toMatchObject({ code: 'delivery_conflict' })
    expect(t.sends).toEqual(['hi'])
  })

  it('answers a delivered retry as sent before looking up the pane, gone or moved since', async () => {
    const t = deps()
    const request = { pane_id: 't1', text: 'hi', client_id: 'w-gone' }
    await coreSend(t.d, request)
    const delivered = { ok: true, started: null, delivered: true }
    t.d.pane = id => id === 't1' ? ({ id, workspace: 'w1', coreAddress: 'm/t1-moved', agent: 'codex' }) as Pane : undefined
    expect(await coreSend(t.d, request)).toEqual(delivered)
    t.d.pane = () => undefined
    expect(await coreSend(t.d, request)).toEqual(delivered)
    expect(await coreInput(t.d, { ...request, keys: ['enter'] })).toEqual(delivered)
    // A different text under the same ID is still refused, and an unknown ID still needs its pane.
    await expect(coreSend(t.d, { ...request, text: 'other' })).rejects.toMatchObject({ code: 'bad_pane' })
    await expect(coreSend(t.d, { ...request, client_id: 'w-new' })).rejects.toMatchObject({ code: 'bad_pane' })
    expect(t.sends).toEqual(['hi'])
  })

  it('reports pending, then sent, with no correlated reply', async () => {
    const t = deps()
    t.d.delivered = createDelivered(memoryStore(), () => T0)
    const id = 'w-read'
    const read = (pane = 't1') => deliveryOutcome(t.d, pane, id)
    expect(read()).toEqual({ delivery: 'unknown', reply: 'unknown' })
    const run = coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: id })
    expect(read()).toMatchObject({ delivery: 'pending', reply: 'unknown', observed_at: expect.any(Number) })
    expect(read('t2')).toEqual({ delivery: 'unknown', reply: 'unknown' })
    await run
    expect(read()).toEqual({ delivery: 'sent', reply: 'unknown', observed_at: T0 })
    t.d.pane = () => undefined
    expect(read()).toEqual({ delivery: 'unknown', reply: 'unknown' })
  })

  it('reserves the ID while the prompt is being noted and shares one result with an input retry', async () => {
    const t = deps()
    const request = { pane_id: 't1', text: 'hi', client_id: 'w-note' }
    const note = Promise.withResolvers<void>()
    const beforeSend = vi.fn(() => note.promise)
    const first = coreSend(t.d, request, { beforeSend })
    const retry = coreInput(t.d, { ...request, keys: ['enter'] })
    expect(deliveryOutcome(t.d, 't1', request.client_id)).toMatchObject({ delivery: 'pending' })
    expect(t.sends).toEqual([])
    note.resolve()
    expect(await retry).toEqual(await first)
    expect(t.sends).toEqual(['hi'])
    expect(beforeSend).toHaveBeenCalledTimes(1)
  })

  it('says a message was typed only once it reached the terminal, or may have: not refused, not held', async () => {
    const request = { pane_id: 't1', text: 'hi', client_id: 'w-typed' }
    const typed = vi.fn(async () => {})
    const ok = deps()
    await coreSend(ok.d, request, { typed })
    await coreSend(ok.d, request, { typed }) // a retry
    expect(typed).toHaveBeenCalledTimes(1)
    await expect(coreSend(deps(() => new CoreError('blocked', 'blocked')).d, request, { typed })).rejects.toMatchObject({ code: 'blocked' })
    expect(typed).toHaveBeenCalledTimes(1)
    await expect(coreSend(deps(() => new CoreError('timeout', 'timed out')).d, request, { typed })).rejects.toMatchObject({ code: 'timeout' })
    expect(typed).toHaveBeenCalledTimes(2)
    // Lost while looking at Claude's field, before any paste: nothing was typed.
    for (const [kind, code] of [['disconnected', 'unreachable'], ['timeout', 'timeout']] as const) {
      const lost = deps(), { pane } = lost.d
      Object.assign(lost.d, { pane: (id: string) => ({ ...pane(id)!, agent: 'claude' }), settleMs: 0, field: async () => { throw new CoreError(kind, kind) } })
      await expect(coreSend(lost.d, { ...request, client_id: undefined }, { typed })).rejects.toMatchObject({ code })
      expect([lost.sends.length, typed.mock.calls.length]).toEqual([0, 2])
    }
    const t = deps()
    const pane = { ...t.d.pane('t1')!, agent: 'codex', status: 'idle', installing: true } as Pane
    t.d.pane = () => pane
    const held = createHeld((p, q) => coreSend(t.d, { ...request, pane_id: p.id }, { held: q, typed }), () => T0)
    t.d.held = held
    await coreSend(t.d, request, { holdWhileInstalling: true, typed })
    expect(typed).toHaveBeenCalledTimes(2)
    pane.installing = false
    held.apply([pane])
    await vi.waitFor(() => expect(typed).toHaveBeenCalledTimes(3))
  })

  it('reads a legacy receipt and applies its original trimmed text comparison', async () => {
    const t = deps()
    const store = memoryStore()
    createDelivered(store).record('m/t1', 'w-legacy', ' hi ')
    store.save(store.load()!.map(({ id, terminal, hash, at }) => ({ id, terminal, hash, at })))
    t.d.delivered = createDelivered(store)
    const request = { pane_id: 't1', text: 'hi', client_id: 'w-legacy' }
    expect(deliveryOutcome(t.d, 't1', request.client_id)).toMatchObject({ delivery: 'sent' })
    await expect(coreSend(t.d, request)).resolves.toMatchObject({ delivered: true })
    await expect(coreSend(t.d, { ...request, text: 'other' })).rejects.toMatchObject({ code: 'delivery_conflict' })
    expect(t.sends).toEqual([])
  })

  it('leaves an ambiguous core send unconfirmed even if the pane appears done', async () => {
    const t = deps(() => new CoreError('timeout', 'timed out'))
    const pane = t.d.pane
    t.d.pane = id => ({ ...pane(id)!, status: 'done' })
    const request = { pane_id: 't1', text: 'hi', keys: ['enter'], client_id: 'w-uncertain' }
    const replies = await Promise.allSettled([coreInput(t.d, request), coreInput(t.d, request)])
    for (const result of replies) {
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'timeout' } })
    }
    expect(deliveryOutcome(t.d, 't1', 'w-uncertain')).toEqual({ delivery: 'unknown', reply: 'unknown' })
    expect(t.sends).toEqual(['hi'])
  })

  it('reads a held ID, coordinates its drain and refuses an ambiguous held retry', async () => {
    const t = deps(() => new CoreError('disconnected', 'lost connection'))
    const request = { pane_id: 't1', text: 'hi', client_id: 'w-held' }
    let draining: Promise<unknown> | undefined
    const held = createHeld((p, q) => (draining = coreSend(t.d, { ...request, pane_id: p.id }, { held: q })), () => T0)
    t.d.held = held
    const installing = { ...t.d.pane('t1')!, installing: true }
    t.d.pane = id => id === 't1' ? installing : { ...installing, id, coreAddress: `m/${id}` }
    const read = () => deliveryOutcome(t.d, 't1', request.client_id)
    expect(await coreSend(t.d, request, { holdWhileInstalling: true })).toMatchObject({ queued: { id: request.client_id } })
    expect(read()).toEqual({ delivery: 'queued', reply: 'unknown', observed_at: T0 })
    await expect(coreSend(t.d, { ...request, pane_id: 't2' }, { holdWhileInstalling: true })).rejects.toMatchObject({ code: 'delivery_conflict' })
    await expect(coreInput(t.d, { ...request, text: 'other', keys: ['enter'] })).rejects.toMatchObject({ code: 'delivery_conflict' })
    installing.installing = false
    expect(await coreSend(t.d, request)).toMatchObject({ queued: { id: request.client_id } })
    held.apply([installing])
    expect(read()).toMatchObject({ delivery: 'pending', reply: 'unknown' })
    await expect(draining).rejects.toMatchObject({ unconfirmed: true })
    expect(read()).toEqual({ delivery: 'unknown', reply: 'unknown' })
    await expect(coreSend(t.d, request)).rejects.toMatchObject({ code: 'delivery_unconfirmed', unconfirmed: true })
    expect(t.sends).toEqual(['hi'])
  })

  // A malformed ID that is silently dropped would send unprotected: two submissions type twice.
  const MALFORMED: unknown[] = ['', ' ', 'bad', 'W-A', 'w-', 'w-a b', 'w-a_b', 'w-é', 'w-a\n', `w-${'a'.repeat(33)}`, 'held-1', 0, 1, true, false, {}, [], ['w-a']]
  const untouched = (t: ReturnType<typeof deps>) => {
    expect(t.sends).toEqual([])
    expect(t.d.delivered!.ids('m/t1')).toEqual([])
  }

  it('refuses a supplied malformed ID before any side effect, on the prompt and the text-plus-Enter paths', async () => {
    for (const bad of MALFORMED) {
      const t = deps()
      const beforeSend = vi.fn(async () => {})
      const hold = vi.fn()
      t.d.held = { find: () => undefined, hold }
      t.d.pane = id => ({ id, workspace: 'w1', coreAddress: `m/${id}`, agent: 'codex', installing: true }) as Pane
      const refused = { status: 'rejected', reason: { code: 'bad_delivery', message: 'The client ID must be w- followed by 1–32 lowercase letters or digits, or left out' } }
      const request = { pane_id: 't1', text: LONG, client_id: bad }
      const results = await Promise.allSettled([
        coreSend(t.d, request, { beforeSend }),
        coreSend(t.d, request, { beforeSend, holdWhileInstalling: true }),
        coreSend(t.d, { ...request, force: true }),
        coreInput(t.d, { ...request, keys: ['enter'] }),
      ])
      for (const r of results) expect(r, JSON.stringify(bad)).toMatchObject(refused)
      expect(beforeSend).not.toHaveBeenCalled()
      expect(hold).not.toHaveBeenCalled()
      untouched(t)
      // Nothing was reserved: the first valid send of the same message goes through.
      t.d.pane = id => ({ id, workspace: 'w1', coreAddress: `m/${id}`, agent: 'codex' }) as Pane
      await coreSend(t.d, { ...request, client_id: 'w-ok' })
      expect(t.sends).toEqual([LONG])
    }
  })

  it('refuses a malformed ID twice in a row without ever typing, never as a legacy send', async () => {
    const t = deps()
    for (let i = 0; i < 2; i++) {
      await expect(coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: 'bad id' })).rejects.toMatchObject({ code: 'bad_delivery' })
    }
    untouched(t)
  })

  it('still sends a message with no ID as before, and a null or undefined ID is no ID', async () => {
    const t = deps()
    await coreSend(t.d, { pane_id: 't1', text: 'hi' })
    await coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: undefined })
    await coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: null })
    await coreInput(t.d, { pane_id: 't1', text: 'hi', keys: ['enter'] })
    // Without an ID there is no receipt and no protection: each submission types.
    expect(t.sends).toEqual(['hi', 'hi', 'hi', 'hi'])
    expect(t.d.delivered!.ids('m/t1')).toEqual([])
  })

  it('still refuses a repeat long message to an installing Codex with no ID: the held queue is unchanged', async () => {
    const t = deps()
    t.d.held = { find: () => undefined, hold: vi.fn() }
    t.d.pane = id => ({ id, workspace: 'w1', coreAddress: `m/${id}`, agent: 'codex', installing: true }) as Pane
    t.d.delivered!.record('m/t1', 'w-first', LONG)
    for (const id of [{}, { client_id: null }]) {
      await expect(coreSend(t.d, { pane_id: 't1', text: LONG, ...id }, { holdWhileInstalling: true })).rejects.toMatchObject({ code: 'already_sent' })
    }
    expect(t.d.held.hold).not.toHaveBeenCalled()
    expect(t.sends).toEqual([])
  })

  it('keeps key-only input working whatever client_id it carries', async () => {
    const t = deps()
    const calls: unknown[] = []
    t.d.call = async (method, params) => { calls.push([method, params]); return {} as never }
    for (const bad of ['bad', '', 7, {}]) {
      expect(await coreInput(t.d, { pane_id: 't1', keys: ['enter'], client_id: bad })).toEqual({ ok: true })
    }
    expect(calls).toHaveLength(4)
    expect(calls[0]).toEqual(['terminal.keys', { terminal: 'm/t1', keys: ['enter'] }])
  })

  it('keeps a valid ID protected after refusals: same-ID retry answered, other text conflicts', async () => {
    const t = deps()
    await expect(coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: 'w-Bad' })).rejects.toMatchObject({ code: 'bad_delivery' })
    const request = { pane_id: 't1', text: 'hi', client_id: 'w-good1' }
    await coreSend(t.d, request)
    expect(await coreSend(t.d, request)).toEqual({ ok: true, started: null, delivered: true })
    await expect(coreSend(t.d, { ...request, text: 'other' })).rejects.toMatchObject({ code: 'delivery_conflict' })
    expect(await coreSend(t.d, { ...request, pane_id: 't2' })).toEqual({ ok: true, started: null, delivered: true })
    expect(t.sends).toEqual(['hi'])
  })

  it('lets the held queue type a message it numbered itself, so a generated held ID is not refused', async () => {
    const t = deps()
    const hold = vi.fn()
    t.d.held = { find: () => undefined, hold }
    const queued = { id: 'held-abc-1', text: 'hi', at: T0, state: 'held' as const }
    await coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: queued.id, force: true }, { held: queued })
    expect(t.sends).toEqual(['hi'])
    expect(t.d.delivered!.ids('m/t1')).toEqual([])
  })

  it('never types again a pasted message whose answer was lost, also after a restart', async () => {
    const store = memoryStore()
    const t = deps(() => new CoreError('timeout', 'timed out'))
    t.d.delivered = createDelivered(store)
    const request = { pane_id: 't1', text: 'hi', client_id: 'w-lost' }
    await expect(coreSend(t.d, request)).rejects.toMatchObject({ code: 'timeout' })
    await expect(coreSend(t.d, request)).rejects.toMatchObject({ code: 'delivery_unconfirmed', unconfirmed: true })
    // A restart mid-send: the record written before the paste is all that is left.
    createDelivered(store).begin('m/t1', 'w-mid', 'yo')
    t.d.delivered = createDelivered(store)
    t.d.pane = () => undefined
    for (const client_id of ['w-lost', 'w-mid']) {
      await expect(coreSend(t.d, { ...request, text: client_id === 'w-mid' ? 'yo' : 'hi', client_id })).rejects.toMatchObject({ code: 'delivery_unconfirmed' })
    }
    expect(t.d.delivered.ids('m/t1')).toEqual([])
    expect(t.sends).toEqual(['hi'])
  })

  it('types nothing when the note before the paste cannot be written', async () => {
    const t = deps()
    t.d.delivered = createDelivered({ load: () => null, save: (_l, required) => { if (required) throw new Error('disk full') } })
    await expect(coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: 'w-disk' })).rejects.toMatchObject({ code: 'io' })
    expect(t.d.delivered.find('w-disk')).toBeUndefined()
    expect(t.sends).toEqual([])
  })

  it('records nothing for a refused send: its Retry types it', async () => {
    let fail = true
    const t = deps(() => (fail ? new Error('boom') : { started: true }))
    await expect(coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: 'w-a' })).rejects.toBeTruthy()
    expect(t.d.delivered!.find('w-a')).toBeUndefined()
    fail = false
    await coreSend(t.d, { pane_id: 't1', text: 'hi', client_id: 'w-a' })
    expect(t.sends).toEqual(['hi', 'hi'])
  })

  it('asks before a new message with the same long text, sends it anyway when told', async () => {
    const t = deps()
    await coreSend(t.d, { pane_id: 't1', text: LONG, client_id: 'w-a' })
    await expect(coreSend(t.d, { pane_id: 't1', text: LONG, client_id: 'w-b' })).rejects.toMatchObject({ code: 'already_sent', at: expect.any(Number) })
    // Elsewhere, or a short repeat: sent.
    await coreSend(t.d, { pane_id: 't2', text: LONG, client_id: 'w-c' })
    await coreSend(t.d, { pane_id: 't1', text: 'yes', client_id: 'w-d' })
    await coreSend(t.d, { pane_id: 't1', text: 'yes', client_id: 'w-e' })
    await coreSend(t.d, { pane_id: 't1', text: LONG, client_id: 'w-b', force: true })
    expect(t.sends).toEqual([LONG, LONG, 'yes', 'yes', LONG])
  })

  it('two sends of the same long text at once: the second asks first', async () => {
    const t = deps()
    const [a, b] = await Promise.allSettled([coreSend(t.d, { pane_id: 't1', text: LONG, client_id: 'w-a' }), coreSend(t.d, { pane_id: 't1', text: LONG, client_id: 'w-b' })])
    expect(a.status).toBe('fulfilled')
    expect(b).toMatchObject({ status: 'rejected', reason: { code: 'already_sent' } })
    expect(t.sends).toEqual([LONG])
  })
})
