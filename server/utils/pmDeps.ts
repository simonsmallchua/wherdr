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
import type { SetupFallbackReason, SetupOutcome } from '../../shared/pm/setupFallback'
import { PATH_SETUP, type CoreAdminDeps } from './coreCreate'
import { STORE_LIB, claim, keep, madeBy, makingNow, storedOf, sweepStores, unkeptOf, within, type Made, type Store } from './pmInstalls'
import { exec, outOfReach } from './pmLaunch'
import { REBUILDABLE_CUT_SHORT, REBUILDABLE_KEPT, REBUILDABLE_REMOVE_SCRIPT, REBUILDABLE_REMOVING } from './pmRebuildable'

// Arguments: clone, worktree, lockfile, then the files to copy and the
// folders to share, each list one path per line. Prints one line per path,
// `copy ok|kept|tracked|missing|nested|failed <path>` (nested: in or holding
// another git repository, such as a workspace member under its root's own) and `share own|ok|kept <path>`
// (own: from the store, all the folders or none) or
// `share no <path> nolock|differs|absent|nested|stale|linked|failed|part|unfinished` (unfinished: a
// cleanup cut short left part of it), then `need` when the
// setup command is due: a folder was not shared, or none is listed, and the
// command has not succeeded in this worktree yet (a marker in its git folder).
// Then, with a store ($6, madeBy $7, the base $8) and an origin: `lock <its hash>`, and
// `keep` when $9 (no worker ever ran here) and the worktree is the base's, untouched.
// part: the clone has it but not the others, so it waits for who makes the set. $10: `clone`
// takes it all the same, `clear` also drops first what the command left; `rest` goes on although
// a folder is unfinished, where no mode says only which ones are.
// Then, for a setup that is due on another lockfile than the base's, whose doing it is:
// `branch-lockfile`, `old-base` or `start-lockfile`. $11: the task took over an existing branch.
// When the command succeeded but some folders are still to come from the clone
// (RUN_SCRIPT), they are taken, and `pending` says that they could not be copied.
// Last, `done`: without it the script was cut short.
// The folders whose cleanup was cut short and has still() true, in $left: only they stay recorded.
const RECORDED = `left= removing=$g/${REBUILDABLE_REMOVING}
if [ -f "$removing" ]; then
  while IFS= read -r l; do still "$l" && left="$left$l
"; done < "$removing"
  if [ -z "$left" ]; then rm -f "$removing"; else printf %s "$left" > "$removing.new" && mv -f "$removing.new" "$removing"; fi
fi`

export const SETUP_SCRIPT = `${STORE_LIB}repo=$1 dir=$2 lock=$3 copy=$4 share=$5 store=$6
g=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
top=$(git -C "$repo" rev-parse --show-toplevel 2>/dev/null)
need=; [ -n "$share" ] || need=1
IFS='
'
# Folders that were being put or removed when a try was cut short: none was there before, so none stays.
journal=$g/wherdr-restore
record() { printf '%s\\n' "$1" > "$journal.tmp" && mv "$journal.tmp" "$journal" || exit 1; }
undo() {
  [ -e "$journal" ] || return 0
  paths=$(cat "$journal") || exit 1
  for f in $paths; do
    linked "$dir" "$f" && exit 1
    rm -rf "$dir/$f" && [ ! -e "$dir/$f" ] && [ ! -L "$dir/$f" ] || exit 1
  done
  rm -f "$journal" || exit 1
}
undo
# What a cleanup cut short (REBUILDABLE_REMOVE_SCRIPT) left of a folder is never taken for a ready
# one, nor removed here (prepareWorktree). A folder gone or replaced by a link or file is not ours any more.
still() { [ -d "$dir/$1" ] && [ ! -L "$dir/$1" ]; }
${RECORDED}
# $1 is one of them, however its path is written.
unfinished() { for l in $left; do [ "$dir/$1" -ef "$dir/$l" ] && return 0; done; return 1; }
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
# What the copied files hold, for KEEP_SCRIPT: the command may move or change them.
[ -z "$store" ] || ( umask 077; : >> "$g/wherdr-copied"; for f in $copy; do
  echo "path $f"
  [ -e "$dir/$f" ] && ! git -C "$dir" ls-files --error-unmatch -- "$f" >/dev/null 2>&1 || continue
  find -L "$dir/$f" -type f -size +0 -exec sh -c 'for x do echo "$(($(wc -c < "$x"))) $(git hash-object --no-filters -- "$x")"; done' sh {} + || echo unsure
done >> "$g/wherdr-copied" )
mode=\${10}
if [ -z "$mode" ]; then
  for f in $share; do unfinished "$f" && { mode=rest; echo "share no $f unfinished"; }; done
  [ -z "$mode" ] || { echo done; exit 0; }
fi
from=
if [ -n "$store" ]; then for s in "$store"/*.ok; do
  cmp -s "$s/lock" "$dir/$lock" && [ "$(madeby "$7")" = "$(cat "$s/key")" ] && from=$s
done; fi
# Why the clone cannot give the folder $1 ('' when it can).
whynot() { src=$repo/$1 mark=$repo/$1 why=; [ -f "$src/.package-lock.json" ] && mark=$src/.package-lock.json
  if linked "$dir" "$1"; then why=linked
  elif [ ! -f "$dir/$lock" ]; then why=nolock
  elif ! cmp -s "$repo/$lock" "$dir/$lock"; then why=differs
  elif [ ! -e "$src" ]; then why=absent
  elif nested "$src" "$top"; then why=nested
  elif [ "$repo/$lock" -nt "$mark" ]; then why=stale; fi; }
pending=
if [ -e "$g/wherdr-setup.pending" ]; then
  pending=$(cat "$g/wherdr-setup.pending") && [ -n "$pending" ] || exit 1
  mode=clone
elif [ "$mode" = clear ]; then record "$share"; undo; fi
taken=
for f in $share; do
  if linked "$dir" "$f"; then taken=1; continue; fi
  rm -rf "$dir/$f.wherdr-partial"
  [ ! -e "$dir/$f" ] || taken=1
done
own= tmp=$dir/.wherdr-partial; rm -rf "$tmp"
if [ -n "$from" ] && [ -z "$taken$pending" ]; then
  own=1
  for f in $share; do mkdir -p "$(dirname "$tmp/$f")" && copyto "$from/files/$f" "$tmp/$f" || { own=; break; }; done
  [ -d "$from" ] || own=
  if [ -n "$own" ]; then
    record "$share"
    for f in $share; do [ -e "$dir/$f" ] || { mkdir -p "$(dirname "$dir/$f")" && mv "$tmp/$f" "$dir/$f"; } || own=; done
    if [ -n "$own" ]; then rm -f "$journal" "$g/wherdr-setup.failed" || exit 1; else undo; fi
  fi
  [ -n "$own" ] || echo store-copy-failed
  rm -rf "$tmp"
fi
give= lack=
for f in $share; do
  if [ -n "$own" ]; then echo "share own $f"; continue; fi
  if [ -e "$dir/$f" ] && unfinished "$f"; then echo "share no $f unfinished"; lack=1; continue; fi
  if [ -d "$dir/$f" ]; then echo "share kept $f"; continue; fi
  if [ -e "$dir/$f" ]; then echo "share no $f failed"; lack=1; continue; fi
  # Only the folders left to the clone may be replaced after a successful command.
  if [ -n "$pending" ]; then
    expected=
    for x in $pending; do [ "$x" = "$f" ] && expected=1; done
    if [ -z "$expected" ]; then echo "share no $f lost"; continue; fi
  fi
  whynot "$f"
  if [ -z "$why" ]; then give="$give$f
"; continue; fi
  echo "share no $f $why"; lack=1
done
[ -z "$lack" ] || need=1
[ -z "$store$pending" ] || [ -z "$give" ] || record "$give"
for f in $give; do
  if [ -n "$lack" ] && [ -n "$store" ] && [ -z "$taken$mode" ]; then echo "share no $f part"; continue; fi
  tmp=$dir/$f.wherdr-partial
  if [ -d "$dir/$f" ] || { copyto "$repo/$f" "$tmp" && [ -d "$tmp" ] && mv "$tmp" "$dir/$f"; }; then echo "share ok $f"; else rm -rf "$tmp"; echo "share no $f failed"; need=1; fi
done
rm -f "$journal" || exit 1
if [ -n "$pending" ]; then
  need=; for f in $share; do [ -d "$dir/$f" ] || need=1; done
  if [ -n "$need" ]; then echo pending; need=
  else rm -f "$g/wherdr-setup.failed" && mv "$g/wherdr-setup.pending" "$g/wherdr-setup" || exit 1; fi
elif [ -f "$g/wherdr-setup.failed" ]; then need=1
elif [ -f "$g/wherdr-setup" ]; then need=; fi
[ -n "$need" ] && echo need
now=$(hashof)
based "$8" "$now" && same=1 || same=
[ -z "$store" ] || echo "lock $now"
[ -z "$store" ] || [ -z "$same" ] || [ -z "$9" ] || ! git -C "$dir" merge-base --is-ancestor HEAD "$ref" || ! git -C "$dir" diff --quiet HEAD || echo keep
# Whatever keeps the clone or a kept install from giving the folder, even one that could never be kept.
# A lockfile that is missing counts as another one. Whose doing it is: compared with where
# the task started and with its forks from the base, when they are known.
commit() { git -C "$dir" rev-parse -q --verify "$1^{commit}" >/dev/null; }
unchanged() { [ "$(git -C "$dir" rev-parse -q --verify "$1:$lock")" = "$now" ]; }
commit "$ref" || ref= same=
if [ -n "$need" ] && [ -z "$same" ]; then
  b=$(git -C "$dir" symbolic-ref -q --short HEAD) && start=$(git -C "$dir" config "branch.$b.wherdrstart") && commit "$start" || start=
  # A branch taken over without a base has its own tip as its start: the changes before it are the branch's too.
  [ -z "\${11}" ] || [ -z "$start" ] || git -C "$dir" config "branch.$b.wherdrtaken" >/dev/null || start=
  with= without=
  [ -z "$ref" ] || for fork in $(git -C "$dir" merge-base --all HEAD "$ref"); do
    if unchanged "$fork"; then with=1; else without=1; fi
  done
  if [ -n "$with" ] && [ -z "$without" ]; then echo old-base
  elif [ -n "$start" ] && unchanged "$start"; then [ -z "$ref" ] || echo start-lockfile
  elif [ -z "$with" ] && [ -n "$start$without" ]; then echo branch-lockfile; fi
fi
echo done`
// The setup command, in the worktree: prints `started`, `run <code> <seconds>`, then its
// last output lines (`out <line>`) when it fails. Its output stays in the git
// folder (wherdr-setup.log), read back when it runs past its time. PATH_SETUP:
// node and the rest from Homebrew or nvm, as a login shell would find them.
// $3: the folders that must be there after it, $4: those of them that the clone can
// still give, $5: every folder to share. Prints `missing <folder>`; one of $4 is left to SETUP_SCRIPT, without which the success does not count.
// Only `done` confirms the folder checks and marker writes finished.
export const RUN_SCRIPT = `${PATH_SETUP}
dir=$1 cmd=$2 share=$5
g=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
IFS='
'
[ ! -e "$g/wherdr-setup.pending" ] && : > "$g/wherdr-setup.failed" || exit 1
start=$(date +%s)
echo started
(cd "$dir" && sh -c "$cmd") > "$g/wherdr-setup.log" 2>&1 </dev/null; code=$?
echo "run $code $(( $(date +%s) - start ))"
if [ "$code" = 0 ]; then
  lack= wait=
  for f in $3; do [ -d "$dir/$f" ] && continue; echo "missing $f"; wait="$wait$f
"; for x in $4; do [ "$x" = "$f" ] && continue 2; done; lack=1; done
  # Made whole again: a folder it was asked for.
  still() { for f in $share; do [ "$dir/$f" -ef "$dir/$1" ] && return 1; done; [ -d "$dir/$1" ]; }
  if [ -z "$lack" ]; then
    ${RECORDED}
  fi
  if [ -n "$lack" ]; then :; elif [ -n "$wait" ]; then printf %s "$wait" > "$g/wherdr-setup.pending" || exit 1
  else mv "$g/wherdr-setup.failed" "$g/wherdr-setup" || exit 1; fi
else tail -n 20 "$g/wherdr-setup.log" | sed 's/^/out /'; fi
printf '\\ndone\\n'`
const TAIL_SCRIPT = 'tail -n 20 "$(git -C "$1" rev-parse --absolute-git-dir)/wherdr-setup.log"'

// No share list: node_modules, said nothing of in a project without the lockfile.
export const shareOf = (w: WorktreeSetup) => w.share ?? ['node_modules']
const lockOf = (w: WorktreeSetup) => w.lockfile || 'package-lock.json'
const toSay = (r: SetupResult, w: WorktreeSetup) => (w.share ? r.notShared : r.notShared.filter(x => !x.why.startsWith('no ')))

export interface SetupResult {
  reason?: SetupFallbackReason
  held?: string // why what an unfinished cleanup left must stay: the command does not run over it
  copied: string[], skipped: { path: string, why: string }[], shared: { path: string, kept: boolean, own?: true }[]
  notShared: { path: string, why: string }[], need: boolean, ran?: { code: number | null, secs: number, tail: string, missing: string[] }
  lock?: string, keep?: true, pending?: true, whole?: true, stored?: string // whole: the script ran to its end; stored: what became of the store, for the log
}

const PART = 'the clone has only some of the folders', FAILED = 'the copy failed', LOST = 'missing since the command finished', UNFINISHED = 'an unfinished cleanup left part of it'

// The first of these that a reading gives is the one said.
const REASONS: SetupFallbackReason[] = ['copy', 'unshareable', 'branch-lockfile', 'old-base', 'start-lockfile', 'lockfile', 'stale', 'missing']
const REASON: Record<string, SetupFallbackReason> = { 'store-copy-failed': 'copy', failed: 'copy', nested: 'unshareable', linked: 'unshareable', nolock: 'lockfile', differs: 'lockfile', stale: 'stale', 'branch-lockfile': 'branch-lockfile', 'old-base': 'old-base', 'start-lockfile': 'start-lockfile' }

export function setupOf(out: string, w: WorktreeSetup): SetupResult {
  const r: SetupResult = { copied: [], skipped: [], shared: [], notShared: [], need: false }
  const lock = lockOf(w)
  const WHY: Record<string, string> = { nolock: `no ${lock}`, differs: `${lock} differs from the clone's`, absent: 'not in the clone', stale: `not installed for its ${lock} in the clone`, failed: FAILED, tracked: 'tracked by git', missing: 'not in the clone', nested: 'another git repository', linked: 'behind a link in the worktree', part: PART, lost: LOST, unfinished: UNFINISHED }
  const because = (reason?: SetupFallbackReason) => { if (reason && (!r.reason || REASONS.indexOf(reason) < REASONS.indexOf(r.reason))) r.reason = reason }
  for (const line of out.split('\n')) {
    const [kind, how, ...rest] = line.trim().split(' ')
    if (kind === 'need') r.need = true
    if (kind === 'keep') r.keep = true
    if (!how) because(REASON[kind!])
    if (kind === 'pending') r.pending = true
    if (kind === 'done') r.whole = true
    if (kind === 'lock' && how) r.lock = how
    if (kind === 'copy' && how && rest.length) {
      const path = rest.join(' ')
      if (how === 'ok') r.copied.push(path)
      else if (how !== 'kept') r.skipped.push({ path, why: WHY[how] ?? how })
    }
    if (kind === 'share' && how && rest.length) {
      if (how === 'no') {
        const why = rest.at(-1)!
        r.notShared.push({ path: rest.slice(0, -1).join(' '), why: WHY[why] ?? why })
        if (why !== 'unfinished') because(REASON[why] ?? 'missing') // the worktree's doing, not the clone's
      } else r.shared.push({ path: rest.join(' '), kept: how === 'kept', ...(how === 'own' ? { own: true as const } : {}) })
    }
  }
  return r
}

export function ranOf(out: string): NonNullable<SetupResult['ran']> {
  const m = out.endsWith('\ndone') ? /^run (\d+) (\d+)$/m.exec(out) : null
  const of = (kind: string) => out.split('\n').filter(l => l.startsWith(kind)).map(l => l.slice(kind.length))
  return { code: m ? Number(m[1]) : null, secs: m ? Number(m[2]) : 0, tail: of('out ').join('\n'), missing: of('missing ') }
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
    ...(todo.length && !r.ran ? [`Not prepared: ${todo.map(x => `${x.path} (${x.why})`).join(', ')}: ${r.held ? 'look at what is in it before you reinstall' : lock === 'package-lock.json' ? 'run npm ci first' : 'set it up first'}.`] : []),
  ]
  return lines.length ? lines.join('\n') : undefined
}

// A copied file (.env) in a shared folder, or around one: it would get into the store.
const overlaps = (w: WorktreeSetup) => (w.copy ?? []).some(c => shareOf(w).some(f => `${c}/`.startsWith(`${f}/`) || `${f}/`.startsWith(`${c}/`)))
// Read again in the same start: what the first reading did stays said.
const again = (was: SetupResult, now: SetupResult): SetupResult => ({ ...now, copied: was.copied, skipped: was.skipped, shared: now.shared.map(x => (x.kept && was.shared.find(o => o.path === x.path)) || x) })
// Installs whose command needs what the clone gives, so they are not made without
// it again; and how often one failed without it, then worked with it: twice proves it.
const needsClone = new Set<string>(), misses = new Map<string, number>()
// Numbers the decisions (folders read as shared, or the command chosen instead), so that outcomes known late still count in that order.
let decisions = 0

// Removes what a cleanup cut short left of these folders, behind the guards of
// the cleanup itself. Returned: why it must stay, but for a folder that only
// could not be deleted, which the setup command may still replace.
async function discardUnfinished(deps: Pick<CoreAdminDeps, 'call'>, on: string | undefined, repo: string, worktree: string, folders: string[], secs: () => number, inUse?: () => Promise<string | undefined>): Promise<string | undefined> {
  const busy = await inUse?.()
  if (busy) return busy
  if (secs() <= 0) return 'no time was left for the cleanup'
  const out = await exec(deps, on, REBUILDABLE_REMOVE_SCRIPT, [repo, worktree, '*', ...folders], undefined, Math.min(300, secs()))
    .catch((e) => { if (outOfReach(e)) throw e; return { code: null, out: '' } })
  if (out.code === 0) return
  const kept = out.out.split('\n').filter(l => l.startsWith(REBUILDABLE_KEPT)).map(l => l.slice(REBUILDABLE_KEPT.length))
  if (out.code !== 3 || !kept.length) return 'the cleanup did not finish'
  return kept.filter(l => !l.startsWith(REBUILDABLE_CUT_SHORT)).join('; ') || undefined
}

// Runs the setup in a task's worktree. failed: why the worker may not start,
// with the command's last output (the task then waits for the user). outcome: whether
// this start shared its folders or ran the command instead, the decisions numbered in order.
// inUse: why a terminal keeps the worktree in use, asked only before a removal.
export async function prepareWorktree(deps: Pick<CoreAdminDeps, 'call'>, on: string | undefined, repo: string, worktree: string, t: Template, own?: Store, inUse?: () => Promise<string | undefined>): Promise<{ log: string, note?: string, warn?: string, failed?: string } & ({ outcome: SetupOutcome, decided: number } | { outcome?: undefined })> {
  let outcome: SetupOutcome | undefined, decided = 0, theirs: SetupFallbackReason | undefined // theirs: why the install waited for was not kept
  const w = t.worktree ?? {}, command = w.command?.trim() ? w.command : undefined, folders = shareOf(w), share = folders.join('\n')
  const store = command && share && !overlaps(w) ? own : undefined
  const made = store ? madeBy(command!, folders, lockOf(w)) : ''
  // One limit for all of it: copying, waiting for another start's install, installing, keeping it.
  const limit = command ? w.timeout ?? SETUP_TIMEOUT : '5m', until = Date.now() + durationSecs(limit) * 1000
  const left = () => (until - Date.now()) / 1000 // asked before each step on the machine
  let copy = w.copy ?? [], usual = '', waited = 0, stop = '', lacking = ''
  // Cut short (a time limit, an answer that never came), a reading says nothing sure:
  // once more, then the start stops there. Its machine out of reach: the caller's.
  const look = async (mode = usual) => {
    for (let tries = 0; tries < 2 && left() > 0; tries++) {
      const { out, code } = await exec(deps, on, SETUP_SCRIPT, [repo, worktree, lockOf(w), copy.join('\n'), share, store?.dir ?? '', made, own?.base ?? '', store?.fresh ? '1' : '', mode, own?.continues ? '1' : ''], undefined, Math.min(300, left()))
        .catch((e) => { if (outOfReach(e)) throw e; return { out: '', code: null } })
      const now = setupOf(out, w)
      if (code !== 0 || (!now.whole && command)) continue
      if (now.pending) {
        const lost = now.notShared.filter(x => x.why === LOST)
        stop = lost.length ? `${lost.map(x => x.path).join(', ')} ${LOST}` : `${now.notShared.map(x => x.path).join(', ')} could not be copied from the clone`
      }
      copy = []
      if (!outcome) decided = ++decisions
      return now
    }
    stop = left() <= 0 ? 'the time ran out while the folders were copied' : 'its folders could not be read to the end'
  }
  let r = await look() ?? setupOf('', w)
  const read = async (mode?: string) => {
    const now = await look(mode)
    if (now) r = again(r, now)
    return !!now
  }
  // What a cleanup cut short left goes first, or stays and is said; the rest is prepared as usual.
  const unfinished = () => r.notShared.filter(x => x.why === UNFINISHED)
  if (unfinished().length) {
    const held = await discardUnfinished(deps, on, repo, worktree, unfinished().map(x => x.path), left, inUse)
    if (await read() && unfinished().length) { usual = 'rest'; await read() }
    if (held && unfinished().length) {
      r.held = held
      for (const x of unfinished()) x.why += `, kept: ${held}`
    }
  }
  // The command, then what it did not make from the clone. True when every folder is there.
  const run = async () => {
    if (left() <= 0) { stop = 'no time was left for the command'; return false }
    if (!outcome) decided = ++decisions // now, not at the reading before a wait for another start's install
    const clone = r.notShared.filter(x => x.why === PART || x.why === FAILED).map(x => x.path)
    // Part of the limit is for reading its output when it runs past it.
    const ran = await exec(deps, on, RUN_SCRIPT, [worktree, command!, (w.share ?? clone).join('\n'), clone.join('\n'), share], undefined, left() - Math.min(5, left() / 5)).catch(() => ({ code: null, out: '' }))
    // A launch can run twice (a partial clone). Keep one outcome, even if a later read replaces r.
    // A retry of a failed command on folders already there did not fail to share them.
    if (r.notShared.length && /^(started|run \d+ \d+)$/m.test(ran.out)) outcome ??= theirs ?? r.reason
    r.ran = ranOf(ran.code === 0 ? ran.out : '')
    if (r.ran.code === null && ran.code !== null) {
      delete r.ran
      stop = 'the command result could not be read to the end'
      return false
    }
    if (r.ran.code === null && left() > 0) r.ran.tail = (await exec(deps, on, TAIL_SCRIPT, [worktree], undefined, left()).catch(() => ({ out: '' }))).out
    const { code, missing } = r.ran, never = missing.filter(f => !clone.includes(f))
    if (code !== 0) return false
    if (never.length) lacking = never.join(', ')
    else if (missing.length) await resume()
    return !stop && !lacking
  }
  // The command succeeded, but some folders are still to come from the clone.
  const resume = async () => {
    const now = await look()
    if (now?.need) stop = 'the clone changed meanwhile'
    if (!now || stop) return
    const given = now.shared.filter(x => !x.kept)
    r = { ...r, shared: [...r.shared, ...given], notShared: r.notShared.filter(x => !given.some(g => g.path === x.path)) }
  }
  // Taken whole, not left by an earlier try: shared, even when a failed command still has to run again.
  const shares = () => { if (!r.notShared.length && r.shared.length && r.shared.every(x => !x.kept)) outcome ??= 'shared' }
  shares()
  if (command && r.need && !r.held) {
    // With a folder there already, neither the store nor another's install is of use.
    const id = store && r.lock && !r.shared.length ? [on ?? '', store.dir, made, r.lock].join('\n') : ''
    let end: ((how: Made) => void) | undefined
    const release = (how: Made) => { end?.(how); end = undefined }
    // No await between the look at who makes it and the claim.
    while (id && r.need && !needsClone.has(id)) {
      const other = makingNow(id)
      if (!other) { if (r.keep) end = claim(id); break }
      const from = Date.now(), how = await within(other, left())
      waited += Math.round((Date.now() - from) / 1000)
      if (how && how !== 'kept' && how !== 'failed' && how !== 'unkept') theirs = how
      if (!how || (how !== 'kept' && how !== 'failed') || (how === 'kept' && !await read())) break
    }
    try {
      // Kept by another one since this one looked?
      if (end && await read() && !r.need) release('kept')
      if (stop || !r.need) { /* said below, or nothing to do */ } else if (left() <= 0) stop = `it waited ${waited} s for another task's install of the same lockfile`
      else if (end && !r.shared.length) await make(id)
      else if (!r.notShared.some(x => x.why === PART) || await read('clone')) { if (r.need) await run() }
    } finally { release('failed') }

    // Makes the whole set without the clone's part of it, and keeps it.
    async function make(id: string) {
      const part = r.notShared.some(x => x.why === PART)
      if (await run()) {
        if (r.ran!.missing.length) { needsClone.add(id); return release('unkept') }
        const out = await keep(deps, on, store!, { worktree, lock: lockOf(w), hash: r.lock!, share: folders, made }, left)
        r.stored = storedOf(out, folders, w)
        // Why the next start will not share either says more than why this one did not.
        const why = unkeptOf(out)
        if (why && (outcome !== 'copy' || why === 'space')) outcome = why
        if (out.startsWith('kept')) misses.delete(id)
        release(out.startsWith('kept') ? 'kept' : why ?? 'unkept')
      } else if (part && r.ran && r.ran.code !== null && r.ran.code !== 0) {
        // A passing fault, or it needs the clone's part. Another start may try without; this one goes on with it.
        const n = (misses.get(id) ?? 0) + 1
        misses.set(id, n)
        if (n === 1) release('failed')
        if (left() <= 0 || !await read('clear') || !r.need) return
        const ok = await run()
        if (ok && n > 1) { needsClone.add(id); release('unkept') } else if (r.ran && r.ran.code !== 0) misses.delete(id)
      }
    }
    if (r.stored?.startsWith('kept')) void sweepStores(deps, on, store!).catch(() => {})
  }
  const failed = r.ran && r.ran.code !== 0
    ? `The worktree setup command failed: \`${w.command}\` ${r.ran.code === null ? `ran past its ${limit} limit${waited ? ` (${waited} s of it waiting for another task's install)` : ''}` : `exited with code ${r.ran.code}`}. Last output:\n${r.ran.tail || '(none)'}`
    : lacking ? `The worktree setup command \`${w.command}\` did not make ${lacking}, and the clone cannot give it. Have the command make it, or take it off the folders to share`
      : stop ? `The worktree setup did not finish${left() <= 0 ? ` in its ${limit} limit` : ''}: ${stop}. Try again` : undefined
  shares()
  const note = setupNote(r, w)
  // Left partly there: said to a conversation taken up again too (warned, pmLaunch.ts).
  const warn = !r.ran && (r.held || unfinished().length) ? note : undefined
  const said = { log: setupLog(r, w), note, ...(warn ? { warn } : {}), ...(failed ? { failed } : {}) }
  return outcome ? { ...said, outcome, decided } : said
}
