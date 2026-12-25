import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { taskRun, taskWorker } from '../shared/pm/attempts'
import { cardOf } from '../shared/pm/board'
import { staleSnapshots } from '../shared/pm/context'
import { tellTarget } from '../shared/pm/coordinator'
import { common } from '../shared/pm/examples'
import { initialState, onEvent, planSteps } from '../shared/pm/steps'
import type { Run, Task } from '../shared/pm/run'

const run = (id: string, startedAt: number, more: Partial<Run> = {}): Run => ({ id, task: 'WEB-1', role: 'worker', program: 'claude', model: 'opus', machine: '', worktree: `/w/${id}`, branch: `task/${id}`, instructions: `/t/${id}.md`, terminal: `t-${id}`, attempt: 1, state: 'running', startedAt, ...more })
const plan = planSteps(common, { type: 'study' })
const task = (more: Partial<Task> = {}): Task => ({ id: 'WEB-1', project: 'WEB', title: 'T', description: '', type: 'study', state: 'working', createdAt: 0, step: onEvent(plan, initialState(), { kind: 'start' }, 0).state, ...more })

describe('which worker is the task\'s', () => {
  const older = run('older', 1), newer = run('newer', 2)

  it('the one the task records while it has not ended, whatever started after it', () => {
    for (const runs of [[older, newer], [newer, older]]) expect(taskWorker(runs, task({ run: 'older' }))).toBe(older)
    const starting = run('older', 1, { state: 'starting', terminal: undefined })
    expect(taskWorker([starting, newer], task({ run: 'older' }))).toBe(starting)
  })

  it('else the newest: none recorded, a reviewer recorded, or the recorded one ended', () => {
    const reviewer = run('rev', 3, { role: 'reviewer' }), runs = [newer, older, reviewer]
    expect(taskWorker(runs, task())).toBe(newer)
    expect(taskWorker(runs, task({ run: 'rev' }))).toBe(newer)
    // A restart herdr-core refused: the task still records the run before it.
    const refused = run('newer', 2, { state: 'ended', gone: true, terminal: undefined })
    expect(taskWorker([run('older', 1, { state: 'ended' }), refused], task({ run: 'older' }))).toBe(refused)
  })

  it('the one that goes on, once the record moves to the reviewer: not the newer one ended beside it', () => {
    const reviewer = run('rev', 3, { role: 'reviewer' }), stopped = run('newer', 2, { state: 'ended', endedBy: 'stopped', spare: true })
    const runs = [stopped, older, reviewer], t = task({ run: 'rev' })
    expect(taskWorker(runs, t)).toBe(older)
    expect(cardOf(t, plan, runs)).toMatchObject({ agents: { worker: 't-older' }, branch: 'task/older' })
    expect(tellTarget(runs, t, 'worker').run?.id).toBe('older')
    // Both ended since: still that one is taken up again.
    const ended = run('older', 1, { state: 'ended', endedBy: 'released' })
    expect(taskWorker([stopped, ended], t)).toBe(ended)
    expect(taskWorker([stopped], t)).toBe(stopped)
    // A restart refused after that: the newest, as without a second worker.
    const refused = run('refused', 4, { state: 'ended', gone: true, terminal: undefined })
    expect(taskWorker([stopped, ended, refused], t)).toBe(refused)
  })

  it('never another task\'s run, nor another role\'s; without a role, any of its own', () => {
    const reviewer = run('rev', 3, { role: 'reviewer' }), other = run('other', 9, { task: 'WEB-2' })
    expect(taskWorker([other, reviewer], task({ run: 'other' }))).toBeUndefined()
    expect(taskRun([older, reviewer, other], task({ run: 'older' }), 'reviewer')).toBe(reviewer)
    expect(taskRun([older, reviewer, other], task())).toBe(reviewer)
    expect(taskRun([older, reviewer, other], task({ run: 'older' }))).toBe(older)
  })

  it('the card, a message and the kept snapshots all follow it, not the newer one', () => {
    const at = (r: Run, dir: string): Run => ({ ...r, context: [{ dir }] as Run['context'] })
    const runs = [at(older, '/ctx/older'), at(newer, '/ctx/newer')], t = task({ run: 'older' })
    expect(cardOf(t, plan, runs)).toMatchObject({ terminal: 't-older', agents: { worker: 't-older' }, branch: 'task/older' })
    expect(tellTarget(runs, t, 'worker').run?.id).toBe('older')
    expect(staleSnapshots(['/ctx/older', '/ctx/newer'], '/ctx', '', [t], runs)).toEqual(['/ctx/newer'])
  })
})

// A worker picked by its start time in one file would review or merge another
// one's work once a task has several: every lookup goes through attempts.ts.
it('no file picks a task\'s newest worker by itself', () => {
  const files = ['server', 'shared', 'app'].flatMap(d => fs.readdirSync(d, { recursive: true, encoding: 'utf8' }).map(f => path.join(d, f)))
    .filter(f => /\.(?:ts|vue)$/.test(f) && f !== path.join('shared', 'pm', 'attempts.ts'))
  const own = /role === [^\n]*\n?[^\n]*sort\(\((\w+), (\w+)\) => \2\.startedAt - \1\.startedAt\)/g
  const found = files.flatMap(f => [...fs.readFileSync(f, 'utf8').matchAll(own)].map(m => `${f}: ${m[0].replace(/\s+/g, ' ')}`))
  // Not that question: every worker a move started on its target, each looked at in turn.
  expect(found.filter(x => !(x.startsWith(path.join('server', 'utils', 'pmMove.ts')) && x.includes('r.machine === m.to')))).toEqual([])
})
