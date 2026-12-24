// What the user does on a task outside its coordinators (pmReply.ts): a direct reply to its agent (the
// conversation, raw input or the terminal) is logged on the task once it is typed, shown on its card until
// the agent reports again, wakes its coordinator (Reply) and is said once in Alfred's next ordinary wake;
// a step button or Mark done is said in the next ordinary wake of both, and answers their open cards.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(async () => { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/wherdr-pm-reply-`) })
import { createPmStore, type PmStore } from '../server/utils/pmStore'
import { answerWake, frameInput, hhmm, noticeLines, replyTarget, saidOf, sendThenLog, typed, userActedOn, userRepliedTo, type ReplyTarget } from '../server/utils/pmReply'
import { coreInput, coreSend, type CoreInputDeps } from '../server/utils/coreInput'
import { coordinatorsView } from '../server/utils/pmCoordinator'
import { createDelivered, type DeliveredRecord } from '../server/utils/delivered'
import { createHeld } from '../server/utils/coreHeld'
import { wakeTick } from '../server/utils/pmWakes'
import { MAIN } from '../shared/pm/coordinator'
import { ELSEWHERE_KEPT, ELSEWHERE_MAX_AGE, answeredElsewhere, noticeText, recordElsewhere, repliedAnswered, type Elsewhere } from '../shared/pm/elsewhere'
import { proposalMoot } from '../shared/pm/proposalMoot'
import { cardOf } from '../shared/pm/board'
import { REPLY_QUIET_MS, enqueue } from '../shared/pm/wakes'
import { signalKept } from '../shared/pm/advance'
import { planSteps, type StepState } from '../shared/pm/steps'
import { common, company } from '../shared/pm/examples'
import type { Run, Task } from '../shared/pm/run'
import type { Template } from '../shared/pm/workflow'
import type { Pane } from '../shared/types'

let dir = '', store: PmStore
const NOW = Date.now()
const state = (at: number): StepState => ({ at, started: true, proofs: {}, rounds: {} })
const run = (task: string, over: Partial<Run> = {}): Run => ({ id: `r-${task}-${over.role ?? 'worker'}`, task, role: 'worker', program: 'claude', model: 'm', machine: '', worktree: '/w', branch: 'b', instructions: 'i', terminal: 'host/t1', attempt: 1, state: 'running', startedAt: 1, ...over })

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-reply-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await store.saveTemplate(company)
  await store.saveTemplate(common)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'CO', name: 'Company', machine: '', path: '/src/co', template: 'company', addedAt: 1 }] }))
  await store.saveCoordinator({ project: 'CO', tokenHash: '', terminal: 'host/co' })
  await store.saveCoordinator({ project: MAIN, tokenHash: '', terminal: 'host/alfred' })
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const working = async () => {
  const task = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
  await store.saveTask({ ...task, state: 'working', step: state(1) })
  await store.saveRun(run(task.id))
  return task.id
}
const userLines = async (id: string) => ((await store.task(id))!.log ?? []).filter(l => l.by === 'user').map(l => l.text)

describe('a message sent from the conversation', () => {
  // coreSend as prompt.post.ts calls it (raw: coreInput with text and Enter, as input.post.ts): a delivery
  // memory (retries), the queue held while installing, and the reply's run noted before the send;
  // `typing` runs while terminal.send types it.
  const send = (installing = false, typing?: () => Promise<unknown>, raw = false) => {
    let saved: DeliveredRecord[] | null = null
    const delivered = createDelivered({ load: () => saved, save: (l) => { saved = l } })
    const pane = { id: 't1', workspace: 'w1', coreAddress: 'host/t1', agent: 'codex', installing } as Pane
    const call = async (method: string) => { if (method === 'terminal.send') await typing?.(); return { started: true } as never }
    const d: CoreInputDeps = { call, pane: () => pane, panes: () => [pane], refresh: () => {}, turnSettleMs: 0, delivered, held: createHeld(async () => {}) }
    return (text: string, client_id?: string) => {
      let target: ReplyTarget | undefined
      return sendThenLog(
        beforeSend => (raw ? coreInput(d, { pane_id: 't1', text, keys: ['enter'], client_id }, { beforeSend }) : coreSend(d, { pane_id: 't1', text, client_id }, { holdWhileInstalling: true, beforeSend })),
        async () => { target = await replyTarget(store, 'host/t1', text) },
        () => userRepliedTo(store, 'host/t1', text, NOW, target ?? null),
      )
    }
  }

  it('is logged once delivered, and once for a retry with the same client id', async () => {
    const id = await working()
    const s = send()
    await Promise.all([s('use squash', 'w-a'), s('use squash', 'w-a')])
    expect(await s('use squash', 'w-a')).toMatchObject({ delivered: true })
    expect(await userLines(id)).toEqual(['you replied to the worker: use squash'])
  })

  it('is logged for raw input too (text and Enter), and once for a retry with the same client id', async () => {
    const id = await working()
    const s = send(false, undefined, true)
    await Promise.all([s('use squash', 'w-c'), s('use squash', 'w-c')])
    expect(await s('use squash', 'w-c')).toMatchObject({ delivered: true })
    expect(await userLines(id)).toEqual(['you replied to the worker: use squash'])
    expect((await store.task(id))!.replied).toMatchObject({ role: 'worker', said: 'use squash' })
  })

  it('is not logged while held for an installing agent, nor as a slash command', async () => {
    const id = await working()
    expect(await send(true)('use squash', 'w-b')).toMatchObject({ queued: expect.anything() })
    await send()('/compact')
    expect(await userLines(id)).toEqual([])
    expect((await store.task(id))!.replied).toBeUndefined()
  })

  it('leaves the mark off when the agent\'s report is accepted while it is typed, but logs and tells it', async () => {
    const id = await working()
    const report = () => store.updateTask(id, t => ({ ...t, ...signalKept(t, 'work', { kind: 'report' }, { note: 'done', verdict: '' }) }))
    expect(await send(false, report)('go on')).toMatchObject({ started: true })
    const task = (await store.task(id))!
    expect(task.workReports).toHaveLength(1)
    expect(cardOf(task, planSteps(company, { type: 'feature' }), [], NOW).replied).toBeUndefined()
    expect(await userLines(id)).toEqual(['you replied to the worker: go on'])
    expect((await store.replies('CO')).map(e => e.said)).toEqual(['go on'])
  })
})

describe('the run it answers', () => {
  it('is the newest live worker or reviewer run behind the terminal', async () => {
    const id = await working()
    const other = (await store.addTask({ project: 'CO', title: 'Other', type: 'feature' })).id
    await store.saveRun(run(other, { id: 'r-new', role: 'reviewer', startedAt: 5 }))
    expect(await userRepliedTo(store, 'host/t1', `  go\n  on ${'x'.repeat(200)}`, NOW)).toBe(true)
    expect(await userLines(id)).toEqual([])
    expect((await userLines(other))[0]).toMatch(/^you replied to the reviewer: go on x+…$/)
  })

  it('ignores an ended run and a coordinator\'s terminal', async () => {
    const id = await working()
    await store.saveRun(run(id, { state: 'ended' }))
    expect(await userRepliedTo(store, 'host/t1', 'hi', NOW)).toBe(false)
    expect(await userRepliedTo(store, 'host/co', 'hi', NOW)).toBe(false)
    expect(await userLines(id)).toEqual([])
    // Nobody is told of what is no reply to a task's agent, and its coordinator is not woken by its own message.
    expect(await store.wakes(NOW)).toEqual([])
    expect(await store.replies('CO')).toEqual([])
  })
})

it('shows on the card until the agent reports, gives a verdict or asks, which the engine notes on the mark', async () => {
  const id = await working()
  await userRepliedTo(store, 'host/t1', 'go on', NOW)
  const plan = planSteps(company, { type: 'feature' }), task = (await store.task(id))!
  expect(cardOf(task, plan, [], NOW).replied).toEqual({ at: NOW, role: 'worker', said: 'go on' })
  const reported = { ...task, ...signalKept(task, 'work', { kind: 'report' }, { note: 'done', verdict: '' }) }
  expect(reported.replied).toEqual({ at: NOW, role: 'worker', said: 'go on', answered: 'report' })
  expect(cardOf(reported, plan, [], NOW).replied).toBeUndefined()
  expect(signalKept(task, 'review', { kind: 'verdict' }, { note: '', verdict: '{}' }).replied).toMatchObject({ answered: 'verdict' })
  // A question closes it the same way; the first answer stays; no reply, no mark.
  expect(repliedAnswered(task, 'question')).toEqual({ at: NOW, role: 'worker', said: 'go on', answered: 'question' })
  expect(repliedAnswered(reported, 'verdict')).toBe(reported.replied)
  expect(repliedAnswered({}, 'report')).toBeUndefined()
})

// The engine's wake tick: each `wake(key)` queues an immediate wake for a coordinator and ticks, giving what
// was typed into it. `during(terminal)` runs while a wake is being typed. Another coordinator whose wake is
// due goes in the same tick, as in the engine.
const wakes = (during?: (terminal: string) => Promise<unknown>) => {
  const to: Record<string, string[]> = {}
  const call = async (method: string, params: Record<string, string>) => {
    if (method === 'terminal.get') return { status: 'idle' }
    if (method === 'terminal.send') { (to[params.terminal!] ??= []).push(params.text!); await during?.(params.terminal!) }
    return {}
  }
  let n = 0
  const wake = async (key: string) => {
    const at = NOW + 100_000 * ++n
    await store.saveWakes([enqueue([], key, ['hello'], at, `w${n}`, true)])
    expect(await wakeTick({ store, call, machines: () => [], panes: () => [] } as unknown as Parameters<typeof wakeTick>[0], at + 1000)).toContain(key)
    return to[key === MAIN ? 'host/alfred' : 'host/co']!.at(-1)!
  }
  return { wake }
}

// One tick of the engine at `now` (`hello`: an immediate wake queued for `key` first): the coordinators it
// woke and what it typed into each.
const tick = async (now: number, hello?: { key: string, text: string }) => {
  if (hello) await store.saveWakes([enqueue([], hello.key, [hello.text], now, `h${now}`, true)])
  const typedTo: Record<string, string> = {}
  const call = async (method: string, params: Record<string, string>) => {
    if (method === 'terminal.get') return { status: 'idle' }
    if (method === 'terminal.send') typedTo[params.terminal === 'host/alfred' ? MAIN : 'CO'] = params.text!
    return {}
  }
  const keys = await wakeTick({ store, call, machines: () => [], panes: () => [] } as unknown as Parameters<typeof wakeTick>[0], now)
  return { keys, typedTo }
}
const replyWakes = async () => (await store.wakes(NOW)).filter(w => w.kind === 'reply')

describe('a reply wakes the coordinator of its task', () => {
  it('once the user paused: the Reply wake says it, Alfred says it in his next ordinary wake, and neither repeats it', async () => {
    const id = await working()
    await userRepliedTo(store, 'host/t1', 'take the second option', NOW)
    const [w, ...more] = await store.wakes(NOW)
    expect(more).toEqual([])
    const said = `You replied to ${id}'s worker at ${hhmm(NOW)} UTC: take the second option`
    expect(w).toMatchObject({ coordinator: 'CO', kind: 'reply', about: `${id} (reply)`, reasons: [said], after: NOW + REPLY_QUIET_MS })
    expect((await tick(NOW + REPLY_QUIET_MS - 1)).keys).toEqual([])
    const sent = await tick(NOW + REPLY_QUIET_MS)
    expect(sent.keys).toEqual(['CO'])
    expect(sent.typedTo.CO).toContain(`Reply: ${id} (reply), wake ${w!.id}`)
    expect(sent.typedTo.CO).toContain(said)
    expect(sent.typedTo.CO).not.toContain('replied directly')
    expect(await store.replies('CO')).toEqual([])
    // A reply is no answer to a card: it is kept in no record, and no view carries it.
    for (const key of ['CO', MAIN]) expect((await store.coordinator(key))!.elsewhere).toBeUndefined()
    for (const v of await coordinatorsView(store)) expect(v.elsewhere).toBeUndefined()
    const notice = `User replied directly to ${id}'s worker at ${hhmm(NOW)} UTC: take the second option`
    const { wake } = wakes()
    expect([await wake(MAIN), await wake('CO'), await wake(MAIN)].map(s => s.includes(notice))).toEqual([true, false, false])
  })

  it('is not said again in an ordinary wake of the coordinator that goes first; the Reply wake still has it', async () => {
    const id = await working()
    await userRepliedTo(store, 'host/t1', 'take the second option', NOW)
    const first = await tick(NOW + 1000, { key: 'CO', text: 'hello' })
    expect(first.typedTo.CO).toContain('hello')
    expect(first.typedTo.CO).not.toContain('take the second option')
    expect(await store.replies('CO')).toEqual([])
    expect((await replyWakes()).filter(w => !w.deliveredAt).map(w => w.reasons)).toEqual([[`You replied to ${id}'s worker at ${hhmm(NOW)} UTC: take the second option`]])
    expect((await store.replies(MAIN)).map(e => e.said)).toEqual(['take the second option'])
  })

  it('joins the replies of a minute into one wake that goes 15 s after the last, a minute after the first at the latest', async () => {
    await working()
    const after = async () => (await replyWakes()).filter(w => !w.deliveredAt).map(w => w.after)
    await userRepliedTo(store, 'host/t1', 'first', NOW)
    await userRepliedTo(store, 'host/t1', 'second', NOW + 10_000)
    expect(await after()).toEqual([NOW + 25_000])
    expect(await replyWakes()).toHaveLength(1)
    expect((await tick(NOW + 24_999)).keys).toEqual([])
    const ok = await tick(NOW + 25_000)
    expect(ok.keys).toEqual(['CO'])
    expect(ok.typedTo.CO).toContain(': first')
    expect(ok.typedTo.CO).toContain(': second')
    // Kept replying: the first of them still goes a minute after itself.
    await userRepliedTo(store, 'host/t1', 'third', NOW + 100_000)
    await userRepliedTo(store, 'host/t1', 'fourth', NOW + 150_000)
    expect(await after()).toEqual([NOW + 160_000])
  })

  it('makes one wake of replies made at once', async () => {
    await working()
    await Promise.all(['a', 'b', 'c'].map((said, i) => userRepliedTo(store, 'host/t1', said, NOW + i)))
    const w = await replyWakes()
    expect(w).toHaveLength(1)
    expect(w[0]!.reasons.map(r => r.slice(-1)).sort()).toEqual(['a', 'b', 'c'])
  })

  it('does not wake a coordinator that is not running; its next ordinary wake says it', async () => {
    const id = await working()
    await store.saveCoordinator({ project: 'CO', tokenHash: '' })
    await userRepliedTo(store, 'host/t1', 'go on', NOW)
    expect(await store.wakes(NOW)).toEqual([])
    expect((await store.replies('CO')).map(e => e.woken)).toEqual([undefined])
    await store.saveCoordinator({ project: 'CO', tokenHash: '', terminal: 'host/co' })
    expect(await wakes().wake('CO')).toContain(`User replied directly to ${id}'s worker at ${hhmm(NOW)} UTC: go on`)
  })
})

describe('the agent answers the reply', () => {
  // The task as the engine leaves it once its agent answered: the reply's mark closed.
  const answered = async (how: 'report' | 'verdict' | 'question', over: Partial<Task> = {}, at = NOW) => {
    const id = await working()
    await store.updateTask(id, t => ({ ...t, replied: { at, role: how === 'verdict' ? 'reviewer' : 'worker', said: 'use B', answered: how }, ...over }))
    return id
  }
  const unsent = async () => (await replyWakes()).filter(w => !w.deliveredAt)

  it('wakes its coordinator once with the report, and drops the mark', async () => {
    const id = await answered('report', { workReports: [{ step: 'work', text: 'Done with B.\nAll tests pass.' }] })
    await tick(NOW + 1000)
    expect((await store.task(id))!.replied).toBeUndefined()
    expect((await unsent()).map(w => [w.coordinator, w.about, w.reasons])).toEqual([['CO', `${id} (reply)`, [`${id}'s worker answered: Done with B. All tests pass.`]]])
    await tick(NOW + 2000)
    expect(await unsent()).toHaveLength(1)
  })

  it('wakes with the question', async () => {
    const q = await answered('question', { question: 'Postgres or SQLite?' })
    await tick(NOW + 1000)
    expect((await unsent()).flatMap(w => w.reasons)).toEqual([`${q}'s worker answered: Postgres or SQLite?`])
  })

  it('says a verdict is in, without its text', async () => {
    const id = await answered('verdict')
    await tick(NOW + 1000)
    expect((await unsent()).flatMap(w => w.reasons)).toEqual([`${id}'s reviewer answered: it gave its verdict (see the task)`])
  })

  it('wakes nobody for an answer to a reply more than six hours old, or for a coordinator that is not running; the mark still goes', async () => {
    const old = await answered('report', {}, NOW - 6 * 3_600_000 - 1)
    await tick(NOW)
    expect((await store.task(old))!.replied).toBeUndefined()
    expect(await unsent()).toEqual([])
    await store.saveCoordinator({ project: 'CO', tokenHash: '' })
    const idle = await answered('report')
    await tick(NOW + 1000)
    expect((await store.task(idle))!.replied).toBeUndefined()
    expect(await unsent()).toEqual([])
  })

  it('leaves an open mark alone; a reply made since its stale copy was read keeps its own mark', async () => {
    const id = await working()
    await userRepliedTo(store, 'host/t1', 'use B', NOW)
    await tick(NOW + 1000)
    expect((await store.task(id))!.replied).toMatchObject({ said: 'use B' })
    expect((await replyWakes()).flatMap(w => w.reasons).some(r => r.includes('answered'))).toBe(false)
    await store.updateTask(id, t => ({ ...t, replied: { ...t.replied!, answered: 'report' } }))
    const stale = (await store.task(id))!
    await userRepliedTo(store, 'host/t1', 'another', NOW + 5000)
    await answerWake(store, stale, NOW + 6000)
    expect((await store.task(id))!.replied).toMatchObject({ said: 'another' })
    expect((await replyWakes()).flatMap(w => w.reasons).some(r => r.includes('answered'))).toBe(false)
  })
})

it('keeps every reply made at once, for the coordinator and for Alfred', async () => {
  await working()
  await Promise.all(['a', 'b', 'c'].map((said, i) => userRepliedTo(store, 'host/t1', said, NOW + i)))
  for (const key of ['CO', MAIN]) expect((await store.replies(key)).map(e => e.said).sort()).toEqual(['a', 'b', 'c'])
})

it('tells Alfred at the next wake a reply made while a wake is typed, even at the same millisecond', async () => {
  const id = await working()
  await userRepliedTo(store, 'host/t1', 'first', NOW)
  let once = true
  const { wake } = wakes(async (terminal) => { if (once && terminal === 'host/alfred') { once = false; await userRepliedTo(store, 'host/t1', 'second', NOW) } })
  expect(await wake(MAIN)).toContain(`${id}'s worker at ${hhmm(NOW)}`)
  const next = await wake(MAIN)
  expect(next).toContain(': second')
  expect(next).not.toContain(': first')
})

it('says ten replies a wake and keeps the rest for the next one', async () => {
  await working()
  for (let i = 1; i <= 11; i++) await userRepliedTo(store, 'host/t1', `reply ${i}`, NOW + i)
  const { wake } = wakes()
  const first = await wake(MAIN)
  expect(first).toContain(': reply 10')
  expect(first).not.toContain(': reply 11')
  expect(first).toContain('and 1 more')
  const second = await wake(MAIN)
  expect(second).toContain(': reply 11')
  expect(second).not.toContain(': reply 1\n')
})

it('ends the mark at the next report once the kept reports are full', async () => {
  const id = await working()
  const full = Array.from({ length: 20 }, (_, i) => ({ step: 'work', text: `r${i}` }))
  await store.updateTask(id, t => ({ ...t, workReports: full }))
  await userRepliedTo(store, 'host/t1', 'go on', NOW)
  const plan = planSteps(company, { type: 'feature' })
  const after = await store.updateTask(id, t => ({ ...t, ...signalKept(t, 'work', { kind: 'report' }, { note: 'r20', verdict: '' }) }))
  expect(after!.workReports).toHaveLength(20)
  expect(cardOf(after!, plan, [], NOW).replied).toBeUndefined()
})

it('gives the time in UTC, whatever the server\'s zone', () => {
  expect(hhmm(Date.UTC(2026, 0, 2, 14, 32))).toBe('14:32')
})

it('keeps a reply recorded while another save writes the coordinator\'s record from an older copy', async () => {
  const id = await working()
  const save = store.saveCoordinator
  let once = true
  store.saveCoordinator = async (c) => {
    if (once && c.project === 'CO') { once = false; await userRepliedTo(store, 'host/t1', 'during gather', NOW) }
    return save(c)
  }
  const { wake } = wakes()
  const said = [await wake(MAIN), await wake(MAIN)].join('\n')
  expect(once).toBe(false)
  expect(said).toContain(`${id}'s worker at ${hhmm(NOW)} UTC: during gather`)
  // Its Reply wake, made in the same tick, is not lost either.
  expect((await replyWakes()).flatMap(w => w.reasons).some(r => r.endsWith(': during gather'))).toBe(true)
})

describe('a step button or Mark done', () => {
  it('wakes no one; both coordinators say it in their next ordinary wake, and keep it for their cards', async () => {
    const id = await working()
    await userActedOn(store, id, 'step', NOW)
    await userActedOn(store, id, 'done', NOW + 1000)
    expect(await store.wakes(NOW)).toEqual([])
    expect((await store.task(id))!.replied).toBeUndefined()
    const step = `User acted on ${id}'s step themselves at ${hhmm(NOW)} UTC`, done = `User marked ${id} done at ${hhmm(NOW + 1000)} UTC`
    const { wake } = wakes()
    const said = [await wake('CO'), await wake(MAIN), await wake('CO')]
    for (const s of said.slice(0, 2)) { expect(s).toContain(step); expect(s).toContain(done) }
    expect(said[2]).not.toContain(done)
    // Said, they stay in each record, for the cards.
    for (const key of ['CO', MAIN]) expect((await store.coordinator(key))!.elsewhere!.map(e => [e.what, e.task])).toEqual([['step', id], ['done', id]])
    for (const v of await coordinatorsView(store)) expect(v.elsewhere!.map(e => e.what)).toEqual(['step', 'done'])
    // A task that is not there is no one's news.
    await userActedOn(store, 'CO-99', 'done', NOW)
    expect((await store.coordinator('CO'))!.elsewhere).toHaveLength(2)
    expect(await store.replies('CO')).toEqual([])
  })

  it('makes no record for a project that has none, and Alfred still hears', async () => {
    await fs.rm(path.join(path.dirname(store.files.projects), 'coordinators', 'CO.json'))
    const id = await working()
    await userActedOn(store, id, 'step', NOW)
    expect(await store.coordinator('CO')).toBeNull()
    expect((await store.coordinator(MAIN))!.elsewhere).toHaveLength(1)
    expect((await store.replies('CO')).map(e => e.what)).toEqual(['step'])
  })
})

describe('the entries kept', () => {
  const e = (i: number, over: Partial<Elsewhere> = {}): Elsewhere => ({ id: `e${i}`, task: 'CO-1', shown: 'CO-1', at: NOW + i, what: 'reply', role: 'worker', said: `s${i}`, ...over })

  it('says ten at most, counts the rest, and drops with them what a Reply wake carried', () => {
    const { lines, ids } = noticeLines([e(0, { woken: true }), ...Array.from({ length: 11 }, (_, i) => e(i + 1))])
    expect(lines).toHaveLength(11)
    expect(lines[0]).toBe(`User replied directly to CO-1's worker at ${hhmm(NOW + 1)} UTC: s1`)
    expect(lines[9]).toContain(': s10')
    expect(lines[10]).toContain('and 1 more')
    expect(ids).toEqual(['e0', ...Array.from({ length: 10 }, (_, i) => `e${i + 1}`)])
    expect(noticeLines([e(0, { woken: true })])).toEqual({ lines: [], ids: ['e0'] })
    expect(noticeLines(undefined)).toEqual({ lines: [], ids: [] })
  })

  it('keeps the last 50 and drops those older than 7 days', () => {
    let list: Elsewhere[] = []
    for (let i = 0; i < 60; i++) list = recordElsewhere(list, e(i, { at: 1000 + i }), 1000 + i)
    expect(list).toHaveLength(ELSEWHERE_KEPT)
    expect(list[0]!.at).toBe(1010)
    expect(recordElsewhere(list, e(99, { at: ELSEWHERE_MAX_AGE + 2000 }), ELSEWHERE_MAX_AGE + 2000).map(x => x.id)).toEqual(['e99'])
  })

  it('the view drops the expired ones too', async () => {
    const old = e(1, { what: 'step', at: NOW - ELSEWHERE_MAX_AGE - 1000 }), fresh = e(2, { what: 'step', at: NOW - 1000 })
    await store.saveCoordinator({ ...(await store.coordinator('CO'))!, elsewhere: [old, fresh] })
    expect((await coordinatorsView(store)).find(v => v.project === 'CO')!.elsewhere).toEqual([fresh])
  })

  it('words each notice', () => {
    expect(noticeText(e(1, { shown: 'SRC-46' }), '14:05')).toBe('User replied directly to SRC-46\'s worker at 14:05 UTC: s1')
    expect(noticeText(e(1, { what: 'step' }), '09:00')).toBe('User acted on CO-1\'s step themselves at 09:00 UTC')
    expect(noticeText(e(1, { what: 'done' }), '09:00')).toBe('User marked CO-1 done at 09:00 UTC')
  })
})

describe('the card matcher', () => {
  const step: Elsewhere = { id: 'a', task: 'CP-9', shown: 'CMP-9', at: 100, what: 'step' }
  it('finds the entry whose shown or stored id is a whole word of the message, and newer than it', () => {
    expect(answeredElsewhere([step], { text: 'Should CMP-9 merge now?', at: 50 })).toBe(step)
    expect(answeredElsewhere([step], { text: 'About CP-9: merge?', at: 50 })).toBe(step)
    expect(answeredElsewhere([step], { text: 'Should CMP-9 merge now?', at: 100 })).toBeUndefined()
    expect(answeredElsewhere([step], { text: 'CMP-90 and xCMP-9 and cmp-9 and CMP-9x', at: 50 })).toBeUndefined()
    expect(answeredElsewhere([], { text: 'CMP-9', at: 0 })).toBeUndefined()
  })
  it('takes the newest, and never counts a reply to the task\'s agent as the card\'s answer', () => {
    const reply: Elsewhere = { id: 'b', task: 'CP-9', shown: 'CMP-9', at: 200, what: 'reply', role: 'worker', said: 'ok' }
    const done: Elsewhere = { ...step, id: 'c', at: 150, what: 'done' }
    expect(answeredElsewhere([reply], { text: 'Should CMP-9 merge now?', at: 50 })).toBeUndefined()
    expect(answeredElsewhere([step, done, reply], { text: 'CMP-9?', at: 50 })).toBe(done)
  })
})

describe('the lines the user submits in a terminal', () => {
  const lines = (...chunks: string[]) => chunks.reduce<{ buf: string, lines: string[] }>((s, c) => { const t = typed(s.buf, c); return { buf: t.buf, lines: [...s.lines, ...t.lines] } }, { buf: '', lines: [] }).lines
  it('logs a line once, on Enter, keystroke by keystroke', () => {
    expect(lines('h', 'i', ' ', 't', 'here')).toEqual([])
    expect(lines('h', 'i', ' ', 'there', '\r')).toEqual(['hi there'])
    expect(lines('one\rtwo\r')).toEqual(['one', 'two'])
  })
  it('ignores control sequences, edits with Backspace and clears with Ctrl-U or Ctrl-C', () => {
    expect(lines('\x1b[A\x1b[1;5Cab\x1b[Ic\x7f\x7fx\r')).toEqual(['ax'])
    expect(lines('\x1b[<0;10;5Mhi\x1bOP\r')).toEqual(['hi'])
    expect(lines('draft\x15\r', 'draft\x03\r')).toEqual([])
  })
  it('a bracketed paste is one line with its breaks kept as spaces, sent by Enter', () => {
    expect(lines('\x1b[200~first\nsecond\x1b[201~')).toEqual([])
    expect(lines('\x1b[200~first\nsecond\x1b[201~', '\r')).toEqual(['first second'])
  })
  it('a blank Enter logs nothing', () => { expect(lines('\r', '  \r')).toEqual([]) })
  it('reads the browser\'s frames: text, bytes, pastes and keys', () => {
    expect(frameInput(JSON.stringify({ type: 'terminal.input', text: 'a\r' }))).toBe('a\r')
    expect(frameInput(JSON.stringify({ type: 'terminal.input', bytes: Buffer.from('é\r').toString('base64') }))).toBe('é\r')
    expect(frameInput(JSON.stringify({ type: 'paste', text: '/tmp/x.png' }))).toBe('/tmp/x.png')
    expect(frameInput(JSON.stringify({ type: 'keys', keys: ['enter'] }))).toBe('\r')
    expect(frameInput(JSON.stringify({ type: 'resize', cols: 1 }))).toBeUndefined()
    expect(frameInput('not json')).toBeUndefined()
  })
  it('keeps the first ~80 characters on one line', () => {
    expect(saidOf('a\n\n b')).toBe('a b')
    expect(saidOf('y'.repeat(81))).toHaveLength(80)
    expect(saidOf('y'.repeat(80))).toBe('y'.repeat(80))
  })
})

describe('a proposal already answered elsewhere', () => {
  const base: Template = structuredClone(common)
  const next: Template = structuredClone(common)
  next.taskTypes[Object.keys(next.taskTypes)[0]!]!.steps.push({ id: 'extra' })
  const p = (by?: string) => ({ at: 100, template: next, ...(by ? { by } : {}) })
  it('waits while its change is not made and nobody else saved the workflow', () => {
    expect(proposalMoot(p('CO'), base, [], [], 'CO')).toBeUndefined()
    expect(proposalMoot(p('CO'), base, [{ at: 50, by: 'user' }, { at: 150, by: 'user' }, { at: 160, by: 'coordinator CO' }], [], 'CO')).toBeUndefined()
  })
  it('is moot once its change is already in the workflow', () => {
    expect(proposalMoot(p('CO'), next, [], [], 'CO')).toBe('already applied')
  })
  it('is moot when the workflow was saved since by the other coordinator', () => {
    expect(proposalMoot(p('CO'), base, [{ at: 150, by: 'main coordinator' }], [], 'CO')).toBe('applied through Alfred')
    expect(proposalMoot(p('main'), base, [{ at: 150, by: 'coordinator CO' }], [], 'CO')).toBe('applied through the project\'s coordinator')
    expect(proposalMoot(p('CO'), base, [{ at: 90, by: 'main coordinator' }], [], 'CO')).toBeUndefined()
  })
  it('is moot when its own answer was kept', () => {
    expect(proposalMoot(p('CO'), base, [], [{ outcome: 'accepted', proposedAt: 100 }], 'CO')).toBe('applied elsewhere')
    expect(proposalMoot(p('CO'), base, [], [{ outcome: 'refused', proposedAt: 100 }], 'CO')).toBe('cancelled elsewhere')
    expect(proposalMoot(p('CO'), base, [], [{ outcome: 'replaced', proposedAt: 100 }, { outcome: 'refused', proposedAt: 7 }], 'CO')).toBeUndefined()
  })
  it('shows on the coordinator\'s view', async () => {
    await store.saveWorkflow('CO', company)
    const current = (await store.workflow('CO'))!
    const changed: Template = structuredClone(current)
    changed.taskTypes[Object.keys(changed.taskTypes)[0]!]!.steps.push({ id: 'extra' })
    await store.saveCoordinator({ ...(await store.coordinator('CO'))!, proposal: { template: changed, diff: '', at: NOW, base: current.version ?? 1, by: 'CO' } })
    expect((await coordinatorsView(store)).find(v => v.project === 'CO')!.proposalElsewhere).toBeUndefined()
    await store.saveWorkflow('CO', changed, { by: 'main coordinator' })
    const view = (await coordinatorsView(store)).find(v => v.project === 'CO')!
    expect(view.proposal).toBeDefined()
    expect(view.proposalElsewhere).toMatch(/^(already applied|applied through)/)
  })
})
