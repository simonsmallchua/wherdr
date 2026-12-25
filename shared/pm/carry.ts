// A moved task's conversation (move.ts), copied from one machine to another: which
// files it is made of, where they go there, and which recorded folders change.
// Claude: ~/.claude/projects/<folder>/<id>.jsonl and the folder <id> beside it.
// omp: ~/.omp/agent/sessions/<folder>/<name>.jsonl, the folder <name> beside it, and the
// images it names (blob:sha256:<hash>) in ~/.omp/agent/blobs. Of that folder, only what
// `carried` knows as the conversation's. Pure: server/utils/pmCarry.ts copies.

// The programs whose conversation goes across.
export const CARRIED = ['claude', 'omp'] as const

// Where the conversation of a worktree is on a machine (session: Run.session at the source).
export function conversationFile(program: string, home: string, worktree: string, session: string): string {
  if (program === 'claude') return `${home}/.claude/projects/${worktree.replace(/[^A-Za-z0-9]/g, '-')}/${session}.jsonl`
  const flat = (p: string) => p.replace(/[/\\:]/g, '-')
  const folder = worktree.startsWith(`${home}/`) ? `-${flat(worktree.slice(home.length + 1))}` : `--${flat(worktree.replace(/^\/+/, ''))}--`
  return `${home}/.omp/agent/sessions/${folder}/${session.split('/').pop()}`
}

// [folder at the source, the same one there], the longest first.
export type Folders = [string, string][]
const placed = (p: string, folders: Folders) => {
  const at = folders.find(([from]) => p === from || p.startsWith(`${from}/`))
  return at ? at[1] + p.slice(at[0].length) : p
}
// A line of the conversation with its own folder fields (`cwd` on Claude's lines and omp's
// header, the header's additionalDirectories) as they are there. What was said, the tools'
// calls and their results are history: never changed. Any other line comes back as it is.
export function movedLine(line: string, folders: Folders): string {
  if (!line.includes('"cwd":')) return line
  let d: { cwd?: unknown, additionalDirectories?: unknown } | null
  try { d = JSON.parse(line) } catch { return line }
  if (typeof d?.cwd !== 'string') return line
  const cwd = placed(d.cwd, folders)
  const dirs = Array.isArray(d.additionalDirectories) ? d.additionalDirectories.map(x => (typeof x === 'string' ? placed(x, folders) : x)) : undefined
  if (cwd === d.cwd && !dirs?.length) return line
  return JSON.stringify({ ...d, cwd, ...(dirs ? { additionalDirectories: dirs } : {}) })
}

export const imagesOf = (text: string) => [...text.matchAll(/blob:sha256:([0-9a-f]{64})/g)].map(m => m[1]!)

// What a machine or its user owns (settings, logins, keys, databases, locks, hidden files), in any folder.
const HOST_OWNED = /^\.|^(settings|accounts?|auth|config|logins?|tokens?|secrets?|known_hosts|authorized_keys|id_[a-z0-9]+)([._-]|$)|credential|\.(key|pem|p12|pfx|env|db|sqlite3?|lock)$/i
const DOCUMENT = /\.(jsonl?|md|txt|log|csv|html|svg|png|jpe?g|gif|webp|pdf|diff|patch)$/i
// Is a file (its path in the folder beside the conversation) part of it? Claude: its
// subagents and the long tool results. omp: its agents, their documents and their blobs.
export function carried(program: string, file: string): boolean {
  const parts = file.split('/')
  if (parts.some(p => HOST_OWNED.test(p))) return false
  if (program === 'claude') return parts[0] === 'subagents' ? /\.(jsonl|meta\.json)$/.test(file) : parts[0] === 'tool-results' && DOCUMENT.test(file)
  return DOCUMENT.test(file) || (parts.at(-2) === 'blobs' && /^[A-Za-z0-9-]{6,}$/.test(parts.at(-1)!))
}

// `<bytes> <path>` per file: the conversation ($1) and the folder beside it, without links.
// Exit 4: there is no such conversation.
export const CONVERSATION_FILES_SCRIPT = `[ -s "$1" ] || exit 4
size() { while IFS= read -r f; do echo "$(($(wc -c < "$f"))) $f"; done; }
echo "$1" | size
[ ! -d "\${1%.jsonl}" ] || find "\${1%.jsonl}" -type f | size`

// The same for the images $2… (hashes) of the folder $1: each may have a copy with its extension.
export const IMAGES_SCRIPT = `d=$1; shift
for h; do for f in "$d/$h" "$d/$h".*; do [ -f "$f" ] && echo "$(($(wc -c < "$f"))) $f"; done; done
exit 0`

// Prints pieces of files: <path> <offset> <bytes>, again and again.
export const READ_PIECES_SCRIPT = `while [ $# -gt 0 ]; do tail -c "+$(($2 + 1))" "$1" | head -c "$3"; shift 3; done`

// Its input cut into files: <path> <new or more> <bytes>, again and again.
export const WRITE_PIECES_SCRIPT = `umask 077
t=$(mktemp) || exit 1
trap 'rm -f "$t"' EXIT
cat > "$t" || exit 1
o=1
while [ $# -gt 0 ]; do
  if [ "$2" = new ]; then mkdir -p "$(dirname "$1")" && : > "$1" || exit 1; fi
  tail -c "+$o" "$t" | head -c "$3" >> "$1" || exit 1
  o=$((o + $3)); shift 3
done`

// A failed move's copy: the source's is the one that goes on.
export const DROP_CONVERSATION_SCRIPT = `case $1 in *?.jsonl) rm -rf "$1" "\${1%.jsonl}";; esac`

export const parseFiles = (out: string) => out.split('\n').flatMap((l) => {
  const m = /^(\d+) (\/.+)$/.exec(l)
  return m ? [{ path: m[2]!, size: Number(m[1]) }] : []
})
