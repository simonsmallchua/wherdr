// A wake starts a stopped coordinator, which stops again once at rest
// (server/utils/pmCoordinatorRest.ts), through the wake tick.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { runNow, wakeTick, type WakeDeps } from '../server/utils/pmWakes'
import { leftOpen } from '../server/utils/pmCoordinatorRest'
import { resumeCoordinators } from '../server/utils/pmCoordinatorResume'
import { askCoordinator } from '../server/utils/pmReport'
import { noteTurn } from '../server/utils/pmCoordinator'
import { chatPolled, forgetTalk, userWrote } from '../server/utils/pmTalk'
import { HerdrError } from '../server/utils/herdr'
import { DEFAULT_AUTOPILOT } from '../shared/pm/autopilot'
import { MAIN } from '../shared/pm/coordinator'
import { ackWakes, enqueue } from '../shared/pm/wakes'
import { company as example } from '../shared/pm/examples'
import type { ChatItem, Pane } from '../shared/types'

const settings = vi.hoisted(() => ({ value: {} as Record<string, string> }))
vi.mock('../server/utils/settings', async orig => ({ ...(await orig<object>()), readSettings: async () => settings.value }))

// The example with a step its coordinator holds.
const company = structuredClone(example)
company.taskTypes.feature!.steps.splice(-2, 1, { id: 'deploy', column: 'Deploy', holder: 'coordinator', ends: 'report', timeout: '90m', instructions: 'Watch the deploy.' })
const SEC = 1000, MIN = 60 * SEC
let dir = '', store: ReturnType<typeof createPmStore>
// herdr-core's terminals by address, and what it was asked.
let terminals: Record<string, { state: string, reason?: string, finished_ms?: number }> = {}
let runs: string[] = [], sent: string[] = [], killed: string[] = [], pushes: string[] = []
let pane: Partial<Pane> = {}, items: ChatItem[] | null = null, jobs: number | null = 0, runError: Error | null = null
const said = (text: string, at = Date.now() + 5 * SEC): ChatItem => ({ role: 'assistant', text, ts: new Date(at).toISOString() })
const deps = () => ({
  store, pollMs: 1, readyWatchMs: 5, launchWatchMs: 1,
  call: async (method: string, p: Record<string, unknown>) => {
    if (method === 'machine.exec') return { code: 0, stdout: Buffer.from(String((p.argv as string[])[2]).includes('$HOME"') ? '/h' : '').toString('base64') }
    if (method === 'terminal.get') { const t = terminals[p.terminal as string]; return t ? { ...t, status: t.state === 'live' ? pane.status ?? 'idle' : null } : Promise.reject(new HerdrError('not_found', 'not found')) }
    if (method === 'terminal.read') return { text: '> ' }
    if (method === 'terminal.send') { sent.push(String(p.text)); return {} }
    if (method === 'terminal.kill') { if (terminals[p.terminal as string]?.state === 'live') killed.push(p.terminal as string); terminals[p.terminal as string] = { state: 'finished', reason: 'killed' }; return {} }
    if (method === 'terminal.run') {
      if (runError) throw runError
      runs.push(p.line as string)
      const address = `host/t${10 + runs.length}`
      terminals[address] = { state: 'live' }
      return { address }
    }
    return {}
  },
  machines: () => [{ key: '', label: 'here', local: true, status: 'online' }],
  panes: () => Object.entries(terminals).filter(([, t]) => t.state === 'live').map(([coreAddress]) => ({ id: coreAddress, coreAddress, status: 'idle', agent: 'claude', ...pane })),
  chat: async () => items, openJobs: async () => jobs,
  notify: async (title: string) => { pushes.push(title) },
}) as unknown as WakeDeps
const rec = async () => (await store.coordinator('CO'))!
const log = async () => (await store.projectLog('CO')).map(e => e.text)
const wake = async (id = 'w1', at = Date.now()) => store.saveWakes([enqueue(await store.wakes(), 'CO', ['CO-1 (Fix): done'], at, id)])
const ack = async (id = 'w1', at = Date.now()) => store.saveWakes(ackWakes(await store.wakes(), 'CO', [id], at).changed)
const choose = async (stopWoken: boolean | undefined) => store.saveCoordinator({ ...(await rec()), autopilot: { ...DEFAULT_AUTOPILOT, ...(stopWoken === undefined ? {} : { stopWoken }) } })
// Woken while stopped, delivered, answered and acked: at rest from the next tick.
async function handled(now = Date.now()) {
  await wake()
  await wakeTick(deps(), now)
  await wakeTick(deps(), now + 30 * SEC)
  expect(sent).toHaveLength(1)
  items = [said('Placed the next task.')]
  await ack('w1', now + 40 * SEC)
}
const rest = async (from: number) => { await wakeTick(deps(), from); await wakeTick(deps(), from + 2 * MIN) }

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-rest-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await store.saveTemplate(company)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'CO', name: 'Company', machine: '', path: '/src/co', template: 'company', addedAt: 1 }] }))
  await store.saveCoordinator({ project: 'CO', tokenHash: 'x', terminal: 'host/t1', ran: { program: 'claude' }, quiet: true, oneWake: true })
  terminals = { 'host/t1': { state: 'finished', reason: 'killed' } }
  runs = []; sent = []; killed = []; pushes = []; pane = {}; items = null; jobs = 0; runError = null
  settings.value = { stopWokenCoordinators: '1' }
})
afterEach(async () => { for (const t of ['host/t1', 'host/t11', 'host/t12']) forgetTalk(t); await fs.rm(dir, { recursive: true, force: true }) })

describe('a wake of a stopped coordinator', () => {
  it('off (the default), or off for the project: it stays stopped and the wake waits', async () => {
    await wake()
    settings.value = {}
    await wakeTick(deps())
    settings.value = { stopWokenCoordinators: '1' }
    await choose(false)
    await wakeTick(deps())
    expect(runs).toEqual([])
    expect((await store.wakes())[0]).toMatchObject({ id: 'w1', tries: 0 })
    expect((await store.wakes())[0]).not.toHaveProperty('endedAt')
  })

  it('on: started with its last conversation, given the wake, then stopped again once at rest', async () => {
    const now = Date.now()
    await handled(now)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toContain('--continue')
    expect(sent[0]).toContain('wake w1')
    await wakeTick(deps(), now + MIN)
    await wakeTick(deps(), now + 2 * MIN)
    expect(killed).toEqual([])
    await wakeTick(deps(), now + 3 * MIN)
    expect(killed).toEqual(['host/t11'])
    expect(await rec()).toMatchObject({ terminal: 'host/t11' })
    expect(await rec()).not.toHaveProperty('wokenBy')
    expect(await log()).toEqual(['started the stopped coordinator for wake w1', 'stopped again after wake w1: nothing to coordinate'])
    // Its next wake starts it again; the stop never reads as "not answering".
    await wakeTick(deps(), now + 30 * MIN)
    expect(pushes).toEqual([])
    await wake('w2', now + 31 * MIN)
    await wakeTick(deps(), now + 31 * MIN)
    expect(runs).toHaveLength(2)
  })

  it('on for the project alone does the same, Wake now too', async () => {
    settings.value = {}
    await choose(true)
    await runNow(deps(), 'CO')
    expect(runs).toHaveLength(1)
    expect((await rec()).wokenBy).toMatchObject({ terminal: 'host/t11' })
  })

  it('a start that fails is said once and not looped; a machine away is tried again', async () => {
    await wake()
    runError = new HerdrError('offline', 'offline')
    await wakeTick(deps())
    runError = new HerdrError('refused', 'no such program')
    await wakeTick(deps())
    runError = null
    await wakeTick(deps())
    expect(runs).toEqual([])
    expect((await log()).filter(x => x.startsWith('could not start'))).toHaveLength(1)
    // Its stopped conversation is still there to resume.
    expect(await rec()).toMatchObject({ terminal: 'host/t1', ran: { program: 'claude' } })
  })

  it('the user stops it before the wake went: that wake does not start it again', async () => {
    await wake()
    await wakeTick(deps())
    terminals['host/t11'] = { state: 'finished', reason: 'killed' }
    await wakeTick(deps())
    expect(runs).toHaveLength(1)
  })

  it('never Antigravity, whose conversation would be lost, nor Alfred', async () => {
    await store.saveCoordinator({ ...(await rec()), ran: { program: 'agy', model: 'm' } })
    await wake()
    await store.saveCoordinator({ project: MAIN, tokenHash: '', terminal: 'host/t1', ran: { program: 'claude' } })
    await store.saveWakes([enqueue([], MAIN, ['x'], Date.now(), 'm1')])
    await wakeTick(deps())
    expect(runs).toEqual([])
  })
})

describe('it is not stopped', () => {
  const now = Date.now()
  const cases: [string, () => unknown][] = [
    ['the user opened its conversation', () => chatPolled('host/t11')],
    ['the user wrote to it', () => userWrote('host/t11')],
    ['a message reached it for the user (Alfred, a card)', () => noteTurn(store, 'CO', 'relay', 'Do this')],
    ['a background job of its own runs', () => { jobs = 1 }],
    ['its jobs are not known', () => { jobs = null }],
    ['its screen shows a job', () => { pane = { background: '1 shell' } }],
    ['it asks in a card', () => { items = [said('```wherdr\nchoices Yes | No\n```'), said('Noted.')] }],
    ['it asks in prose', () => { items = [said('Which one should go first?')] }],
    ['a permission prompt waits', () => { pane = { prompt: { question: 'Run?', cursor: 0, options: [] } } }],
    ['a turn runs', () => { pane = { status: 'working' } }],
    ['another wake waits', () => store.saveWakes([{ id: 'w9', coordinator: 'CO', reasons: ['x'], createdAt: now, tries: 0, after: now + 60 * MIN }])],
    ['the setting went off', () => { settings.value = {} }],
  ]
  it.each(cases)('%s', async (_, change) => {
    await handled(now)
    await change()
    await rest(now + MIN)
    await wakeTick(deps(), now + 6 * MIN)
    expect(killed).toEqual([])
  })

  it('until its job ends: looked at again 2 min later', async () => {
    await handled(now)
    jobs = 1
    await rest(now + MIN)
    expect(killed).toEqual([])
    jobs = 0
    await wakeTick(deps(), now + 5 * MIN)
    expect(killed).toEqual(['host/t11'])
  })

  it('one the user started, whatever its wakes', async () => {
    terminals['host/t1'] = { state: 'live' }
    await wake()
    await wakeTick(deps(), now)
    items = [said('Done.')]
    await ack()
    await rest(now + MIN)
    expect(sent).toHaveLength(1)
    expect(killed).toEqual([])
  })

  it('while its wake has no ack: it goes a second time first', async () => {
    await wake()
    await wakeTick(deps(), now)
    await wakeTick(deps(), now + 30 * SEC)
    items = [said('Done.')]
    await rest(now + MIN)
    await rest(now + 10 * MIN)
    expect(killed).toEqual([])
    await wakeTick(deps(), now + 16 * MIN)
    expect(sent).toHaveLength(2)
  })
})

describe('its other starts', () => {
  const urls = { local: 'http://127.0.0.1:7690' }
  const asked = async () => {
    const task = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
    const plan = company.taskTypes.feature!.steps, at = plan.findIndex(s => s.holder === 'coordinator')
    await store.saveTask({ ...task, state: 'working', step: { at, started: true, since: 1, proofs: {}, rounds: {}, yourTurn: { reason: 'timeout', badge: 'over 90m' } } })
    await askCoordinator(deps(), task.id, urls)
  }

  it('your message about a task starts it: it stops again too, and stays with the setting off', async () => {
    await asked()
    items = [said('Ended the step.')]
    const now = Date.now()
    // The step's own wake (past its limit), handled too.
    await wakeTick(deps(), now + MIN + SEC)
    for (const w of await store.wakes()) await ack(w.id)
    await rest(now + 2 * MIN)
    expect(killed).toEqual(['host/t11'])
    expect((await log()).at(-1)).toBe('stopped again after your message about a task: nothing to coordinate')
    settings.value = {}
    await asked()
    expect(await rec()).not.toHaveProperty('wokenBy')
  })

  it('taken up again after a restart, it still stops; one that ran for the user stays', async () => {
    const now = Date.now()
    await handled(now)
    terminals['host/t11'] = { state: 'finished', reason: 'stopped_by_restart', finished_ms: now }
    // The wake tick leaves it to the resume.
    await wake('w2')
    await wakeTick(deps(), now + MIN)
    expect(runs).toHaveLength(1)
    await resumeCoordinators(deps())
    expect((await rec()).wokenBy).toMatchObject({ what: 'wake w1', terminal: 'host/t12', at: now })
    await store.saveCoordinator({ ...(await rec()), wokenBy: undefined })
    terminals['host/t12'] = { state: 'finished', reason: 'stopped_by_restart', finished_ms: now }
    await resumeCoordinators(deps())
    expect(await rec()).toMatchObject({ terminal: 'host/t13' })
    expect(await rec()).not.toHaveProperty('wokenBy')
  })
})

it('leftOpen: no answer yet, or a question', () => {
  const at = 1000, a = (text: string, ts = 2000) => said(text, ts)
  expect(leftOpen([], at)).toBe(true)
  expect(leftOpen([a('Done.', 500)], at)).toBe(true)
  expect(leftOpen([a('Done.')], at)).toBe(false)
  expect(leftOpen([a('Shall I?'), a('Done.')], at)).toBe(false)
  expect(leftOpen([a('**Shall I go on?**')], at)).toBe(true)
  expect(leftOpen([a('Pick one.\n```wherdr\nquestions\n```')], at)).toBe(true)
  expect(leftOpen([a('Fixed.\n```js\nok?\n```')], at)).toBe(false)
})
