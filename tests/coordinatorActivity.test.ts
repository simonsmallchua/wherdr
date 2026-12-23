// #1174: Show (All, Active, Working) on the Coordinators header: which coordinators and workspace members each option keeps.
import { expect, it } from 'vitest'
import { coordinatorShown, memberShown, type CoordinatorShow, type LiveActivity } from '../shared/pm/coordinatorActivity'
import { workCounts, workspaceView, type CoordinatorView } from '../shared/pm/coordinator'
import type { Project } from '../shared/pm/project'
import type { Task } from '../shared/pm/run'

const OPTIONS: CoordinatorShow[] = ['all', 'active', 'working']
const view = (more: Partial<CoordinatorView> = {}): CoordinatorView => ({ project: 'CO', name: 'co app', terminal: 'host/t1', ...more })
// The options that keep it.
const keeps = (c: Partial<CoordinatorView>, live: Partial<LiveActivity> = {}) => OPTIONS.filter(o => coordinatorShown(o, view(c), { running: true, atWork: new Set(), ...live }))
const none = { working: 0, waiting: [] }
const off = { running: false }

it('a running coordinator that does nothing is active, not working', () => {
  for (const status of ['idle', 'done', 'blocked', undefined]) expect(keeps({}, { status })).toEqual(['all', 'active'])
  expect(keeps({ work: none })).toEqual(['all', 'active'])
  // What waits on the coordinator itself is no task.
  expect(keeps({ proposal: { diff: '', at: Date.now() }, undelivered: { why: 'gone', at: Date.now() } })).toEqual(['all', 'active'])
})

it('it is working while it works, or while a task of its project works or waits for the user', () => {
  expect(keeps({}, { status: 'working' })).toEqual(OPTIONS)
  expect(keeps({ work: { working: 1, waiting: [] } })).toEqual(OPTIONS)
  expect(keeps({ work: { working: 0, waiting: ['CO-1'] } })).toEqual(OPTIONS)
  // Its task's agent just started: before the server's next counts.
  expect(keeps({}, { atWork: new Set(['CO']) })).toEqual(OPTIONS)
  expect(keeps({}, { atWork: new Set(['ST']) })).toEqual(['all', 'active'])
})

it('a stopped or not started one shows under All only, unless one of its tasks works or waits', () => {
  expect(keeps({}, off)).toEqual(['all'])
  expect(keeps({ work: { working: 1, waiting: [] } }, off)).toEqual(OPTIONS)
  expect(keeps({ work: { working: 0, waiting: ['CO-1'] } }, off)).toEqual(OPTIONS)
  expect(keeps({}, { ...off, atWork: new Set(['CO']) })).toEqual(OPTIONS)
})

it('a workspace follows its members, and each member the same rule', () => {
  const projects = ['PA', 'WA'].map(key => ({ key, name: key, workspace: 'CO' }) as Project)
  const of = (state: Task['state']) => workspaceView({ key: 'CO' }, projects, [{ id: 'WA-1', project: 'WA', state } as Task], [])
  const members = (ws: ReturnType<typeof of>, live: Partial<LiveActivity> = {}) => ws.members.map(m => OPTIONS.filter(o => memberShown(o, m, { running: true, atWork: new Set(), ...live })))
  expect(keeps({ workspace: of('working') }, off)).toEqual(OPTIONS)
  expect(members(of('working'), off)).toEqual([['all'], OPTIONS])
  expect(members(of('working'))).toEqual([['all', 'active'], OPTIONS])
  expect(keeps({ workspace: of('todo') }, off)).toEqual(['all'])
  expect(keeps({ workspace: of('todo') })).toEqual(['all', 'active'])
  // A member's agent just started.
  const started = { ...off, atWork: new Set(['PA']) }
  expect(keeps({ workspace: of('todo') }, started)).toEqual(OPTIONS)
  expect(members(of('todo'), started)).toEqual([OPTIONS, ['all']])
})

it('a parked task runs no agent: it is not working', () => {
  expect(workCounts([{ id: 'CO-1', state: 'working', parked: { on: 'CO-2' } }, { id: 'CO-2', state: 'working' }] as unknown as Task[], [])).toEqual({ working: 1, waiting: [] })
})
