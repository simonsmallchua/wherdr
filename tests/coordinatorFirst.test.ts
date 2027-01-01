import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { checkFirst, deliverFirst, queuedFirst, resendFirst, resumeFirst, startTurn, type FirstDeps } from '../server/utils/coordinatorFirst'
import type { CoordinatorRecord } from '../server/utils/pmStore'
import { CoreError } from '../server/utils/core'

// Terminals that become idle at a given time (ms after the start), or end; `flaky`: the
// first terminal.get of each (or of those named) fails (a timeout).
function fake(readyAt: Record<string, number>, ended: string[] = [], flaky: boolean | string[] = false) {
  const t0 = Date.now(), sent: [string, string][] = [], log: [string, string][] = [], asked = new Set<string>()
  const recs = new Map<string, CoordinatorRecord>()
  const deps = {
    pollMs: 1, readyWatchMs: 20, queueWatchMs: 2000,
    call: (async (m: string, p: { terminal: string, text?: string }) => {
      if (m === 'terminal.get' && (flaky === true || (Array.isArray(flaky) && flaky.includes(p.terminal))) && !asked.has(p.terminal)) { asked.add(p.terminal); throw new Error('timeout') }
      if (m === 'terminal.get') return ended.includes(p.terminal) ? { state: 'finished' } : { state: 'live', status: Date.now() - t0 >= readyAt[p.terminal]! ? 'idle' : 'working' }
      if (m === 'terminal.read') return { text: 'ready' }
      if (m === 'terminal.send') sent.push([p.terminal, p.text!])
      return {}
    }) as never,
    store: {
      coordinator: async (k: string) => recs.get(k) ?? null,
      saveCoordinator: async (c: CoordinatorRecord) => { recs.set(c.project, c) },
      coordinators: async () => [...recs.values()],
      updateCoordinator: async (k: string, change: (c: CoordinatorRecord | null) => CoordinatorRecord | null) => { const n = change(recs.get(k) ?? null); if (n) recs.set(k, n); return n },
      logProject: async (k: string, e: { text: string }) => { log.push([k, e.text]) },
    },
  } as unknown as FirstDeps
  for (const k of Object.keys(readyAt).concat(ended)) recs.set(k, { project: k, tokenHash: '', terminal: k })
  return { deps, sent, log, recs }
}

describe('first messages of coordinators', () => {
  it('three started at once each get theirs, in order; a slow one once ready, past readyWatchMs', async () => {
    const { deps, sent, log } = fake({ A: 0, B: 30, C: 150 })
    const r = await Promise.all(['A', 'B', 'C'].map(k => deliverFirst(deps, k, k, [`${k} prompt`, `${k} propose`])))
    expect(r).toEqual(['sent', 'sent', 'sent'])
    for (const k of ['A', 'B', 'C']) expect(sent.filter(s => s[0] === k).map(s => s[1])).toEqual([`${k} prompt`, `${k} propose`])
    expect(log).toContainEqual(['C', 'first message queued (not ready yet): typed once it is ready'])
    expect(log).toContainEqual(['C', 'first message sent (2 messages)'])
    expect(log.filter(l => l[0] === 'A')).toEqual([['A', 'first message sent (2 messages)']])
  })

  it('a shell herdr-core kept across its restart while the message waited gets nothing (WHR-689)', async () => {
    const f = fake({ K: 0 })
    const call = f.deps.call as (m: string, p: { terminal: string }) => Promise<unknown>
    const deps = { ...f.deps, call: (async (m: string, p: { terminal: string }) => (m === 'terminal.get' ? { state: 'live', reason: 'stopped_by_restart', status: null } : call(m, p))) as never }
    expect(await deliverFirst(deps, 'K', 'K', ['hello'])).toBe('failed')
    expect(f.sent).toEqual([])
    expect(f.recs.get('K')!.undelivered).toMatchObject({ texts: ['hello'] })
  })

  it('a failure is logged and kept on its record; Send again delivers it', async () => {
    const f = fake({}, ['D'])
    expect(await deliverFirst(f.deps, 'D', 'D', ['hello'])).toBe('failed')
    expect(f.log).toEqual([['D', 'first message not delivered: its session ended before it was ready']])
    expect(f.recs.get('D')!.undelivered).toMatchObject({ texts: ['hello'], why: 'its session ended before it was ready' })
    // Its session ended: Send again starts a new conversation (startCoordinator replays the record's messages).
    const g = fake({ D2: 0 }, ['D'])
    g.recs.set('D', f.recs.get('D')!)
    const restarted = vi.fn(async () => {})
    expect(await resendFirst(g.deps, 'D', restarted)).toEqual({ restarted: true, queued: 1 })
    expect(restarted).toHaveBeenCalledOnce()
    // Its session runs: typed again once it is ready.
    g.recs.get('D')!.terminal = 'D2'
    expect(await resendFirst(g.deps, 'D', restarted)).toEqual({ queued: 1 })
    await expect.poll(() => g.sent).toEqual([['D2', 'hello']])
    await expect.poll(() => g.recs.get('D')!.undelivered).toBeUndefined()
    await expect(resendFirst(g.deps, 'D', restarted)).rejects.toThrow('No first message')
  })

  it('Send again with no answer from herdr-core starts nothing in place of a session that may run', async () => {
    const f = fake({ N: 0 }, [], ['N']), restart = vi.fn(async () => {})
    f.recs.get('N')!.undelivered = { texts: ['hi'], why: 'it was not ready', at: 1 }
    await expect(resendFirst(f.deps, 'N', restart)).rejects.toMatchObject({ code: 'unreachable' })
    expect(restart).not.toHaveBeenCalled()
    expect(f.recs.get('N')!.undelivered).toMatchObject({ texts: ['hi'] })
    expect(await resendFirst(f.deps, 'N', restart)).toEqual({ queued: 1 })
    await expect.poll(() => f.sent).toEqual([['N', 'hi']])
  })

  it('a send core did not confirm is never typed again: kept unconfirmed', async () => {
    const f = fake({ E: 0 })
    const call = f.deps.call
    let tries = 0
    f.deps.call = (async (m: string, p: { terminal: string, text?: string }, t: number) => {
      if (m === 'terminal.send') { tries++; f.sent.push([p.terminal, p.text!]); throw new CoreError('timeout', 'timeout') }
      return call(m, p, t)
    }) as never
    expect(await deliverFirst(f.deps, 'E', 'E', ['prompt', 'propose'])).toBe('failed')
    expect(tries).toBe(1)
    expect(f.recs.get('E')!.undelivered).toMatchObject({ texts: ['propose'], unsure: ['prompt'], why: expect.stringContaining('did not confirm') })
    expect(f.recs.get('E')!.undelivered!.queued).toBeUndefined()
    // Another message that gets there leaves the unsure one unconfirmed.
    f.deps.call = call
    f.sent.length = 0
    expect(await deliverFirst(f.deps, 'E', 'E', ['propose'])).toBe('sent')
    expect(f.recs.get('E')!.undelivered).toMatchObject({ texts: [], unsure: ['prompt'], why: expect.stringContaining('did not confirm') })
    // Check delivery with no receipt types nothing and keeps it.
    f.sent.length = 0
    expect(await resendFirst(f.deps, 'E', async () => {})).toEqual({ queued: 0, unconfirmed: 1 })
    expect(f.sent).toEqual([])
    expect(f.recs.get('E')!.undelivered).toMatchObject({ texts: [], unsure: ['prompt'] })
  })

  // A session whose conversation holds what `got` lists; terminal.send ends in a timeout.
  function unconfirmed(got: string[]) {
    const f = fake({ E: 0 })
    const call = f.deps.call
    Object.assign(f.deps, {
      panes: () => [{ coreAddress: 'E' }],
      chat: async () => got.map(text => ({ role: 'user', text, ts: new Date().toISOString() })),
      call: async (m: string, p: { terminal: string, text?: string }, t: number) => {
        if (m !== 'terminal.send') return call(m, p, t)
        f.sent.push([p.terminal, p.text!])
        throw new CoreError('timeout', 'timeout')
      },
    })
    return f
  }

  it('a send core did not confirm but its conversation holds counts as sent: no failure, typed once', async () => {
    const f = unconfirmed(['prompt'])
    expect(await deliverFirst(f.deps, 'E', 'E', ['prompt'])).toBe('sent')
    expect(f.sent).toEqual([['E', 'prompt']])
    expect(f.recs.get('E')!.undelivered).toBeUndefined()
  })

  it('Check delivery clears one its conversation holds by now; another text with the same start is no receipt', async () => {
    const got = ['prompt and more'], f = unconfirmed(got)
    expect(await deliverFirst(f.deps, 'E', 'E', ['prompt'])).toBe('failed')
    expect(f.recs.get('E')!.undelivered).toMatchObject({ unsure: ['prompt'] })
    got.push('prompt')
    f.sent.length = 0
    expect(await resendFirst(f.deps, 'E', async () => {})).toEqual({ queued: 0 })
    expect(f.sent).toEqual([])
    expect(f.recs.get('E')!.undelivered).toBeUndefined()
  })

  it('a restart during a send never types that message again, kept unconfirmed: the rest goes on', async () => {
    const f = fake({ G: 0 })
    f.recs.get('G')!.undelivered = { ...queuedFirst(['one', 'two']), sending: true }
    await resumeFirst(f.deps as never)
    await expect.poll(() => f.sent).toEqual([['G', 'two']])
    await expect.poll(() => f.recs.get('G')!.undelivered).toMatchObject({ texts: [], unsure: ['one'] })
  })

  it.each([
    ['', { texts: ['propose'], unsure: ['prompt'], why: 'x', at: 1 }],
    [', saved by an older wherdr', { texts: ['prompt', 'propose'], why: 'herdr-core did not confirm it was typed: check the conversation before sending it again', at: 1 }],
  ])('Send again to an ended session starts one for the untyped messages only, the unsure one kept, a failed start too%s', async (_, undelivered) => {
    const f = fake({}, ['D'])
    f.recs.get('D')!.undelivered = undelivered
    await expect(resendFirst(f.deps, 'D', async () => { throw new Error('offline') })).rejects.toThrow('offline')
    expect(f.recs.get('D')!.undelivered).toEqual(undelivered)
    const restart = vi.fn(async () => {})
    expect(await resendFirst(f.deps, 'D', restart)).toEqual({ restarted: true, queued: 1, unconfirmed: 1 })
    expect(restart).toHaveBeenCalledOnce()
    expect(f.sent).toEqual([])
  })

  it('Send again types only what was never typed, even the same words as an unsure one, and two taps type it once', async () => {
    const f = fake({ M: 0 })
    f.recs.get('M')!.undelivered = { texts: ['same'], unsure: ['same'], why: 'x', at: 1 }
    const both = await Promise.all([resendFirst(f.deps, 'M', async () => {}), resendFirst(f.deps, 'M', async () => {})])
    expect(both).toEqual([{ queued: 1, unconfirmed: 1 }, { queued: 1, unconfirmed: 1 }])
    await expect.poll(() => f.recs.get('M')!.undelivered).toMatchObject({ texts: [], unsure: ['same'], at: 1 })
    expect(f.sent).toEqual([['M', 'same']])
  })

  it('a fresh start with its messages on its command line: watched until up, a failed status query retried', async () => {
    const f = fake({ E: 30 }, ['F'], true)
    let up = 0
    expect(await deliverFirst(f.deps, 'E', 'E', ['propose'], () => up++, true)).toBe('sent')
    expect(up).toBeGreaterThan(0)
    expect(f.sent).toEqual([])
    expect(f.log).toEqual([['E', 'first message queued (its machine does not answer): given at its start, watched until its session is up'], ['E', 'first message given at its start, its session is up']])
    expect(await deliverFirst(f.deps, 'F', 'F', ['propose'], () => {}, true)).toBe('failed')
    expect(f.recs.get('F')!.undelivered).toMatchObject({ texts: ['propose'], why: 'its session ended before it was ready' })
  })

  it('the user\'s own first message counts as written once it got there, Send again included; another\'s never', async () => {
    const f = fake({ U: 0, W: 0 }, ['X'])
    await deliverFirst(f.deps, 'W', 'W', ['relay'])
    await deliverFirst(f.deps, 'U', 'U', ['hello'], () => {}, false, true)
    await deliverFirst(f.deps, 'X', 'X', ['hello'], () => {}, false, true)
    expect(['W', 'U', 'X'].map(k => typeof f.recs.get(k)!.wroteAt)).toEqual(['undefined', 'number', 'undefined'])
    expect(f.recs.get('X')!.undelivered).toMatchObject({ texts: ['hello'], user: true })
    f.recs.set('U', { project: 'U', tokenHash: '', terminal: 'U', undelivered: { texts: ['hello'], why: 'x', at: 1, user: true } })
    await resendFirst(f.deps, 'U', async () => {})
    await vi.waitFor(() => expect(f.recs.get('U')!.wroteAt).toBeTypeOf('number'))
  })

  it('a command line never seen up may have got there: kept as the one message submitted, unconfirmed, never given again', async () => {
    const f = fake({ T: 0 })
    f.deps.call = async () => { throw new Error('unreachable') }
    f.deps.queueWatchMs = 20
    expect(await deliverFirst(f.deps, 'T', 'T', ['prompt', 'propose'], () => {}, true, true)).toBe('failed')
    expect(f.recs.get('T')!.undelivered).toMatchObject({ texts: [], unsure: ['prompt\n\npropose'], user: true })
    expect(await resendFirst(f.deps, 'T', async () => {})).toEqual({ queued: 0, unconfirmed: 1 })
    expect(f.sent).toEqual([])
  })

  it('a trust dialog left for the user (--add-dir, no core status) holds the start past queueWatchMs, said in its log', async () => {
    const f = fake({ R: 0 })
    const dialog = readFileSync(new URL('./fixtures/core-screens/claude-add-dir.txt', import.meta.url), 'utf8')
    const t0 = Date.now(), answeredAt = 120
    f.deps.queueWatchMs = 40
    f.deps.call = (async (m: string) => {
      const answered = Date.now() - t0 >= answeredAt
      if (m === 'terminal.get') return { state: 'live', status: answered ? 'idle' : null }
      if (m === 'terminal.read') return { text: answered ? 'ready' : dialog }
      return {}
    }) as never
    expect(await deliverFirst(f.deps, 'R', 'R', ['propose'], () => {}, true)).toBe('sent')
    expect(Date.now() - t0).toBeGreaterThanOrEqual(answeredAt)
    expect(f.log.map(l => l[1])).toEqual(['first message queued (a dialog waits for an answer): waits until it is answered', 'first message given at its start, its session is up'])
  })

  it('only a real question holds a start, and only up to dialogWatchMs; a screen that looks like a dialog holds nothing', async () => {
    const dialog = readFileSync(new URL('./fixtures/core-screens/claude-add-dir.txt', import.meta.url), 'utf8')
    const resumed = '❯ 1. an old reply listed options\n  Esc to cancel was quoted too\n\n> '
    const run = async (text: string, status: string | null, inArgv: boolean) => {
      const f = fake({ R: 0 })
      Object.assign(f.deps, { queueWatchMs: 30, dialogWatchMs: 150 })
      f.deps.call = (async (m: string) => m === 'terminal.get' ? { state: 'live', status } : m === 'terminal.read' ? { text } : {}) as never
      const t0 = Date.now()
      expect(await deliverFirst(f.deps, 'R', 'R', ['propose'], () => {}, inArgv)).toBe('failed')
      // On its command line it may have got there; never typed, it did not.
      expect(f.recs.get('R')!.undelivered).toMatchObject({ ...(inArgv ? { texts: [], unsure: ['propose'] } : { texts: ['propose'] }), why: expect.stringContaining('was not ready after') })
      expect(f.recs.get('R')!.undelivered!.queued).toBeUndefined()
      return { ms: Date.now() - t0, log: f.log.map(l => l[1]) }
    }
    // The live trust box: held past queueWatchMs, given up at the bound (Send again).
    const real = await run(dialog, null, true)
    expect(real.ms).toBeGreaterThanOrEqual(150)
    expect(real.log[0]).toBe('first message queued (a dialog waits for an answer): waits until it is answered')
    // A resumed conversation whose text matches a dialog: given up after queueWatchMs, at its start or typed.
    for (const inArgv of [true, false]) {
      const fake = await run(resumed, inArgv ? null : 'idle', inArgv)
      expect(fake.ms).toBeLessThan(150)
      expect(fake.log[0]).not.toContain('a dialog waits')
    }
  })

  it('queued messages stay on the record until typed; after a restart the rest is typed, or given up', async () => {
    // Its record says what is left once the first one is typed, then nothing.
    const f = fake({ C: 0 }), saved: unknown[] = []
    const update = f.deps.store.updateCoordinator
    f.deps.store.updateCoordinator = async (k, change) => { const c = await update(k, change); if (c) saved.push(c.undelivered?.texts); return c }
    f.recs.get('C')!.undelivered = queuedFirst(['one', 'two'])
    expect(await deliverFirst(f.deps, 'C', 'C', ['one', 'two'])).toBe('sent')
    expect(saved).toEqual([['one', 'two'], ['two'], ['two'], undefined])
    // A restart: G still runs and gets what is left (its first lookup times out); H's session ended, given up and logged.
    const g = fake({ G: 0 }, ['H'], ['G'])
    g.recs.get('G')!.undelivered = queuedFirst(['two'])
    g.recs.get('H')!.undelivered = queuedFirst(['hi'])
    await resumeFirst(g.deps as never)
    await expect.poll(() => g.sent).toEqual([['G', 'two']])
    await expect.poll(() => g.recs.get('G')!.undelivered).toBeUndefined()
    expect(g.log).toContainEqual(['H', 'first message given up: its session ended while wherdr restarted'])
    expect(g.recs.get('H')!.undelivered).toEqual({ texts: ['hi'], why: 'its session ended while wherdr restarted', at: expect.any(Number) })
  })

  // E's record holds `undelivered`; its conversation holds the user lines `lines` (text, ms).
  function checking(undelivered: CoordinatorRecord['undelivered'], lines: [string, number][]) {
    const f = fake({ E: 0 })
    f.recs.get('E')!.undelivered = undelivered
    Object.assign(f.deps, {
      panes: () => [{ coreAddress: 'E' }],
      chat: async () => lines.map(([text, ts]) => ({ role: 'user', text, ts: new Date(ts).toISOString() })),
    })
    return f
  }
  const T0 = 1_800_000_000_000
  const yes = { texts: [], unsure: ['yes', 'yes'], unsureAt: [T0, T0 + 60_000], why: 'x', at: T0 }

  it('one line either of two identical unsure messages could be confirms neither; two lines confirm both', async () => {
    const lines: [string, number][] = [['yes', T0 + 61_000]]
    const f = checking(yes, lines)
    for (let i = 0; i < 2; i++) expect(await checkFirst(f.deps, 'E')).toEqual({ queued: 0, unconfirmed: 2 })
    expect(await resendFirst(f.deps, 'E', async () => {})).toEqual({ queued: 0, unconfirmed: 2 })
    lines.push(['yes', T0 + 62_000])
    expect(await checkFirst(f.deps, 'E')).toEqual({ queued: 0 })
    expect(f.recs.get('E')!.undelivered).toBeUndefined()
    expect(f.sent).toEqual([])
  })

  it('a line only the older one can be confirms it once, never the newer one later', async () => {
    const f = checking(yes, [['yes', T0 + 10_000]])
    for (let i = 0; i < 2; i++) expect(await checkFirst(f.deps, 'E')).toEqual({ queued: 0, unconfirmed: 1 })
    expect(f.recs.get('E')!.undelivered).toMatchObject({ unsureAt: [T0 + 60_000] })
  })

  it('a send under way and an older identical unsure one do not take each other\'s line', async () => {
    const older = { texts: ['yes'], unsure: ['yes'], unsureAt: [T0], why: 'x', at: T0, queued: true as const, sending: true as const, sentAt: T0 + 60_000 }
    const f = checking(older, [['yes', T0 + 61_000]])
    expect(await checkFirst(f.deps, 'E')).toEqual({ queued: 0, unconfirmed: 1 })
    await resumeFirst(f.deps as never)
    expect(f.recs.get('E')!.undelivered).toMatchObject({ unsure: ['yes', 'yes'] })
  })

  it.each([4000, 1])('a line %i ms before the attempt is not a receipt', async (before) => {
    const early = checking({ texts: [], unsure: ['yes'], unsureAt: [T0], why: 'x', at: T0 }, [['yes', T0 - before]])
    expect(await checkFirst(early.deps, 'E')).toEqual({ queued: 0, unconfirmed: 1 })
    const between = checking({ ...yes, unsure: ['no', 'yes'] }, [['yes', T0 + 30_000]])
    expect(await checkFirst(between.deps, 'E')).toEqual({ queued: 0, unconfirmed: 2 })
  })

  it('a restart during a send dates that message at its send, not at its queueing', async () => {
    const f = checking({ ...queuedFirst(['yes'], false, T0), sending: true, sentAt: T0 + 60_000 }, [['yes', T0 + 10_000]])
    await resumeFirst(f.deps as never)
    expect(f.recs.get('E')!.undelivered).toMatchObject({ unsure: ['yes'], unsureAt: [T0 + 60_000] })
    expect(await checkFirst(f.deps, 'E')).toEqual({ queued: 0, unconfirmed: 1 })
  })

  it('a check never types what was never typed, nor reads it as unsure once the unsure one is found', async () => {
    const why = 'herdr-core did not confirm it was typed: check the conversation before sending it again'
    const f = checking({ texts: ['propose'], unsure: ['yes'], why, at: T0 }, [['yes', T0]])
    const restart = vi.fn(async () => {})
    expect(await checkFirst(f.deps, 'E')).toEqual({ queued: 0 })
    await expect(checkFirst(f.deps, 'E')).rejects.toMatchObject({ code: 'not_found' })
    expect(f.recs.get('E')!.undelivered).toMatchObject({ texts: ['propose'] })
    expect(f.sent).toEqual([])
    expect(await resendFirst(f.deps, 'E', restart)).toEqual({ queued: 1 })
    await expect.poll(() => f.sent).toEqual([['E', 'propose']])
  })

  it('a record replaced while the conversation is read is left as it is', async () => {
    const f = checking({ texts: [], unsure: ['yes'], why: 'x', at: T0 }, [])
    const next = { texts: ['new'], why: 'y', at: T0 + 1 }
    f.deps.chat = (async () => {
      f.recs.set('E', { ...f.recs.get('E')!, undelivered: next })
      return [{ role: 'user', text: 'yes', ts: new Date(T0).toISOString() }]
    }) as never
    expect(await checkFirst(f.deps, 'E')).toEqual({ queued: 0 })
    expect(f.recs.get('E')!.undelivered).toEqual(next)
    expect(f.sent).toEqual([])
  })

  it('starts go one after another: each once the one before is up, at most startGapMs', async () => {
    const order: string[] = []
    const first = await startTurn({ startGapMs: 5000 })
    const second = startTurn({ startGapMs: 5000 }).then((up) => { order.push('second'); return up })
    await new Promise(r => setTimeout(r, 20))
    order.push('first up')
    first()
    ;(await second)()
    expect(order).toEqual(['first up', 'second'])
    // One never up: the next goes after the gap.
    await startTurn({ startGapMs: 5000 })
    const t = Date.now()
    ;(await startTurn({ startGapMs: 30 }))()
    expect(Date.now() - t).toBeGreaterThanOrEqual(25)
  })
})
