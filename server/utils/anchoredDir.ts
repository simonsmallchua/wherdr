// A folder held open: what is read or removed in it stays in it, whatever takes its place meanwhile
// (a link to another folder, for example). Node has no openat: the open folder's own path does it.
import { constants } from 'node:fs'
import fs from 'node:fs/promises'

export class NotAFolder extends Error {}

// use gets a path that leads to the folder opened here; the last part of `path` is never followed. undefined: nothing there.
export async function inDir<T>(path: string, use: (at: string) => Promise<T>): Promise<T | undefined> {
  const dir = await fs.open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW).catch((e) => {
    if (e.code === 'ENOENT') return
    throw e.code === 'ENOTDIR' || e.code === 'ELOOP' ? new NotAFolder(path) : e
  })
  if (!dir) return
  try {
    if (process.platform === 'linux') return await use(`/proc/self/fd/${dir.fd}`)
    if (process.platform !== 'darwin') throw new Error('only Linux and macOS can hold a folder')
    const { dev, ino } = await dir.stat({ bigint: true })
    return await use(`/.vol/${dev}/${ino}`)
  } finally { await dir.close() }
}

// Removes `name` in the folder `at`, and all it holds: a link goes, never what it leads to.
export async function removeIn(at: string, name: string): Promise<void> {
  const path = `${at}/${name}`
  try {
    if (await inDir(path, async (d) => { for (const n of await fs.readdir(d)) await removeIn(d, n); return true })) await fs.rmdir(path)
  } catch (e) {
    if (!(e instanceof NotAFolder)) throw e
    await fs.unlink(path)
  }
}
