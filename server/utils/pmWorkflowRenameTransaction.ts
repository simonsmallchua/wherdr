import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readJsonOrMissing } from './atomicWrite'

export interface RenameWrite { file: string, data: object }
interface RenameJournal { v: 1, writes: RenameWrite[] }

// A redo journal is private to this one operation, not a generic multi-file
// writer. Never replay anything outside the store records this operation owns.
const TARGET = /^(?:(?:workflows|workflow-log|coordinators|automations)\/[A-Z][A-Z0-9]{1,9}|tasks\/[A-Z][A-Z0-9]{1,9}-\d{1,6})\.json$/
function checkedJournal(value: unknown): RenameJournal {
  const { v, writes } = value as Partial<RenameJournal> ?? {}
  if (v !== 1 || !Array.isArray(writes) || !writes.length || writes.some(x =>
    !x || typeof x.file !== 'string' || !TARGET.test(x.file) || !x.data || typeof x.data !== 'object' || Array.isArray(x.data))
    || new Set(writes.map(x => x.file)).size !== writes.length) throw new Error('Invalid workflow rename journal')
  return { v, writes }
}

async function syncDirectory(dir: string) {
  // As in auth.ts, Windows does not permit opening directories for fsync.
  if (process.platform === 'win32') return
  const fd = await fs.open(dir, 'r')
  try { await fd.sync() } finally { await fd.close() }
}

async function durableJson(file: string, data: object) {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    const fd = await fs.open(temp, 'wx', 0o600)
    try {
      await fd.writeFile(JSON.stringify(data, null, 2) + '\n')
      await fd.sync()
    } finally { await fd.close() }
    await fs.rename(temp, file)
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

// The store's existing write queue owns commit. Readers of related files wait
// for it (and for restart recovery); reads already taking a snapshot finish
// before any file is replaced. No second queue or lock is used for writes.
export function createWorkflowRenameTransaction(root: string) {
  const file = path.join(root, 'workflow-rename.json')
  let needsRecovery = true, recovering: Promise<void> | undefined, barrier: Promise<void> | undefined
  const readers = new Set<Promise<unknown>>()

  async function replay(journal: RenameJournal) {
    const folders = new Set<string>()
    for (const update of journal.writes) {
      const target = path.join(root, update.file), folder = path.dirname(target)
      if (!folders.has(folder)) {
        folders.add(folder)
        await fs.mkdir(folder, { recursive: true, mode: 0o700 })
      }
      await durableJson(target, update.data)
    }
    for (const folder of folders) await syncDirectory(folder)
    // The target directories (including newly created ones) are durable
    // before retiring the journal. A crash before retirement can replay it.
    await syncDirectory(root)
    await fs.unlink(file)
    await syncDirectory(root)
  }

  function recover(): Promise<void> | undefined {
    if (!needsRecovery) return undefined
    return recovering ??= (async () => {
      const pending = await readJsonOrMissing(file)
      if (pending !== undefined) {
        const journal = checkedJournal(pending)
        // Also covers a failed directory sync immediately after publication.
        await syncDirectory(root)
        await replay(journal)
      }
      needsRecovery = false
    })().finally(() => { recovering = undefined })
  }

  return {
    recover,
    async read<T>(fn: () => Promise<T>): Promise<T> {
      for (;;) {
        if (barrier) { await barrier; continue }
        const pending = recover()
        if (pending) { await pending; continue }
        const result = fn()
        readers.add(result)
        try { return await result } finally { readers.delete(result) }
      }
    },
    async commit(updates: RenameWrite[], check: () => void) {
      const journal = checkedJournal({ v: 1, writes: updates.map(({ file, data }) => ({ file: path.relative(root, file).split(path.sep).join('/'), data })) })
      const { promise, resolve: release } = Promise.withResolvers<void>()
      barrier = promise
      try {
        await Promise.allSettled(readers)
        check()
        // Publishing the durable journal is the commit point. A reported IO
        // failure cannot expose mixed records: the next read/write replays or
        // refuses to serve while the underlying failure prevents recovery.
        needsRecovery = true
        await durableJson(file, journal)
        await syncDirectory(root)
        await replay(journal)
        needsRecovery = false
      } finally {
        barrier = undefined
        release()
      }
    },
  }
}
