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
import type { SetupFallbackReason } from '../../shared/pm/setupFallback'
import type { WorktreeSetup } from '../../shared/pm/workflow'

type Deps = Pick<CoreAdminDeps, 'call'>
// base: the branch it is made for ('': origin's default). fresh: no worker ever
// ran in the worktree. continues: its task took over an existing branch. projects: every project as they are when it is called.
export interface Store { dir: string, base: string, fresh: boolean, continues?: boolean, projects: () => Promise<Pick<Project, 'key' | 'addedAt'>[]> }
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
hashof() { (cd "$dir" && git hash-object -- "$lock" 2>/dev/null); }
# The lockfile $2 (its hash) is the one of origin's base branch $1 as last fetched.
based() { [ -n "$1" ] && ref=refs/remotes/origin/$1 || ref=refs/remotes/origin/HEAD
  basehash=$(git -C "$dir" rev-parse -q --verify "$ref:$lock")
  [ "$basehash" = "$2" ]; }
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
// in place of the old one. $5: madeBy; $6: the base; $7: the lockfile's
// hash before the command; $8: the KB that stay free. Reads what SETUP_SCRIPT noted of the copied files.
// Prints `kept <KB>` or `unkept <why> [<detail>]`.
export const KEEP_SCRIPT = `${STORE_LIB}dir=$1 lock=$2 share=$3 store=$4
no() { echo "unkept $1 $2 $3"; exit 0; }
drop() { gone "$new"; no "$@"; }
LINKS='top=$1 dir=$2 copied=$3; shift 3
bad() { echo "$x"; exit 1; }
for x do
  at=$x i=0
  while [ -L "$at" ]; do
    to=$(readlink "$at") || bad
    case $to in ""|/*) bad;; esac
    i=$((i + 1))
    [ $i -lt 40 ] || bad
    at=\${at%/*}/$to
    d=$(cd -P "\${at%/*}/" 2>/dev/null && pwd -P) || bad
    at=$d/\${at##*/}
    [ -d "$at" ] && [ ! -L "$at" ] && { at=$(cd -P "$at" && pwd -P) || bad; }
    case $at/ in "$top"/*) ;; *) bad;; esac
  done
  [ -e "$at" ] || bad
  while IFS=" " read -r n h; do
    if [ "$n" = path ]; then case $at/ in "$top/$h"/*) bad;; esac
    elif [ -f "$at" ] && [ $(($(wc -c < "$at"))) = "$n" ] && [ "$(git hash-object --no-filters -- "$at")" = "$h" ]; then bad; fi
  done < "$copied"
done'
umask 077; IFS='
'
[ "$(hashof)" = "$7" ] || no lock
based "$6" "$7" || no moved
top=$(git -C "$dir" rev-parse --show-toplevel) || no failed
copied=$(git -C "$dir" rev-parse --absolute-git-dir)/wherdr-copied; [ -f "$copied" ] || no unsure
size=0
for f in $share; do
  src=$dir/$f
  linked "$dir" "$f" && no linked
  [ -e "$src" ] || no absent
  nested "$src" "$top" && no nested
  # The project's logins and environment: by their names, and what the copied files held under any name.
  for x in $(find "$src" \\( -name .env -o -name '.env.*' -o -name .envrc -o -name .npmrc -o -name .yarnrc.yml -o -name .netrc -o -name _netrc -o -name .pypirc -o -name .git-credentials \\) ! -name '*.example' ! -name '*.sample' ! -name '*.template' -print); do no secret "\${x#"$dir/"}"; done
  while IFS=' ' read -r n h; do
    [ -n "$h" ] || no unsure
    [ "$n" != path ] || continue
    x=$(find "$src" -type f -size "\${n}c" -exec sh -c 'h=$1; shift; for x do [ "$(git hash-object --no-filters -- "$x")" != "$h" ] || echo "$x"; done' sh "$h" {} + | head -n 1)
    [ -z "$x" ] || no secret "\${x#"$dir/"}"
  done < "$copied"
  # Tied to this worktree, which goes with its task: links to it, or programs that name it (a Python venv).
  [ -z "$(find "$src" -type l -lname "$dir/*" -print -quit)" ] || no tied
  # A link must lead somewhere in the worktree, and not to a copied file: elsewhere it would show the next tasks what is there.
  x=$(find "$src" -type l -exec sh -c "$LINKS" sh "$top" "$dir" "$copied" {} +) || no out "\${x#"$dir/"}"
  grep -rqsF -- "$dir/" "$src/bin" "$src/.bin" && no tied
  size=$((size + $(du -sk "$src" | cut -f1)))
done
mkdir -p "$store" && chmod 700 "$store" || no failed
gone "$store"/*
[ $(($(free "$store") - size)) -ge "$8" ] || no room "$((size + $8))" "$(free "$store")"
new=$store/$(date +%s).$$
mkdir "$new" "$new/files" && cp "$dir/$lock" "$new/lock" && madeby "$5" > "$new/key" || drop failed
for f in $share; do
  mkdir -p "$(dirname "$new/files/$f")" && copyto "$dir/$f" "$new/files/$f" || drop failed
done
# Meanwhile others may have filled the disk, or the base moved on.
[ "$(free "$store")" -ge "$8" ] || drop room "$((size + $8))" "$(free "$store")"
based "$6" "$7" || drop moved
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
    out: `${line.split(' ').slice(2).join(' ').trim()} is a link out of the worktree or to a copied file`,
    secret: `${line.split(' ').slice(2).join(' ').trim()} may hold a login`, time: 'no time left', unsure: 'the copied files could not be checked',
  }
  return `did not keep ${what} for the next tasks (${WHY[a ?? ''] ?? 'the copy failed'})`
}

// The same as a safe label for the cards: undefined when it was kept, or the base just moved on.
export function unkeptOf(out: string): SetupFallbackReason | undefined {
  const [how, why = ''] = (/^(?:kept|unkept) .*$/m.exec(out)?.[0] ?? '').split(' ')
  if (how === 'kept' || why === 'moved') return
  const LABEL: Record<string, SetupFallbackReason> = { room: 'space', time: 'time', lock: 'setup-lockfile', absent: 'missing' }
  return LABEL[why] ?? (['secret', 'out', 'tied', 'nested', 'linked', 'unsure'].includes(why) ? 'unshareable' : 'copy')
}

// p's answer, or undefined after secs.
export async function within<T>(p: Promise<T>, secs: number): Promise<T | undefined> {
  const late = Promise.withResolvers<undefined>(), timer = setTimeout(late.resolve, Math.max(0, secs) * 1000, undefined)
  try { return await Promise.race([p, late.promise]) } finally { clearTimeout(timer) }
}

// The installs being made, by machine, store, what makes them and lockfile: a
// start that needs the same one waits for it. How it ended: kept; failed
// (another start may make it); unkept, or why (it installed, but cannot be kept: no use waiting again).
export type Made = 'kept' | 'failed' | 'unkept' | SetupFallbackReason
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
export async function keep(deps: Deps, on: string | undefined, store: Store, args: { worktree: string, lock: string, hash: string, share: string[], made: string }, left: () => number): Promise<string> {
  const key = on ?? '', before = turns.get(key) ?? Promise.resolve()
  const over = Promise.withResolvers<void>(), last = before.then(() => over.promise)
  turns.set(key, last)
  try {
    if (!await within(before.then(() => true), left()) || left() <= 0) return 'unkept time'
    const { out } = await exec(deps, on, KEEP_SCRIPT, [args.worktree, args.lock, args.share.join('\n'), store.dir, args.made, store.base, args.hash, String(MIN_FREE_KB)], undefined, Math.min(300, left())).catch(() => ({ out: '' }))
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
