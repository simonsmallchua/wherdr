import { describe, expect, it } from 'vitest'
import { byProject, stateMachines } from '../app/utils/homeGrouping'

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
