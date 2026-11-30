import { describe, expect, it } from 'vitest'
import type { HerdrState } from '../shared/types'
import { conversationIn, machineConversation, readConversationMemory } from '../app/utils/machineConversation'

const coordinatorAddress = 'remote/review/t1'
const s = {
  ok: true,
  machines: [{ key: '', status: 'online' }, { key: 'remote', status: 'online' }, { key: 'remote/review', baseKey: 'remote', status: 'online' }, { key: 'away', status: 'offline' }],
  workspaces: [{ id: 'local', machine: '' }, { id: 'remote', machine: 'remote' }, { id: 'review', machine: 'remote/review' }],
  panes: [
    { id: 'local-agent', workspace: 'local' },
    { id: 'remote-agent', workspace: 'remote', machine: 'away', coreAddress: 'remote/t2' },
    { id: 'coord', workspace: 'local', machine: 'remote/review', coreAddress: coordinatorAddress },
    { id: 'review-agent', workspace: 'review', tab: 'review-tab' },
  ],
  tabs: [{ id: 'review-tab', workspace: 'review' }],
} as HerdrState
const groups = [{ id: '*group:work', name: 'Work', machines: ['away', 'remote', ''] }, { id: '*group:empty', name: 'Empty', machines: [] }]
const local = { pane: 'local-agent' }
const remote = { pane: 'remote-agent' }
const coordinator = { pane: 'coord' }
const choose = (pick: string, memory = {}, current = local) => machineConversation(s, pick, groups, memory, current)

describe('conversation selection on the machine bar', () => {
  it('keeps All and a conversation that belongs to the new selection', () => {
    expect(choose('*')).toBeUndefined()
    expect(choose('')).toBeUndefined()
    expect(choose('*group:work')).toBeUndefined()
    expect(choose('remote', { remote: { pane: 'coord' } }, remote)).toBeUndefined()
  })
  it('restores independent device histories for machines and groups', () => {
    const memory = readConversationMemory(JSON.stringify({ remote, '*group:work': { tab: 'review-tab' }, '': local }))
    expect(choose('remote', memory)).toEqual(remote)
    expect(choose('*group:work', memory, { pane: 'missing' })).toEqual({ tab: 'review-tab' })
    expect(choose('', memory, remote)).toEqual(local)
  })
  it('opens the empty state for missing, deleted or moved history', () => {
    expect(choose('remote')).toBeNull()
    expect(choose('remote', { remote: { pane: 'deleted' } })).toBeNull()
    expect(choose('remote', { remote: local })).toBeNull()
    expect(choose('*group:work', {}, { pane: 'missing' })).toBeNull()
    expect(choose('*group:empty')).toBeNull()
    expect(choose('away')).toBeNull()
  })
  it('includes named sessions by the workspace base machine, including tab plans', () => {
    expect(conversationIn(s, { pane: 'review-agent' }, 'remote', groups)).toBe(true)
    expect(conversationIn(s, { tab: 'review-tab' }, 'remote', groups)).toBe(true)
    expect(conversationIn(s, { pane: 'local-agent' }, 'remote', groups)).toBe(false)
  })
  it('remembers and restores a coordinator by its live pane base, not its workspace machine', () => {
    const places = [{ terminal: coordinatorAddress, base: 'remote' }]
    expect(conversationIn(s, coordinator, '', groups, places)).toBe(false)
    expect(machineConversation(s, '', groups, { '': coordinator }, coordinator, places)).toBeNull()
    for (const pick of ['remote', '*group:work']) {
      expect(conversationIn(s, coordinator, pick, groups, places)).toBe(true)
      expect(machineConversation(s, pick, groups, {}, coordinator, places)).toBeUndefined()
      expect(machineConversation(s, pick, groups, { [pick]: coordinator }, null, places)).toEqual(coordinator)
    }
    expect(conversationIn(s, remote, 'remote', groups, places)).toBe(true)
  })
  it('does not remember or restore a stale coordinator on its workspace machine', () => {
    const places = [{ terminal: coordinatorAddress, base: undefined }]
    expect(conversationIn(s, coordinator, '', groups, places)).toBe(false)
    expect(machineConversation(s, '', groups, { '': coordinator }, coordinator, places)).toBeNull()
    expect(conversationIn(s, coordinator, '*', groups, places)).toBe(true)
  })
  it('ignores broken storage and invalid entries', () => {
    for (const raw of ['null', '[]', 'broken', '42']) expect(readConversationMemory(raw)).toEqual({})
    expect(readConversationMemory('{"remote":{"pane":"remote-agent"},"bad":7}')).toEqual({ remote })
  })
})
