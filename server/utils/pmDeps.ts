// A new task worktree's setup (the workflow's `worktree` block), before its
// worker's first start: ignored files copied from the project's clone, big
// rebuildable folders (node_modules) taken from wherdr's own copy or the clone
// while the lockfile is the same in both, else the project's setup command. Its
// result goes to the task's log and to the worker's instructions, so it does not reinstall.
//
// wherdr's own copy (the store, one per project and machine): what the setup
// command made in a new task's worktree, kept before its worker starts when
// that worktree is the base's own, lockfile included. The user's clone has no part in it.
//
// A shared folder is a copy, never a link or hard links: a task that writes
// into it (npm ci, a patch, a tool's cache) leaves the clone's alone. On a
// copy-on-write file system (APFS, btrfs, XFS) the copy shares the blocks;
// elsewhere it is a plain copy, still much lighter than npm ci (no network, no
// resolver, a few MB of memory instead of about 1 GB).
import { SETUP_TIMEOUT, durationSecs, type Template, type WorktreeSetup } from '../../shared/pm/workflow'
import { PATH_SETUP, homeOf, machineOn, type CoreAdminDeps } from './coreCreate'
import { exec } from './pmLaunch'
import { pmDir } from './pmHome'
import { allowedMachines, type Project } from '../../shared/pm/project'

// The store: <pm folder>/installs/<KEY>/<unique name>.ok, with `lock` (the
// lockfile it was made for), `key` (madeBy) and `files/<folder>`. It gets its
// .ok name once whole, and loses it before anything in it is deleted: a copy
// is good only when that name is still there after it.
const STORE_LIB = `copyto() { rm -rf "$2"; ( unset IFS; for how in "-a --reflink=auto" "-cRp" "-Rp"; do cp $how "$1" "$2" 2>/dev/null && exit 0; rm -rf "$2"; done; exit 1 ); }
# What made it: the project's command and folders, on this system and node.
madeby() { printf '%s\n' "$1"; uname -sm; (cd "$dir" && ${PATH_SETUP}; node -v 2>/dev/null); }
# The worktree's lockfile is the one of origin's base branch as last fetched.
based() { [ -n "$1" ] && ref=refs/remotes/origin/$1 || ref=refs/remotes/origin/HEAD
  want=$(git -C "$dir" rev-parse -q --verify "$ref:$lock") && [ "$want" = "$(cd "$dir" && git hash-object -- "$lock")" ]; }
gone() { for x do [ -e "$x" ] || continue; mv "$x" "$x.gone.$$" && x=$x.gone.$$; rm -rf "$x" 2>/dev/null || { chmod -R u+w "$x"; rm -rf "$x"; }; done; }
`

// Arguments: clone, worktree, lockfile, then the files to copy and the
// folders to share, each list one path per line. Prints one line per path,
// `copy ok|kept|tracked|missing|nested|failed <path>` (nested: in or holding
// another git repository, such as a workspace member under its root's own) and `share own|ok|kept <path>`
// (own: from the store) or
// `share no <path> nolock|differs|absent|nested|stale|failed`, then `need` when the
// setup command is due: a folder was not shared, or none is listed, and the
// command has not succeeded in this worktree yet (a marker in its git folder).
// Then, with a store ($6, what makes it $7, the base $8): `lock <its hash>`, and
// `keep` when $9 (no worker ever ran here) and the worktree is the base's, untouched.
export const SETUP_SCRIPT = `${STORE_LIB}repo=$1 dir=$2 lock=$3 copy=$4 share=$5 store=$6
g=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
top=$(git -C "$repo" rev-parse --show-toplevel 2>/dev/null)
need=; [ -n "$share" ] || need=1
# In or holding another git repository than the clone's (a workspace member under its root's own).
nested() { [ -d "$1" ] && in=$1 || in=$(dirname "$1")
  [ "$(git -C "$in" rev-parse --show-toplevel 2>/dev/null)" != "$top" ] || { [ -d "$1" ] && [ -n "$(find "$1" -mindepth 1 -name .git -print -quit 2>/dev/null)" ]; }; }
IFS='
'
for f in $copy; do
  src=$repo/$f
  if git -C "$dir" ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then echo "copy tracked $f"
  elif [ -e "$dir/$f" ]; then echo "copy kept $f"
  elif [ ! -e "$src" ]; then echo "copy missing $f"
  elif nested "$src"; then echo "copy nested $f"
  elif mkdir -p "$(dirname "$dir/$f")" && cp -Rp "$repo/$f" "$dir/$f"; then echo "copy ok $f"
  else echo "copy failed $f"; fi
done
from=
if [ -n "$store" ] && [ -f "$dir/$lock" ]; then for s in "$store"/*.ok; do
  cmp -s "$s/lock" "$dir/$lock" && [ "$(madeby "$7")" = "$(cat "$s/key")" ] && from=$s
done; fi
for f in $share; do
  src=$repo/$f mark=$repo/$f; [ -f "$src/.package-lock.json" ] && mark=$src/.package-lock.json
  if [ -e "$dir/$f" ]; then echo "share kept $f"; continue; fi
  if [ -n "$from" ]; then
    tmp=$dir/$f.wherdr-partial; mkdir -p "$(dirname "$tmp")"
    if copyto "$from/files/$f" "$tmp" && [ -d "$from" ] && mv "$tmp" "$dir/$f"; then echo "share own $f"; continue; fi
    rm -rf "$tmp"
  fi
  if [ ! -f "$dir/$lock" ]; then why=nolock
  elif ! cmp -s "$repo/$lock" "$dir/$lock"; then why=differs
  elif [ ! -e "$src" ]; then why=absent
  elif nested "$src"; then why=nested
  elif [ "$repo/$lock" -nt "$mark" ]; then why=stale
  else
    why=failed tmp=$dir/$f.wherdr-partial
    copyto "$src" "$tmp" && mv "$tmp" "$dir/$f" && why=
    rm -rf "$tmp"
  fi
  if [ -z "$why" ]; then echo "share ok $f"; else echo "share no $f $why"; need=1; fi
done
[ -f "$g/wherdr-setup.failed" ] && need=1
[ -f "$g/wherdr-setup" ] && [ ! -f "$g/wherdr-setup.failed" ] && need=
[ -n "$need" ] && echo need
[ -n "$store" ] && [ -f "$dir/$lock" ] || exit 0
echo "lock $(cd "$dir" && git hash-object -- "$lock")"
[ -n "$9" ] && based "$8" && git -C "$dir" merge-base --is-ancestor HEAD "$ref" && git -C "$dir" diff --quiet HEAD && echo keep
exit 0`

// The setup command, in the worktree: prints `run <code> <seconds>`, then its
// last output lines (`out <line>`) when it fails. Its output stays in the git
// folder (wherdr-setup.log), read back when it runs past its time. PATH_SETUP:
// node and the rest from Homebrew or nvm, as a login shell would find them.
export const RUN_SCRIPT = `${PATH_SETUP}
dir=$1 cmd=$2
g=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
: > "$g/wherdr-setup.failed"; start=$(date +%s)
(cd "$dir" && sh -c "$cmd") > "$g/wherdr-setup.log" 2>&1 </dev/null; code=$?
echo "run $code $(( $(date +%s) - start ))"
if [ "$code" = 0 ]; then rm -f "$g/wherdr-setup.failed"; : > "$g/wherdr-setup"; else tail -n 20 "$g/wherdr-setup.log" | sed 's/^/out /'; fi`
// Keeps what the setup command just made ($3, in worktree $1) as the store $4,
// in place of the old one; $7: every project's key, the stores of others go.
// Prints `kept <KB>` or `unkept <why> [<KB needed> <KB free>]`. $8: the KB that stay free.
export const KEEP_SCRIPT = `${STORE_LIB}dir=$1 lock=$2 share=$3 store=$4
no() { echo "unkept $1 $2 $3"; exit 0; }
umask 077; IFS='
'
based "$6" || no lock
size=0
for f in $share; do
  src=$dir/$f
  [ -e "$src" ] && [ ! -L "$src" ] || no absent
  [ -z "$(find "$src" -name .git -print -quit)" ] || no nested
  # Tied to this worktree, which goes with its task: links to it, or programs that name it (a Python venv).
  [ -z "$(find "$src" -type l -lname "$dir/*" -print -quit)" ] || no tied
  grep -rqsF -- "$dir/" "$src/bin" "$src/.bin" && no tied
  size=$((size + $(du -sk "$src" | cut -f1)))
done
mkdir -p "$store" && chmod 700 "$store" || no failed
for d in "$(dirname "$store")"/*; do case "
$7
" in *"
$(basename "$d")
"*) ;; *) gone "$d";; esac; done
gone "$store"/*
free=$(df -Pk "$store" | awk 'NR==2 { print $4 }')
[ $((free - size)) -ge "$8" ] || no room "$((size + $8)) $free"
new=$store/$(date +%s).$$
mkdir "$new" "$new/files" && cp "$dir/$lock" "$new/lock" && madeby "$5" > "$new/key" || { gone "$new"; no failed; }
for f in $share; do
  mkdir -p "$(dirname "$new/files/$f")" && copyto "$dir/$f" "$new/files/$f" || { gone "$new"; no failed; }
done
mv "$new" "$new.ok" && echo "kept $size"`
const DROP_SCRIPT = `${STORE_LIB}gone "$1"`

const TAIL_SCRIPT = 'tail -n 20 "$(git -C "$1" rev-parse --absolute-git-dir)/wherdr-setup.log"'

// No share list: node_modules, said nothing of in a project without the lockfile.
const shareOf = (w: WorktreeSetup) => w.share ?? ['node_modules']
const lockOf = (w: WorktreeSetup) => w.lockfile || 'package-lock.json'
const toSay = (r: SetupResult, w: WorktreeSetup) => (w.share ? r.notShared : r.notShared.filter(x => !x.why.startsWith('no ')))

export interface SetupResult {
  copied: string[], skipped: { path: string, why: string }[], shared: { path: string, kept: boolean, own?: true }[]
  notShared: { path: string, why: string }[], need: boolean, ran?: { code: number | null, secs: number, tail: string }
  lock?: string, keep?: true, stored?: string // stored: what became of the store, for the log
}

export function setupOf(out: string, w: WorktreeSetup): SetupResult {
  const r: SetupResult = { copied: [], skipped: [], shared: [], notShared: [], need: false }
  const lock = lockOf(w)
  const WHY: Record<string, string> = { nolock: `no ${lock}`, differs: `${lock} differs from the clone's`, absent: 'not in the clone', stale: `not installed for its ${lock} in the clone`, failed: 'the copy failed', tracked: 'tracked by git', missing: 'not in the clone', nested: 'another git repository' }
  for (const line of out.split('\n')) {
    const [kind, how, ...rest] = line.trim().split(' ')
    if (kind === 'need') r.need = true
    if (kind === 'keep') r.keep = true
    if (kind === 'lock' && how) r.lock = how
    if (kind === 'copy' && how && rest.length) {
      const path = rest.join(' ')
      if (how === 'ok') r.copied.push(path)
      else if (how !== 'kept') r.skipped.push({ path, why: WHY[how] ?? how })
    }
    if (kind === 'share' && how && rest.length) {
      if (how === 'no') r.notShared.push({ path: rest.slice(0, -1).join(' '), why: WHY[rest.at(-1)!] ?? rest.at(-1)! })
      else r.shared.push({ path: rest.join(' '), kept: how === 'kept', ...(how === 'own' ? { own: true as const } : {}) })
    }
  }
  return r
}

export function ranOf(out: string): { code: number | null, secs: number, tail: string } {
  const m = /^run (\d+) (\d+)$/m.exec(out)
  const tail = out.split('\n').filter(l => l.startsWith('out ')).map(l => l.slice(4)).join('\n')
  return { code: m ? Number(m[1]) : null, secs: m ? Number(m[2]) : 0, tail }
}

const gb = (kb: number) => `${(kb / 1024 / 1024).toFixed(1)} GB`
// What KEEP_SCRIPT did, for the log: its cost, or why nothing was kept.
export function storedOf(out: string, w: WorktreeSetup): string {
  const [how, a, need, free] = (/^(?:kept|unkept) .*$/m.exec(out)?.[0] ?? '').split(' ')
  const what = shareOf(w).join(', ')
  if (how === 'kept') return `kept ${what} for the next tasks (${gb(Number(a))})`
  const WHY: Record<string, string> = { room: `${gb(Number(need))} of free disk needed, ${gb(Number(free))} free`, lock: `the command changed ${lockOf(w)}`, absent: 'the command did not make it', nested: 'it holds another git repository', tied: 'it only works in this worktree' }
  return `did not keep ${what} for the next tasks (${WHY[a ?? ''] ?? 'the copy failed'})`
}

// The task log's line: what was copied, shared or skipped, and the command
// with its time ('' when there was nothing to do).
export function setupLog(r: SetupResult, w: WorktreeSetup): string {
  const quiet = toSay(r, w)
  const parts = [
    ...(r.copied.length ? [`copied ${r.copied.join(', ')}`] : []),
    ...(r.skipped.length ? [`not copied ${r.skipped.map(x => `${x.path} (${x.why})`).join(', ')}`] : []),
    ...[true, undefined].flatMap((own) => {
      const from = r.shared.filter(x => !x.kept && x.own === own).map(x => x.path)
      return from.length ? [`shared ${from.join(', ')} from ${own ? 'wherdr\'s copy' : 'the clone'}`] : []
    }),
    ...(quiet.length ? [`not shared ${quiet.map(x => `${x.path} (${x.why})`).join(', ')}`] : []),
    ...(r.ran ? [`ran ${w.command} (${r.ran.code === 0 ? `${r.ran.secs} s` : r.ran.code === null ? 'past its time limit' : `exit code ${r.ran.code}`})`] : []),
    ...(r.stored ? [r.stored] : []),
  ]
  return parts.length ? `worktree setup: ${parts.join('; ')}` : ''
}

// What the worker's instructions say was prepared, so it does not reinstall;
// nothing when there was nothing to say.
export function setupNote(r: SetupResult, w: WorktreeSetup): string | undefined {
  const lock = lockOf(w)
  const ready = [...r.copied.map(p => `${p} copied from the clone`), ...r.shared.map(x => `${x.path} ${x.kept ? 'kept from an earlier attempt' : x.own ? 'shared from wherdr\'s copy' : 'shared from the clone'}`), ...(r.ran?.code === 0 ? [`\`${w.command}\` ran`] : [])]
  const todo = toSay(r, w)
  const lines = [
    ...(ready.length ? [`Worktree setup done by wherdr: ${ready.join('; ')}. Do not reinstall: run the install again only if ${lock} changes.`] : []),
    ...(todo.length && !r.ran ? [`Not prepared: ${todo.map(x => `${x.path} (${x.why})`).join(', ')}: ${lock === 'package-lock.json' ? 'run npm ci first' : 'set it up first'}.`] : []),
  ]
  return lines.length ? lines.join('\n') : undefined
}

// The project's store on the task's machine: its folder, the branch it is made
// for ('': origin's default), whether no worker ever ran in the worktree, and every project's key.
export interface Store { dir: string, base: string, fresh: boolean, projects: string[] }
export const storeDir = (home: string, key: string) => `${home}/${pmDir()}/installs/${key}`
const MIN_FREE_KB = 5 * 1024 * 1024 // what a new task needs (shared/pm/ready.ts)
// The stores being made, by machine and folder: another start with the same lockfile waits for it.
const making = new Map<string, { lock?: string, done: Promise<void> }>()
// A copied file (.env) in a shared folder, or around one: it would get into the store.
const overlaps = (w: WorktreeSetup) => (w.copy ?? []).some(c => shareOf(w).some(f => `${c}/`.startsWith(`${f}/`) || `${f}/`.startsWith(`${c}/`)))

// Runs the setup in a task's worktree. failed: why the worker may not start,
// with the command's last output (the task then waits for the user).
export async function prepareWorktree(deps: Pick<CoreAdminDeps, 'call'>, on: string | undefined, repo: string, worktree: string, t: Template, own?: Store): Promise<{ log: string, note?: string, failed?: string }> {
  const w = t.worktree ?? {}, command = w.command?.trim() ? w.command : undefined, share = shareOf(w).join('\n')
  const store = command && share && !overlaps(w) ? own : undefined
  const key = `${command}\n${share}`
  // A copy of a large node_modules on a cold disk can take minutes.
  const setup = async (copy: string[]) => setupOf((await exec(deps, on, SETUP_SCRIPT, [repo, worktree, lockOf(w), copy.join('\n'), share, ...(store ? [store.dir, key, store.base, store.fresh ? '1' : ''] : [])], undefined, 300).catch(() => ({ out: '' }))).out, w)
  let r = await setup(w.copy ?? [])
  if (command && r.need) {
    const at = `${on ?? ''} ${store?.dir}`, other = store && making.get(at)
    const waited = !!other && other.lock === r.lock
    if (waited) await other.done
    // No await between the look and the claim. Nothing taken from the clone or left by an earlier try gets in.
    let end: (() => void) | undefined
    if (store && r.keep && !r.shared.length && !making.has(at)) making.set(at, { lock: r.lock, done: new Promise((resolve) => { end = () => { making.delete(at); resolve() } }) })
    try {
      // Made while this one waited, or since it looked.
      if (waited || end) r = { ...await setup([]), copied: r.copied, skipped: r.skipped }
      if (r.need) {
        const ran = await exec(deps, on, RUN_SCRIPT, [worktree, command], undefined, durationSecs(w.timeout ?? SETUP_TIMEOUT)).catch(() => ({ code: null, out: '' }))
        r.ran = ranOf(ran.out)
        if (r.ran.code === null) r.ran.tail = (await exec(deps, on, TAIL_SCRIPT, [worktree]).catch(() => ({ out: '' }))).out
        if (end && r.ran.code === 0) r.stored = storedOf((await exec(deps, on, KEEP_SCRIPT, [worktree, lockOf(w), share, store!.dir, key, store!.base, store!.projects.join('\n'), String(MIN_FREE_KB)], undefined, 300).catch(() => ({ out: '' }))).out, w)
      }
    } finally { end?.() }
  }
  const failed = r.ran && r.ran.code !== 0
    ? `The worktree setup command failed: \`${w.command}\` ${r.ran.code === null ? `ran past its ${w.timeout ?? SETUP_TIMEOUT} limit` : `exited with code ${r.ran.code}`}. Last output:\n${r.ran.tail || '(none)'}`
    : undefined
  return { log: setupLog(r, w), note: setupNote(r, w), ...(failed ? { failed } : {}) }
}

// A removed project's stores, on each of its machines. One out of reach keeps
// its own until the next store is made there (KEEP_SCRIPT).
export async function dropStores(deps: Pick<CoreAdminDeps, 'call' | 'machines'>, p: Pick<Project, 'key' | 'machine' | 'machines'>) {
  await Promise.all(allowedMachines(p).map(async (machine) => {
    const { on } = machineOn(deps, machine), home = await homeOf(deps, on)
    if (home) await exec(deps, on, DROP_SCRIPT, [storeDir(home, p.key)], undefined, 300)
  }).map(x => x.catch((e: Error) => console.warn(`[pm] ${p.key}: its shared install was not removed: ${e.message}`))))
}
