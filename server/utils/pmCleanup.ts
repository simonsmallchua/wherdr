// Removes the worktree of a done task (and its local branch once merged), on
// each machine its worker ran on (it may have moved), with git worktree remove: forced only past its
// own check that nothing changed or new is in it (WORKTREE_REMOVE_SCRIPT), never rm, once every process working in it is killed. Each removal, and each worktree kept with why, goes to the task's
// log (shared/pm/cleanup.ts decides). Runs once a done task's agents have
// ended (pmAdvance.ts), on Archive, and in
// a sweep at start and every few hours for leftovers.
import { posix } from 'node:path'
import { START_HOLD_MS, exec, holdStart, runOn, worktreeBranch, type PmLaunchDeps } from './pmLaunch'
import { shareOf } from './pmDeps'
import { REBUILDABLE_REMOVE_SCRIPT } from './pmRebuildable'
import type { Release } from './pmHold'
import type { CoreInventory, CoreTerminal } from '../../shared/coreInventory'
import { contextBase, staleSnapshots } from '../../shared/pm/context'
import { CoreError } from './core'
import { homeOf } from './coreCreate'
import { LABEL, taskPaths, taskPlan, type Run, type Task } from '../../shared/pm/run'
import { taskWorker } from '../../shared/pm/attempts'
import { cloneOn, type Project } from '../../shared/pm/project'
import type { Template } from '../../shared/pm/workflow'
import { cleanupOf, cleanupRefusal, closedForRebuildableCleanup, factsRefusal, mergedCommit, parseFacts, rebuildableDue, underRoot } from '../../shared/pm/cleanup'
import { KILL_UNDER } from '../../shared/pm/procs'
import { countKilled } from './pmProcs'
import { pmDir, shortTmp } from './pmHome'

// git records a worktree by its real path: $dir, in a folder reached through a
// link (a linked home, a linked TMPDIR), is compared as that one. Only its parent
// is resolved: a task's folder that is itself a link leads to a checkout that is
// not the task's, and both scripts refuse it before anything else.
export const REAL_DIR = `up=$(cd "$(dirname "$dir")" && pwd -P) && dir=$up/$(basename "$dir") || exit 1`

// $admin: the worktree's folder in the repository's git dir, found from the
// repository (its own .git file may be gone when a removal stopped halfway).
export const ADMIN_OF = `admin=
common=$(cd "$repo" && cd "$(git rev-parse --git-common-dir)" && pwd) || exit 1
for f in "$common"/worktrees/*/gitdir; do [ "$(cat "$f" 2>/dev/null)" = "$dir/.git" ] && admin=\${f%/gitdir}; done
wt() { if [ -n "$admin" ]; then git --git-dir="$admin" --work-tree="$dir" "$@"; else git -C "$dir" "$@"; fi; }`

// Tracked files only deleted (` D`): what a removal stopped halfway leaves. Nothing
// is lost removing them (their content is in the commit), so they are no change.
const CHANGES = `grep -v '^ D ' | grep -c .`

// Prints `exists listed dirty unique` (see Facts). $4: the commit its merge step
// proved merged, whose history counts as merged (ignored when unknown here).
export const WORKTREE_PROBE_SCRIPT = `repo=$1 dir=$2 branch=$3 merged=
[ -L "$dir" ] && { echo '1 0 0 0'; exit 0; }
[ -n "$4" ] && git -C "$repo" cat-file -e "$4^{commit}" 2>/dev/null && merged=$4
e=0 l=0 d=0 refs=
if [ -d "$dir" ]; then e=1
  ${REAL_DIR}
  git -C "$repo" worktree list --porcelain | grep -qxF "worktree $dir" && l=1
  if [ $l = 1 ]; then
    ${ADMIN_OF}
    s=$(wt status --porcelain) || exit 1
    d=$(printf '%s\\n' "$s" | ${CHANGES})
    refs=$(wt rev-parse HEAD) || exit 1
  fi
fi
git -C "$repo" rev-parse -q --verify "refs/heads/$branch" >/dev/null && refs="$refs refs/heads/$branch"
u=0
if [ -n "$refs" ]; then u=$(git -C "$repo" rev-list --count $refs --not $merged --exclude="$branch" --branches --remotes) || exit 1; fi
echo "$e $l $d $u"`

// The removal's own timeout (s): a worktree of several GB takes minutes. Its size
// is measured first within DU_TIMEOUT (timeout, or gtimeout on macOS), or not
// said: with neither, never measured (an unbounded du could eat the timeout).
export const WORKTREE_REMOVE_TIMEOUT = 600
export const DU_TIMEOUT = 30

// The lock a removal puts on the worktree first, so that \`git worktree prune\`
// (here or in any start's snapshot) never forgets one a timeout stopped halfway
// whose .git file is already gone: git removes the lock last, with the rest.
export const REMOVING = 'wherdr: removing it'

// $4 = 1: the local branch goes too. $5: the temp folder's short link, which goes
// with the worktree (and its own folder in /tmp). The processes working in it go first
// (\`killed <n>\`), so none runs on in a removed folder; \`freed <KB>\` is its size.
// Then checked here, as git would: anything changed or new keeps it (exit 3);
// tracked files only deleted are what an earlier removal stopped halfway left,
// finished. Locked, git removes it only with -f -f, which this check stands for
// (ignored files go either way); one locked by someone else stays. Kept, it
// stays locked: still usable, never pruned. A branch another worktree uses stays
// (\`in use <its folder>\`, as git names it): the worktree is gone all the same.
export const WORKTREE_REMOVE_SCRIPT = `repo=$1 dir=$2 branch=$3
[ -L "$dir" ] && { echo "its folder is a link"; exit 3; }
${KILL_UNDER}
if [ -d "$dir" ]; then
  ${REAL_DIR}
  ${ADMIN_OF}
  force=
  if [ -n "$admin" ]; then
    if [ -f "$admin/locked" ]; then
      [ "$(cat "$admin/locked")" = "${REMOVING}" ] || { echo "locked: $(head -c 200 "$admin/locked")"; exit 3; }
    else git -C "$repo" worktree lock --reason "${REMOVING}" "$dir" 2>&1 || exit 1
    fi
    force='-f -f'
    s=$(wt status --porcelain) || exit 1
    n=$(printf '%s\\n' "$s" | ${CHANGES})
    [ "$n" = 0 ] || { echo "$n uncommitted change(s)"; exit 3; }
    [ -e "$dir/.git" ] || printf 'gitdir: %s\\n' "$admin" > "$dir/.git" || exit 1
  fi
  t=$(command -v timeout || command -v gtimeout) && echo "freed $("$t" ${DU_TIMEOUT} du -sk "$dir" 2>/dev/null | cut -f1)"
  git -C "$repo" worktree remove $force "$dir" 2>&1 || exit 1
fi
git -C "$repo" worktree prune 2>&1
if [ -L "$5" ]; then rm -f "$5"; case $5 in /tmp/*) rmdir "$(dirname "$5")" 2>/dev/null;; esac; fi
[ "$4" = 1 ] || exit 0
git -C "$repo" rev-parse -q --verify "refs/heads/$branch" >/dev/null || exit 0
o=$(LC_ALL=C git -C "$repo" branch -D "$branch" 2>&1) && { echo "$o"; exit 0; }
used=$(printf '%s\\n' "$o" | sed -n -e "s/.* checked out at '\\(.*\\)'.*/\\1/p" -e "s/.* used by worktree at '\\(.*\\)'.*/\\1/p")
[ -n "$used" ] || { echo "$o"; exit 1; }
echo "in use $used"`

// The context snapshots (shared/pm/context.ts) under $1, one folder per member and
// commit (with its .ok marker and a .lock while one is made), not touched for an
// hour: every use of a snapshot touches it, and one just made may not be on its
// run's record yet.
export const CONTEXT_LIST_SCRIPT = `find "$1" -mindepth 2 -maxdepth 2 \\( -type d -o -name '*.ok' \\) -mmin +60 2>/dev/null; exit 0`

// One entry ($1, two levels under the context folder $2) removed: a snapshot
// through the clone it belongs to (its .git file names it), writable again first;
// when that clone or its record is gone, or the folder was never complete, the
// folder itself (never anything outside $2). A leftover lock goes; a marker only
// when its folder is gone. A snapshot is removed under its lock (as a start takes
// it), and only when still untouched for an hour: a start may have used it since it was listed.
export const CONTEXT_REMOVE_SCRIPT = `dir=$1 base=$2
case $dir in *..*) exit 3;; esac
case $dir in "$base"/?*/?*) ;; *) exit 3;; esac
case $dir in
  *.lock) [ -n "$(find "$dir" -maxdepth 0 -mmin +60 2>/dev/null)" ] && rmdir "$dir" 2>/dev/null;;
  *.ok) [ -d "\${dir%.ok}" ] || rm -f "$dir";;
  *)
    # A lock older than 5 min is a dead start's, as the start itself counts it.
    mkdir "$dir.lock" 2>/dev/null || { [ -n "$(find "$dir.lock" -maxdepth 0 -mmin +5 2>/dev/null)" ] && rmdir "$dir.lock" 2>/dev/null && mkdir "$dir.lock" 2>/dev/null; } || exit 0
    trap 'rmdir "$dir.lock" 2>/dev/null' EXIT
    [ -n "$(find "$dir" -maxdepth 0 -mmin +60 2>/dev/null)" ] || exit 0
    chmod -R u+w "$dir" 2>/dev/null
    g=$(sed -n 's/^gitdir: //p' "$dir/.git" 2>/dev/null)
    common=\${g%/worktrees/*}
    [ -n "$g" ] && [ -d "$common" ] && git --git-dir="$common" worktree remove --force "$dir" >/dev/null 2>&1
    if [ -e "$dir" ]; then rm -rf "$dir" || exit 1; fi
    rm -f "$dir.ok"
    [ -n "$g" ] && [ -d "$common" ] && git --git-dir="$common" worktree prune >/dev/null 2>&1
    rmdir "$dir.lock" 2>/dev/null;;
esac
rmdir "$(dirname "$dir")" 2>/dev/null
exit 0`

type Deps = Omit<PmLaunchDeps, 'origin'>
const busy = new Set<string>()

// The task's cleanup, once: an unreachable machine or a git error leaves it
// for the next sweep; a reason to keep the worktree is logged once.
export async function cleanTask(deps: Deps, id: string) {
  if (busy.has(id)) return
  busy.add(id)
  try { await clean(deps, id) } finally { busy.delete(id) }
}

async function clean(deps: Deps, id: string) {
  const { store } = deps
  const { task, p, t } = await store.taskWorkflow(id)
  const kind = task && cleanupOf(task)
  if (!task || !kind || task.cleanup?.done) return
  if (!p) return
  const runs = await store.runs()
  // Its worker on each machine it ran on, the one it is on last.
  const own = runs.filter(r => r.task === task.id && r.role === 'worker')
  const ran = [...new Set(own.map(r => r.machine))].map(m => taskWorker(own.filter(r => r.machine === m), task)!)
    .sort((a, b) => a.startedAt - b.startedAt)
  const finish = async (text?: string) => {
    const fresh = (await store.task(id)) ?? task
    const out = { ...fresh, cleanup: { done: true as const } }
    return text ? store.logTask(out, 'engine', text) : store.saveTask(out)
  }
  const keep = (why: string) => store.updateTask(id, fresh =>
    cleanupOf(fresh) === kind && !fresh.cleanup?.done && fresh.run === task.run && fresh.cleanup?.skipped !== why
      ? { ...fresh, cleanup: { skipped: why } } : null, { by: 'engine', text: `worktree kept: ${why}` })
  if (!ran.length) return finish() // never started: no worktree
  const said: string[] = []
  const due = rebuildableDue(task, p.rebuildableCleanup, Date.now())
  let kept = false
  for (const run of ran) {
    const r = await removeOf(deps, task, p, t, runs, run, kind === 'worktree+branch', kept, due)
    if (!r && !kept) return
    if (!r) continue
    const at = ran.length > 1 ? `${deps.machines().find(m => m.key === run.machine)?.label ?? run.machine}: ` : ''
    if ('text' in r) { said.push(at + r.text); continue }
    if (!kept) await keep(at + r.kept)
    if (due === undefined) return
    kept = true // later machines: retained folders only, never whole worktree removal
    if (r.rebuild) await r.rebuild(at)
  }
  if (!kept) return finish(said.join('; '))
}

type Removal = { kept: string, rebuild?: (at: string) => Promise<unknown> } | { text: string }

// One machine's worktree, gone or why it stays. No result when it cannot be
// checked, or when only folder cleanup is requested and the worktree could go.
async function removeOf(deps: Deps, task: Task, p: Project, t: Template | null | undefined, runs: Run[], run: Run, merges: boolean, keptOnly: boolean, due?: number): Promise<Removal | undefined> {
  const keep = (kept: string) => ({ kept })
  if (!cloneOn(p, run.machine, '~')) return keep('wherdr knows no clone of the project on its machine (no longer allowed for the project)')
  const on = runOn(deps, run)
  const home = await homeOf(deps, on)
  if (!home) return
  const repo = cloneOn(p, run.machine, home)!
  const root = taskPaths(home, task.id, undefined, pmDir()).worktree.replace(/\/[^/]+$/, '')
  const refused = cleanupRefusal(task, runs, run.worktree, root)
  if (refused) return keep(refused)
  // Squash-merged, its commits are on no other branch: the commit its merge step proved merged covers them.
  const merged = (t && mergedCommit(taskPlan(t, task, p), task.step)) || ''
  const probe = await exec(deps, on, WORKTREE_PROBE_SCRIPT, [repo, run.worktree, run.branch, merged])
  const facts = probe.code === 0 ? parseFacts(probe.out) : undefined
  if (!facts) return
  const why = factsRefusal(facts)
  if (why) return { kept: why, rebuild: due !== undefined && facts.listed ? at => removeRebuildable(deps, task, run, repo, home, due, at) : undefined }
  if (keptOnly) return
  if (!facts.exists && facts.unique) return { text: `its worktree was already gone; its branch ${run.branch} stays` }
  // Its local branch follows Delete the task's branch after its merge.
  const branch = merges && p.deleteBranch !== false
  const r = await exec(deps, on, WORKTREE_REMOVE_SCRIPT, [repo, run.worktree, run.branch, branch ? '1' : '0', shortTmp(run.worktree)], undefined, WORKTREE_REMOVE_TIMEOUT)
  const n = Number(/^killed (\d+)$/m.exec(r.out)?.[1] ?? 0)
  if (n) countKilled(run.machine, n)
  if (r.code === 3) return keep(r.out.split('\n').pop()!)
  if (r.code !== 0) return keep(`git could not remove it: ${r.out.split('\n').pop()?.slice(0, 200) || 'timeout'}`)
  const kb = Number(/^freed (\d+)$/m.exec(r.out)?.[1] ?? 0)
  const freed = kb ? ` (${kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : `${Math.ceil(kb / 1024)} MB`} freed)` : ''
  const what = (n ? `killed ${n} process${n === 1 ? '' : 'es'} working in it, then ` : '') + (facts.exists ? `removed its worktree${freed}` : 'its worktree was already gone')
  console.log(`[pm] ${task.id}: ${what}`)
  const used = /^in use (.+)$/m.exec(r.out)?.[1]
  if (used) return { text: `${what}; its branch ${run.branch} stays, in use in ${used}` }
  return { text: branch ? `${what} and its local branch ${run.branch}` : `${what}; its branch ${run.branch} stays` }
}

const sameWorktree = (a: Run, b: Run) => a.machine === b.machine && posix.resolve(a.worktree) === posix.resolve(b.worktree)
const active = (r: Run) => r.state !== 'ended'

// Branch history includes the original checkout, a pushed branch, and planned continuations.
function holdRelatedStarts(task: Task, run: Run, runs: Run[], tasks: Task[], projects: Project[], repo: string, home: string, hold: (id: string) => boolean) {
  if (runs.some(r => r.task !== task.id && active(r) && sameWorktree(r, run))) return false
  const byTask = Map.groupBy(runs, r => r.task)
  const branchesOf = (t: Task, history: Run[]) => [t.branch, t.branchStart, t.fromBranch, ...history.map(r => r.branch)]
  const branches = new Set(branchesOf(task, byTask.get(task.id) ?? []).filter(Boolean))
  for (const other of tasks) {
    if (other.id === task.id || other.kind === 'feature') continue
    const history = byTask.get(other.id) ?? []
    if (!history.some(r => sameWorktree(r, run))) {
      const p = projects.find(p => p.key === other.project)
      const clone = p && cloneOn(p, run.machine, home)
      if (other.project !== task.project && (!clone || posix.resolve(clone) !== posix.resolve(repo))) continue
      const planned = taskPaths(home, other.id, worktreeBranch(p, other)).branch
      if (![planned, ...branchesOf(other, history)].some(b => branches.has(b))) continue
    }
    if (!closedForRebuildableCleanup(other) || history.some(active) || !hold(other.id)) return false
  }
  return true
}

const terminalRuns = (run: Run, runs: Run[]) =>
  runs.filter(r => r.machine === run.machine && (r.task === run.task || sameWorktree(r, run)))

// A shell can cd away and still belong to this task; a remote aggregate list can omit timed-out machines.
async function rebuildableTerminalRefusal(deps: Deps, on: string | undefined, run: Run, related: Run[]) {
  const unknown = 'could not check live terminals', live = 'a live terminal uses the worktree'
  const list = await deps.call<CoreInventory>('terminal.list', { all: true }, 8000).catch(() => null)
  if (!Array.isArray(list?.terminals) || (on && !list.machines?.some(m => m.name === on && m.state === 'connected'))) return unknown
  const dir = posix.resolve(run.worktree)
  const inside = (cwd?: string) => cwd?.startsWith('/') && (posix.resolve(cwd) === dir || underRoot(posix.resolve(cwd), dir))
  const ended = (state?: string) => state === 'finished' || state === 'lost'
  const addresses = new Set(related.flatMap(r => r.terminal ? [posix.basename(r.terminal)] : []))
  const ids = new Set(related.map(r => r.id))
  for (const t of list.terminals) {
    if (ended(t.state) || !(on ? t.address.startsWith(`${on}/`) : !t.address.includes('/'))) continue
    if (addresses.has(posix.basename(t.address)) || ids.has(t.labels?.[LABEL.run] ?? '') || t.labels?.[LABEL.task] === run.task
      || inside(t.cwd) || inside(t.foreground?.cwd)) return t.state ? live : unknown
  }
  if (!on) return
  const states = await Promise.all([...addresses].map(terminal =>
    deps.call<CoreTerminal>('terminal.get', { terminal: `${on}/${terminal}` }, 8000).then(
      t => t?.state, e => e instanceof CoreError && e.kind === 'not_found' ? 'finished' : undefined)))
  return states.some(s => !s) ? unknown : states.some(s => !ended(s)) ? live : undefined
}

async function removeRebuildable(deps: Deps, task: Task, run: Run, repo: string, home: string, finished: number, at: string) {
  const { store } = deps
  const holds: Release[] = []
  const hold = (id: string) => (['worker', 'reviewer'] as const).every(role => {
    const release = holdStart(id, role, 'rebuildable folder cleanup')
    if (release) holds.push(release)
    return !!release
  })
  try {
    const until = Date.now() + START_HOLD_MS
    if (!hold(task.id)) return
    const on = runOn(deps, run)
    const checked = terminalRuns(run, await store.runs())
    const refusal = await rebuildableTerminalRefusal(deps, on, run, checked)
    // Read after the remote check: a continuation, a reopen or a settings edit can race it.
    const [projects, tasks, runs, workflow] = await store.readWorkflowSnapshot(read =>
      Promise.all([read.projects(), read.tasks(), read.runs(), read.workflow(task.project)]))
    const p = projects.find(p => p.key === task.project)
    const due = (fresh: Task) => fresh.project === task.project && fresh.run === task.run
      && rebuildableDue(fresh, p?.rebuildableCleanup, Date.now()) === finished
    const fresh = tasks.find(t => t.id === task.id)
    if (!fresh || !p || !workflow || !due(fresh) || cloneOn(p, run.machine, home) !== repo) return
    const current = taskWorker(runs.filter(r => r.machine === run.machine), fresh)
    if (current?.id !== run.id || current.worktree !== run.worktree || current.branch !== run.branch
      || runs.some(r => r.task === task.id && (active(r) || r.startedAt > finished))) return

    const prefix = 'Rebuildable folders kept: '
    const log = (lines: string[]) => store.updateTask(task.id, t => {
      if (!due(t)) return null
      const texts = new Set(lines.map(line => (at + line).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300)))
      const entries = [...texts].filter(text => !t.log?.some(e => e.at >= finished && e.by === 'engine' && e.text === text))
        .map(text => ({ at: Date.now(), by: 'engine', text }))
      return entries.length ? { ...t, log: [...(t.log ?? []), ...entries].slice(-200) } : null
    })
    if (!holdRelatedStarts(fresh, run, runs, tasks, projects, repo, home, hold)) return log([prefix + 'another task uses the branch or worktree'])
    if (refusal) return log([prefix + refusal])
    if (terminalRuns(run, runs).some(r => !checked.some(c => c.id === r.id && c.terminal === r.terminal)))
      return log([prefix + 'could not check live terminals'])

    const folders = shareOf(workflow.worktree ?? {})
    // Leave time for the machine.exec reply before the oldest start hold expires.
    const timeout = Math.min(WORKTREE_REMOVE_TIMEOUT, Math.floor((until - Date.now()) / 1000) - 15)
    if (!folders.length || timeout <= 0 || holds.some(release => release.lost())) return
    const result = await exec(deps, on, REBUILDABLE_REMOVE_SCRIPT, [repo, run.worktree, ...folders], undefined, timeout)
      .catch(() => ({ code: null, out: '' }))
    const lines = result.out.split('\n').filter(Boolean)
    if (result.code !== 0 && !lines.some(line => line.startsWith(prefix))) lines.push(prefix + 'cleanup was interrupted')
    if (lines.length) await log(lines)
  } finally { for (const release of holds) release() }
}

// Context snapshots no unfinished task's latest worker or reviewer reads any more,
// on each machine a run got some on (an unreachable one waits for the next sweep).
async function sweepContext(deps: Deps) {
  const [tasks, runs] = [await deps.store.tasks(), await deps.store.runs()]
  for (const machine of new Set(runs.filter(r => r.context?.length).map(r => r.machine))) {
    try {
      const on = runOn(deps, { machine }), home = await homeOf(deps, on)
      if (!home) continue
      const base = contextBase(home, pmDir())
      const listed = await exec(deps, on, CONTEXT_LIST_SCRIPT, [base])
      if (listed.code !== 0) continue
      for (const dir of staleSnapshots(listed.out.split('\n').filter(Boolean), base, machine, tasks, runs)) {
        const r = await exec(deps, on, CONTEXT_REMOVE_SCRIPT, [dir, base])
        if (r.code !== 0) console.warn(`[pm] context snapshot ${dir} stays: ${r.out.split('\n').pop()?.slice(0, 200) || 'timeout'}`)
      }
    } catch { /* the next sweep tries again */ }
  }
}

// Leftovers: every done or archived task whose worktree was not removed yet,
// then the context snapshots nothing needs.
export async function sweepWorktrees(deps: Deps) {
  if (!(await deps.store.enabled())) return
  for (const t of await deps.store.tasks())
    if (cleanupOf(t) && !t.cleanup?.done) await cleanTask(deps, t.id).catch(() => {})
  await sweepContext(deps)
}
