import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { startTask, type PmLaunchDeps } from '../server/utils/pmLaunch'
import { releaseIdle } from '../server/utils/pmRelease'
import { advanceTick } from '../server/utils/pmAdvance'
import { userDecide } from '../server/utils/pmBoard'
import { MACHINE_OFFLINE, MACHINE_PAUSED, RELEASE_IDLE_MS } from '../shared/pm/release'
import { restartReview, watchAgents } from '../server/utils/pmWatchdog'
import { mechanicTick } from '../server/utils/pmMechanic'
import { AGENTLESS_MS, NO_MODEL, noModelScreen, reviewRestarted } from '../shared/pm/watchdog'
import { loginRestartText } from '../shared/pm/recovery'
import { LABEL, STARTING_MS, taskPlan, type Task } from '../shared/pm/run'
import { cardOf } from '../shared/pm/board'
import { CoreError } from '../server/utils/core'
import type { Template } from '../shared/pm/workflow'

// Work, a review the user decides on past its round, then more work by the worker.
const flow: Template = {
  id: 'flow', prefs: { agent: 'claude', model: 'sonnet', reviewModel: 'opus' },
  taskTypes: { simple: { steps: [{ id: 'todo', column: 'To do' },
    { id: 'work', column: 'Working', holder: 'worker', ends: 'report' },
    { id: 'review', column: 'Review', holder: 'reviewer', ends: 'verdict', sendBack: 'work', rounds: 1 },
    { id: 'docs', column: 'Working', holder: 'worker', ends: 'report' },
    { id: 'done', column: 'Done' }] } },
}

describe('released agents start again', () => {
  let dir = ''
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-watchdog-')) })
  afterEach(() => fs.rm(dir, { recursive: true, force: true }))

  async function setup(workflow = flow) {
    const store = createPmStore(dir)
    await store.setEnabled(true)
    await store.saveTemplate(workflow)
    await store.addProject({ key: 'WH', machine: 'm1', path: '/home/u/wh', template: 'flow' }, async (_m, p) => p)
    await store.addTask({ project: 'WH', title: 'Fix it', type: 'simple' })
    const env = { calls: [] as [string, Record<string, unknown>][], live: new Set<string>(), online: true, runError: undefined as Error | undefined, labels: {} as Record<string, Record<string, string>>, screen: '', status: 'idle' }
    const out = (code: number, text: string) => ({ code, stdout: Buffer.from(text).toString('base64') })
    const call = async (method: string, p: Record<string, unknown>) => {
      env.calls.push([method, p])
      if (method === 'machine.exec') {
        const script = (p.argv as string[])[2]!
        if (script.includes('command -v')) return out(0, 'claude\nomp')
        if (script.includes('$HOME')) return out(0, '/home/u')
        return out(0, '')
      }
      if (method === 'terminal.run') {
        if (env.runError) throw env.runError
        const address = `m1/t${env.calls.filter(c => c[0] === 'terminal.run').length}`
        env.live.add(address)
        return { address }
      }
      if (method === 'terminal.kill') env.live.delete(String(p.terminal))
      if (method === 'terminal.list') return { terminals: [...env.live].map(address => ({ address, labels: env.labels[address] ?? {}, state: 'running', status: { state: env.status } })) }
      if (method === 'terminal.read') return { text: env.screen }
      return { state: env.live.has(String(p.terminal)) ? 'running' : 'finished' }
    }
    const deps = { call, store, machines: () => [{ key: 'm1', label: 'm1', local: false, status: env.online ? 'online' : 'offline' }], launchWatchMs: 0 } as unknown as PmLaunchDeps
    await startTask(deps, 'WH-1')
    return { store, deps, env, starts: () => env.calls.filter(c => c[0] === 'terminal.run').length, log: async () => (await store.task('WH-1'))!.log!.map(e => e.text) }
  }

  it('clearing its own hold keeps what was written on the task since the pass read it', async () => {
    const { store, deps } = await setup()
    await store.updateTask('WH-1', t => ({ ...t, held: 'Machine offline' }))
    const readWorkflowSnapshot = (async (read: never) => {
      const seen = await store.readWorkflowSnapshot(read)
      await store.updateTask('WH-1', t => ({ ...t, tags: ['new'] }))
      return seen
    }) as typeof store.readWorkflowSnapshot
    await watchAgents({ ...deps, store: { ...store, readWorkflowSnapshot } }, async () => [])
    const t = (await store.task('WH-1'))!
    expect(t.held).toBeUndefined()
    expect(t.tags).toEqual(['new'])
  })

  it('noting an idle agent keeps what was written on the task while its terminal was read', async () => {
    const { store, deps } = await setup()
    let reads = 0
    const call = async (method: string, p: Record<string, unknown>) => {
      if (method !== 'terminal.get') return (deps.call as (m: string, p: unknown) => Promise<unknown>)(method, p)
      const n = `read ${++reads}`
      await store.updateTask('WH-1', t => ({ ...t, tags: [...(t.tags ?? []), n] }))
      return { state: 'running', status: { state: 'idle' } }
    }
    await mechanicTick({ ...deps, call } as unknown as PmLaunchDeps)
    const t = (await store.task('WH-1'))!
    expect(t.idle).toBeGreaterThan(0)
    expect(t.tags).toEqual(Array.from({ length: reads }, (_, i) => `read ${i + 1}`))
  })

  // Idle for long enough to stall: the stall is saved on the task as it is after the read.
  it.each(['idle', 'unread', 'logged'] as const)('a stall noted after an unchanged reading keeps what was written meanwhile (%s)', async (kind) => {
    const { store, deps } = await setup()
    const now = Date.now(), since = now - 6 * 60_000
    await store.updateTask('WH-1', t => ({ ...t, idle: since, step: { ...t.step!, since, told: since } }))
    let following = false, wrote = false
    const call = async (method: string, p: Record<string, unknown>) => {
      if (method !== 'terminal.get') return (deps.call as (m: string, p: unknown) => Promise<unknown>)(method, p)
      if (following && !wrote) {
        wrote = true
        await store.updateTask('WH-1', t => ({ ...t, tags: ['new'] }), kind === 'logged' ? { by: 'user', text: 'tagged' } : undefined)
        if (kind === 'unread') throw new Error('timeout')
      }
      return { state: 'running', status: { state: 'idle' } }
    }
    await mechanicTick({ ...deps, call } as unknown as PmLaunchDeps, now, (what) => { following = what === 'the tasks\' moves' })
    const t = (await store.task('WH-1'))!
    expect(wrote).toBe(true)
    expect(t.tags).toEqual(['new'])
    // Something logged meanwhile: the next pass follows it.
    if (kind === 'logged') expect(t.stall).toBeUndefined()
    else expect(t.stall?.cause).toMatch(/^idle:/)
  })

  // The workflow is saved, or the worker replaced, while the mechanic reads the worker's terminal,
  // or the worker replaced just after it read the runs (its new one missing there, or without a terminal yet).
  it.each(['workflow', 'run', 'run, missing in the runs read before,', 'run, starting in the runs read before,'] as const)('a timeout stays when the task\'s %s changes while its terminal is read, and goes at the next pass with its own time limit', async (change) => {
    const { store, deps } = await setup()
    const steps = flow.taskTypes!.simple!.steps.map(s => (s.id === 'work' ? { ...s, timeout: '3h' } : s.id === 'review' ? { ...s, timeout: '45m' } : s))
    await store.saveWorkflow('WH', { ...flow, taskTypes: { simple: { steps } } })
    const now = Date.now(), H = 3_600_000
    const late = { yourTurn: { reason: 'timeout' as const, badge: 'Check work: over 3h' }, deadline: now - H }
    await store.updateTask('WH-1', t => ({ ...t, step: { ...t.step!, told: t.step!.since, ...late } }))
    const before = (await store.task('WH-1'))!
    let following = false, moved = false
    const replace = async () => {
      moved = true
      const run = (await store.runs())[0]!
      await store.saveRun({ ...run, id: 'r-new' })
      await store.updateTask('WH-1', t => ({ ...t, run: 'r-new' }))
      return { ...run, id: 'r-new', terminal: undefined, state: 'starting' as const }
    }
    const runs = async () => {
      const read = await store.runs()
      if (!following || moved || !change.startsWith('run,')) return read
      const starting = await replace()
      return change.includes('starting') ? [...read, starting] : read
    }
    const call = async (method: string, p: Record<string, unknown>) => {
      if (method !== 'terminal.get') return (deps.call as (m: string, p: unknown) => Promise<unknown>)(method, p)
      if (following && !moved) {
        if (change === 'run') await replace()
        else {
          moved = true
          await store.saveWorkflow('WH', { ...flow, taskTypes: { simple: { steps: [steps[0]!, { id: 'setup', column: 'Working', holder: 'worker', ends: 'report' }, ...steps.slice(1)] } } })
        }
      }
      return { state: 'running', status: { state: 'working' } }
    }
    const tick = () => mechanicTick({ ...deps, store: { ...store, runs }, call } as unknown as PmLaunchDeps, now, (what) => { following = what === 'the tasks\' moves' })
    await tick()
    const kept = (await store.task('WH-1'))!
    expect(moved).toBe(true)
    expect(kept.step).toEqual({ ...before.step!, at: before.step!.at + (change === 'workflow' ? 1 : 0) })
    expect((kept.log ?? []).map(l => l.text)).not.toContain('back to work: the worker is working again')

    await tick()
    const back = (await store.task('WH-1'))!
    expect(back.step!.yourTurn).toBeUndefined()
    expect(back.step!.deadline).toBe(now + 3 * H)
    expect(back.log!.at(-1)!.text).toBe('back to work: the worker is working again')
  })

  it('a decision `pass` on a task whose agents were released starts the next step\'s worker', async () => {
    const { store, deps, starts, log } = await setup()
    const t = (await store.task('WH-1'))!
    const finding = { id: 'f1', severity: 'major' as const, title: 'No test', proof: '0 tests' }
    const advice = { outcome: 'decide' as never, why: 'two rounds', options: [], findings: [] }
    await store.saveTask({ ...t, step: { ...t.step!, at: 2, since: 5, told: 5, rounds: { review: 2 }, reviews: { review: [{ findings: [finding] }] }, yourTurn: { reason: 'rounds', badge: 'Decide: review failed 2 times', advice } } })
    expect(await releaseIdle(deps, 0)).toEqual([])
    expect(await releaseIdle(deps, RELEASE_IDLE_MS)).toEqual(['WH-1'])
    await userDecide(store, 'WH-1', 'pass')
    await advanceTick(deps)
    expect(starts()).toBe(2)
    expect(await log()).toContain('started the worker again in its worktree: docs needs it')
    expect((await store.task('WH-1'))!.state).toBe('working')
  })

  it('the watchdog starts again the worker of a working task whose agent is gone', async () => {
    const { store, deps, env, starts, log } = await setup()
    env.live.clear() // ended on its own, nothing recorded
    const wake = async () => ['x']
    await advanceTick(deps)
    expect((await store.task('WH-1'))!.state).toBe('working') // no longer parked until a manual start
    expect(await watchAgents(deps, wake, 0)).toEqual([])
    expect(await watchAgents(deps, wake, AGENTLESS_MS - 1)).toEqual([])
    expect(await watchAgents(deps, wake, AGENTLESS_MS)).toEqual(['WH-1'])
    expect(starts()).toBe(2)
    expect(await log()).toContain('started the worker again in its worktree: its agent was not running')
    expect(await watchAgents(deps, wake, 3 * AGENTLESS_MS)).toEqual([]) // it runs
  })

  it('a start never confirmed is not "starting" forever: its terminal adopted by its labels, else lost and started again', async () => {
    const { store, deps, env, starts } = await setup()
    const task = (await store.task('WH-1'))!, now = Date.now()
    await store.saveTask({ ...task, step: { ...task.step!, at: 2, since: now } })
    const reviewer = async () => (await store.runs()).filter(r => r.role === 'reviewer').sort((a, b) => b.startedAt - a.startedAt)[0]!
    // herdr-core dropped during the reviewer's terminal.run: unconfirmed, left starting.
    env.runError = new CoreError('timeout', 'no answer')
    await advanceTick(deps)
    const lost = await reviewer()
    expect(lost).toMatchObject({ state: 'starting' })
    env.runError = undefined
    const wake = async () => ['x']
    await watchAgents(deps, wake, lost.startedAt + STARTING_MS - 1)
    expect((await reviewer()).state).toBe('starting')
    // Past STARTING_MS with no terminal of its label: lost; the watchdog's watch begins.
    await watchAgents(deps, wake, lost.startedAt + STARTING_MS + 1)
    expect((await store.runs()).find(r => r.id === lost.id)).toMatchObject({ state: 'ended', endedBy: 'lost' })
    expect(await watchAgents(deps, wake, lost.startedAt + STARTING_MS + 1 + AGENTLESS_MS)).toEqual(['WH-1'])
    await advanceTick(deps)
    expect((await reviewer()).state).toBe('running')
    // One that did start is adopted: its terminal found by its run label.
    const started = { ...(await reviewer()), id: 'rv2', state: 'starting' as const, terminal: undefined, startedAt: 0 }
    await store.saveRun(started)
    env.live.add('m1/x'); env.labels['m1/x'] = { [LABEL.install]: await store.install(), [LABEL.run]: 'rv2' }
    await watchAgents(deps, wake, STARTING_MS + 1)
    expect((await store.runs()).find(r => r.id === 'rv2')).toMatchObject({ state: 'running', terminal: 'm1/x' })
  })

  it('a reviewer start refused outright: its run ends, the task waits with why', async () => {
    const { store, deps, env, starts } = await setup()
    const task = (await store.task('WH-1'))!
    await store.saveTask({ ...task, step: { ...task.step!, at: 2, since: Date.now() } })
    env.runError = new Error('no such program')
    await advanceTick(deps)
    expect(starts()).toBe(2)
    expect((await store.runs()).find(r => r.role === 'reviewer')).toMatchObject({ state: 'ended', endedBy: 'exit' })
    expect((await store.task('WH-1'))!).toMatchObject({ state: 'waiting', waiting: expect.stringContaining('herdr-core refused to start the reviewer') })
  })

  it('Restart the review: the reviewer past its time ends, a new one starts on the next pass; refused off the review step', async () => {
    const { store, deps, env, starts, log } = await setup()
    await expect(restartReview(deps, 'WH-1', 'user', 'restarted the review')).rejects.toThrow('The task is not at its review step')
    const task = (await store.task('WH-1'))!, now = Date.now()
    await store.saveTask({ ...task, step: { ...task.step!, at: 2, since: now, told: now, yourTurn: { reason: 'timeout', badge: 'Check review: over 45m' } } })
    await store.saveRun({ id: 'rv', task: 'WH-1', role: 'reviewer', program: 'claude', model: 'opus', machine: 'm1', worktree: '/w', branch: 'task/WH-1', instructions: '/i', attempt: 1, state: 'running', startedAt: 1, terminal: 'm1/rv' })
    env.live.add('m1/rv')
    const after = await restartReview(deps, 'WH-1', 'user', 'restarted the review')
    expect(after.step).toMatchObject({ at: 2 })
    expect(after.step!.told ?? after.step!.yourTurn).toBeUndefined()
    expect(env.live.has('m1/rv')).toBe(false)
    expect((await store.runs()).find(r => r.id === 'rv')).toMatchObject({ state: 'ended', endedBy: 'stopped' })
    await advanceTick(deps)
    expect(starts()).toBe(2)
    expect((await store.runs()).filter(r => r.role === 'reviewer' && r.state !== 'ended')).toHaveLength(1)
    expect(await log()).toContain('restarted the review')
    // Only a restart after a login incident tells the new reviewer to go on, once.
    const line = () => String(env.calls.filter(c => c[0] === 'terminal.run').at(-1)![1].line)
    expect(line()).not.toContain('Your login was renewed')
    const t = (await store.task('WH-1'))!
    await store.saveTask({ ...t, recovery: { incident: 'i1', cause: 'login', machine: 'm1', label: 'm1', at: 1, n: 1, resumedAt: 2, say: true } })
    await restartReview(deps, 'WH-1', 'engine', 'the login is renewed')
    await advanceTick(deps)
    expect(line()).toMatch(new RegExp(`and follow it\\. ${loginRestartText('reviewer')}'$`))
    expect((await store.task('WH-1'))!.recovery!.say).toBeUndefined()
    expect(await log()).toContain(`review: started the reviewer (claude opus); told it: ${loginRestartText('reviewer')}`)
  })

  it('a restart gives the review a fresh time limit, and recovers a reviewer that exited right after starting', () => {
    const plan = [{ id: 'review', holder: 'reviewer', ends: 'verdict', timeout: '45m' }] as never
    const min = 60_000, step = { at: 0, started: true, since: min, told: min, deadline: 46 * min, proofs: {}, rounds: {} }
    // Restarted at minute 41, before its timeout: 45 minutes from then, not 5.
    expect(reviewRestarted({ state: 'working', step } as Task, plan, 41 * min).step!.deadline).toBe(86 * min)
    const failed = reviewRestarted({ state: 'waiting', waiting: 'The reviewer (claude) stopped right after starting', step } as Task, plan, 41 * min)
    expect(failed).toMatchObject({ state: 'working', waiting: undefined })
    expect(failed.step!.told).toBeUndefined()
  })

  it('a machine offline or paused: the status says why, its coordinator is woken once, never in a loop', async () => {
    const { store, deps, env, starts, log } = await setup()
    const woken: string[] = []
    const wake = async (_t: Task, why: string) => { woken.push(why); return ['its coordinator'] }
    env.live.clear()
    env.online = false
    for (let i = 0; i <= 5; i++) await watchAgents(deps, wake, i * AGENTLESS_MS)
    expect(starts()).toBe(1)
    expect((await store.task('WH-1'))!.held).toBe(MACHINE_OFFLINE)
    expect(woken).toHaveLength(1)
    expect(woken[0]).toMatch(/its worker is not running and could not be started again twice: Waits for its machine \(offline\)/)
    expect((await log()).filter(x => x.startsWith('its worker is not running'))).toEqual([
      `its worker is not running: ${MACHINE_OFFLINE}.`, `its worker is not running: ${MACHINE_OFFLINE}. Woke its coordinator.`])
    // Back online but paused for the project: the status says so; no new wake.
    env.online = true
    await store.updateProject('WH', { paused: ['m1'] })
    await watchAgents(deps, wake, 6 * AGENTLESS_MS)
    expect((await store.task('WH-1'))!.held).toBe(MACHINE_PAUSED)
    expect(woken).toHaveLength(1)
    // Switched on again: started, the status goes.
    await store.updateProject('WH', { paused: [] })
    await watchAgents(deps, wake, 7 * AGENTLESS_MS)
    expect(starts()).toBe(2)
    await watchAgents(deps, wake, 7 * AGENTLESS_MS + 1)
    expect((await store.task('WH-1'))!.held).toBeUndefined()
  })

  // omp 19.9 started with `--model @default` and no such role: its first message stays unsent in its composer.
  const omp: Template = { ...flow, prefs: { agent: 'omp', model: '@default', reviewModel: '@reviewer' } }
  const status = (model: string) => ` π > ${model} > ~/demo > main > 12K/? ▶──────────`
  const DEAD = ['Error: No model selected.', 'Use /login, set an API key environment variable, or create /home/user/.omp/agent/agent.db', 'Then use /model to select a model.', '',
    status('⬢ no-model'), '╰─ Read /home/user/.wherdr/pm/tasks/WH-1/instructions.md and', '   follow it.', '', ''].join('\n')
  const SLOW = ['Read /home/user/.wherdr/pm/tasks/WH-1/instructions.md and follow it.', '  ⎋ Working…', status('⠇ 24s > ◑ Opus'), '╰─'].join('\n')
  const dead = async (workflow = omp) => {
    const s = await setup(workflow), woken: string[] = []
    s.env.screen = DEAD
    const wake = async (_t: Task, why: string) => { woken.push(why); return ['its coordinator'] }
    // One pass, minutes after the task's latest agent started.
    const pass = async (min: number) => watchAgents(s.deps, wake, Math.max(...(await s.store.runs()).map(r => r.startedAt)) + min * 60_000)
    const card = async () => { const t = (await s.store.task('WH-1'))!; return cardOf(t, taskPlan(workflow, t, (await s.store.projects())[0]!), await s.store.runs()) }
    return { ...s, woken, pass, card }
  }

  it('reads omp stopped without a model, never a conversation that quotes it', () => {
    expect(noModelScreen(DEAD)).toBe(true)
    // Its model is set, but there is no login for it.
    expect(noModelScreen(DEAD.replace('No model selected.', 'No API key found for anthropic.').replace('Then use /model to select a model.\n', '').replace('⬢ no-model', '◑ Opus'))).toBe(true)
    expect(noModelScreen(SLOW)).toBe(false)
    // An agent whose reply shows that screen: its own status line and empty composer follow.
    expect(noModelScreen(`${DEAD}\n${status('◑ Opus')}\n╰─`)).toBe(false)
    // Opened with no first message: nothing was asked of a model.
    expect(noModelScreen(DEAD.replace(/╰─[^]*$/, '╰─                 to change thinking effort'))).toBe(false)
  })

  it('a worker started without a model starts again once, with what it was told, then the task is yours', async () => {
    const { store, deps, env, starts, log, woken, pass, card } = await dead()
    // Not at its worker's step: a coordinator's message started it (nothing else watches it there).
    await store.updateTask('WH-1', t => ({ ...t, step: { ...t.step!, at: 2, yourTurn: { reason: 'timeout', badge: 'Check review: over 45m' } } }))
    env.live.clear()
    const { reviveWorker } = await import('../server/utils/pmRelease')
    await reviveWorker(deps, 'WH-1', 'a message of the coordinator', 'Go ahead with the activation')
    expect(starts()).toBe(2)
    await pass(2)
    expect(starts()).toBe(2)
    await pass(3)
    expect(starts()).toBe(3)
    expect(env.live.size).toBe(1) // the one without a model ended
    const retry = env.calls.slice(env.calls.findLastIndex(c => c[0] === 'terminal.kill'))
    expect(retry.map(c => Buffer.from(String(c[1].input ?? ''), 'base64').toString()).join('\n')).toContain('Go ahead with the activation')
    expect(await log()).toContain(`${NO_MODEL} (omp @default): its worker starts again once`)
    expect(woken).toEqual([])
    await pass(3)
    expect(starts()).toBe(3)
    expect(env.live.size).toBe(0)
    expect(await store.task('WH-1')).toMatchObject({ state: 'waiting', waiting: expect.stringContaining('Agent started but no model answered (omp @default)') })
    expect((await card()).yourTurn).toContain('Agent started but no model answered')
    expect(woken).toEqual([expect.stringContaining('WH-1 (Fix it): Agent started but no model answered')])
    await pass(9)
    expect(starts()).toBe(3)
    expect(woken).toHaveLength(1)
  })

  it('a reviewer started without a model starts again once, then the task is yours', async () => {
    const { store, deps, starts, woken, pass } = await dead()
    await store.updateTask('WH-1', t => ({ ...t, step: { ...t.step!, at: 2, since: Date.now(), told: undefined } }))
    await store.saveRun({ ...(await store.runs())[0]!, state: 'ended', endedBy: 'exit' })
    await advanceTick(deps)
    expect(starts()).toBe(2)
    await pass(3)
    await advanceTick(deps)
    expect(starts()).toBe(3)
    expect((await store.task('WH-1'))!.state).toBe('working')
    // Its review over meanwhile: the task goes on, whatever its reviewer's screen says.
    const reviewing = (await store.task('WH-1'))!
    await store.saveTask({ ...reviewing, step: { ...reviewing.step!, at: 3 } })
    await pass(3)
    expect((await store.task('WH-1'))!.state).toBe('working')
    await store.saveTask(reviewing)
    await pass(3)
    await advanceTick(deps)
    expect(starts()).toBe(3)
    expect((await store.task('WH-1'))!.waiting).toContain('Agent started but no model answered (omp @reviewer)')
    expect(woken).toHaveLength(1)
  })

  it.each([['a slow first answer', 'working', SLOW], ['a model that answered', 'idle', SLOW], ['a permission prompt', 'blocked', DEAD], ['a screen not read', 'idle', '']])('%s is not an agent without a model', async (_what, status, screen) => {
    const { store, env, starts, woken, pass } = await dead()
    Object.assign(env, { status, screen })
    for (const min of [3, 4, 20]) await pass(min)
    expect(starts()).toBe(1)
    expect(woken).toEqual([])
    expect((await store.task('WH-1'))!.state).toBe('working')
  })

  it('a queued or stopped task, or a retry that got its model, is left alone', async () => {
    const { store, env, starts, woken, pass } = await dead()
    const task = (await store.task('WH-1'))!
    await store.saveTask({ ...task, state: 'todo', held: 'Waits: no room' })
    await pass(5)
    await store.saveTask({ ...task, stopped: { by: 'user', why: 'later', at: 1 } })
    await pass(5)
    expect(starts()).toBe(1)
    await store.saveTask(task)
    await pass(5)
    expect(starts()).toBe(2)
    env.screen = SLOW
    await pass(5)
    expect(starts()).toBe(2)
    expect(woken).toEqual([])
    expect((await store.task('WH-1'))!.state).toBe('working')
  })
  it('with the whole engine pass: flagged within 8 minutes, nothing typed into the agent without a model', async () => {
    const { store, deps, env, starts, log } = await dead()
    const t0 = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      let flagged: number | undefined
      for (let min = 1; min <= 12; min++) {
        vi.setSystemTime(t0 + min * 60_000)
        await mechanicTick(deps, Date.now())
        if ((await store.task('WH-1'))!.waiting?.startsWith(NO_MODEL)) flagged ??= min
      }
      expect(flagged).toBeLessThanOrEqual(8)
    } finally { vi.useRealTimers() }
    expect(starts()).toBe(2)
    expect(env.calls.filter(c => c[0] === 'terminal.send')).toEqual([])
    expect((await log()).filter(x => x.startsWith(NO_MODEL))).toHaveLength(2)
  })

  it('no room for the retry: the task says so instead of losing what it was told', async () => {
    const { store, starts, woken, pass } = await dead()
    await store.updateProject('WH', { paused: ['m1'] })
    await pass(3)
    expect(starts()).toBe(1)
    expect((await store.task('WH-1'))!.waiting).toMatch(/^Agent started but no model answered \(omp @default\): it could not start again: /)
    expect(woken[0]).toContain('What its worker was last told was not read.')
  })
})
