import { describe, expect, it, vi } from 'vitest'
import { createCoreMetadata } from '../server/utils/coreMetadata'
import type { Pane } from '../shared/types'

const pane = (session = 's1') => ({ id: 'p1', coreAddress: 't1', agent: 'omp', agentSession: session, cwd: '/work', role: 'worker' }) as Pane
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe('live pane metadata', () => {
  it('publishes available models, changes, and disappearance without copying the task role', async () => {
    let time = 0
    let model: { id: string, label: string } | null = null
    const wake = vi.fn()
    const metadata = createCoreMetadata({ model: async () => model, wake, now: () => time })
    let p = pane()
    metadata.apply([p]); await flush()
    p = pane(); metadata.apply([p])
    expect(p.model).toBeUndefined()
    expect(p.agentRole).toBeUndefined()
    model = { id: 'provider/model-a', label: 'Model A' }
    time += 2000; metadata.apply([p]); await flush()
    p = pane(); metadata.apply([p])
    expect(p.model?.id).toBe('provider/model-a')
    model = { id: 'provider/model-b', label: 'Model B' }
    time += 2000; metadata.apply([p]); await flush()
    p = pane(); metadata.apply([p])
    expect(p.model?.id).toBe('provider/model-b')
    model = null
    time += 2000; metadata.apply([p]); await flush()
    p = pane(); metadata.apply([p])
    expect(p.model).toBeUndefined()
    expect(wake).toHaveBeenCalled()
  })

  it('does not apply a result to a changed session', async () => {
    let resolve!: (model: { id: string, label: string }) => void
    const metadata = createCoreMetadata({ model: () => new Promise(r => { resolve = r }), wake: () => {} })
    metadata.apply([pane()])
    metadata.apply([pane('s2')])
    resolve({ id: 'old', label: 'Old' }); await flush()
    const p = pane('s2'); metadata.apply([p])
    expect(p.model).toBeUndefined()
  })
})
