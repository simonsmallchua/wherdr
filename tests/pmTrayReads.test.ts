import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'

it('does not treat a partial board cache or a damaged wake journal as proof that alerts are resolved', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pm-tray-'))
  try {
    const store = createPmStore(dir)
    await store.setEnabled(true)
    await mkdir(store.files.tasks)
    const file = join(store.files.tasks, 'DEMO-1.json')
    await writeFile(file, '{')
    expect(await store.tasks()).toEqual([])
    await expect(store.trayRead(view => view.tasks())).rejects.toThrow()
    await writeFile(file, JSON.stringify({ id: 'DEMO-1', project: 'DEMO', state: 'waiting' }))
    expect(await store.trayRead(view => view.tasks())).toMatchObject([{ id: 'DEMO-1', state: 'waiting' }])
    await writeFile(store.files.wakes, '{')
    expect(await store.wakes()).toEqual([])
    await expect(store.trayRead(view => view.wakes())).rejects.toThrow()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
