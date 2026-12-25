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

// Is a file (its path in the folder beside the conversation) part of it? Only what the programs
// themselves write there, known by their names for it; anything else (data an agent put there, a
// login, a key) stays, and so does one whose name says it holds keys or a login. agents: the paths,
// without .jsonl, of the sub-agents' own conversations there. What the file holds: PRIVATE_TEXT.
// Claude: its sub-agents, and the tool results it cut out of the conversation (documents and media: no
// key file, nor an archive or .bin, which cannot be looked into).
const RESULT = '(txt|json|csv|html?|md|xml|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|svg|mp3|wav|ogg|mp4|webm)'
const CLAUDE = new RegExp(`^(subagents/(workflows/wf_[\\w-]+/)?agent-[\\w-]+\\.(jsonl|meta\\.json|prefix\\.json)|tool-results/(toolu_\\w+\\.(txt|json)|b[a-z0-9]{8}\\.txt|mcp-[\\w.-]+-\\d{10,}(-[a-z0-9]+)?\\.${RESULT}|webfetch-\\d{10,}-\\w+\\.${RESULT}))$`)
// omp: each agent's folder has its tools' output, its sub-agents (<name>.jsonl, their answer .md
// and .json, their folder <name>), its blobs, and in local/ its long outputs, pasted images and notes.
const OMP = /^(\d+\.[\w-]+\.log|changes\.jsonl|blobs\/[a-z0-9]{1,6}-[a-z0-9]{6,20}|local\/(\d+\.log|pasted-image-[\w-]+\.(png|jpe?g|gif|webp)|[^/.][^/]*\.md))$/
// Names of keys and logins: anywhere in a name (AwsCredentials, my-api-keys-2), or as what the name
// ends on (service-account, prod.env, but not accounts-page-plan). A note too many stays, named in the log.
const PRIVATE_NAME = /credential|creds|secret|passw|passphrase|passkey|token|api-?key|private-?key|key-?(chain|store|ring)|kubeconfig|netrc|npmrc|pypirc|htpasswd|(^|-)(keys?|ssh|rsa|dsa|ecdsa|ed25519|pem|p12|pfx|ppk|jks|kdbx|gpg|pgp)(-|$)/
const PRIVATE_END = /(^|-)(accounts?|settings?|config(uration)?s?|(dot)?envs?|o?auth\d*|logins?|pats?|certs?|certificates?)(-(\d+|v\d+|backup|bak|old|new|copy|final|prod|production|staging|stage|dev|test|local|live|export|dump))*$/
export function privateName(name: string): boolean {
  const words = name.replace(/\.[^.]*$/, '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return PRIVATE_NAME.test(words) || PRIVATE_END.test(words)
}
export function carried(program: string, file: string, agents: ReadonlySet<string> = new Set()): boolean {
  // A toolu_ id is random letters: it says nothing.
  if (program === 'claude') return CLAUDE.test(file) && !file.split('/').some(n => !n.startsWith('toolu_') && privateName(n))
  let at = '' // the folder of the agent it is in
  for (let i = file.indexOf('/'); i > 0 && agents.has(file.slice(0, i)); i = file.indexOf('/', i + 1)) at = file.slice(0, i + 1)
  const own = file.slice(at.length), stem = /^(.+)\.(jsonl|json|md)$/.exec(file)?.[1]
  return (OMP.test(own) && !privateName(own.split('/').pop()!)) || (!own.includes('/') && !!stem && agents.has(stem))
}
// An omp image's file: named by its content, with or without its extension.
export const isImage = (path: string) => /\/[0-9a-f]{64}(\.(png|jpe?g|gif|webp|svg|bmp|heic|avif))?$/.test(path)

// What a key or a login looks like in a file (one per line, read the same by perl and grep -E; quotes may
// be escaped, as in a .jsonl): private keys, the shapes of known tokens, and a secret's field or variable with a value.
export const PRIVATE_TEXT = [
  '-----BEGIN [A-Z0-9 ]*PRIVATE KEY|PuTTY-User-Key-File-|b3BlbnNzaC1rZXktdjE|AGE-SECRET-KEY-1[A-Z0-9]',
  '(^|[^A-Za-z0-9])(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|sk-(ant|proj)-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|[rs]k_live_[A-Za-z0-9]{16,}|A[KS]IA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{35}|ya29\\.[A-Za-z0-9_-]{20,}|xox[abeprs]-[A-Za-z0-9-]{10,})',
  `[Aa][Ww][Ss]_[A-Za-z_]*([Ss][Ee][Cc][Rr][Ee][Tt]|[Tt][Oo][Kk][Ee][Nn])[A-Za-z_]*[\\\\"']*[ ]*[=:][ ]*[\\\\"']*[A-Za-z0-9/+=]{16,}`,
  '"(private_key|client_secret|refresh_token|access_token|refreshToken|accessToken|clientSecret|[Ss]ecretAccessKey|api_key|apiKey|password)\\\\*"[ ]*:[ ]*\\\\*"[^\\\\" ]{12,}',
  `(^|[^A-Za-z0-9_])[A-Z0-9_]*(API_KEY|SECRET|SECRET_KEY|TOKEN|PASSWORD|PRIVATE_KEY)[\\\\"']*[ ]*[=:][ ]*[\\\\"']*[A-Za-z0-9/+=_.-]{20,}`,
].join('\n')
// The files of its input (one path per line) that hold such text ($1). With perl on macOS, whose grep
// needs minutes for a long conversation. It fails where neither can tell.
export const PRIVATE_FILES_SCRIPT = `export LC_ALL=C
[ "$(uname)" = Darwin ] && exec perl -e '($r = shift) =~ s/\\n/|/g; $r = qr/$r/; while ($f = <STDIN>) { chomp $f; open(F, "<", $f) or next; while (<F>) { if (/$r/) { print "$f\\n"; last } } close F }' -- "$1"
echo '-----BEGIN PRIVATE KEY-----' | grep -qaE -e "$1" || { echo "grep cannot look for keys" >&2; exit 1; }
tr '\\n' '\\0' | xargs -0 grep -laE -e "$1" /dev/null
exit 0`

// `<bytes> <path>` per file: the conversation ($1) and the folder beside it, without links.
// `agent <path>` for each .jsonl there that is an omp conversation itself. Exit 4: there is no such conversation.
export const CONVERSATION_FILES_SCRIPT = `[ -s "$1" ] || exit 4
size() { while IFS= read -r f; do echo "$(($(wc -c < "$f"))) $f"; done; }
echo "$1" | size
[ -d "\${1%.jsonl}" ] || exit 0
find "\${1%.jsonl}" -type f | size
find "\${1%.jsonl}" -type f -name '*.jsonl' | while IFS= read -r f; do head -n 5 "$f" | LC_ALL=C grep -aq '^{"type":"session",' && echo "agent $f"; done
exit 0`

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
