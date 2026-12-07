import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { updateProject } from '../server/utils/pmProject'
import { cleanProjectUpdate } from '../shared/pm/project'
import { common } from '../shared/pm/examples'

let dir = '', store: ReturnType<typeof createPmStore>

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-release-idle-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await store.saveTemplate(common)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [
    { key: 'CO', name: 'Company', machine: '', path: '/src/co', template: 'common', addedAt: 1 },
    { key: 'AB', name: 'Other', machine: '', path: '/src/ab', template: 'common', addedAt: 1 },
  ] }))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

describe('releaseIdleMinutes', () => {
  it('accepts whole minutes from 1 to a week, or never; refuses anything else', () => {
    for (const v of [1, 10, 90, 10080, 'never']) expect(cleanProjectUpdate({ releaseIdleMinutes: v })).toEqual({ update: { releaseIdleMinutes: v }, errors: [] })
    for (const v of [0, -1, 1.5, 10081, 1e9, '10', 'soon', null, NaN, true, []]) {
      const r = cleanProjectUpdate({ releaseIdleMinutes: v })
      expect(r.errors).toEqual([{ path: 'releaseIdleMinutes', message: 'a whole number of minutes from 1 to 10080, or never' }])
    }
  })

  it('is stored on the project record, survives other updates and a reload, and 10 clears it', async () => {
    expect((await store.project('CO'))!.releaseIdleMinutes).toBeUndefined() // an old record: the default
    await updateProject(store, 'CO', { releaseIdleMinutes: 45 })
    await updateProject(store, 'CO', { name: 'Company B' })
    expect((await createPmStore(dir).project('CO'))!).toMatchObject({ name: 'Company B', releaseIdleMinutes: 45 })
    expect((await store.project('AB'))!.releaseIdleMinutes).toBeUndefined() // per project
    await updateProject(store, 'CO', { releaseIdleMinutes: 'never' })
    expect((await createPmStore(dir).project('CO'))!.releaseIdleMinutes).toBe('never')
    await updateProject(store, 'CO', { releaseIdleMinutes: 10 })
    expect(JSON.parse(await fs.readFile(store.files.projects, 'utf8')).projects[0]).not.toHaveProperty('releaseIdleMinutes')
  })

  it('is refused with an error for bad input, and for a coordinator\'s token', async () => {
    await expect(updateProject(store, 'CO', { releaseIdleMinutes: 0 })).rejects.toThrow('releaseIdleMinutes')
    await expect(updateProject(store, 'CO', { releaseIdleMinutes: 30 }, 'Bearer abc')).rejects.toThrow('Only the user')
    expect((await store.project('CO'))!.releaseIdleMinutes).toBeUndefined()
  })
})
