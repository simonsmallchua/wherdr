import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { decisionsTick, resetDecisionsTold } from '../server/utils/pmDecisions'
import { needsHumanTick } from '../server/utils/pmNeedsHuman'
import { createPmStore } from '../server/utils/pmStore'
import { withAttempt } from '../shared/pm/attempts'

it.each(['a', 'b'] as const)('only attempt %s reached a device: push its sibling’s question once', async (delivered) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-attempt-push-'))
  resetDecisionsTold()
  try {
    const store = createPmStore(dir)
    await store.setEnabled(true)
    await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'CO', name: 'Website', machine: '', path: '/src/site', template: 'github', addedAt: 1 }] }))
    const task = await store.addTask({ project: 'CO', title: 'Fix it', type: 'simple' })
    const sent: string[] = []
    const tick = () => decisionsTick(store, async p => sent.push(p.body), async () => true, 1000)
    await tick()
    await store.saveTask({ ...task, step: { at: 0, started: true, since: 1, proofs: {}, rounds: {} }, attempts: {
      from: 'base', at: 1, by: 'user', list: (['a', 'b'] as const).map((key, i) => ({
        key, state: 'asks', asks: { kind: 'question', text: 'Which port?', at: 10 + i },
        needsHuman: { kind: 'login', attempt: key, at: 2 + i, pushed: 0, step: 0 },
      })),
    } })
    await needsHumanTick(store, 100, async (_, n) => Number(n.attempt === delivered), async () => true)
    await tick()
    const sibling = delivered === 'a' ? 'B' : 'A'
    expect(sent).toEqual([`CO-1: Attempt ${sibling} Which port?`])
    await store.updateTask(task.id, t => withAttempt(t, delivered, { needsHuman: undefined }))
    await tick()
    expect(sent).toHaveLength(1)
  } finally {
    resetDecisionsTold()
    await fs.rm(dir, { recursive: true, force: true })
  }
})
