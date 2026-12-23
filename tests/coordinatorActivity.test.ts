// #1174: Show active on the Coordinators header: which coordinators and workspace members it keeps.
import { expect, it } from 'vitest'
import { ACTIVE_MS, coordinatorRecent, memberActive, type LiveActivity } from '../shared/pm/coordinatorActivity'
import { workCounts, workspaceView, type CoordinatorView } from '../shared/pm/coordinator'
import type { Project } from '../shared/pm/project'
import type { Task } from '../shared/pm/run'

const NOW = 1_800_000_000_000
const recent = NOW - ACTIVE_MS + 1, old = NOW - ACTIVE_MS
const view = (more: Partial<CoordinatorView> = {}): CoordinatorView => ({ project: 'CO', name: 'co app', terminal: 'host/t1', ...more })
const active = (c: Partial<CoordinatorView>, live: Partial<LiveActivity> = {}) => coordinatorRecent(view(c), { running: true, atWork: new Set(), ...live }, NOW)
const none = { working: 0, waiting: [] }

it('a coordinator at work, waiting for the user, or with a message in the last 24 h; an open idle one is not', () => {
  expect(active({}, { status: 'working' })).toBe(true)
  expect(active({}, { status: 'blocked' })).toBe(true)
  expect(active({ messageAt: recent })).toBe(true)
  expect(active({ messageAt: old }, { status: 'idle' })).toBe(false)
  expect(active({}, { status: 'done' })).toBe(false)
  expect(active({})).toBe(false)
})

it('something of its own waits for the user: a proposal, an undelivered first message', () => {
  expect(active({ proposal: { diff: '', at: old } })).toBe(true)
  expect(active({ undelivered: { why: 'gone', at: old } })).toBe(true)
  const p = { id: 'a', project: 'CO', action: 'remove', at: old, by: 'CO', automation: {} } as unknown as NonNullable<CoordinatorView['automationProposals']>[number]
  expect(active({ automationProposals: [p] })).toBe(true)
  expect(active({ automationProposals: [{ ...p, outcome: 'refused' }] })).toBe(false)
})

it('a task of its project at work, waiting, or changed in the last 24 h', () => {
  expect(active({ work: { working: 1, waiting: [] } })).toBe(true)
  expect(active({ work: { working: 0, waiting: ['CO-1'] } })).toBe(true)
  expect(active({ work: { ...none, changedAt: recent } })).toBe(true)
  expect(active({ work: { ...none, changedAt: old } })).toBe(false)
  // Its agent just started: before the server's next counts.
  expect(active({}, { atWork: new Set(['CO']) })).toBe(true)
  expect(active({}, { atWork: new Set(['ST']) })).toBe(false)
})

it('a workspace is active with any member, and only that member is', () => {
  const task = (id: string, project: string, at: number) => ({ id, project, state: 'todo', marks: [{ at: 1, step: 0 }, { at, step: 1 }] }) as Task
  const projects = ['PA', 'WA'].map(key => ({ key, name: key, workspace: 'CO' }) as Project)
  const of = (at: number) => workspaceView({ key: 'CO' }, projects, [task('PA-1', 'PA', old), task('WA-1', 'WA', at)], [])
  const live = { running: true, atWork: new Set<string>() }
  expect(active({ workspace: of(recent) })).toBe(true)
  expect(of(recent).members.map(m => memberActive(m, live, NOW))).toEqual([false, true])
  expect(active({ workspace: of(old) })).toBe(false)
  // A member's agent just started.
  expect(active({ workspace: of(old) }, { atWork: new Set(['PA']) })).toBe(true)
  expect(of(old).members.map(m => memberActive(m, { ...live, atWork: new Set(['PA']) }, NOW))).toEqual([true, false])
})

it('a stopped or not started one is not active, whatever its last message or task change, unless a task works or waits now', () => {
  const off = { running: false }
  expect(active({ messageAt: NOW }, off)).toBe(false)
  expect(active({ work: { ...none, changedAt: NOW } }, off)).toBe(false)
  expect(active({ proposal: { diff: '', at: NOW }, undelivered: { why: 'gone', at: NOW } }, off)).toBe(false)
  expect(active({ work: { working: 1, waiting: [] } }, off)).toBe(true)
  expect(active({ work: { working: 0, waiting: ['CO-1'] } }, off)).toBe(true)
  expect(active({}, { ...off, atWork: new Set(['CO']) })).toBe(true)
  // A parked task runs no agent.
  expect(active({ work: { working: 1, waiting: [], parked: 1 } }, off)).toBe(false)
  expect(active({ work: { working: 2, waiting: [], parked: 1 } }, off)).toBe(true)
  // A workspace: its members' tasks now, not their last change.
  const ws = (wa: Partial<CoordinatorView['work']>) => ({ working: 0, waiting: [], ...wa, members: [{ key: 'PA', name: 'PA', ...none, changedAt: NOW }, { key: 'WA', name: 'WA', ...none, ...wa }] })
  expect(active({ workspace: ws({ changedAt: NOW }) }, off)).toBe(false)
  expect(active({ workspace: ws({ working: 1 }) }, off)).toBe(true)
  expect(ws({ working: 1 }).members.map(m => memberActive(m, { ...off, atWork: new Set() }, NOW))).toEqual([false, true])
  expect(active({ workspace: ws({}) }, { ...off, atWork: new Set(['PA']) })).toBe(true)
})

it("a project's counts give its tasks' last change, none before one started", () => {
  expect(workCounts([{ id: 'CO-1', state: 'todo' } as Task], [])).toEqual(none)
  expect(workCounts([{ id: 'CO-1', state: 'todo', marks: [{ at: 5, step: 0 }] }, { id: 'CO-2', state: 'todo', marks: [{ at: 3, step: 0 }] }] as Task[], [])).toEqual({ ...none, changedAt: 5 })
  expect(workCounts([{ id: 'CO-1', state: 'working', parked: { on: 'CO-2' } }, { id: 'CO-2', state: 'working' }] as unknown as Task[], [])).toEqual({ working: 2, waiting: [], parked: 1 })
})
