// A wake starts a stopped coordinator, which stops again once at rest
// (server/utils/pmCoordinatorRest.ts), through the wake tick.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { runNow, wakeTick, type WakeDeps } from '../server/utils/pmWakes'
import { coordinatorStopped, leftOpen, restCoordinators, resumeStopped, stopTerminal, visitedCoordinator } from '../server/utils/pmCoordinatorRest'
import { resumeCoordinators } from '../server/utils/pmCoordinatorResume'
import { wakeIncidents } from '../server/utils/pmRecovery'
import { askCoordinator } from '../server/utils/pmReport'
import { runAlfredCommand } from '../server/utils/alfredCli'
import { tellCardOutcome } from '../server/utils/cardOutcome'
import { deliverFirst } from '../server/utils/coordinatorFirst'
import { ALFRED_TOKEN_FILE, issueAlfredToken, noteTurn, startCoordinator } from '../server/utils/pmCoordinator'
import { userRepliedTo } from '../server/utils/pmReply'
import { chatPolled, forgetTalk, onVisit, userWrote } from '../server/utils/pmTalk'
import { HerdrError } from '../server/utils/herdr'
import { takingTurns } from '../server/utils/terminalTurns'
import { DEFAULT_AUTOPILOT } from '../shared/pm/autopilot'
import { MAIN } from '../shared/pm/coordinator'
import { ackWakes, enqueue, startingWake } from '../shared/pm/wakes'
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
// Run while herdr-core starts a terminal, or while the engine reads the last conversation.
let onRun: (() => Promise<unknown>) | null = null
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
      await onRun?.()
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
const urls = { local: 'http://127.0.0.1:7690' }
// CO as a workspace of API, whose own choice is `stopWoken`.
const member = async (stopWoken?: boolean) => fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [
  { key: 'CO', name: 'Company', machine: '', path: '/src/co', kind: 'workspace', git: false, template: 'company', addedAt: 1 },
  { key: 'API', name: 'Api', machine: '', path: '/src/co/api', workspace: 'CO', addedAt: 1, ...(stopWoken === undefined ? {} : { stopWoken }) },
] }))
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
  terminals = { 'host/t1': { state: 'finished', reason: 'killed', finished_ms: 1 } }
  runs = []; sent = []; killed = []; pushes = []; pane = {}; items = null; jobs = 0; runError = null; onRun = null
  settings.value = { stopWokenCoordinators: '1' }
})
afterEach(async () => {
  vi.restoreAllMocks()
  onVisit(() => {})
  for (const t of ['host/t1', 'host/t11', 'host/t12', 'host/t13']) forgetTalk(t)
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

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

  it('one that waited before the user stopped it does not start it; a new reason does', async () => {
    const stopped = Date.now()
    terminals['host/t1'] = { state: 'finished', reason: 'killed', finished_ms: stopped }
    await wake('w1', stopped - MIN)
    await wakeTick(deps(), stopped + SEC)
    expect(runs).toEqual([])
    // The same reason again says nothing new.
    await wake('w2', stopped + SEC)
    await wakeTick(deps(), stopped + 2 * SEC)
    expect(runs).toEqual([])
    await store.saveWakes([enqueue(await store.wakes(), 'CO', ['CO-2 (Next): done'], stopped + 3 * SEC, 'w3')])
    await wakeTick(deps(), stopped + 4 * SEC)
    expect(runs).toHaveLength(1)
    expect((await store.wakes()).map(w => [w.id, w.reasons.length])).toEqual([['w1', 2]])
  })

  it('one that waited before Stop never starts it, even once herdr-core forgot its terminal', async () => {
    const now = Date.now()
    terminals['host/t1'] = { state: 'live' }
    pane = { status: 'working' }
    await wake('w1', now)
    await wakeTick(deps(), now + SEC)
    // Stopped: herdr-core says so once, then no longer knows the terminal.
    terminals['host/t1'] = { state: 'finished', reason: 'killed', finished_ms: now + 2 * SEC }
    const d = deps(), call = d.call
    d.call = (async (method: string, p: Record<string, unknown>, ms?: number) => {
      const r = await call(method, p, ms)
      if (method === 'terminal.get') delete terminals['host/t1']
      return r
    }) as typeof call
    await wakeTick(d, now + 3 * SEC)
    await wakeTick(deps(), now + 4 * SEC)
    expect(runs).toEqual([])
    // Forgotten at once: no older than the look that found it gone.
    await store.updateCoordinator('CO', f => f && { ...f, rested: undefined })
    await wakeTick(deps(), now + 5 * SEC)
    expect(runs).toEqual([])
  })

  it('Stop during the reads of a Wake now counts from when it ended, not from the Wake now', async () => {
    const now = Date.now() - MIN
    terminals['host/t1'] = { state: 'finished', reason: 'killed', finished_ms: now + 100 }
    await runNow(deps(), 'CO', now)
    expect(runs).toEqual([])
    expect((await rec()).rested).toEqual({ terminal: 'host/t1', at: now + 100 })
  })

  it('Stop in wherdr is saved at once: a wake from before it stays, whatever herdr-core forgets', async () => {
    const now = Date.now() - MIN
    await wake('w1', now)
    await coordinatorStopped(store, 'host/t1', now + 100)
    terminals = {}
    await wakeTick(deps(), now + 50)
    expect(runs).toEqual([])
    // The first time known is kept; another terminal's end is not its own.
    await coordinatorStopped(store, 'host/t1', now + 300)
    await coordinatorStopped(store, 'host/t2', now + 400)
    expect((await rec()).rested).toEqual({ terminal: 'host/t1', at: now + 100 })
    await store.saveWakes([enqueue(await store.wakes(), 'CO', ['CO-2 (Next): done'], now + 200, 'w2')])
    await wakeTick(deps(), now + 250)
    expect(runs).toHaveLength(1)
  })

  it('Stop in wherdr replaces a time only guessed from seeing the terminal ended', async () => {
    const now = Date.now() - MIN
    for (const end of [undefined, { state: 'finished', reason: 'killed' }]) {
      await store.updateCoordinator('CO', f => f && { ...f, rested: undefined })
      terminals = end ? { 'host/t1': end } : {}
      await wakeTick(deps(), now)
      expect((await rec()).rested).toEqual({ terminal: 'host/t1', at: now, guessed: true })
      await coordinatorStopped(store, 'host/t1', now + 100)
      expect((await rec()).rested).toEqual({ terminal: 'host/t1', at: now + 100 })
    }
    await wake('w1', now)
    await wakeTick(deps(), now + SEC)
    expect(runs).toEqual([])
  })

  it('no tick starts it for an earlier wake while Stop runs', async () => {
    const now = Date.now()
    await wake('w1', now)
    await stopTerminal(store, 'host/t1', async () => {
      terminals = {}
      await wakeTick(deps(), now)
      expect(await rec()).not.toHaveProperty('rested')
    })
    await wakeTick(deps(), now)
    expect(runs).toEqual([])
    expect((await rec()).rested).toEqual({ terminal: 'host/t1', at: expect.any(Number) })
    // One that failed leaves nothing.
    await expect(stopTerminal(store, 'host/t1', async () => { throw new Error('unreachable') })).rejects.toThrow('unreachable')
  })

  it('a second Stop that ends first leaves the one still running guarded', async () => {
    const now = Date.now()
    await wake('w1', now)
    const failed = () => expect(stopTerminal(store, 'host/t1', async () => { throw new Error('unreachable') })).rejects.toThrow('unreachable')
    await stopTerminal(store, 'host/t1', async () => {
      await failed()
      terminals = {}
      await wakeTick(deps(), now)
      expect(await rec()).not.toHaveProperty('rested')
    })
    await wakeTick(deps(), now)
    expect(runs).toEqual([])
    // Once none runs, a tick sees the end by itself again.
    await store.updateCoordinator('CO', f => f && { ...f, rested: undefined })
    await failed()
    await wakeTick(deps(), now + SEC)
    expect((await rec()).rested).toEqual({ terminal: 'host/t1', at: now + SEC, guessed: true })
  })

  it('Stop during a tick\'s reads is kept when the tick, or an older copy, is saved', async () => {
    terminals['host/t1'] = { state: 'live' }
    pane = { status: 'idle' }
    const now = Date.now(), older = await rec(), d = deps()
    let reads = 0
    d.store = { ...store, coordinator: async (key: string) => {
      if (key === 'CO' && ++reads === 2) await coordinatorStopped(store, 'host/t1', now + 100)
      return store.coordinator(key)
    } }
    await wakeTick(d, now)
    expect(await rec()).toMatchObject({ seen: {}, rested: { terminal: 'host/t1', at: now + 100 } })
    await store.saveCoordinator(older)
    expect((await rec()).rested).toEqual({ terminal: 'host/t1', at: now + 100 })
    // Not once it runs in another terminal.
    await store.saveCoordinator({ ...older, terminal: 'host/t2' })
    expect(await rec()).not.toHaveProperty('rested')
  })

  it('an older wake about one project counts from its last reason, about several from its first', () => {
    const old = { id: 'old', coordinator: 'CO', reasons: ['a', 'b'], createdAt: 500, askedAt: 2000, tries: 0 }
    const starts = (projects?: string[]) => startingWake([{ ...old, ...(projects ? { projects } : {}) }], 'CO', 3000, 1000, k => k === (projects?.[0] ?? 'CO'))?.projects
    expect(starts(['API'])).toEqual(['API'])
    expect(starts()).toEqual(['CO'])
    expect(starts(['API', 'CO'])).toBeUndefined()
  })

  it('a wake queued by an older version keeps the member it is about', async () => {
    const createdAt = Date.now()
    await member(false)
    await store.saveWakes([{ id: 'old', coordinator: 'CO', kind: 'autopilot', reasons: ['API-1 (Fix): done'], createdAt, tries: 0, projects: ['API'] }])
    await wakeTick(deps())
    expect(runs).toEqual([])
    // Joined by the workspace's own reason, each still counts for itself.
    await choose(false)
    await member(true)
    await store.saveWakes([enqueue(await store.wakes(), 'CO', ['CO-1 (Fix): done'], createdAt + 1, 'x')])
    await wakeTick(deps())
    expect(runs).toHaveLength(1)
    expect((await rec()).wokenBy).toMatchObject({ what: 'wake old', projects: ['API'] })
  })

  it('one project\'s reason from before Stop and another\'s, off, from after it do not add up to a start', async () => {
    const now = Date.now()
    await member(true)
    await choose(false)
    terminals['host/t1'] = { state: 'finished', reason: 'killed', finished_ms: now }
    const say = async (project: string, at: number, text: string) => store.saveWakes([enqueue(await store.wakes(), 'CO', [text], at, `w${at}`, false, { projects: [project] })])
    await say('API', now - MIN, 'API-1 (Fix): done')
    await say('CO', now + SEC, 'CO-1 (Fix): done')
    expect(await store.wakes()).toHaveLength(1)
    await wakeTick(deps(), now + 2 * SEC)
    expect(runs).toEqual([])
    await say('API', now + 3 * SEC, 'API-2 (Next): done')
    await wakeTick(deps(), now + 4 * SEC)
    expect(runs).toHaveLength(1)
    expect((await rec()).wokenBy).toMatchObject({ projects: ['API'] })
  })

  it('a reason that joins its wake during the start is kept', async () => {
    onRun = async () => store.saveWakes([enqueue(await store.wakes(), 'CO', ['CO-2 (Next): done'], Date.now(), 'x')])
    await wake()
    await wakeTick(deps())
    expect((await store.wakes())[0]!.reasons).toHaveLength(2)
    // A start that fails for a while keeps it too.
    terminals = { 'host/t11': { state: 'finished', reason: 'killed', finished_ms: 1 } }
    onRun = async () => {
      await store.saveWakes([enqueue(await store.wakes(), 'CO', ['CO-3 (Last): done'], Date.now(), 'x')])
      throw new HerdrError('offline', 'offline')
    }
    await wakeTick(deps())
    expect((await store.wakes())[0]!.reasons).toHaveLength(3)
    expect((await store.wakes())[0]).not.toHaveProperty('started')
  })

  it('the user starts it at the same moment: one start, theirs, which stays', async () => {
    await wake()
    // Their start runs while the wake's looks at the stopped terminal.
    const d = deps(), call = d.call
    let mine: Promise<unknown> | undefined
    d.call = (async (method: string, p: Record<string, unknown>, ms?: number) => {
      const r = await call(method, p, ms)
      if (method === 'terminal.get' && !mine) { mine = startCoordinator(deps(), 'CO', { resume: true }, urls); await mine }
      return r
    }) as typeof call
    await wakeTick(d)
    await mine
    expect(runs).toHaveLength(1)
    expect(killed).toEqual([])
    expect(await rec()).not.toHaveProperty('wokenBy')
  })

  it('one never started takes its first wake once its agent is chosen, then stops', async () => {
    await store.saveCoordinator({ project: 'CO', tokenHash: '', quiet: true, oneWake: true })
    const now = Date.now()
    await wake('w0', now)
    await wakeTick(deps(), now)
    expect(runs).toEqual([])
    await expect(runNow(deps(), 'CO')).rejects.toThrow('not running')
    await store.saveCoordinator({ project: 'CO', tokenHash: '', quiet: true, oneWake: true, agent: { program: 'omp' } })
    await wakeTick(deps(), now + SEC)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toContain('omp')
    expect(runs[0]).not.toContain('--continue')
    // Its start's own first messages are not the user coming to it.
    const c = await rec()
    expect(c.wokenBy).toMatchObject({ terminal: 'host/t11' })
    expect(c.wokenBy!.userAt).toBe(c.userAt)
    expect(await log()).toContain('started the coordinator for wake w0')
  })

  it('one never started runs the agent its row shows, when none was chosen', async () => {
    settings.value = { ...settings.value, hiddenAgents: '["claude"]' }
    await store.saveCoordinator({ project: 'CO', tokenHash: '', quiet: true, oneWake: true, autopilot: { ...DEFAULT_AUTOPILOT, on: true } })
    await runNow(deps(), 'CO')
    expect(runs[0]).toContain('codex')
    expect(await rec()).toMatchObject({ ran: { program: 'codex' } })
  })

  it('one never started takes no agent of a machine whose home is not known, as its row', async () => {
    const real = Date.now
    // Past the installed agents read by the tests before.
    vi.spyOn(Date, 'now').mockImplementation(() => real() + MIN)
    const d = deps(), call = d.call
    d.machines = () => [{ key: '', label: 'here', local: true, status: 'online' }, { key: 'b', label: 'host-b', local: false, status: 'online' }] as never
    d.recent = async () => []
    d.call = (async (method: string, p: { argv: string[], on?: string }, ms?: number) => {
      if (method !== 'machine.exec') return call(method, p, ms as number)
      if (p.argv[2]!.includes('$HOME"')) return p.on ? { code: 1, stdout: '' } : call(method, p, ms as number)
      return { code: 0, stdout: Buffer.from(p.on ? 'claude\n' : 'codex\n').toString('base64') }
    }) as typeof call
    await store.saveCoordinator({ project: 'CO', tokenHash: '', quiet: true, oneWake: true, autopilot: { ...DEFAULT_AUTOPILOT, on: true } })
    settings.value = { ...settings.value, agentOrder: '["claude","codex"]' }
    await runNow(d, 'CO')
    expect(await rec()).toMatchObject({ ran: { program: 'codex' } })
  })

  it('a member\'s own choice wakes its workspace, never started, for its task\'s events and incidents', async () => {
    const now = Date.now()
    await member(true)
    await store.saveCoordinator({ project: 'CO', tokenHash: '', quiet: true, oneWake: true, autopilot: { ...DEFAULT_AUTOPILOT, on: true, keepBusy: false, stopWoken: false } })
    const task = await store.addTask({ project: 'API', title: 'Fix', type: 'feature' })
    await store.saveTask({ ...task, state: 'working' })
    await wakeTick(deps(), now)
    runError = new HerdrError('offline', 'offline')
    await store.saveTask({ ...(await store.task(task.id))!, state: 'waiting', waitKind: 'question', waiting: 'Which one?' })
    await wakeTick(deps(), now + SEC)
    expect(await store.wakes()).toMatchObject([{ coordinator: 'CO', asked: { API: now + SEC }, reasons: [expect.stringContaining(task.id)] }])
    const [incident] = await store.addIncidents([{ at: now, machine: '', label: 'here', cause: 'killed', evidence: ['x'], tasks: [task.id], runs: [] }])
    await wakeIncidents(deps() as never, new Set(), now + SEC)
    const told = (await store.wakes()).find(w => w.about === incident!.id)
    expect(told).toMatchObject({ coordinator: 'CO', kind: 'incident', asked: { API: now + SEC } })
    expect(told!.reasons.join('\n')).toContain(task.id)
  })

  it('a workspace member chooses for the wakes about its tasks, over its workspace', async () => {
    const about = async (id: string, projects?: string[]) => store.saveWakes([enqueue(await store.wakes(), 'CO', [id], Date.now(), id, false, { kind: 'reply', about: id, projects })])
    await member(false)
    await about('m1', ['API'])
    await wakeTick(deps())
    expect(runs).toEqual([])
    await about('own')
    await wakeTick(deps())
    expect(runs).toHaveLength(1)
    terminals = { 'host/t11': { state: 'finished', reason: 'killed', finished_ms: 1 } }
    // The other way round: the workspace off, the member on. It stops again too.
    await choose(false)
    await member(true)
    await wakeTick(deps())
    expect(runs).toHaveLength(2)
    expect((await rec()).wokenBy).toMatchObject({ what: 'wake m1', projects: ['API'] })
    const now = Date.now()
    for (const w of await store.wakes()) await store.saveWakes([{ ...w, deliveredAt: now, ackedAt: now, endedAt: now, ended: 'ack' }])
    items = [said('Done.')]
    await rest(now + MIN)
    expect(killed).toEqual(['host/t12'])
  })

  it('a reply to a member\'s agent carries the member', async () => {
    await member()
    const task = await store.addTask({ project: 'API', title: 'Fix', type: 'feature' })
    await store.saveRun({ id: 'r1', task: task.id, role: 'worker', state: 'running', terminal: 'host/t9', machine: '', startedAt: 1 } as never)
    expect(await userRepliedTo(store, 'host/t9', 'Use the new API')).toBe(true)
    expect((await store.wakes())[0]).toMatchObject({ kind: 'reply', coordinator: 'CO', asked: { API: expect.any(Number) } })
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
    ['it asked before its last words', () => { items = [said('Shall I start step 1 now? A slot is free.'), said('Acked.')] }],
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

  it('the user opens it during the very last reads', async () => {
    await handled(now)
    const read = store.automations
    let reads = 0
    // Read once per look: the third is the last one before the stop.
    vi.spyOn(store, 'automations').mockImplementation(async (key) => { const r = await read(key); if (++reads === 3) chatPolled('host/t11'); return r })
    await rest(now + MIN)
    expect(reads).toBe(3)
    expect(killed).toEqual([])
  })

  it('the user opened it before wherdr restarted', async () => {
    await handled(now)
    let saved: Promise<unknown> | undefined
    onVisit((t) => { saved = visitedCoordinator(store, t) })
    chatPolled('host/t11')
    await saved
    forgetTalk('host/t11') // what a restart forgets
    await rest(now + MIN)
    expect(killed).toEqual([])
  })

  it('a wake that comes as it stops starts it again', async () => {
    await handled(now)
    const at = Date.now()
    await rest(now + MIN)
    expect(killed).toEqual(['host/t11'])
    terminals['host/t11'] = { state: 'finished', reason: 'killed', finished_ms: at + 5 * MIN }
    await wake('w2', Date.now())
    await wakeTick(deps(), now + 4 * MIN)
    expect(runs).toHaveLength(2)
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
  const asked = async (d = deps(), project = 'CO') => {
    const task = await store.addTask({ project, title: 'Fix', type: 'feature' })
    const plan = company.taskTypes.feature!.steps, at = plan.findIndex(s => s.holder === 'coordinator')
    await store.saveTask({ ...task, state: 'working', step: { at, started: true, since: 1, proofs: {}, rounds: {}, yourTurn: { reason: 'timeout', badge: 'over 90m' } } })
    await askCoordinator(d, task.id, urls)
  }

  it('your message about a task starts it: it is yours, and stays up', async () => {
    await asked()
    items = [said('Ended the step.')]
    const now = Date.now()
    // The step's own wake (past its limit), handled too.
    await wakeTick(deps(), now + MIN + SEC)
    for (const w of await store.wakes()) await ack(w.id)
    await rest(now + 2 * MIN)
    expect(killed).toEqual([])
    expect(await rec()).not.toHaveProperty('wokenBy')
  })

  it('your message during a wake\'s start goes to that session, no second start', async () => {
    onRun = async () => { onRun = null; void (sending = asked()) }
    let sending: Promise<void> | undefined
    await wake()
    await wakeTick(deps())
    await sending
    expect(runs).toHaveLength(1)
    expect(sent).toHaveLength(1)
    expect(killed).toEqual([])
  })

  // herdr-core does not say in time what runs.
  const silent = (d: WakeDeps): WakeDeps => ({ ...d, call: (async (m: string, p: object, ms: number) => { if (m === 'terminal.get') throw new HerdrError('timeout', 'no answer'); return d.call(m, p, ms) }) as WakeDeps['call'] })
  it('herdr-core not answering is no stopped coordinator: nothing is started or ended, and the message is refused', async () => {
    terminals['host/t1'] = { state: 'live' }
    await expect(asked(silent(deps()))).rejects.toMatchObject({ code: 'unreachable' })
    expect([runs, killed, sent]).toEqual([[], [], []])
    expect(await rec()).not.toHaveProperty('wroteAt')
  })

  it('two messages at once to a stopped one: one start, which gets both', async () => {
    await Promise.all([asked(), asked()])
    expect(runs).toHaveLength(1)
    expect(killed).toEqual([])
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent.map(s => /^Check where (CO-\d)/.exec(s)?.[1]).sort()).toEqual(['CO-1', 'CO-2'])
  })

  it('a message while its start still has one to type waits for that one', async () => {
    pane = { status: 'working' }
    await asked()
    const second = asked()
    await new Promise(r => setTimeout(r, 30))
    expect(sent).toEqual([])
    pane = {}
    await second
    expect(sent.map(s => /^Check where (CO-\d)/.exec(s)?.[1])).toEqual(['CO-1', 'CO-2'])
  })

  it('a start that fails refuses the message and keeps the conversation: the next try takes it up again', async () => {
    runError = new HerdrError('offline', 'offline')
    await expect(asked()).rejects.toMatchObject({ code: 'offline' })
    expect(await rec()).toMatchObject({ terminal: 'host/t1', ran: { program: 'claude' } })
    runError = null
    await asked()
    expect(runs).toEqual([expect.stringContaining('--continue')])
    await vi.waitFor(() => expect(sent).toHaveLength(1))
  })

  it('a tap on a stopped one that a message just started opens that one: no second start, the message once', async () => {
    const [, tapped] = await Promise.all([asked(), resumeStopped(deps(), 'CO', urls)])
    expect(tapped).toMatchObject({ terminal: 'host/t11' })
    expect(runs).toHaveLength(1)
    expect(killed).toEqual([])
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    // The user's own restart of a running one still replaces it.
    await startCoordinator(deps(), 'CO', { resume: true }, urls)
    expect(killed).toEqual(['host/t11'])
  })

  it('a tap with no answer from herdr-core starts nothing', async () => {
    await expect(resumeStopped(silent(deps()), 'CO', urls)).rejects.toMatchObject({ code: 'unreachable' })
    expect(runs).toEqual([])
  })

  it.each([
    ['a tap', () => resumeStopped(deps(), 'CO', urls)],
    ['Resume', () => startCoordinator(deps(), 'CO', { resume: true }, urls)],
    ['New conversation', () => startCoordinator(deps(), 'CO', { program: 'claude' }, urls)],
  ])('%s whose start fails keeps the conversation and its token: the next tap resumes it', async (_, start) => {
    const before = await rec()
    runError = new HerdrError('offline', 'offline')
    await expect(start()).rejects.toMatchObject({ code: 'offline' })
    expect(await rec()).toMatchObject({ terminal: 'host/t1', ran: before.ran, tokenHash: before.tokenHash })
    runError = null
    await resumeStopped(deps(), 'CO', urls)
    expect(runs).toEqual([expect.stringContaining('--continue')])
  })

  it('a start never types again what may have been typed: it stays for Send again', async () => {
    await store.saveCoordinator({ ...(await rec()), undelivered: { texts: ['surely not typed'], unsure: ['maybe typed'], why: 'x', at: 1 } })
    await resumeStopped(deps(), 'CO', urls)
    await vi.waitFor(async () => expect((await rec()).undelivered).toMatchObject({ texts: [], unsure: ['maybe typed'] }))
    expect((await rec()).undelivered).not.toHaveProperty('queued')
    expect(sent).toEqual(['surely not typed'])
  })

  // Alfred's own command, as he runs it.
  const tells = async (texts: string[], key: string, d = deps()) => {
    await store.saveCoordinator({ project: MAIN, tokenHash: 'm', terminal: 'host/m', ran: { program: 'claude' } })
    await issueAlfredToken(store, dir)
    const token = (await fs.readFile(path.join(dir, ALFRED_TOKEN_FILE), 'utf8')).trim()
    return Promise.allSettled(texts.map(x => runAlfredCommand({ ...d, urls } as unknown as Parameters<typeof runAlfredCommand>[0], token, { argv: ['tell', key, x] })))
  }
  it.each([
    ['a project\'s, stopped', 'CO', false], ['a project\'s, running', 'CO', true],
    ['a workspace\'s, stopped', 'API', false], ['a workspace\'s, running', 'API', true],
  ])('a message about a task and two from Alfred at once, %s: one session, each message once', async (_, key, live) => {
    if (key === 'API') await member()
    if (live) terminals['host/t1'] = { state: 'live' }
    const told = tells(['first', 'second'], key)
    await Promise.all([asked(deps(), key), told])
    expect((await told).map(r => r.status)).toEqual(['fulfilled', 'fulfilled'])
    await vi.waitFor(() => expect(sent).toHaveLength(3))
    for (const part of ['Check where', 'From Alfred: first', 'From Alfred: second']) expect(sent.filter(s => s.includes(part)), part).toHaveLength(1)
    expect(runs).toHaveLength(live ? 0 : 1)
    expect(killed).toEqual([])
    expect(await rec()).toMatchObject({ terminal: live ? 'host/t1' : 'host/t11' })
    expect(await rec()).not.toHaveProperty('undelivered')
  })

  it.each([['a project\'s', 'CO'], ['a workspace\'s', 'API']])('no answer from herdr-core refuses each of them, %s, and says why', async (_, key) => {
    if (key === 'API') await member()
    terminals['host/t1'] = { state: 'live' }
    const d = silent(deps())
    const all = [...await tells(['first', 'second'], key, d), ...await Promise.allSettled([asked(d, key)])]
    for (const r of all) expect(r).toMatchObject({ status: 'rejected', reason: { code: 'unreachable', message: expect.stringContaining('nothing was sent') } })
    expect([runs, killed, sent]).toEqual([[], [], []])
  })

  it.each([MAIN, 'CO'])('what the user did with two cards of %s at once, unanswered: told once it answers, each once', async (key) => {
    terminals = { 'host/m': { state: 'live' }, 'host/t1': { state: 'live' } }
    await store.saveCoordinator({ project: MAIN, tokenHash: 'm', terminal: 'host/m', ran: { program: 'claude' } })
    await Promise.all(['Applied: one', 'Cancelled: two'].map(x => tellCardOutcome(silent(deps()), key, x)))
    expect(sent).toEqual([])
    pane = { status: 'working' }
    await wakeTick(deps())
    expect(sent).toEqual([])
    pane = {}
    await wakeTick(deps())
    await wakeTick(deps())
    expect(sent).toEqual([expect.stringMatching(/Applied: one.*Cancelled: two|Cancelled: two.*Applied: one/)])
    expect(await store.coordinator(key)).toMatchObject({ turn: { kind: 'card' } })
    expect(await store.coordinator(key)).not.toHaveProperty('cardNotes')
    expect(runs).toEqual([])
  })

  it('a start\'s last note of its message never puts its old terminal back on the record of a newer start', async () => {
    let read: (() => void) | undefined, go: (() => void) | undefined
    const seen = new Promise<void>(r => (read = r)), wait = new Promise<void>(r => (go = r))
    await store.saveCoordinator({ ...(await rec()), undelivered: { texts: ['x'], why: 'not typed yet', at: 1, queued: true } })
    terminals['host/t1'] = { state: 'live' }
    const slow = { ...store, coordinator: async (k: string) => { const c = await store.coordinator(k); read!(); await wait; return c } }
    const over = deliverFirst({ ...deps(), store: slow } as unknown as Parameters<typeof deliverFirst>[0], 'CO', 'host/t1', ['x'])
    await Promise.race([seen, over])
    await store.saveCoordinator({ ...(await rec()), terminal: 'host/t2' })
    go!()
    await over
    expect((await rec()).terminal).toBe('host/t2')
  })

  it('a restart\'s resume leaves the start the user made meanwhile alone', async () => {
    await store.saveCoordinator({ ...(await rec()), wokenBy: { what: 'wake w1', at: 1, terminal: 'host/t1' } })
    terminals['host/t1'] = { state: 'finished', reason: 'stopped_by_restart', finished_ms: Date.now() }
    // The resume sees the ended terminal, then their start is done before it goes on.
    const d = deps(), call = d.call
    let mine: Promise<unknown> | undefined
    d.call = (async (method: string, p: Record<string, unknown>, ms?: number) => {
      const r = await call(method, p, ms)
      if (method === 'terminal.get') mine ??= startCoordinator(deps(), 'CO', { resume: true }, urls)
      return r
    }) as typeof call
    expect(await resumeCoordinators(d)).toEqual([])
    await mine
    expect(runs).toHaveLength(1)
    expect(killed).toEqual([])
    expect(await rec()).toMatchObject({ terminal: 'host/t11' })
    expect(await rec()).not.toHaveProperty('wokenBy')
  })

  it('a resume that its machine refuses for now is tried again', async () => {
    terminals['host/t1'] = { state: 'finished', reason: 'stopped_by_restart', finished_ms: Date.now() }
    runError = new HerdrError('offline', 'offline')
    expect(await resumeCoordinators(deps())).toEqual([])
    runError = null
    expect(await resumeCoordinators(deps())).toEqual(['CO'])
    expect(runs).toHaveLength(1)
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

describe('stop after its hours idle', () => {
  const now = Date.now(), H = 60 * MIN
  const agentWrote = (at: number): ChatItem => ({ role: 'notice', name: 'hc', from: 't7 review', text: 'Done.', ts: new Date(at).toISOString() })
  // The store alone sets when it took its terminal, and keeps what it saved of a visit: written to its file.
  const patch = async (over: Record<string, unknown>) => fs.writeFile(path.join(store.files.coordinators, 'CO.json'), JSON.stringify({ ...(await rec()), ...over }))
  const idle = (over: Record<string, unknown> = {}) => patch({ terminal: T, since: now - 9 * H, userAt: now - 3 * H, autopilot: { ...DEFAULT_AUTOPILOT, idleStop: 2 }, ...over })
  // Its own terminal in each test: how long one is at rest is kept in memory.
  let T = '', n = 0
  beforeEach(async () => {
    T = `host/i${++n}`
    settings.value = {}
    terminals = { [T]: { state: 'live' } }
    items = [{ role: 'user', text: 'Fix it', ts: new Date(now - 3 * H).toISOString() }, said('Done.', now - 3 * H + MIN)]
    await idle()
  })

  it('stops one the user started, that long after the last message, and says so', async () => {
    await idle({ userAt: now - 2 * H + 5 * MIN })
    items = [said('Done.', now - H)]
    await rest(now)
    expect(killed).toEqual([])
    await wakeTick(deps(), now + 6 * MIN)
    expect(killed).toEqual([T])
    expect((await rec()).rested).toMatchObject({ terminal: T, idle: true })
    expect(await log()).toEqual(['stopped after 2 h idle'])
    expect(runs).toEqual([])
  })

  it('off (the default) stops nothing', async () => {
    await idle({ autopilot: DEFAULT_AUTOPILOT })
    await rest(now)
    await rest(now + 48 * H)
    expect(killed).toEqual([])
  })

  const keeps: [string, () => unknown][] = [
    ['a turn runs', () => { pane = { status: 'working' } }],
    ['wherdr types a message into it', () => { pane = { sending: true } as Partial<Pane> }],
    ['a message waits to be typed', () => { pane = { queued: [{ id: 'q' }] } as unknown as Partial<Pane> }],
    ['a wake is open', () => store.saveWakes([{ id: 'w9', coordinator: 'CO', reasons: ['x'], createdAt: now, tries: 0, after: now + H }])],
    ['a background job runs', () => { jobs = 1 }],
    ['its jobs or PR watches are not known', () => { jobs = null }],
    ['its screen shows a job', () => { pane = { background: '1 shell' } }],
    ['its conversation cannot be read', () => { items = null }],
    ['a question waits for the user', () => { items!.push(said('Which one goes first?', now - 2 * H)) }],
    ['a card waits for the user', () => { items!.push(said('```wherdr\nchoices Yes | No\n```', now - 2 * H), said('Noted.', now - H)) }],
    ['the last message has no answer', () => { items = items!.slice(0, 1) }],
    ['a workflow proposal waits', () => idle({ proposal: { workflow: company, at: now } })],
    ['text waits in its field', () => { pane = { draft: 'half a sen' } as Partial<Pane> }],
    ['a permission prompt waits', () => { pane = { prompt: { question: 'Run?', cursor: 0, options: [] } } }],
    ['the user visited it since', () => idle({ visitedAt: now - H })],
    ['the user wrote to it since', () => idle({ userAt: now - H })],
    ['the user started it since', () => idle({ since: now - H })],
    ['its program cannot take its conversation up again', () => idle({ ran: { program: 'agy', model: 'm' } })],
  ]
  it.each(keeps)('not while %s', async (_, change) => {
    await change()
    await rest(now)
    await wakeTick(deps(), now + 12 * MIN)
    expect(killed).toEqual([])
  })

  it('not while its conversation or its terminal is open, however long: its hours count from when it closes', async () => {
    for (const at of [now, now + 2 * MIN, now + 3 * H, now + 3 * H + 2 * MIN]) { chatPolled(T, at); await wakeTick(deps(), at) }
    expect(killed).toEqual([])
    forgetTalk(T) // closed
    await rest(now + 5 * H - 2 * MIN)
    expect(killed).toEqual([])
    await wakeTick(deps(), now + 5 * H + 2 * MIN)
    expect(killed).toEqual([T])
    expect(await rec()).toMatchObject({ visitedAt: now + 3 * H + 2 * MIN })
  })

  it('a visit counts across a restart of wherdr', async () => {
    let saved: Promise<unknown> | undefined
    onVisit((t, at) => { saved = visitedCoordinator(store, t, at) })
    chatPolled(T, now - H)
    await saved
    forgetTalk(T) // what a restart forgets
    // Nor does an older copy of its record, saved late, lose it.
    await store.saveCoordinator({ ...(await rec()), visitedAt: undefined })
    await rest(now)
    expect(killed).toEqual([])
    await rest(now + H)
    expect(killed).toEqual([T])
  })

  it('a message from outside wherdr counts, and answers what was asked before it', async () => {
    items!.push(said('Which one goes first?', now - 2.5 * H), agentWrote(now - H), said('Thanks, done.', now - H + MIN))
    await rest(now)
    expect(killed).toEqual([])
    expect(await rec()).toMatchObject({ heardAt: now - H })
    await rest(now + H + MIN)
    expect(killed).toEqual([T])
  })

  it('a wake does not count: it stops again once that is handled, and any later wake starts it, whatever is chosen for one the user stopped', async () => {
    await member(false)
    await choose(false)
    await idle({ autopilot: { ...DEFAULT_AUTOPILOT, idleStop: 2, stopWoken: false } })
    await rest(now)
    expect(killed).toEqual([T])
    const at = Date.now()
    terminals[T] = { state: 'finished', reason: 'killed', finished_ms: at }
    await store.saveWakes([enqueue([], 'CO', ['API-1 (Fix): done'], at + SEC, 'w1', false, { projects: ['API'] })])
    await wakeTick(deps(), at + 2 * SEC)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toContain('--continue')
    await wakeTick(deps(), at + 30 * SEC)
    expect(sent).toEqual([expect.stringContaining('wake w1')])
    items!.push({ role: 'user', text: sent[0]!, ts: new Date(at + 30 * SEC).toISOString() }, said('Noted.', at + 40 * SEC))
    await ack('w1', at + 40 * SEC)
    await rest(at + MIN)
    expect(killed).toEqual([T, 'host/t11'])
  })

  it('one the user stopped stays stopped', async () => {
    await stopTerminal(store, T, async () => { terminals[T] = { state: 'finished', reason: 'killed', finished_ms: now } })
    await rest(now)
    await wake('w1', now + 3 * MIN)
    await wakeTick(deps(), now + 4 * MIN)
    expect(runs).toEqual([])
    expect((await rec()).rested).not.toHaveProperty('idle')
  })

  it('a restart of wherdr between the note and the end leaves it running and free to stop later', async () => {
    await idle({ rested: { terminal: T, at: now, idle: true }, visitedAt: now })
    await rest(now)
    expect(await rec()).not.toHaveProperty('rested')
    await rest(now + 2 * H)
    expect(killed).toEqual([T])
  })

  // terminal.kill does not answer in time; `ends`: whether it ended the terminal all the same. silentFor: how many reads of its state fail then.
  const slowKill = (ends: boolean, silentFor = 0): WakeDeps => {
    const d = deps()
    let asked = false, silent = silentFor
    return { ...d, chat: async () => structuredClone(items), call: (async (m: string, p: { terminal?: string }, ms: number) => {
      if (m === 'terminal.kill') {
        asked = true
        items!.push(agentWrote(Date.now()))
        if (ends) terminals[p.terminal!] = { state: 'finished', reason: 'killed', finished_ms: Date.now() }
        throw new HerdrError('timeout', 'no answer')
      }
      if (m === 'terminal.get' && asked && p.terminal === T && silent-- > 0) throw new HerdrError('timeout', 'no answer')
      return d.call(m, p, ms)
    }) as WakeDeps['call'] }
  }
  it('a stop herdr-core did not confirm, but made: its last messages are read, and one that came starts it again', async () => {
    const d = slowKill(true)
    await wakeTick(d, now)
    await wakeTick(d, now + 2 * MIN)
    expect(await log()).toEqual(['stopped after 2 h idle', expect.stringContaining('started the stopped coordinator for wake')])
    expect(runs).toEqual([expect.stringContaining('--continue')])
  })

  it.each([['', false], [', wherdr restarted in between', true]])('its end known only at a later tick: read then%s', async (_, restarted) => {
    const d = slowKill(true, 1e6)
    await wakeTick(d, now)
    await wakeTick(d, now + 2 * MIN)
    expect((await rec()).rested).toMatchObject({ terminal: T, unread: true })
    // Nothing starts one that may still run.
    await wake('w1', Date.now())
    await wakeTick(d, now + 3 * MIN)
    expect(runs).toEqual([])
    if (!restarted) await wakeTick(deps(), now + 4 * MIN)
    else {
      // A new copy of the module: what it keeps in memory is gone, as after a restart.
      vi.resetModules()
      const fresh = await import('../server/utils/pmCoordinatorRest')
      await fresh.restCoordinators(deps(), now + 4 * MIN)
    }
    expect(runs).toEqual([expect.stringContaining('--continue')])
    expect((await store.wakes()).some(w => w.reasons.some(r => r.includes('just as wherdr stopped you')))).toBe(true)
  })

  const report = async () => {
    const task = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
    await store.saveTask({ ...task, state: 'working', step: { at: company.taskTypes.feature!.steps.findIndex(s => s.holder === 'coordinator'), started: true, since: 1, proofs: {}, rounds: {}, yourTurn: { reason: 'timeout', badge: 'over 90m' } } })
    return askCoordinator({ ...deps(), chat: undefined }, task.id, urls)
  }
  // The tap's and the report's own deps cannot read a conversation: the read is the stop's.
  const starts: [string, () => Promise<unknown>][] = [
    ['a tap', () => resumeStopped({ ...deps(), chat: undefined }, 'CO', urls)],
    ['Resume', () => startCoordinator({ ...deps(), chat: undefined }, 'CO', { resume: true }, urls)],
    ['your message about a task', report],
  ]
  it.each(starts.flatMap(([what, start]) => [[what, 'came', start], [what, 'did not come', start]] as const))('%s before that later tick: the last read is done first, a message %s during the stop', async (_, came, start) => {
    const d = slowKill(true, 1e6), before = structuredClone(items!)
    await wakeTick(d, now)
    await wakeTick(d, now + 2 * MIN)
    expect((await rec()).rested).toMatchObject({ terminal: T, unread: true })
    if (came === 'did not come') items = before
    await start()
    expect(runs).toEqual([expect.stringContaining('--continue')])
    const late = () => sent.filter(s => s.includes('just as wherdr stopped you'))
    await vi.waitFor(async () => expect((await rec()).undelivered?.queued).toBeUndefined())
    await wakeTick(deps(), Date.now() + MIN)
    expect(late()).toHaveLength(came === 'came' ? 1 : 0)
    expect(runs).toHaveLength(1)
    expect(killed).toEqual([])
  })

  it('a tap while herdr-core does not say whether it ended starts nothing and keeps the read to do', async () => {
    const d = slowKill(true, 1e6)
    await wakeTick(d, now)
    await wakeTick(d, now + 2 * MIN)
    await expect(resumeStopped(d, 'CO', urls)).rejects.toMatchObject({ code: 'unreachable' })
    expect(runs).toEqual([])
    expect((await rec()).rested).toMatchObject({ terminal: T, unread: true })
  })

  it('a stop that did not end it leaves it running, unmarked', async () => {
    const d = slowKill(false)
    await wakeTick(d, now)
    await wakeTick(d, now + 2 * MIN)
    await wakeTick(d, now + 3 * MIN)
    expect(terminals[T]).toEqual({ state: 'live' })
    expect(await rec()).not.toHaveProperty('rested')
    expect(runs).toEqual([])
    expect(await log()).toEqual([])
  })

  it.each([['answered', true], ['not answered yet', false]])('another agent\'s message since the wake that started it, %s: its hours count from it', async (_, answered) => {
    const at = now - 5 * MIN
    await idle({ autopilot: { ...DEFAULT_AUTOPILOT, idleStop: 2, stopWoken: true }, userAt: 1, wokenBy: { what: 'wake w1', at, terminal: T, userAt: 1 } })
    items = [said('Handled the wake.', at + MIN), agentWrote(at + 2 * MIN), ...(answered ? [said('Noted.', at + 3 * MIN)] : [])]
    await rest(now)
    await rest(now + 20 * MIN)
    expect(killed).toEqual([])
    expect(await rec()).toMatchObject({ heardAt: at + 2 * MIN })
    await rest(now + 2 * H)
    expect(killed).toEqual(answered ? [T] : [])
  })

  it('your message about a task goes to the same conversation', async () => {
    await rest(now)
    const task = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
    await store.saveTask({ ...task, state: 'working', step: { at: company.taskTypes.feature!.steps.findIndex(s => s.holder === 'coordinator'), started: true, since: 1, proofs: {}, rounds: {}, yourTurn: { reason: 'timeout', badge: 'over 90m' } } })
    await askCoordinator(deps(), task.id, urls)
    expect(runs).toEqual([expect.stringContaining('--continue')])
    await vi.waitFor(() => expect(sent).toEqual([expect.stringMatching(/^Check where CO-1/)]))
  })

  // The conversation file outlives the program; a send to an ended terminal is refused and types nothing.
  it('200 stops with a message at the same moment: each one is in the conversation once, and read', async () => {
    const pause = (ms: number) => ms < 0.5 ? Promise.resolve() : new Promise(r => setTimeout(r, ms))
    const seen = { stopped: 0, kept: 0, late: 0, refused: 0 }
    const d = deps(), call = d.call as (m: string, p: Record<string, unknown>, ms?: number) => Promise<unknown>
    const type = (terminal: string, item: ChatItem) => {
      if (terminals[terminal]?.state !== 'live') throw new HerdrError('not_found', 'not found')
      items!.push(item)
    }
    const turns = takingTurns((async (method: string, p: Record<string, unknown>) => {
      if (method === 'terminal.kill') await pause(Math.random() * 3)
      if (method !== 'terminal.send') return call(method, p)
      const live = terminals[p.terminal as string]?.state === 'live'
      await pause(Math.random() * 2)
      // Ended while it was typed: nobody can say whether it reached the agent.
      if (live && terminals[p.terminal as string]?.state !== 'live') throw new HerdrError('timeout', 'ended while typing')
      type(p.terminal as string, { role: 'user', text: String(p.text), ts: new Date().toISOString() })
      pane = { status: 'working' }
      return {}
    }) as never, 2)
    d.call = turns as typeof d.call
    d.chat = async () => { await pause(Math.random() * 2); return structuredClone(items) }
    const task = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
    const step = { at: company.taskTypes.feature!.steps.findIndex(s => s.holder === 'coordinator'), started: true, since: 1, proofs: {}, rounds: {}, yourTurn: { reason: 'timeout', badge: 'over 90m' } }
    for (let n = 0; n < 200; n++) {
      const t = Date.now()
      const terminal = `host/r${n}`
      terminals = { [terminal]: { state: 'live' } }
      runs = []; killed = []; pane = {}
      items = [{ role: 'user', text: 'Fix it', ts: new Date(t - 3 * H).toISOString() }, said('Done.', t - 3 * H + MIN)]
      await store.saveWakes((await store.wakes()).map(w => ({ ...w, deliveredAt: 1, ackedAt: 1, endedAt: 1, ended: 'ack' as const })))
      await patch({ terminal, since: 1, userAt: t - 3 * H, wroteAt: undefined, heardAt: undefined, rested: undefined, wokenBy: undefined, undelivered: undefined, autopilot: { ...DEFAULT_AUTOPILOT, idleStop: 2 } })
      await store.saveTask({ ...(await store.task(task.id))!, state: 'working', step: step as never })
      await restCoordinators(d, t)
      const outside = n % 2 === 1
      let refused = false
      const write = async () => {
        await pause(Math.random() * 12)
        if (!outside) return askCoordinator(d, task.id, urls)
        try { type(terminal, agentWrote(Date.now())) } catch { refused = true; return }
        await pause(Math.random() * 3)
        if (terminals[terminal]?.state === 'live') pane = { status: 'working' }
      }
      await Promise.all([restCoordinators(d, t + 2 * MIN), write()])
      const mine = () => items!.filter(i => i.from || i.text?.startsWith('Check where CO-1')).length
      await vi.waitFor(() => expect(mine(), `round ${n}`).toBe(refused ? 0 : 1), { timeout: 3000, interval: 2 })
      const stopped = killed.includes(terminal), up = d.panes().length > 0
      // Never two at once, and never a message left with nobody to read it.
      expect(d.panes().length, `round ${n}`).toBeLessThan(2)
      if (!refused) expect(up, `round ${n}`).toBe(true)
      if (stopped && outside && !refused) { seen.late++; expect((await store.wakes()).filter(w => w.endedAt === undefined), `round ${n}`).toHaveLength(1) }
      if (refused) seen.refused++
      stopped ? seen.stopped++ : seen.kept++
    }
    // Both sides of the race were met.
    for (const side of ['stopped', 'kept', 'late'] as const) expect(seen[side], JSON.stringify(seen)).toBeGreaterThan(0)
  }, 120_000)
})

it('leftOpen: no answer yet, or a question', () => {
  const tool = (over: Partial<ChatItem> = {}): ChatItem => ({ role: 'tool', text: 'wherdr pm ack w1', ts: new Date(2000).toISOString(), toolPending: false, ...over })
  // Several calls at once: one of them still runs. Older ones, before its last words, do not count.
  expect(leftOpen([tool({ toolPending: true }), tool()], 1000)).toBe(true)
  expect(leftOpen([tool({ toolPending: true }), said('Done.', 2500), tool({ ts: new Date(3000).toISOString() })], 1000)).toBe(false)
  // A decision table asks, bold and links or not; another table does not, nor one in code.
  expect(leftOpen([said('To decide:\n\n| # | Question |\n|---|---|\n| 1 | Shall I deploy now? |\n\nThe rest is done.', 2000)], 1000)).toBe(true)
  expect(leftOpen([said('No. | Topic | My advice\n:-- | --- | ---\n**1** | [Merge it](https://example.com) | Yes', 2000)], 1000)).toBe(true)
  expect(leftOpen([said('| File | Size |\n|---|---|\n| a.ts | 3 kB |', 2000)], 1000)).toBe(false)
  expect(leftOpen([said('```\n| # | Question |\n|---|---|\n| 1 | Deploy? |\n```', 2000)], 1000)).toBe(false)
  // What starts another block ends the table, no blank line needed.
  for (const after of ['- Waiting on you.', '* Waiting.', '1. Waiting.', '---', '    code', '<details>'])
    expect(leftOpen([said(`| # | Question |\n|---|---|\n| 1 | Shall I deploy now? |\n${after}`, 2000)], 1000), after).toBe(true)
  expect(leftOpen([said('| File | Size |\n|---|---|\n| a.ts | 3 kB |\n- Shall I merge it?', 2000)], 1000)).toBe(true)
  expect(leftOpen([said('| File | Size |\n|---|---|\n| a.ts | 3 kB |\n- Merged.', 2000)], 1000)).toBe(false)
  expect(leftOpen([said('# | Question\n---|---\n2. | Shall I deploy now?\n3. | Tag it?', 2000)], 1000)).toBe(true)
  // It only acked: over, nothing said.
  expect(leftOpen([{ role: 'user', text: 'wake', ts: new Date(1500).toISOString() }, tool()], 1000)).toBe(false)
  expect(leftOpen([{ role: 'user', text: 'wake', ts: new Date(1500).toISOString() }], 1000)).toBe(true)
  expect(leftOpen([tool({ toolPending: true })], 1000)).toBe(true)
  // A card its task's step button answered since.
  const card = said('CO-1 is ready.\n```WHERDR\nchoices "Merge" | "Wait"\n```', 2000), by = { id: 'e', task: 'CO-1', shown: 'CO-1', what: 'step' as const }
  expect(leftOpen([card], 1000)).toBe(true)
  expect(leftOpen([card], 1000, [{ ...by, at: 3000 }])).toBe(false)
  expect(leftOpen([card], 1000, [{ ...by, at: 1500 }])).toBe(true)
  const at = 1000, a = (text: string, ts = 2000) => said(text, ts)
  expect(leftOpen([], at)).toBe(true)
  expect(leftOpen([a('Done.', 500)], at)).toBe(true)
  expect(leftOpen([a('Done.')], at)).toBe(false)
  expect(leftOpen([a('Shall I do it?'), a('Done.')], at)).toBe(true)
  expect(leftOpen([a('**Shall I go on?**')], at)).toBe(true)
  expect(leftOpen([a('Pick one.\n```wherdr\nquestions\n```')], at)).toBe(true)
  expect(leftOpen([a('Fixed.\n```js\nok?\n```\n> Shall I?\n\nRan `a ? b : c?`. Why? Because it broke.')], at)).toBe(false)
  expect(leftOpen([a('- Done: the fix\n- Shall I merge it?\n- Next: the docs')], at)).toBe(true)
})
