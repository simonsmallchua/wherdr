// wherdr's own copy of a project's shared folders (the store, one per project
// and machine): what the setup command made in a new task's worktree, kept
// before its worker starts when that worktree is the base's own, lockfile
// included. The next tasks take it from there (pmDeps.ts); the user's clone has no part in it.
//
// <pm folder>/installs/<KEY>.<when the project was added>/<unique name>.ok, with
// `lock` (the lockfile it was made for), `key` (madeby) and `files/<folder>`.
// It gets its .ok name once whole, and loses it before anything in it is
// deleted: a copy is good only when that name is still there after it.
import { createHash } from 'node:crypto'
import { PATH_SETUP, homeOf, machineOn, type CoreAdminDeps } from './coreCreate'
import { exec } from './pmLaunch'
import { pmDir } from './pmHome'
import { allowedMachines, type Project } from '../../shared/pm/project'
import type { WorktreeSetup } from '../../shared/pm/workflow'

type Deps = Pick<CoreAdminDeps, 'call'>
// base: the branch it is made for ('': origin's default). fresh: no worker ever
// ran in the worktree. projects: every project as they are when it is called.
export interface Store { dir: string, base: string, fresh: boolean, projects: () => Promise<Pick<Project, 'key' | 'addedAt'>[]> }
type Known = Pick<Project, 'key' | 'addedAt'>
// A project added again under the same key is another one: it never finds the old one's.
const nameOf = (p: Known) => `${p.key}.${p.addedAt}`
const installs = (home: string) => `${home}/${pmDir()}/installs`
export const storeDir = (home: string, p: Known) => `${installs(home)}/${nameOf(p)}`
// What makes it, hashed: a command may hold a registry's login.
export const madeBy = (command: string, share: string[], lock: string) => createHash('sha256').update(JSON.stringify([command, share, lock])).digest('hex')

// Used with $dir (the worktree) and $lock set.
export const STORE_LIB = `copyto() { rm -rf "$2"; ( unset IFS; for how in "-a --reflink=auto" "-cRp" "-Rp"; do cp $how "$1" "$2" 2>/dev/null && exit 0; rm -rf "$2"; done; exit 1 ); }
# $1 (madeBy), on this system and node, for this origin.
madeby() { printf '%s\\n' "$1"; uname -sm; (cd "$dir" && ${PATH_SETUP}; node -v 2>/dev/null); git -C "$dir" config --get remote.origin.url | git hash-object --stdin; }
hashof() { (cd "$dir" && git hash-object -- "$lock"); }
# The lockfile $2 (its hash) is the one of origin's base branch $1 as last fetched.
based() { [ -n "$1" ] && ref=refs/remotes/origin/$1 || ref=refs/remotes/origin/HEAD
  [ "$(git -C "$dir" rev-parse -q --verify "$ref:$lock")" = "$2" ]; }
# In or holding another git repository than the one at $2 (a workspace member under its root's own).
nested() { [ -d "$1" ] && in=$1 || in=$(dirname "$1")
  [ "$(git -C "$in" rev-parse --show-toplevel 2>/dev/null)" != "$2" ] || { [ -d "$1" ] && [ -n "$(find "$1" -mindepth 1 -name .git -print -quit 2>/dev/null)" ]; }; }
# $2, or a folder it is in, is a link in $1: what is written there may land elsewhere.
linked() { p=$1 rest=$2; while [ -n "$rest" ]; do
  case $rest in */*) p=$p/\${rest%%/*} rest=\${rest#*/};; *) p=$p/$rest rest=;; esac
  [ -L "$p" ] && return 0; done; return 1; }
gone() { for x do [ -e "$x" ] || continue; mv "$x" "$x.gone.$$" && x=$x.gone.$$; rm -rf "$x" 2>/dev/null || { chmod -R u+w "$x"; rm -rf "$x"; }; done; }
free() { df -Pk "$1" | awk 'NR==2 { print $4 }'; }
`

// Keeps what the setup command just made ($3, in worktree $1) as the store $4,
// in place of the old one. $5: madeBy; $6: the base; $7: the files copied from
// the clone; $8: the lockfile's hash before the command; $9: the KB that stay free.
// Prints `kept <KB>` or `unkept <why> [<detail>]`.
export const KEEP_SCRIPT = `${STORE_LIB}dir=$1 lock=$2 share=$3 store=$4
no() { echo "unkept $1 $2 $3"; exit 0; }
drop() { gone "$new"; no "$@"; }
umask 077; IFS='
'
[ "$(hashof)" = "$8" ] || no lock
based "$6" "$8" || no moved
top=$(git -C "$dir" rev-parse --show-toplevel) || no failed
size=0
for f in $share; do
  src=$dir/$f
  linked "$dir" "$f" && no linked
  [ -e "$src" ] || no absent
  nested "$src" "$top" && no nested
  # The project's logins and environment: by their names, and the copied files under any name.
  for x in $(find "$src" \\( -name .env -o -name '.env.*' -o -name .envrc -o -name .npmrc -o -name .yarnrc.yml -o -name .netrc -o -name _netrc -o -name .pypirc -o -name .git-credentials \\) ! -name '*.example' ! -name '*.sample' ! -name '*.template' -print); do no secret "\${x#"$dir/"}"; done
  for c in $7; do for c in $(find "$dir/$c" -type f -size +0 2>/dev/null); do
    x=$(find "$src" -type f -size "$(($(wc -c < "$c")))c" -exec cmp -s "$c" {} \\; -print -quit); [ -z "$x" ] || no secret "\${x#"$dir/"}"
  done; done
  # Tied to this worktree, which goes with its task: links to it, or programs that name it (a Python venv).
  [ -z "$(find "$src" -type l -lname "$dir/*" -print -quit)" ] || no tied
  grep -rqsF -- "$dir/" "$src/bin" "$src/.bin" && no tied
  size=$((size + $(du -sk "$src" | cut -f1)))
done
mkdir -p "$store" && chmod 700 "$store" || no failed
gone "$store"/*
[ $(($(free "$store") - size)) -ge "$9" ] || no room "$((size + $9))" "$(free "$store")"
new=$store/$(date +%s).$$
mkdir "$new" "$new/files" && cp "$dir/$lock" "$new/lock" && madeby "$5" > "$new/key" || drop failed
for f in $share; do
  mkdir -p "$(dirname "$new/files/$f")" && copyto "$dir/$f" "$new/files/$f" || drop failed
done
# Meanwhile others may have filled the disk, or the base moved on.
[ "$(free "$store")" -ge "$9" ] || drop room "$((size + $9))" "$(free "$store")"
based "$6" "$8" || drop moved
mv "$new" "$new.ok" && echo "kept $size"`
const LIST_SCRIPT = 'for d in "$1"/*; do [ -d "$d" ] && basename "$d"; done; exit 0'
const DROP_SCRIPT = `${STORE_LIB}gone "$@"`

const gb = (kb: number) => `${(kb / 1024 / 1024).toFixed(1)} GB`
// What KEEP_SCRIPT did, for the log: its cost, or why nothing was kept.
export function storedOf(out: string, share: string[], w: WorktreeSetup): string {
  const line = /^(?:kept|unkept) .*$/m.exec(out)?.[0] ?? '', [how, a, need, free] = line.split(' ')
  const what = share.join(', ')
  if (how === 'kept') return `kept ${what} for the next tasks (${gb(Number(a))})`
  const WHY: Record<string, string> = {
    room: `${gb(Number(need))} of free disk needed, ${gb(Number(free))} free`, lock: `the command changed ${w.lockfile || 'package-lock.json'}`, moved: 'the base branch has moved on',
    absent: 'the command did not make it', nested: 'another git repository', tied: 'it only works in this worktree', linked: 'it is behind a link',
    secret: `${line.split(' ').slice(2).join(' ').trim()} may hold a login`, time: 'no time left',
  }
  return `did not keep ${what} for the next tasks (${WHY[a ?? ''] ?? 'the copy failed'})`
}

// p's answer, or undefined after secs.
export async function within<T>(p: Promise<T>, secs: number): Promise<T | undefined> {
  const late = Promise.withResolvers<undefined>(), timer = setTimeout(late.resolve, Math.max(0, secs) * 1000, undefined)
  try { return await Promise.race([p, late.promise]) } finally { clearTimeout(timer) }
}

// The installs being made, by machine, store, what makes them and lockfile: a
// start that needs the same one waits for it. How it ended: kept; failed
// (another start may make it); unkept (it installed, but cannot be kept: no use waiting again).
export type Made = 'kept' | 'failed' | 'unkept'
const making = new Map<string, Promise<Made>>()
export const makingNow = (id: string) => making.get(id)
export function claim(id: string) {
  const { promise, resolve } = Promise.withResolvers<Made>()
  making.set(id, promise)
  return (how: Made) => { making.delete(id); resolve(how) }
}

// One copy at a time into a machine's stores: each sees the room the last one left.
const turns = new Map<string, Promise<unknown>>()
const MIN_FREE_KB = 5 * 1024 * 1024 // what a new task needs (shared/pm/ready.ts)
export async function keep(deps: Deps, on: string | undefined, store: Store, args: { worktree: string, lock: string, hash: string, share: string[], made: string, copied: string[] }, left: () => number): Promise<string> {
  const key = on ?? '', before = turns.get(key) ?? Promise.resolve()
  const over = Promise.withResolvers<void>(), last = before.then(() => over.promise)
  turns.set(key, last)
  try {
    if (!await within(before.then(() => true), left()) || left() < 1) return 'unkept time'
    const { out } = await exec(deps, on, KEEP_SCRIPT, [args.worktree, args.lock, args.share.join('\n'), store.dir, args.made, store.base, args.copied.join('\n'), args.hash, String(MIN_FREE_KB)], undefined, Math.min(300, left())).catch(() => ({ out: '' }))
    return out
  } finally { over.resolve(); if (turns.get(key) === last) turns.delete(key) }
}

// The stores of projects that are gone, e.g. removed while this machine was
// offline. Listed first, the projects read after: one listed belonged to a project then, so none now means removed.
export async function sweepStores(deps: Deps, on: string | undefined, store: Store) {
  const root = store.dir.slice(0, store.dir.lastIndexOf('/'))
  const there = (await exec(deps, on, LIST_SCRIPT, [root])).out.split('\n').filter(Boolean)
  const known = new Set((await store.projects()).map(nameOf))
  const old = there.filter(n => !known.has(n))
  if (old.length) await exec(deps, on, DROP_SCRIPT, old.map(n => `${root}/${n}`), undefined, 300)
}

// A removed project's store, on each of its machines. One out of reach keeps it until sweepStores.
export async function dropStores(deps: Pick<CoreAdminDeps, 'call' | 'machines'>, p: Pick<Project, 'key' | 'addedAt' | 'machine' | 'machines'>) {
  await Promise.all(allowedMachines(p).map(async (machine) => {
    const { on } = machineOn(deps, machine), home = await homeOf(deps, on)
    if (home) await exec(deps, on, DROP_SCRIPT, [storeDir(home, p)], undefined, 300)
  }).map(x => x.catch((e: Error) => console.warn(`[pm] ${p.key}: its shared install was not removed: ${e.message}`))))
}
