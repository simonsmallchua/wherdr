import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { saveProjectGuards, saveProjectWorkflow, updateProject } from '../server/utils/pmProject'
import { createPmStore, type PmStore } from '../server/utils/pmStore'
import { defaultWorkflow } from '../shared/pm/workflow'

let dir: string, store: PmStore
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-rename-fields-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await store.addProject({ key: 'CO', machine: '', path: '/src/co' }, async (_m, folder) => folder)
  await store.saveWorkflow('CO', defaultWorkflow('CO'))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

it('preserves a queued rename and each field edit, and refuses stale full saves', async () => {
  const renames = { task: 'design' }
  const { before, template, base, baseRef } = await store.previewWorkflowTypeRename('CO', renames)
  const proposal = { id: 'rename', at: 1, template, diff: '', renames, base, renameBase: baseRef }
  await store.updateCoordinator('CO', () => ({ project: 'CO', tokenHash: '', proposal }))

  const prefs = { agent: 'codex', model: 'gpt-5' }
  const worktree = { copy: ['.env'], share: [] }
  const guards = { protected: ['main'] }
  await Promise.all([
    store.renameWorkflowTypes('CO', renames, { base, by: 'Alfred', proposalId: proposal.id }),
    updateProject(store, 'CO', { prefs }),
    updateProject(store, 'CO', { worktree }),
    saveProjectGuards(store, 'CO', guards, 'Alfred'),
  ])
  const current = (await store.savedWorkflow('CO'))!
  expect(current).toEqual({ ...template, prefs, worktree, guards, version: base + 4 })
  const log = await store.workflowLog('CO')
  expect(log.slice(-4)).toMatchObject([
    { by: 'Alfred', version: base + 1, changes: ['task → design'] },
    { by: 'user', version: base + 2, changes: ['prefs'] },
    { by: 'user', version: base + 3, changes: ['worktree'] },
    { by: 'Alfred', version: base + 4, changes: ['guards'] },
  ])

  const { version: _version, ...unversioned } = before
  await expect(store.saveWorkflow('CO', unversioned)).rejects.toThrow('Task type "task" was renamed')
  await expect(saveProjectWorkflow(store, 'CO', before)).rejects.toThrow('The workflow changed since this edit')
  expect(await store.savedWorkflow('CO')).toEqual(current)
  expect(await store.workflowLog('CO')).toEqual(log)

  await expect(saveProjectWorkflow(store, 'CO', { ...current, instructions: 'A new instruction.' })).resolves.toEqual({
    workflow: { id: 'co', version: base + 5 },
  })
})
