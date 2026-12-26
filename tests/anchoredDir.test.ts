import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NotAFolder, inDir, removeIn } from '../server/utils/anchoredDir'
import { userFiles } from '../server/utils/pmEnvLink'

let dir: string, root: string, evil: string
const put = (f: string, text: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anchored-')); root = path.join(dir, 'env-files'); evil = path.join(dir, 'evil')
  for (const [at, text] of [[root, 'mine'], [evil, 'other']] as const) for (const f of ['WEB-1/a', 'WEB-1/sub/b', 'a', 'sub/b', 'b']) put(path.join(at, f), text)
})
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

// After the nth folder was listed, `at` becomes a link to the other tree.
function swapAfter(n: number, at: string) {
  const real = fsp.readdir as (...a: unknown[]) => Promise<never>
  vi.spyOn(fsp, 'readdir').mockImplementation(async (...a: unknown[]) => {
    const got = await real(...a)
    if (--n === 0) { fs.renameSync(at, path.join(dir, 'moved')); fs.symlinkSync(evil, at) }
    return got
  })
}
const texts = async () => (await userFiles(root, 'WEB-1')).map(f => `${f.name} ${f.data}`)

it.each([
  ['env-files', 1, () => root], ['the project\'s folder', 1, () => path.join(root, 'WEB-1')], ['a folder in it, once listed', 2, () => path.join(root, 'WEB-1/sub')],
])('reads only what it opened when %s becomes a link meanwhile', async (_n, after, at) => {
  swapAfter(after, at())
  expect(await texts()).toEqual(['a mine', 'sub/b mine'])
})

it('refuses a folder that is a link by the time it is opened', async () => {
  swapAfter(1, path.join(root, 'WEB-1/sub'))
  await expect(texts()).rejects.toThrow('sub is not a plain folder: nothing was sent')
})

it.each([
  ['env-files', 1, () => root], ['the project\'s folder', 1, () => path.join(root, 'WEB-1')], ['a folder in it', 1, () => path.join(root, 'WEB-1/sub')], ['a folder in it, once listed', 2, () => path.join(root, 'WEB-1/sub')],
])('removes nothing of another folder when %s becomes a link meanwhile', async (_n, after, at) => {
  const before = fs.readdirSync(evil, { recursive: true })
  swapAfter(after, at())
  await inDir(root, d => removeIn(d, 'WEB-1')).catch(() => {})
  expect(fs.readdirSync(evil, { recursive: true })).toEqual(before)
})

it('removes a folder with all in it, a link only itself, and minds nothing missing', async () => {
  fs.symlinkSync(evil, path.join(root, 'WEB-1/sub/link')); fs.symlinkSync(evil, path.join(root, 'WEB-2'))
  await inDir(root, async (d) => { for (const n of ['WEB-1', 'WEB-2', 'WEB-3']) await removeIn(d, n) })
  expect([fs.readdirSync(root).sort(), fs.readFileSync(path.join(evil, 'b'), 'utf8')]).toEqual([['a', 'b', 'sub'], 'other'])
  expect(await inDir(path.join(dir, 'no'), async () => 1)).toBeUndefined()
  fs.symlinkSync(root, path.join(dir, 'link'))
  await expect(inDir(path.join(dir, 'link'), async () => 1)).rejects.toThrow(NotAFolder)
})
