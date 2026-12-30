import { describe, expect, it } from 'vitest'
import { byProject, homeGroup, homePaneState, homeUrgency, stateMachines } from '../app/utils/homeGrouping'
import { groupTaskAgents } from '../app/utils/taskAgentRow'
import type { AgentWaiting } from '../shared/agentWaiting'
import type { Pane } from '../shared/types'

const now = 2_000_000
const wait: AgentWaiting = { kind: 'ci', since: now - 60_000, expiresAt: now + 60_000 }
const pane: Pane = {
  id: 'w1:p1', coreAddress: 't1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null,
  status: 'idle', title: null, cwd: null, agentSession: null,
}

describe('Home agent status', () => {
  it('shows an explicitly parked idle or unread agent as Waiting', () => {
    expect(homePaneState({ ...pane, externalWait: wait }, undefined, now, false)).toEqual(wait)
    const review = { ...wait, kind: 'review' as const }
    expect(homePaneState({ ...pane, status: 'done' }, { externalWait: review }, now, false)).toEqual(review)
  })

  it('moves out of Waiting when work resumes or an intervention takes precedence', () => {
    const parked = { ...pane, externalWait: wait }
    expect(homeGroup(homePaneState({ ...parked, status: 'working' }, undefined, now, false))).toBe('working')
    expect(homeGroup(homePaneState({ ...parked, status: 'working', pendingPrompt: true }, undefined, now, false))).toBe('blocked')
    expect(homeGroup(homePaneState({ ...parked, error: 'Sign in again' }, undefined, now, false))).toBe('blocked')
    expect(homeGroup(homePaneState(parked, { needsYou: true }, now, false))).toBe('blocked')
  })

  it('does not mistake stale, future, disconnected or ended waits for current ones, or ordinary idle for a wait', () => {
    expect(homePaneState({ ...pane, externalWait: wait }, undefined, wait.expiresAt, false)).toBe('ready')
    expect(homePaneState({ ...pane, externalWait: wait }, undefined, wait.since - 1, false)).toBe('ready')
    expect(homePaneState({ ...pane, externalWait: wait }, undefined, now, true)).toBe('ready')
    expect(homePaneState({ ...pane, externalWait: wait, lostToRestart: true }, { externalWait: wait }, now, false)).toBe('ready')
    expect(homePaneState({ ...pane, since: 5, preview: 'Waiting for CI' }, undefined, now, false)).toBe('ready')
  })

  it("uses the most urgent reachable member as the grouped task's lead", () => {
    const ready = { group: 'ready', offline: false } as const
    const waiting = { group: 'waiting', offline: false } as const
    const working = { group: 'working', offline: false } as const
    const blocked = { group: 'blocked', offline: false } as const
    const offline = { ...blocked, offline: true }
    const reserve = { ...waiting, reserve: true }
    type Member = { group: 'ready' | 'waiting' | 'working' | 'blocked', offline: boolean, reserve?: boolean }
    const lead = (members: Member[]) =>
      groupTaskAgents(members, () => 'EX-1', m => homeUrgency(pane, m.group, m.offline, m.reserve))[0]?.lead
    expect(lead([offline, ready])).toBe(ready)
    expect(lead([ready, waiting])).toBe(waiting)
    expect(lead([waiting, working])).toBe(working)
    expect(lead([working, blocked])).toBe(blocked)
    expect(lead([reserve, waiting])).toBe(waiting)
    expect(lead([reserve, ready])).toBe(reserve)
  })
})

describe('stateMachines', () => {
  const list = [
    { key: '', status: 'online' as const },
    { key: 'laptop', status: 'connecting' as const },
    { key: 'laptop#work', baseKey: 'laptop', status: 'online' as const },
    { key: 'nas', status: 'offline' as const },
  ]

  it('splits online machines from offline and reconnecting ones', () => {
    const { online, away } = stateMachines(list, null)
    expect(online.map(m => m.key)).toEqual(['', 'laptop#work'])
    expect(away.map(m => m.key)).toEqual(['laptop', 'nas'])
  })

  it('follows the bar selection by base key, in its order', () => {
    const { online, away } = stateMachines(list, ['nas', 'laptop'])
    expect(online.map(m => m.key)).toEqual(['laptop#work'])
    expect(away.map(m => m.key)).toEqual(['nas', 'laptop'])
    expect(stateMachines(list, [])).toEqual({ online: [], away: [] })
  })
})

it('byProject: the given order, then projects it does not list, rows of none last; rows keep their order', () => {
  const rows = ['ZZ-1', '', 'WA-2', 'CO-1', 'WA-1']
  expect(byProject(rows, r => r.replace(/-\d+$/, '') || undefined, ['CO', 'WA'])).toEqual([
    { project: 'CO', rows: ['CO-1'] }, { project: 'WA', rows: ['WA-2', 'WA-1'] }, { project: 'ZZ', rows: ['ZZ-1'] }, { project: undefined, rows: [''] },
  ])
})
