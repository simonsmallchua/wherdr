// Copies a moved task's conversation from its machine to another (shared/pm/carry.ts
// says what it is made of), through machine.exec: in pieces, since a call carries 8 MB at most.
import { homeOf, type CoreAdminDeps } from './coreCreate'
import { EXEC_TIMEOUT_SECS, runOn, type PmLaunchDeps } from './pmLaunch'
import { keptSession, sessionDoubt } from './pmSession'
import { CARRIED, CONVERSATION_FILES_SCRIPT, IMAGES_SCRIPT, PRIVATE_FILES_SCRIPT, PRIVATE_TEXT, READ_PIECES_SCRIPT, WRITE_PIECES_SCRIPT, carried, conversationFile, imagesOf, isImage, movedLine, parseFiles, type Folders } from '../../shared/pm/carry'
import type { Run } from '../../shared/pm/run'

const PIECE = 3_000_000
const MOST = 400_000_000 // bytes: past it, the copy would hold the task for many minutes
type Call = Pick<CoreAdminDeps, 'call'>
type SourceFile = { path: string, size: number }

async function sh(deps: Call, on: string | undefined, script: string, args: string[], input?: Buffer, secs = EXEC_TIMEOUT_SECS) {
  const r = await deps.call<{ code: number | null, stdout?: string, stderr?: string, timed_out?: boolean }>('machine.exec', {
    argv: ['sh', '-c', script, 'sh', ...args], ...(on ? { on } : {}), timeout: secs, ...(input ? { input: input.toString('base64') } : {}),
  }, (secs + 10) * 1000)
  return { code: r.timed_out ? null : r.code, out: Buffer.from(r.stdout ?? '', 'base64'), err: Buffer.from(r.stderr ?? '', 'base64').toString('utf8').trim() }
}
async function must(deps: Call, on: string | undefined, script: string, args: string[], input?: Buffer, secs?: number) {
  const r = await sh(deps, on, script, args, input, secs)
  if (r.code !== 0) throw new Error(r.err.split('\n').pop()?.slice(0, 300) || (r.code === null ? 'no answer in time' : `exit ${r.code}`))
  return r.out
}

// Those of the files that hold a key or a login.
async function privateOf(deps: Call, on: string | undefined, files: SourceFile[]) {
  if (!files.length) return new Set<string>()
  const out = await must(deps, on, PRIVATE_FILES_SCRIPT, [PRIVATE_TEXT], Buffer.from(files.map(f => `${f.path}\n`).join('')), 300)
  return new Set(out.toString('utf8').split('\n').filter(Boolean))
}

// The files of a worker's conversation, the names of those beside it that stay, and its Run.session
// as it is now; or why it cannot go across (next: the program that starts there). Throws when it is
// there but cannot be copied. The conversation itself goes as it is, whatever was said in it.
export async function conversationOf(deps: PmLaunchDeps, worker: Run, next: string): Promise<{ files: SourceFile[], stays: string[], session: string } | { lost: string }> {
  if (!(CARRIED as readonly string[]).includes(worker.program)) return { lost: `${worker.program} cannot take its conversation up on another machine` }
  if (next !== worker.program) return { lost: `${next} works on it from now on` }
  const doubt = sessionDoubt(worker)
  if (doubt) return { lost: doubt }
  const { session, lost } = await keptSession(deps, worker)
  if (!session) return { lost: lost ?? 'its session is not known' }
  const on = runOn(deps, worker)
  const file = worker.program === 'omp' ? session : conversationFile('claude', await homeOf(deps, on), worker.worktree, session)
  const r = await sh(deps, on, CONVERSATION_FILES_SCRIPT, [file])
  if (r.code === 4) return { lost: 'its session file is gone' }
  if (r.code !== 0) throw new Error(`its conversation could not be read: ${r.err || 'no answer in time'}`)
  const beside = `${file.slice(0, -'.jsonl'.length)}/`
  const out = r.out.toString('utf8')
  const agents = new Set(out.split('\n').filter(l => l.startsWith(`agent ${beside}`)).map(l => l.slice(`agent ${beside}`.length, -'.jsonl'.length)))
  const [talk, ...others] = parseFiles(out)
  if (talk?.path !== file) throw new Error('its conversation could not be read')
  const known = others.filter(f => f.path.startsWith(beside) && carried(worker.program, f.path.slice(beside.length), agents))
  if (known.reduce((n, f) => n + f.size, talk.size) > MOST) throw new Error('its conversation is larger than 400 MB')
  const keys = await privateOf(deps, on, known)
  const files = [talk, ...known.filter(f => !keys.has(f.path))], go = new Set(files.map(f => f.path))
  return { files, stays: others.filter(f => !go.has(f.path)).map(f => f.path.slice(beside.length)), session }
}

// A whole file of a machine, in pieces.
export async function readWhole(deps: Call, on: string | undefined, { path, size }: SourceFile) {
  const parts: Buffer[] = []
  for (let at = 0; at < size; at += PIECE) parts.push(await must(deps, on, READ_PIECES_SCRIPT, [path, String(at), String(PIECE)]))
  const all = Buffer.concat(parts)
  if (all.length !== size) throw new Error(`${path} could not be read whole`)
  return all.toString('utf8')
}

// Copies files (the conversation first) to where `to` says; the lines of the .jsonl ones with
// the folders as they are there. Returns the images they name.
async function copy(deps: Call, source: string | undefined, target: string | undefined, files: SourceFile[], to: (path: string) => string, folders: Folders) {
  const images = new Set<string>()
  let out: { args: string[], data: Buffer }[] = [], held = 0
  const flush = async () => {
    if (out.length) await must(deps, target, WRITE_PIECES_SCRIPT, out.flatMap(o => o.args), Buffer.concat(out.map(o => o.data)))
    out = []
    held = 0
  }
  const put = async (path: string, start: boolean, data: Buffer) => {
    for (let at = 0; at < data.length || (start && !at); at += PIECE) {
      const part = data.subarray(at, at + PIECE)
      if (held + part.length > PIECE || out.length >= 100) await flush()
      out.push({ args: [to(path), start && !at ? 'new' : 'more', String(part.length)], data: part })
      held += part.length
    }
  }
  const pieces = files.flatMap(f => Array.from({ length: Math.max(1, Math.ceil(f.size / PIECE)) }, (_, i) => ({ ...f, at: i * PIECE, bytes: Math.min(PIECE, f.size - i * PIECE) })))
  let rest: Buffer[] = [] // a line cut by the end of its piece
  while (pieces.length) {
    let bytes = 0, n = 0
    while (n < pieces.length && n < 100 && (!n || bytes + pieces[n]!.bytes <= PIECE)) bytes += pieces[n++]!.bytes
    const batch = pieces.splice(0, n)
    const read = await must(deps, source, READ_PIECES_SCRIPT, batch.flatMap(p => [p.path, String(p.at), String(p.bytes)]))
    if (read.length !== bytes) throw new Error('a file of its conversation changed while it was read')
    let o = 0
    for (const p of batch) {
      const data = read.subarray(o, o += p.bytes)
      if (!p.path.endsWith('.jsonl')) { await put(p.path, !p.at, data); continue }
      const last = p.at + p.bytes >= p.size, cut = last ? data.length : data.lastIndexOf(10) + 1
      let text = ''
      if (cut || last) {
        text = Buffer.concat([...rest, data.subarray(0, cut)]).toString('utf8').split('\n').map(l => movedLine(l, folders)).join('\n')
        rest = []
        for (const h of imagesOf(text)) images.add(h)
      }
      if (cut < data.length) rest.push(data.subarray(cut))
      await put(p.path, !p.at, Buffer.from(text))
    }
  }
  await flush()
  return [...images]
}

// The conversation, copied to `to` (its file there). Overwritten: what a machine the task left kept
// of it. Returns the names of the images that stay: not an image, or with a key in it.
export async function carryConversation(deps: Call, source: string | undefined, target: string | undefined, files: SourceFile[], to: string, folders: Folders) {
  const from = files[0]!.path, base = (p: string) => p.replace(/\.jsonl$/, '')
  const images = await copy(deps, source, target, files, p => (p === from ? to : base(to) + p.slice(base(from).length)), folders)
  const stays: string[] = []
  if (!from.includes('/sessions/')) return stays
  // omp's images are named by their content: those already there are the same.
  const dir = (p: string) => `${p.slice(0, p.lastIndexOf('/sessions/'))}/blobs`
  for (let i = 0; i < images.length; i += 200) {
    const some = images.slice(i, i + 200)
    const list = async (on: string | undefined, file: string) => parseFiles((await must(deps, on, IMAGES_SCRIPT, [dir(file), ...some])).toString('utf8'))
    const there = new Set((await list(target, to)).map(f => `${f.size} ${f.path.split('/').pop()}`))
    const missing = (await list(source, from)).filter(f => !there.has(`${f.size} ${f.path.split('/').pop()}`))
    const keys = await privateOf(deps, source, missing), go = missing.filter(f => isImage(f.path) && !keys.has(f.path))
    stays.push(...missing.filter(f => !go.includes(f)).map(f => `blobs/${f.path.split('/').pop()}`))
    if (go.length) await copy(deps, source, target, go, p => `${dir(to)}/${p.split('/').pop()}`, [])
  }
  return stays
}
