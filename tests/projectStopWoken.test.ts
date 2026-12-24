// A workspace member's own "wake the stopped coordinator" choice (Project.stopWoken).
import { afterEach, beforeEach, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { cleanProjectUpdate } from '../shared/pm/project'
import { updateProject } from '../server/utils/pmProject'
import { createPmStore, type PmStore } from '../server/utils/pmStore'

let dir: string, store: PmStore
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-stop-woken-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [
    { key: 'WS', name: 'Work', machine: '', path: '/src/work', kind: 'workspace', git: false, addedAt: 1 },
    { key: 'CO', name: 'Company', machine: '', path: '/src/work/co', workspace: 'WS', addedAt: 1 },
    { key: 'AB', name: 'Solo', machine: '', path: '/src/ab', addedAt: 1 },
  ] }))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

it('takes true, false or null', () => {
  for (const v of [true, false, null]) expect(cleanProjectUpdate({ stopWoken: v })).toEqual({ update: { stopWoken: v }, errors: [] })
  for (const v of ['on', 1]) expect(cleanProjectUpdate({ stopWoken: v }).errors).toEqual([{ path: 'stopWoken', message: 'true, false or null' }])
})

it('is kept on the member only, across other edits, and null removes it', async () => {
  for (const stopWoken of [true, false]) {
    await updateProject(store, 'CO', { stopWoken })
    await updateProject(store, 'CO', { name: 'Company B' })
    expect(await createPmStore(dir).project('CO')).toMatchObject({ stopWoken })
  }
  await updateProject(store, 'CO', { stopWoken: null })
  const { projects } = JSON.parse(await fs.readFile(store.files.projects, 'utf8'))
  expect(projects[1]).not.toHaveProperty('stopWoken')
  expect(projects[0].shared ?? {}).not.toHaveProperty('stopWoken')
})

it('refuses a project that is not a workspace\'s member, and a token', async () => {
  for (const key of ['WS', 'AB']) await expect(updateProject(store, key, { stopWoken: true })).rejects.toThrow('Only a workspace\'s project chooses this here')
  await expect(updateProject(store, 'CO', { stopWoken: true }, 'Bearer abc')).rejects.toThrow('Only the user sets')
  expect(await store.project('AB')).not.toHaveProperty('stopWoken')
})
