// A new task worktree's setup (the workflow's `worktree` block), before its
// worker's first start: ignored files copied from the project's clone, big
// rebuildable folders (node_modules) taken from wherdr's own copy (pmInstalls.ts) or the clone
// while the lockfile is the same in both, else the project's setup command. Its
// result goes to the task's log and to the worker's instructions, so it does not reinstall.
//
// A shared folder is a copy, never a link or hard links: a task that writes
// into it (npm ci, a patch, a tool's cache) leaves the clone's alone. On a
// copy-on-write file system (APFS, btrfs, XFS) the copy shares the blocks;
// elsewhere it is a plain copy, still much lighter than npm ci (no network, no
// resolver, a few MB of memory instead of about 1 GB).
import { SETUP_TIMEOUT, durationSecs, type Template, type WorktreeSetup } from '../../shared/pm/workflow'
import { PATH_SETUP, type CoreAdminDeps } from './coreCreate'
import { STORE_LIB, claim, keep, madeBy, makingNow, storedOf, sweepStores, within, type Made, type Store } from './pmInstalls'
import { exec, outOfReach } from './pmLaunch'

// Arguments: clone, worktree, lockfile, then the files to copy and the
// folders to share, each list one path per line. Prints one line per path,
// `copy ok|kept|tracked|missing|nested|failed <path>` (nested: in or holding
// another git repository, such as a workspace member under its root's own) and `share own|ok|kept <path>`
// (own: from the store) or
// `share no <path> nolock|differs|absent|nested|stale|linked|failed`, then `need` when the
// setup command is due: a folder was not shared, or none is listed, and the
// command has not succeeded in this worktree yet (a marker in its git folder).
// Then, with a store ($6, madeBy $7, the base $8) and an origin: `lock <its hash>`, and
// `keep` when $9 (no worker ever ran here) and the worktree is the base's, untouched.
// Last, `done`: without it the script was cut short.
export const SETUP_SCRIPT = `${STORE_LIB}repo=$1 dir=$2 lock=$3 copy=$4 share=$5 store=$6
g=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
top=$(git -C "$repo" rev-parse --show-toplevel 2>/dev/null)
need=; [ -n "$share" ] || need=1
IFS='
'
for f in $copy; do
  src=$repo/$f
  if git -C "$dir" ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then echo "copy tracked $f"
  elif [ -e "$dir/$f" ]; then echo "copy kept $f"
  elif [ ! -e "$src" ]; then echo "copy missing $f"
  elif nested "$src" "$top"; then echo "copy nested $f"
  elif mkdir -p "$(dirname "$dir/$f")" && cp -Rp "$repo/$f" "$dir/$f"; then echo "copy ok $f"
  else echo "copy failed $f"; fi
done
[ -f "$dir/$lock" ] && [ -n "$(git -C "$dir" config --get remote.origin.url)" ] || store=
from=
if [ -n "$store" ]; then for s in "$store"/*.ok; do
  cmp -s "$s/lock" "$dir/$lock" && [ "$(madeby "$7")" = "$(cat "$s/key")" ] && from=$s
done; fi
for f in $share; do
  src=$repo/$f mark=$repo/$f; [ -f "$src/.package-lock.json" ] && mark=$src/.package-lock.json
  if [ -e "$dir/$f" ]; then echo "share kept $f"; continue; fi
  if linked "$dir" "$f"; then echo "share no $f linked"; need=1; continue; fi
  if [ -n "$from" ]; then
    tmp=$dir/$f.wherdr-partial; mkdir -p "$(dirname "$tmp")"
    if copyto "$from/files/$f" "$tmp" && [ -d "$from" ] && mv "$tmp" "$dir/$f"; then echo "share own $f"; continue; fi
    rm -rf "$tmp"
  fi
  if [ ! -f "$dir/$lock" ]; then why=nolock
  elif ! cmp -s "$repo/$lock" "$dir/$lock"; then why=differs
  elif [ ! -e "$src" ]; then why=absent
  elif nested "$src" "$top"; then why=nested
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
if [ -n "$store" ]; then
now=$(hashof); echo "lock $now"
[ -n "$9" ] && based "$8" "$now" && git -C "$dir" merge-base --is-ancestor HEAD "$ref" && git -C "$dir" diff --quiet HEAD && echo keep
fi
echo done`
// The folders $2 of worktree $1, taken from the clone or half made in this very start.
const CLEAR_SCRIPT = `${STORE_LIB}IFS='
'; for f in $2; do linked "$1" "$f" || rm -rf "$1/$f" "$1/$f.wherdr-partial"; done`

// The setup command, in the worktree: prints `run <code> <seconds>`, then its
// last output lines (`out <line>`) when it fails. Its output stays in the git
// folder (wherdr-setup.log), read back when it runs past its time. PATH_SETUP:
// node and the rest from Homebrew or nvm, as a login shell would find them.
// $3: only when it has not succeeded here yet (SETUP_SCRIPT could not say).
export const RUN_SCRIPT = `${PATH_SETUP}
dir=$1 cmd=$2
g=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
[ -n "$3" ] && [ -f "$g/wherdr-setup" ] && [ ! -f "$g/wherdr-setup.failed" ] && { echo already; exit 0; }
: > "$g/wherdr-setup.failed"; start=$(date +%s)
(cd "$dir" && sh -c "$cmd") > "$g/wherdr-setup.log" 2>&1 </dev/null; code=$?
echo "run $code $(( $(date +%s) - start ))"
if [ "$code" = 0 ]; then rm -f "$g/wherdr-setup.failed"; : > "$g/wherdr-setup"; else tail -n 20 "$g/wherdr-setup.log" | sed 's/^/out /'; fi`
const TAIL_SCRIPT = 'tail -n 20 "$(git -C "$1" rev-parse --absolute-git-dir)/wherdr-setup.log"'

// No share list: node_modules, said nothing of in a project without the lockfile.
const shareOf = (w: WorktreeSetup) => w.share ?? ['node_modules']
const lockOf = (w: WorktreeSetup) => w.lockfile || 'package-lock.json'
const toSay = (r: SetupResult, w: WorktreeSetup) => (w.share ? r.notShared : r.notShared.filter(x => !x.why.startsWith('no ')))

export interface SetupResult {
  copied: string[], skipped: { path: string, why: string }[], shared: { path: string, kept: boolean, own?: true }[]
  notShared: { path: string, why: string }[], need: boolean, ran?: { code: number | null, secs: number, tail: string }
  lock?: string, keep?: true, whole?: true, stored?: string // whole: the script ran to its end; stored: what became of the store, for the log
}

export function setupOf(out: string, w: WorktreeSetup): SetupResult {
  const r: SetupResult = { copied: [], skipped: [], shared: [], notShared: [], need: false }
  const lock = lockOf(w)
  const WHY: Record<string, string> = { nolock: `no ${lock}`, differs: `${lock} differs from the clone's`, absent: 'not in the clone', stale: `not installed for its ${lock} in the clone`, failed: 'the copy failed', tracked: 'tracked by git', missing: 'not in the clone', nested: 'another git repository', linked: 'behind a link in the worktree' }
  for (const line of out.split('\n')) {
    const [kind, how, ...rest] = line.trim().split(' ')
    if (kind === 'need') r.need = true
    if (kind === 'keep') r.keep = true
    if (kind === 'done') r.whole = true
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

// A copied file (.env) in a shared folder, or around one: it would get into the store.
const overlaps = (w: WorktreeSetup) => (w.copy ?? []).some(c => shareOf(w).some(f => `${c}/`.startsWith(`${f}/`) || `${f}/`.startsWith(`${c}/`)))
// Read again in the same start: what the first reading did stays said.
const again = (was: SetupResult, now: SetupResult): SetupResult => ({ ...now, copied: was.copied, skipped: was.skipped, shared: now.shared.map(x => (x.kept && was.shared.find(o => o.path === x.path)) || x) })
// Installs whose command needs what the clone gives: not made without it a second time.
const needsClone = new Set<string>()

// Runs the setup in a task's worktree. failed: why the worker may not start,
// with the command's last output (the task then waits for the user).
export async function prepareWorktree(deps: Pick<CoreAdminDeps, 'call'>, on: string | undefined, repo: string, worktree: string, t: Template, own?: Store): Promise<{ log: string, note?: string, failed?: string }> {
  const w = t.worktree ?? {}, command = w.command?.trim() ? w.command : undefined, folders = shareOf(w), share = folders.join('\n')
  const store = command && share && !overlaps(w) ? own : undefined
  const made = store ? madeBy(command!, folders, lockOf(w)) : ''
  // Cut short (a time limit, an answer that never came): not whole. Its machine out of reach: the caller's.
  const setup = async (copy: string[], secs: number) => setupOf((await exec(deps, on, SETUP_SCRIPT, [repo, worktree, lockOf(w), copy.join('\n'), share, ...(store ? [store.dir, made, store.base, store.fresh ? '1' : ''] : [])], undefined, secs)
    .catch((e) => { if (outOfReach(e)) throw e; return { out: '' } })).out, w)
  // A copy of a large node_modules on a cold disk can take minutes.
  let r = await setup(w.copy ?? [], 300), late = '', waited = 0
  if (command && (r.need || !r.whole)) {
    // One limit for all that follows: waiting for another start's install, copying, installing, keeping it.
    const limit = w.timeout ?? SETUP_TIMEOUT, until = Date.now() + durationSecs(limit) * 1000
    const left = () => Math.ceil((until - Date.now()) / 1000)
    const sure = r.whole ? '' : '1'
    // Only a whole reading counts: a known need stays one.
    const look = async () => {
      const now = await setup([], Math.max(1, Math.min(300, left())))
      if (now.whole) r = again(r, now)
      return !!now.whole
    }
    const run = async () => {
      const ran = await exec(deps, on, RUN_SCRIPT, [worktree, command, sure], undefined, Math.max(1, left())).catch(() => ({ code: null, out: '' }))
      if (ran.out === 'already') return false
      r.ran = ranOf(ran.out)
      if (r.ran.code === null) r.ran.tail = (await exec(deps, on, TAIL_SCRIPT, [worktree]).catch(() => ({ out: '' }))).out
      return r.ran.code === 0
    }
    r.need = true
    const id = store && r.whole && r.lock ? [on ?? '', store.dir, made, r.lock].join('\n') : undefined
    // Nothing left by an earlier try gets into the store.
    const some = r.shared.some(x => !x.own && !x.kept) // from the clone
    const may = !!id && !!r.keep && !r.shared.some(x => x.kept) && !(some && needsClone.has(id))
    let end: ((how: Made) => void) | undefined
    // No await between the look at who makes it and the claim.
    while (id && r.need) {
      const other = makingNow(id)
      if (!other) { if (may) end = claim(id); break }
      const from = Date.now(), how = await within(other, left())
      waited += Math.round((Date.now() - from) / 1000)
      if (!how || how === 'unkept' || (how === 'kept' && !await look())) break
    }
    let how = 'failed' as Made
    const save = async () => {
      const out = await keep(deps, on, store!, { worktree, lock: lockOf(w), hash: r.lock!, share: folders, made, copied: (w.copy ?? []).filter(c => !r.skipped.some(x => x.path === c)) }, left)
      how = out.startsWith('kept') ? 'kept' : 'unkept'
      r.stored = storedOf(out, folders, w)
      return !out.startsWith('unkept absent')
    }
    try {
      // Kept by another one since this one looked?
      const sound = end ? await look() : false
      if (r.need && left() < 1) late = `waited ${waited} s for another task's install of the same lockfile`
      else if (r.need && sound && some) {
        // The clone gave some of the folders: all of them made without it, to keep the set.
        const clear = () => exec(deps, on, CLEAR_SCRIPT, [worktree, share], undefined, Math.max(1, left()))
        const before = r
        r = { ...r, shared: [] }
        await clear()
        if (!await run() || !await save()) {
          // The command needs what the clone gives: back to that, from now on.
          needsClone.add(id!)
          const bad = r.ran?.code !== 0
          if (bad) await clear()
          r = { ...before, ran: r.ran }
          if (await look() && bad && left() >= 1) await run()
          how = 'unkept'
        }
      } else if (r.need && await run() && sound) await save()
    } finally { end?.(how) }
    if (r.stored?.startsWith('kept')) void sweepStores(deps, on, store!).catch(() => {})
  }
  const failed = late ? `The worktree setup did not finish in its ${w.timeout ?? SETUP_TIMEOUT} limit: it ${late}. Try again`
    : r.ran && r.ran.code !== 0
      ? `The worktree setup command failed: \`${w.command}\` ${r.ran.code === null ? `ran past its ${w.timeout ?? SETUP_TIMEOUT} limit${waited ? ` (${waited} s of it waiting for another task's install)` : ''}` : `exited with code ${r.ran.code}`}. Last output:\n${r.ran.tail || '(none)'}`
      : undefined
  return { log: setupLog(r, w), note: setupNote(r, w), ...(failed ? { failed } : {}) }
}
