import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { github } from '../shared/pm/examples'
import { DEFAULT_AUTOPILOT, busyNext, cleanAutopilot } from '../shared/pm/autopilot'
import type { Task } from '../shared/pm/run'
import { createPmStore } from '../server/utils/pmStore'
import { HerdrError } from '../server/utils/herdr'
import { answerProposal, saveWorkflowProposal } from '../server/utils/pmCoordinator'
import { startTask } from '../server/utils/pmLaunch'
import { startChained, startHeld, startNext } from '../server/utils/pmMechanic'
import { machinesNow } from '../server/utils/pmPlace'
import * as quotas from '../server/utils/quotas'

vi.mock('../server/utils/pmLaunch', async orig => ({ ...(await orig<typeof import('../server/utils/pmLaunch')>()), startTask: vi.fn() }))

const task = (n: number, more: Partial<Task> = {}): Task => ({ id: `CO-${n}`, project: 'CO', title: `T${n}`, description: '', type: 'feature', state: 'todo', createdAt: n, ...more })
const at = (h: number) => new Date(2026, 10, 5, h, 30).getTime()
const ap = { ...DEFAULT_AUTOPILOT, on: true, perDay: 5, atOnce: 2 }

async function renameRace(dir: string) {
  const store = createPmStore(dir)
  const check = async (_m: string, p: string) => p
  await store.setEnabled(true)
  await store.addProject({ key: 'WS', kind: 'workspace', machine: 'm1', path: '/src/WS' }, check)
  await store.addProject({ key: 'AA', workspace: 'WS', machine: 'm1', path: '/src/WS/AA' }, check)
  await store.saveWorkflow('AA', { ...github, taskTypes: { ...github.taskTypes, stable: github.taskTypes.simple! } })
  await store.saveCoordinator({ project: 'WS', tokenHash: '', autopilot: ap })
  const first = await store.addTask({ project: 'AA', title: 'Next', type: 'simple' })
  const { base, baseRef: renameBase, template, renames } = await store.previewWorkflowTypeRename('AA', { simple: 'change' })
  await saveWorkflowProposal(store, 'AA', { id: 'rename', at: 1, base, renameBase, template, renames, diff: '', by: 'main' })
  const meminfo = `MemTotal: ${64 * 1024 * 1024} kB\nMemAvailable: ${60 * 1024 * 1024} kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n`
  const call = vi.fn(async (method: string) => (method === 'machine.exec' ? { code: 0, stdout: Buffer.from(meminfo).toString('base64') } : {}))
  const deps = { store, call, machines: () => [{ key: 'm1', local: false, label: 'race box', status: 'online' }] } as never
  return { store, first, call, deps, rename: () => answerProposal(deps, 'AA', true, 'rename') }
}

describe('keep the board busy', () => {
  it('is on by default with the autopilot, and saved only when turned off', () => {
    expect(cleanAutopilot({ ...ap })).not.toHaveProperty('autopilot.keepBusy')
    expect(cleanAutopilot({ ...ap, keepBusy: false })).toMatchObject({ autopilot: { keepBusy: false } })
    expect(busyNext({ ...ap, keepBusy: false }, [task(1)], [], at(12))).toEqual({ why: 'Keep the board busy is off' })
    expect(busyNext({ ...ap, on: false }, [task(1)], [], at(12))).toEqual({ why: 'The autopilot is off' })
  })

  it('picks the oldest to-do task, never one chained, held or under way', () => {
    const tasks = [task(5), task(2, { after: 'CO-9' }), task(3, { held: 'Waits for room' }), task(1, { state: 'working' }), task(4)]
    expect(busyNext(ap, tasks, [], at(12))).toMatchObject({ task: { id: 'CO-4' } })
    expect(busyNext(ap, [task(2, { after: 'CO-9' }), task(9)], [], at(12))).toMatchObject({ task: { id: 'CO-9' } })
    expect(busyNext(ap, [task(1, { state: 'working' })], [], at(12))).toEqual({ why: 'No task to do' })
  })

  it('stops at the limits and outside the hours', () => {
    expect(busyNext(ap, [task(1, { state: 'working' }), task(2, { state: 'working' }), task(3)], [], at(12))).toEqual({ why: expect.stringMatching(/already work at once/) })
    expect(busyNext({ ...ap, perDay: 0 }, [task(1)], [], at(12))).toEqual({ why: expect.stringMatching(/Today's limit/) })
    expect(busyNext({ ...ap, hours: { from: 9, to: 18 } }, [task(1)], [], at(20))).toEqual({ why: 'Outside the autopilot\'s hours' })
  })

  it('starts the next task on a machine with room, once, and logs it', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-busy-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate(github)
      await store.addProject({ key: 'AA', machine: 'm1', path: '/src/AA', template: 'github' }, async (_m, p) => p)
      await store.saveCoordinator({ project: 'AA', tokenHash: '', autopilot: { ...ap, atOnce: 1 } })
      const first = await store.addTask({ project: 'AA', title: 'First', type: 'simple' })
      const second = await store.addTask({ project: 'AA', title: 'Second', type: 'simple' })
      const meminfo = `MemTotal: ${64 * 1024 * 1024} kB\nMemAvailable: ${60 * 1024 * 1024} kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n`
      const call = async (method: string) => (method === 'machine.exec' ? { code: 0, stdout: Buffer.from(meminfo).toString('base64') } : {})
      const deps = { store, call, machines: () => [{ key: 'm1', local: false, label: 'box', status: 'online' }] } as never
      // A start that went: its worker run has a terminal.
      vi.mocked(startTask).mockImplementation(async (_d, id) => {
        await store.saveRun({ id: `r-${id}`, task: id, role: 'worker', program: 'claude', model: '', machine: 'm1', worktree: '', branch: '', instructions: '', attempt: 1, state: 'running', terminal: 'm1/t1', startedAt: 1 })
        return store.saveTask({ ...(await store.task(id))!, state: 'working', run: `r-${id}`, step: { at: 1, started: true, proofs: {}, rounds: {} } })
      })

      expect(await startNext(deps)).toEqual([first.id])
      expect((await store.task(first.id))!.log?.at(-1)).toMatchObject({ by: 'engine', text: 'started by the autopilot: room on box' })
      // At its limit of one at once: nothing more, and the first is never started twice.
      expect(await startNext(deps)).toEqual([])
      expect(startTask).toHaveBeenCalledTimes(1)
      // Started another way meanwhile (the lock refuses a second start): dropped, not logged.
      await store.saveCoordinator({ project: 'AA', tokenHash: '', autopilot: ap })
      vi.mocked(startTask).mockRejectedValueOnce(new HerdrError('busy', 'already starting'))
      expect(await startNext(deps)).toEqual([])
      expect(startTask).toHaveBeenCalledTimes(2)
      expect((await store.task(second.id))!.log ?? []).toEqual([])
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('one project\'s unreadable workflow never stops the next project\'s starts, and is said once in its log (WHR-513)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-busy-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate(github)
      for (const key of ['AA', 'BB']) {
        await store.addProject({ key, machine: 'm1', path: `/src/${key}`, template: 'github' }, async (_m, p) => p)
        await store.saveCoordinator({ project: key, tokenHash: '', autopilot: ap })
      }
      await fs.writeFile(path.join(store.files.workflows, 'AA.json'), '{ not json')
      await store.addTask({ project: 'AA', title: 'Broken', type: 'simple' })
      const ok = await store.addTask({ project: 'BB', title: 'Fine', type: 'simple' })
      const meminfo = `MemTotal: ${64 * 1024 * 1024} kB\nMemAvailable: ${60 * 1024 * 1024} kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n`
      const call = async (method: string) => (method === 'machine.exec' ? { code: 0, stdout: Buffer.from(meminfo).toString('base64') } : {})
      const deps = { store, call, machines: () => [{ key: 'm1', local: false, label: 'box', status: 'online' }] } as never
      vi.mocked(startTask).mockReset().mockImplementation(async (_d, id) => store.saveTask({ ...(await store.task(id))!, state: 'working' }))
      expect(await startNext(deps)).toEqual([ok.id])
      // Held tasks too: the broken project's is skipped, the next one starts.
      const held = await store.saveTask({ ...(await store.addTask({ project: 'BB', title: 'Held', type: 'simple' })), held: 'Waits for room' })
      await store.saveTask({ ...(await store.addTask({ project: 'AA', title: 'Held too', type: 'simple' })), held: 'Waits for room' })
      expect(await startHeld(deps)).toEqual([held.id])
      expect(startTask).toHaveBeenCalledTimes(2)
      const said = (await store.projectLog('AA')).filter(e => e.text.startsWith('could not start its tasks:'))
      expect(said).toHaveLength(1)
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('never launches a stale queue pick past its renamed worker account limit', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-busy-'))
    const now = at(12)
    const reading = vi.spyOn(quotas, 'readQuotas').mockResolvedValue({
      claude: { at: now, five: null, week: null, limited: { resetsAt: now + 60_000 } }, codex: null,
      accounts: [{ key: 'claude:main', program: 'claude', machines: ['m1'] }],
    })
    try {
      const { store, first, deps, rename } = await renameRace(dir)
      const tasks = store.tasks
      vi.spyOn(store, 'tasks').mockImplementationOnce(async () => {
        const before = await tasks()
        await rename()
        return before
      })
      vi.mocked(startTask).mockReset().mockResolvedValue(first)
      expect(await startNext(deps, now)).toEqual([])
      expect(await store.task(first.id)).toMatchObject({ type: 'change', state: 'todo' })
      expect(await startNext(deps, now)).toEqual([])
      expect(reading).toHaveBeenCalled()
      expect(startTask).not.toHaveBeenCalled()
    } finally {
      reading.mockRestore()
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('counts an occupied slot even when only the running type was renamed after the initial task read', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-busy-'))
    try {
      const { store, first, deps, rename } = await renameRace(dir)
      await store.saveTask({ ...first, state: 'working', step: { at: 1, started: true, proofs: {}, rounds: {} } })
      const queued = await store.addTask({ project: first.project, title: 'Still queued', type: 'stable' })
      await store.saveCoordinator({ project: 'WS', tokenHash: '', autopilot: { ...ap, atOnce: 1 } })
      const tasks = store.tasks
      vi.spyOn(store, 'tasks').mockImplementationOnce(async () => {
        const before = await tasks()
        await rename()
        return before
      })
      vi.mocked(startTask).mockReset().mockResolvedValue(queued)
      expect(await startNext(deps, at(12))).toEqual([])
      expect(await store.task(first.id)).toMatchObject({ type: 'change', state: 'working' })
      expect(startTask).not.toHaveBeenCalled()
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it.each([
    ['busy', startNext],
    ['held', startHeld],
    ['chained', startChained],
  ] as const)('leases a %s dispatch through pace and a nested start, then releases it', async (_kind, dispatch) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-busy-'))
    const reading = vi.spyOn(quotas, 'readQuotas')
    try {
      const { store, first, call, deps, rename } = await renameRace(dir)
      if (dispatch === startHeld) await store.saveTask({ ...first, held: 'Waits for room' })
      if (dispatch === startChained) {
        const previous = await store.addTask({ project: first.project, title: 'Done', type: 'stable' })
        await store.saveTask({ ...previous, state: 'working', step: { at: 5, started: true, done: true, proofs: {}, rounds: {} } })
        await store.saveTask({ ...first, after: previous.id, origin: 'automation' })
      }
      const attempts: unknown[] = []
      reading.mockImplementationOnce(async () => {
        attempts.push(await rename().catch((error: unknown) => error))
        return { claude: null, codex: null }
      })
      const { startTask: launch } = await vi.importActual<{ startTask: typeof startTask }>('../server/utils/pmLaunch')
      vi.mocked(startTask).mockReset().mockImplementationOnce(async (...args) => {
        const result = await launch(...args) // The fake machine has no worker installed.
        // Releasing launch's inner lease must not release startNext's.
        attempts.push(await rename().catch((error: unknown) => error))
        return result
      })
      expect(await dispatch(deps, at(12))).toEqual([first.id])
      const busy = expect.objectContaining({ code: 'busy', message: expect.stringContaining('AA is preparing') })
      expect(attempts).toEqual([busy, busy])
      expect(call.mock.calls.flat()).not.toContain('terminal.run')
      expect(await rename()).toEqual({ accepted: true })
      expect(await store.task(first.id)).toMatchObject({ type: 'change' })
    } finally {
      reading.mockRestore()
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('shows the next task in the Machines view, or why it waits when only a chained one is left', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-busy-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate(github)
      const p = await store.addProject({ key: 'AA', machine: 'm1', path: '/src/AA', template: 'github' }, async (_m, x) => x)
      await store.saveCoordinator({ project: 'AA', tokenHash: '', autopilot: ap })
      const first = await store.addTask({ project: 'AA', title: 'First', type: 'simple' })
      const meminfo = `MemTotal: ${64 * 1024 * 1024} kB\nMemAvailable: ${60 * 1024 * 1024} kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n`
      const call = async (method: string) => (method === 'machine.exec' ? { code: 0, stdout: Buffer.from(meminfo).toString('base64') } : {})
      const deps = { store, call, machines: () => [{ key: 'm1', local: false, label: 'box', status: 'online' }] } as never
      expect((await machinesNow(deps, p)).next).toEqual({ task: first.id, title: 'First', weight: expect.any(String), on: 'box' })
      // Under way, with a to-do task chained after it: Next names that one and its wait, not "no task".
      await store.saveTask({ ...first, state: 'working', step: { at: 1, started: true, proofs: {}, rounds: {} } })
      const second = await store.addTask({ project: 'AA', title: 'Second', type: 'simple', after: first.id })
      expect((await machinesNow(deps, p)).next).toMatchObject({ task: second.id, why: expect.stringContaining(first.id) })
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })
})
