import { expect, it } from 'vitest'
import { paneCanWait } from '../shared/agentWaiting'
import { applyCoreEvent, liveTerminals, type CoreEvent } from '../shared/coreEvents'
import { coreState } from '../shared/coreState'

it('shows a structured wait only on its completed turn, preserving the unread conversational status', () => {
  const now = Date.now()
  const wait = { kind: 'review', since: now - 1_000, expiresAt: now + 60_000, detail: 'Reviewing the changes' }
  const labels = { 'herdr.seen': '3', 'wherdr.wait': JSON.stringify({ ...wait, turn: 4 }) }
  const address = 'host-a/t1'
  const snapshot = { address, cwd: '/workspace/demo', agent: 'omp', state: 'live', status: { state: 'working' }, turn: 3, labels }
  const terminals = liveTerminals([snapshot])
  const pane = () => coreState([...terminals.values()], []).panes[0]
  const event = (type: string, data?: CoreEvent['data']) => applyCoreEvent(terminals, { type, terminal: address, data })
  const status = (state: string) => event('status', { status: { state } })

  expect(pane()?.status).toBe('working')
  expect(pane()?.externalWait).toBeUndefined()
  status('done')
  expect(pane()?.externalWait).toBeUndefined() // Core publishes the completed turn separately.
  event('turn', { turn: 4 })
  expect(pane()).toMatchObject({ status: 'done', externalWait: wait })
  expect(coreState([...terminals.values()], []).panes[0]?.externalWait).toEqual(wait) // Reconnect snapshot.

  status('blocked')
  expect(pane()?.externalWait).toBeUndefined()
  status('error')
  expect(pane()).toMatchObject({ status: 'blocked' })
  expect(pane()?.externalWait).toBeUndefined()
  status('working')
  expect(pane()?.externalWait).toBeUndefined()
  event('turn', { turn: 5 })
  status('idle')
  expect(pane()).toMatchObject({ status: 'done' })
  expect(pane()?.externalWait).toBeUndefined()
  event('labels', { labels: { ...labels, 'wherdr.wait': JSON.stringify({ ...wait, turn: 5 }) } })
  expect(pane()?.externalWait).toEqual(wait)
  event('labels', { labels: { ...labels, 'wherdr.wait': '' } })
  expect(pane()?.externalWait).toBeUndefined()
  event('finished')
  expect(pane()).toBeUndefined()
})

it('gives real interventions and agent stops precedence over a live external wait', () => {
  const since = Date.now()
  const wait = { kind: 'event', since, expiresAt: since + 60_000, turn: 2 }
  const [pane] = coreState([{ address: 't1', cwd: '/workspace/demo', agent: 'codex', state: 'live', status: { state: 'done' }, turn: 2,
    labels: { 'wherdr.wait': JSON.stringify(wait) } }], []).panes
  expect(pane?.externalWait).toMatchObject({ kind: 'event' })
  expect(paneCanWait(pane!)).toBe(true)
  expect(paneCanWait({ ...pane!, prompt: { question: 'Use this tool?', cursor: 0, options: [] } })).toBe(false)
  expect(paneCanWait({ ...pane!, error: 'Command failed' })).toBe(false)
  expect(paneCanWait({ ...pane!, screen: { kind: 'login', title: null, lines: [], actions: [] } })).toBe(false)
  expect(paneCanWait({ ...pane!, stopped: { reason: 'update' } })).toBe(false)
})
