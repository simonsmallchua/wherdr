// Read-only file browser of an agent's folder: listing and preview, confined to
// the Git root containing the pane's folder (or the folder itself). Same
// shell scripts on the local disk and on a remote machine; paths only ever go
// in positional arguments, and every resolved path (symlinks included) must
// stay under the root. Nothing here writes.
//
// A file path written in a conversation (shared/filePaths.ts) is previewed and
// downloaded the same way, with the folder the chosen level allows as the
// root (shared/chatFiles.ts: home, a temporary folder, or /).
//
// Never shown, whatever the root: wherdr's own data folder (DATA_DIR: the
// lock's signing secret, push keys), its settings (wherdr.env, which can hold
// the OpenRouter key, and wherdr.json), ~/.ssh, ~/.config/herdr, ~/.config/gh,
// agents' credentials, a v2 data folder (~/wherdr/data) and herdr-core's state
// (but its uploads). Checked on the machine once symlinks are resolved (exit
// 9), and before that on the written path for a clear error. Only a written
// path, with "Also show protected files" on, skips them ($5 = 1).
import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { DATA_DIR, WHERDR_DIR } from './env'
import { shq } from './fsx'
import type { FileEntry, FilePreview, FilesListing } from '../../shared/types'
import { insideRoot, posixResolve, resolveAgentPath, stripPosition, writtenCandidates, WRITTEN_BATCH, type PathFound } from '../../shared/filePaths'
import { filePath as notesFilePath } from '../../shared/notes'
import { chatFilesRoots, type ChatFilesPolicy } from '../../shared/chatFiles'
import { gitToplevel } from './changes'
import { HerdrError } from './herdr'
import type { Machine } from './machines'

const MAX_ENTRIES = 2000
export const TEXT_BYTES = 256 * 1024
const IMAGE_BYTES = 2 * 1024 * 1024
export const DOWNLOAD_BYTES = 50 * 1024 * 1024
const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
}
// A PDF: its extension, and its signature in the first kilobyte (where
// readers look for it). Shown by the browser's own viewer, up to DOWNLOAD_BYTES.
const PDF_HEAD = 1024
// An agent's HTML page, shown as a page (sandboxed: fileDownload.ts) up to TEXT_BYTES.
export const isHtmlPage = (name: string) => /\.html?$/i.test(name)
export const isPdf = (name: string, head: Buffer) =>
  path.posix.extname(name).toLowerCase() === '.pdf' && head.subarray(0, PDF_HEAD).includes('%PDF-')

// Videos played by the browser's own <video>, streamed (videoStream.ts). A
// video: its extension, and its container's signature (WebM's EBML header,
// or an MP4/QuickTime box at byte 4).
export const VIDEO_TYPES: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }
export const VIDEO_HEAD = 12
const MP4_BOXES = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'])
export const videoType = (name: string) => VIDEO_TYPES[path.posix.extname(name).slice(1).toLowerCase()]
export function isVideo(name: string, head: Buffer) {
  const type = videoType(name)
  if (!type || head.length < 8) return false
  if (type === 'video/webm') return head.readUInt32BE(0) === 0x1A45DFA3
  return MP4_BOXES.has(head.subarray(4, 8).toString('latin1'))
}

// Physical root, then the requested folder resolved under it (exit 5 outside).
const RESOLVE = `root=$(cd "$1" 2>/dev/null && pwd -P) || { echo "folder not found" >&2; exit 3; }
under() { case "$1/" in "\${root%/}/"*) return 0 ;; esac; return 1; }`

// NUL-separated: the physical root and folder, then "<d|f|o><l| > <name>" per
// entry (folders first, so a cut keeps them; "+" when cut), then "=" and the
// sizes of the plain files (not symlinks: their target may lie outside), one
// `stat` for all. $4: the pane's folder, to open on it (root if outside).
export const LIST_SCRIPT = `${RESOLVE}
if [ -n "$4" ]; then
  dir=$(cd "$4" 2>/dev/null && pwd -P) && under "$dir" || dir=$root
else
  dir=$(cd "$root" && cd -- "./$2" 2>/dev/null && pwd -P) || { echo "not found" >&2; exit 4; }
  under "$dir" || { echo "outside" >&2; exit 5; }
fi
cd "$dir" || exit 4
e=$(LC_ALL=C ls -A 2>&1 >/dev/null) || {
  case "$e" in *"not permitted"*) [ "$(uname -s)" = Darwin ] && exit 8 ;; esac
  echo "permission denied" >&2; exit 7
}
printf '%s\\0%s\\0' "$root" "$dir"
max=$3; n=0
set --
for pass in d o; do
  for f in * .[!.]* ..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    if [ -d "$f" ]; then t=d; elif [ -f "$f" ]; then t=f; else t=o; fi
    if [ "$pass" = d ]; then [ "$t" = d ] || continue; else [ "$t" != d ] || continue; fi
    n=$((n + 1)); [ "$n" -gt "$max" ] && { printf '+\\0'; break 2; }
    if [ -L "$f" ]; then l=l; else l=' '; [ "$t" = f ] && set -- "$@" "$f"; fi
    printf '%s%s %s\\0' "$t" "$l" "$f"
  done
done
printf '=\\0'
[ "$#" -gt 0 ] || exit 0
if stat -f %z / >/dev/null 2>&1; then stat -f %z -- "$@"; else stat -c %s -- "$@"; fi 2>/dev/null
exit 0`

// Folders and files never read (see the top): resolved on the machine itself.
// ~/wherdr/data: a v2 install's data folder (its auth.json), next to v3's.
const PROTECTED_HOME = ['.ssh', '.config/herdr', '.config/gh', 'wherdr/data']
// Agents' credentials, in the home folder of every machine.
const PROTECTED_HOME_FILES = ['.claude/.credentials.json', '.codex/auth.json']
// herdr-core's state (the same folder on Linux and macOS), all but each
// session's `files` folder, where photos and attached files are put for the agent.
const CORE_STATE = '.local/state/herdr-core'
// wherdr's settings, in its folder on this machine ($WHERDR_DIR) and in
// ~/wherdr on every machine.
const PROTECTED_FILES = ['wherdr.env', 'wherdr.json']
const wherdrFiles = () => PROTECTED_FILES.map(f => path.join(path.resolve(WHERDR_DIR), f))
export const protectedPaths = (home: string | undefined) => [
  ...(home ? [...PROTECTED_HOME, ...PROTECTED_HOME_FILES, ...PROTECTED_FILES.map(f => `wherdr/${f}`)].map(d => path.posix.join(posixResolve('/', home), d)) : []),
  path.resolve(DATA_DIR), ...wherdrFiles(),
]
// <session>/files/… under herdr-core's state: an upload, never protected.
const coreState = (home: string | undefined) => (home ? path.posix.join(posixResolve('/', home), CORE_STATE) : '')
export const isCoreUpload = (state: string, abs: string) => abs.startsWith(`${state}/`) && /^[^/]+\/files\/./.test(abs.slice(state.length + 1))
// A file: the same one (-ef: through symlinks and hard links too).
const PROTECTED = `protected_path() {
  for pp in ${PROTECTED_HOME.map(d => `"$HOME/${d}"`).join(' ')} ${shq(path.resolve(DATA_DIR))}; do
    pd=$(cd "$pp" 2>/dev/null && pwd -P) || continue
    case "$1/" in "\${pd%/}/"*) return 0 ;; esac
  done
  for pp in "$HOME/${CORE_STATE}" "\${XDG_STATE_HOME:+$XDG_STATE_HOME/herdr-core}"; do
    [ -n "$pp" ] && pd=$(cd "$pp" 2>/dev/null && pwd -P) || continue
    case "$1/" in "\${pd%/}/"*) ;; *) continue ;; esac
    rest=\${1#"\${pd%/}/"}
    case "$rest" in "\${rest%%/*}"/files/?*) ;; *) return 0 ;; esac
  done
  for pf in ${[...PROTECTED_HOME_FILES, ...PROTECTED_FILES.map(f => `wherdr/${f}`)].map(f => `"$HOME/${f}"`).join(' ')} ${wherdrFiles().map(shq).join(' ')}; do
    [ "$1" -ef "$pf" ] && return 0
  done
  return 1
}`

// The file $2 resolved under the root into $f, then opened on fd 3 ($5 = 1:
// protected files too).
// Symlinks resolved one link at a time (readlink, cd -P: realpath is missing
// before macOS 13).
export const OPEN_FILE = `${RESOLVE}
${PROTECTED}
case "$2" in */*) d=\${2%/*} ;; *) d=. ;; esac
b=\${2##*/}
dir=$(cd "$root" && cd -- "./$d" 2>/dev/null && pwd -P) || { echo "not found" >&2; exit 4; }
f="$dir/$b"; i=0
while [ -L "$f" ]; do
  i=$((i + 1)); [ "$i" -gt 40 ] && { echo "not found" >&2; exit 4; }
  t=$(readlink -- "$f") || exit 4
  case "$t" in /*) f=$t ;; *) f="\${f%/*}/$t" ;; esac
  p=\${f%/*}
  dir=$(cd -P -- "\${p:-/}" 2>/dev/null && pwd -P) || { echo "not found" >&2; exit 4; }
  f="\${dir%/}/\${f##*/}"
done
[ -e "$f" ] || { echo "not found" >&2; exit 4; }
under "$f" || { echo "outside" >&2; exit 5; }
[ "$5" = 1 ] || ! protected_path "$f" || { echo "protected" >&2; exit 9; }
[ -f "$f" ] || { echo "not a file" >&2; exit 6; }
[ -r "$f" ] || { echo "permission denied" >&2; exit 7; }
# \`command exec\` keeps dash alive when the open fails; macOS's bash 3.2 (its
# sh) then spins at 100 % CPU on any later \`exit\`, and never exits on it anyway.
if [ -n "\${BASH_VERSION-}" ]; then exec 3< "$f"; else command exec 3< "$f"; fi 2>/dev/null || { echo "permission denied" >&2; exit 7; }
# "<inode> <size> <mtime> <version>" of the opened file, from its metadata:
# never a read (BusyBox's wc -c reads every byte). <version>: modification
# and change times to the nanosecond (GNU/BusyBox, then BSD). Without the
# descriptor's metadata, the path's, with no <version>: never a strong ETag.
meta() {
  stat -L -c '%i %s %Y %y %z' /dev/fd/3 2>/dev/null || stat -L -f '%i %z %m %Fm %Fc' /dev/fd/3 2>/dev/null ||
  stat -L -c '%i %s %Y' "$f" 2>/dev/null || stat -L -f '%i %z %m' "$f" 2>/dev/null || echo "0 $(wc -c < "$f") 0"
}`

// "<size>\\n" then at most $3 bytes of the file; with $4 set, the size alone
// when the file has $3 bytes or more (a download refused, nothing sent).
export const READ_SCRIPT = `${OPEN_FILE}
m=$(meta) || exit 4
s=\${m#* }; s=$((\${s%% *}))
echo $s
[ -n "$4" ] && [ "$s" -ge "$3" ] && exit 0
head -c "$3" <&3`

export const PROTECTED_MESSAGE = 'This file is protected: wherdr never shows its own data and settings, ~/.ssh or ~/.config/herdr'
export const MACOS_SSH_DENIED = 'macOS blocks access to this folder. On the Mac: System Settings › General › Sharing › Remote Login ⓘ › “Allow full disk access for remote users”.'
export const MACOS_LOCAL_DENIED = 'macOS blocks access to this folder. Allow the app that runs wherdr in System Settings › Privacy & Security › Full Disk Access.'

type Exec = (script: string, args: string[]) => Promise<{ code: number | null, stdout: Buffer, stderr: string }>
interface RunOpts { timeoutMs?: number, maxBytes?: number }
function executor(m: Machine, { timeoutMs = 15000, maxBytes = IMAGE_BYTES }: RunOpts = {}): Exec {
  const remote = m.exec
  if (remote) return (script, args) => remote(script, args, { timeoutMs })
  return (script, args) => new Promise((resolve) => {
    execFile('sh', ['-c', script, 'sh', ...args], { timeout: timeoutMs, encoding: 'buffer', maxBuffer: maxBytes + 64 * 1024 }, (err, out, stderr) => {
      // Killed at the timeout: 124, like timeout(1) on a remote machine.
      const e = err as (Error & { code?: unknown, killed?: boolean }) | null
      const code = !e ? 0 : e.killed ? 124 : typeof e.code === 'number' ? e.code : 1
      resolve({ code, stdout: out as Buffer, stderr: String(stderr || '') })
    })
  })
}

// A remote machine's first call can fail in herdr-core itself (its link to that
// machine not up yet: code 255, "herdr-core: <kind>") and the next one work:
// that read runs once more before "Machine unreachable". A timeout is not retried.
const coreHiccup = (m: Machine, r: { code: number | null, stderr: string }) =>
  Boolean(m.exec) && r.code === 255 && r.stderr.startsWith('herdr-core:') && r.stderr !== 'herdr-core: timeout'
async function run(m: Machine, script: string, args: string[], opts?: RunOpts) {
  const exec = executor(m, opts)
  let r = await exec(script, args)
  if (coreHiccup(m, r)) r = await exec(script, args)
  if (r.code === 0) return r.stdout
  throw shellError(m, r.code, r.stderr)
}

// The error of a script that failed with `code`.
export function shellError(m: Machine, code: number | null, stderr: string): HerdrError {
  const r = { code, stderr }
  if (r.code === 3) return new HerdrError('bad_cwd', 'This agent’s folder is unknown')
  if (r.code === 4) return new HerdrError('not_found', 'File not found')
  if (r.code === 5) return new HerdrError('outside', 'Outside the project folder')
  if (r.code === 6) return new HerdrError('not_file', 'Not a file')
  if (r.code === 7) return new HerdrError('denied', 'Permission denied')
  // macOS privacy protection (Documents, Desktop…): `[ -r . ]` passes, the listing is refused.
  if (r.code === 8) return new HerdrError('denied', m.exec ? MACOS_SSH_DENIED : MACOS_LOCAL_DENIED)
  if (r.code === 9) return new HerdrError('protected', PROTECTED_MESSAGE)
  if (r.code === 124) return new HerdrError('timeout', 'The folder took too long to read')
  if (r.code === 255 || r.code === null) return new HerdrError('unreachable', 'Machine unreachable')
  return new HerdrError('remote', r.stderr.trim().split('\n').pop() || `code ${r.code}`)
}

// Path relative to the root, from the client: no absolute path, no "..".
export function cleanRelative(p: unknown): string {
  const raw = String(p ?? '').replace(/\\/g, '/')
  if (raw.startsWith('/') || raw.includes('\0')) throw new HerdrError('outside', 'Outside the project folder')
  const n = path.posix.normalize(raw || '.').replace(/\/+$/, '')
  if (n === '..' || n.startsWith('../')) throw new HerdrError('outside', 'Outside the project folder')
  return n === '.' ? '' : n
}

export function parseListing(raw: Buffer): { root: string, dir: string, entries: FileEntry[], truncated: boolean } {
  const parts = raw.toString('utf8').split('\0')
  const root = parts[0] || ''
  const dir = parts[1] || ''
  const entries: FileEntry[] = []
  const plain: FileEntry[] = []
  let truncated = false
  let i = 2
  for (; i < parts.length; i++) {
    const p = parts[i]!
    if (p === '=') break
    if (p === '+') { truncated = true; continue }
    const m = /^([dfo])([l ]) (.+)$/s.exec(p)
    if (!m) continue
    const e: FileEntry = { name: m[3]!, kind: m[1] === 'd' ? 'dir' : m[1] === 'f' ? 'file' : 'other', size: null, link: m[2] === 'l' }
    entries.push(e)
    if (e.kind === 'file' && !e.link) plain.push(e)
  }
  // One size per plain file, in order; a file gone in between shifts them all: none then.
  const sizes = parts.slice(i + 1).join('').split('\n').filter(l => /^\d+$/.test(l)).map(Number)
  if (sizes.length === plain.length) plain.forEach((e, k) => { e.size = sizes[k]! })
  entries.sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  return { root, dir, entries, truncated }
}

// Browsed root: the Git root containing the folder, otherwise the folder.
export async function rootOf(m: Machine, cwd: string, signal?: AbortSignal) {
  return (await gitToplevel(m, cwd, signal)) || cwd
}

// `rel` null: the pane's own folder (the root when it lies outside).
export async function listFiles(m: Machine, cwd: string, rel: string | null, opts: { max?: number } = {}): Promise<FilesListing> {
  const root = await rootOf(m, cwd)
  const args = rel === null ? [root, '', String(opts.max ?? MAX_ENTRIES), cwd] : [root, cleanRelative(rel), String(opts.max ?? MAX_ENTRIES)]
  const out = parseListing(await run(m, LIST_SCRIPT, args))
  const rp = path.posix.relative(out.root, out.dir)
  return { root: out.root, path: rp.startsWith('..') ? '' : rp, entries: out.entries, truncated: out.truncated }
}

const isText = (b: Buffer) => !b.subarray(0, 8192).includes(0)

// Where to cut `b` to at most `max` bytes: after the last line ending, or,
// for one long line (minified file), before a UTF-8 character starts.
export function cutAt(b: Buffer, max: number) {
  const nl = b.lastIndexOf(10, max - 1)
  if (nl >= 0) return nl + 1
  let i = max
  while (i > 0 && (b[i]! & 0xC0) === 0x80) i--
  return i
}

const HOME_ONLY: ChatFilesPolicy = { level: 'home', protected: false }
const OUTSIDE = {
  home: 'Only files in your home folder can be shown',
  temp: 'Only files in your home folder and the agents’ temporary folders can be shown',
}

// Root and path under it of a file written in a conversation: resolved against
// the agent's folder, and under a folder the policy allows (checked again on
// the machine once symlinks are resolved). `show`: the script's protected
// switch ($5).
export function writtenTarget(m: Machine, cwd: string | null | undefined, written: unknown, policy: ChatFilesPolicy = HOME_ONLY): { root: string, rel: string, abs: string, show: string } {
  const w = String(written ?? '')
  const roots = chatFilesRoots(posixResolve('/', m.home), policy.level)
  const abs = w.length > 1024 ? null : resolveAgentPath(w, cwd, m.home, roots)
  if (!abs && policy.level === 'all') throw new HerdrError('not_found', 'File not found')
  if (!abs) throw new HerdrError('outside_home', `${OUTSIDE[policy.level as 'home' | 'temp']} (Settings › Security › Files shown from conversations)`)
  const root = roots.find(r => insideRoot(r, abs))!
  const rel = path.posix.relative(root, abs)
  if (!rel) throw new HerdrError('not_file', 'Not a file')
  if (!policy.protected) refuseProtected(m, abs)
  return { root, rel, abs, show: policy.protected ? '1' : '' }
}

// One line per (root, rel) pair after $1 (the protected switch): 1 when the
// file opens as a preview would (symlinks resolved, under its root), else 0.
export const EXISTS_SCRIPT = `show=$1; shift
while [ "$#" -ge 2 ]; do
  ( set -- "$1" "$2" "" "" "$show"
${OPEN_FILE}
  ) </dev/null >/dev/null 2>&1 && echo 1 || echo 0
  shift 2
done`

// Whether each (root, rel) pair opens as a preview would (symlinks resolved, under its root,
// protected files refused), in one run.
export async function existsIn(m: Machine, pairs: { root: string, rel: string }[]): Promise<boolean[]> {
  if (!pairs.length) return []
  const out = (await run(m, EXISTS_SCRIPT, ['', ...pairs.flatMap(x => [x.root, x.rel])], { timeoutMs: 20000 })).toString('utf8').split('\n')
  return pairs.map((_, i) => out[i] === '1')
}

// For each bare file name, the first file of that name under `root` (at most 5 folders deep,
// never inside .git or node_modules), as a path under it; '' where there is none. The caller
// checks each path again with existsIn.
export const FIND_SCRIPT = `root=$1; shift
for n in "$@"; do
  f=$(find "$root" -maxdepth 5 \\( -name node_modules -o -name .git \\) -prune -o -type f -name "$n" -print 2>/dev/null | head -n 1)
  case "$f" in "$root"/*) echo "\${f#"$root"/}";; *) echo;; esac
done`

export async function findByName(m: Machine, root: string, names: string[]): Promise<string[]> {
  if (!names.length) return []
  const out = (await run(m, FIND_SCRIPT, [root, ...names], { timeoutMs: 20000 })).toString('utf8').split('\n')
  return names.map((_, i) => out[i] ?? '')
}

// The same pairs as folders: 1 when the folder, symlinks resolved, lies under
// its root (`${r%/}`: a root of `/` is no `//` prefix).
export const DIR_EXISTS_SCRIPT = `while [ "$#" -ge 2 ]; do
  r=$(cd -P -- "$1" 2>/dev/null && pwd -P) && d=$(cd -P -- "$1/$2" 2>/dev/null && pwd -P) && case "$d" in "\${r%/}"/?*) echo 1;; *) echo 0;; esac || echo 0
  shift 2
done`

// Where each written path is found (shared/filePaths.ts: the agent's folder,
// then `repos`), checked on the machine in one run, then the notes on this
// server (`notes`: their folder and a reader, given when the policy allows that folder). Missing,
// protected or outside the policy: not listed.
export async function findWritten(m: Machine, cwd: string | null | undefined, repos: string[], written: unknown[], policy: ChatFilesPolicy = HOME_ONLY, notes?: { dir: string, read: (rel: string) => Promise<string | null> }): Promise<Record<string, PathFound[]>> {
  const roots = chatFilesRoots(posixResolve('/', m.home), policy.level)
  const paths = [...new Set(written.filter((w): w is string => typeof w === 'string' && w.length <= 1024))].slice(0, WRITTEN_BATCH)
  // A path written with its closing slash (`src/`) is looked up as a folder only.
  const checks: { w: string, c: PathFound, root: string, rel: string, slash: boolean }[] = []
  for (const w of paths) {
    const slash = w.endsWith('/'), look = slash ? w.replace(/\/+$/, '') : w
    if (!look) continue
    for (const c of writtenCandidates(look, cwd, repos, m.home, roots)) {
      try { checks.push({ w, c, slash, ...writtenTarget(m, null, c.abs, policy) }) }
      catch { /* protected or not a file: never offered */ }
    }
  }
  const files = checks.filter(x => !x.slash)
  const lines = files.length ? (await run(m, EXISTS_SCRIPT, [policy.protected ? '1' : '', ...files.flatMap(x => [x.root, x.rel])], { timeoutMs: 20000 })).toString('utf8').split('\n') : []
  const found: Record<string, PathFound[]> = Object.fromEntries(paths.map(w => [w, []]))
  const isFile = new Set(files.filter((_, i) => lines[i] === '1'))
  for (const x of isFile) found[x.w]!.push(x.c)
  // What is no file may be a folder, written without its closing slash or with it.
  const misses = checks.filter(x => !isFile.has(x) && x.rel)
  if (misses.length) {
    const dirs = (await run(m, DIR_EXISTS_SCRIPT, misses.flatMap(x => [x.root, x.rel]), { timeoutMs: 20000 })).toString('utf8').split('\n')
    misses.forEach((x, i) => { if (dirs[i] === '1') found[x.w]!.push({ ...x.c, dir: true }) })
  }
  if (notes) {
    for (const w of paths) {
      const rel = stripPosition(w.trim())
      if (notesFilePath(rel) && (await notes.read(rel)) !== null) found[w]!.push({ where: 'notes', abs: path.posix.join(notes.dir, rel), notes: rel })
    }
  }
  return found
}

// The notes folder, once its symlinks are resolved, lies in one of `roots`
// (resolved too): only then are notes offered for a written path.
export async function notesAllowed(dir: string, roots: string[]): Promise<boolean> {
  const real = await realpath(dir).catch(() => '')
  if (!real) return false
  const reals = await Promise.all(roots.map(r => realpath(r).catch(() => '')))
  return reals.some(r => r && insideRoot(r, real) && real !== r)
}

// Early, on the path as written (the machine checks again once symlinks are resolved).
export function refuseProtected(m: Machine, abs: string) {
  const state = coreState(m.home)
  for (const d of [...protectedPaths(m.home), ...(state ? [state] : [])]) {
    if (d === state && isCoreUpload(state, abs)) continue
    if (abs === d || abs.startsWith(d.replace(/\/+$/, '') + '/')) throw new HerdrError('protected', PROTECTED_MESSAGE)
  }
}

// Size and first `max` bytes of a file (`whole`: no bytes at all when it has `max` or more).
async function readHead(m: Machine, root: string, rel: string, max: number, opts?: RunOpts & { whole?: boolean, show?: string }) {
  const whole = opts?.whole ? '1' : ''
  const out = await run(m, READ_SCRIPT, [root, rel, String(max), ...(opts?.show ? [whole, opts.show] : whole ? [whole] : [])], opts)
  const nl = out.indexOf(10)
  return { size: Number(out.subarray(0, nl).toString('utf8')) || 0, body: out.subarray(nl + 1) }
}

// `shown`: the path given back to the client (relative to the project in the
// file browser, absolute for a path written in a conversation).
async function previewAt(m: Machine, root: string, rel: string, shown: string, show?: string): Promise<FilePreview> {
  const ext = path.posix.extname(rel).slice(1).toLowerCase()
  const mime = IMAGE_TYPES[ext]
  const video = VIDEO_TYPES[ext]
  const { size, body } = await readHead(m, root, rel, mime ? IMAGE_BYTES + 1 : ext === 'pdf' ? PDF_HEAD : video ? VIDEO_HEAD : TEXT_BYTES + 1, { show })
  if (video) return { path: shown, size, kind: isVideo(rel, body) ? 'video' : 'binary', truncated: false }
  if (ext === 'pdf') {
    if (!isPdf(rel, body)) return { path: shown, size, kind: 'binary', truncated: false }
    return { path: shown, size, kind: size > DOWNLOAD_BYTES ? 'large' : 'pdf', truncated: false }
  }
  if (mime) {
    if (size > IMAGE_BYTES) return { path: shown, size, kind: 'large', truncated: true }
    return { path: shown, size, kind: 'image', dataUrl: `data:${mime};base64,${body.toString('base64')}`, truncated: false }
  }
  if (!isText(body)) return { path: shown, size, kind: 'binary', truncated: false }
  const truncated = body.length > TEXT_BYTES
  const text = (truncated ? body.subarray(0, cutAt(body, TEXT_BYTES)) : body).toString('utf8')
  return { path: shown, size, kind: 'text', text, truncated }
}

export async function readFilePreview(m: Machine, cwd: string, rel: unknown): Promise<FilePreview> {
  const p = cleanRelative(rel)
  if (!p) throw new HerdrError('not_file', 'Not a file')
  const root = await rootOf(m, cwd)
  refuseProtected(m, path.posix.join(root, p))
  return previewAt(m, root, p, p)
}

export async function readWrittenPreview(m: Machine, cwd: string | null | undefined, written: unknown, policy?: ChatFilesPolicy): Promise<FilePreview> {
  const t = writtenTarget(m, cwd, written, policy)
  return previewAt(m, t.root, t.rel, t.abs, t.show)
}

// The whole file, for a download: refused beyond DOWNLOAD_BYTES rather than cut.
async function bytesAt(m: Machine, root: string, rel: string, show?: string) {
  const { size, body } = await readHead(m, root, rel, DOWNLOAD_BYTES + 1, { timeoutMs: 120000, maxBytes: DOWNLOAD_BYTES + 1, whole: true, show })
  if (size > DOWNLOAD_BYTES || body.length > DOWNLOAD_BYTES) throw new HerdrError('too_large', 'File too large to download (50 MB max)')
  return { name: path.posix.basename(rel), body }
}

export async function readFileBytes(m: Machine, cwd: string, rel: unknown) {
  const p = cleanRelative(rel)
  if (!p) throw new HerdrError('not_file', 'Not a file')
  const root = await rootOf(m, cwd)
  refuseProtected(m, path.posix.join(root, p))
  return bytesAt(m, root, p)
}

export async function readWrittenBytes(m: Machine, cwd: string | null | undefined, written: unknown, policy?: ChatFilesPolicy) {
  const t = writtenTarget(m, cwd, written, policy)
  return bytesAt(m, t.root, t.rel, t.show)
}

// The paths (relative to `root/sub`) of the images in that folder and its
// subfolders (3 levels), hidden files and symlinks left out; none when the
// folder is missing or, symlinks resolved, leaves `root`.
export const IMAGES_SCRIPT = `root=$(cd "$1" 2>/dev/null && pwd -P) || exit 0
dir=$(cd "$root/$2" 2>/dev/null && pwd -P) || exit 0
case "$dir/" in "\${root%/}/"*) ;; *) exit 0 ;; esac
cd "$dir" || exit 0
find . -maxdepth 3 -type f ! -path '*/.*' \\( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.webp' -o -iname '*.gif' \\) 2>/dev/null | LC_ALL=C sort | head -n "$3"`

export async function listImagesUnder(m: Machine, root: string, sub: string, max: number): Promise<string[]> {
  refuseProtected(m, path.posix.join(root, sub))
  const out = await run(m, IMAGES_SCRIPT, [root, sub, String(max)])
  return out.toString('utf8').split('\n').filter(Boolean).map(l => l.replace(/^\.\//, ''))
}

// A file under `root`, whole, with the checks of a download.
export async function readBytesUnder(m: Machine, root: string, rel: string) {
  refuseProtected(m, path.posix.join(root, rel))
  return bytesAt(m, root, rel)
}

// A file under `root`, previewed as the file browser does (`rel` shown as is).
export async function readPreviewUnder(m: Machine, root: string, rel: string) {
  refuseProtected(m, path.posix.join(root, rel))
  return previewAt(m, root, rel, rel)
}

// The files (relative to `root`) of that folder and its subfolders (3 levels),
// hidden files, symlinks and shots/ left out; none when the folder is missing.
export const FOLDER_FILES_SCRIPT = `root=$(cd "$1" 2>/dev/null && pwd -P) || exit 0
cd "$root" || exit 0
find . -maxdepth 3 -type f ! -path '*/.*' ! -path './shots/*' 2>/dev/null | LC_ALL=C sort | head -n "$2"`

export async function listFilesUnder(m: Machine, root: string, max: number): Promise<string[]> {
  refuseProtected(m, root)
  const out = await run(m, FOLDER_FILES_SCRIPT, [root, String(max)])
  return out.toString('utf8').split('\n').filter(Boolean).map(l => l.replace(/^\.\//, ''))
}

// Content-Disposition of a download (or of a PDF shown `inline`): an ASCII
// fallback, then the real name (RFC 6266 / 5987), so accents and spaces survive.
export function attachmentHeader(name: string, type: 'attachment' | 'inline' = 'attachment'): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_') || 'download'
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${type}; filename="${ascii}"; filename*=UTF-8''${utf8}`
}
