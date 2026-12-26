// Starts a task's worker through herdr-core, on its project's machine: a git
// worktree, the instructions file, then a terminal labelled wherdr.* running
// the agent with its model pinned, DISABLE_AUTOUPDATER=1 and its temp files in
// the worktree (agentEnv). Nothing is ever
// started twice blindly: the run is saved before the terminal, and a restart
// finds it again by its labels (reconcileRuns).
import { Holds } from './pmHold'
import { projectPlace } from '../../shared/pm/places'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { CoreError } from './core'
import { HerdrError } from './herdr'
import { PATH_SETUP, coreCaps, homeOf, kindsOf, launchFailure, machineOn, noTemporary, type CoreAdminDeps } from './coreCreate'
import { agyModelCheck } from './agyLaunch'
import { CLAUDE_HOOK, ID, idArg, resumable, withResume } from '../../shared/pm/programResume'
import { resumeText } from '../../shared/pm/recovery'
import { movingRefusal } from '../../shared/pm/move'
import type { PmStore } from './pmStore'
import { noteBack } from './pmStall'
import { actAgain, initialState, onEvent } from '../../shared/pm/steps'
import { doneSection, runFiles } from '../../shared/pm/advance'
import { isPublic } from '../../shared/pm/visibility'
import { cloneOn, taskMachine } from '../../shared/pm/project'
import { ensureVisibility, readLeakCheck } from './pmVisibility'
import { prepareWorktree } from './pmDeps'
import { storeDir } from './pmInstalls'
import { ensureReady } from './pmReady'
import { startingOn } from './pmMemory'
import { besideAttempt } from './pmPlace'
import { ATTEMPT_THERE } from '../../shared/pm/placement'
import type { Weight } from '../../shared/pm/weight'
import { refreshGit } from './pmFolder'
import { fileConflict, filesSection, pastAgents } from '../../shared/pm/files'
import { branchFor } from '../../shared/pm/branchName'
import { showIds, shownKey, shownTaskId } from '../../shared/pm/projectKey'
import { namedAgents } from './settings'
import { agentsMissing } from '../../shared/pm/namedAgents'
import { LABEL, TMP_DIR, WS_FILES_SCRIPT, parseWsFiles, wsFilesSection, agentEnv, agentLine, isAuthFailure, instructionsText, shotStep, startBase, taskPlan, workflowBaseNote, missingBaseNote, startMissing, reconcile, runLabels, sameAgent, taskPaths, tmpDirs, tmpRefusal, taskAgents, workerPlan, type LabelledTerminal, type Run, type Task } from '../../shared/pm/run'
import { attemptOfRun, ownLast, racingRefusal, taskWorker, withAttempt, type AttemptKey } from '../../shared/pm/attempts'
import { checkAttemptBranch, inAttemptWorktree } from './pmAttempts'
import { attemptTerminal, ignoreAttemptEvent } from './pmAttemptWaits'
import { isOpen, type Incident, type Recovery } from '../../shared/pm/incident'
import { recordGone, type CoreList } from './pmIncidents'
import { interruptTask } from './pmRecovery'
import { pmDir, shortTmp } from './pmHome'
import { INSTRUCTIONS_CAP, repoPath, workspaceInstructions, workspaceOf, workspaceSkills } from '../../shared/pm/workspace'
import { contextArgs, contextLine, contextMembers, contextRoot, contextSection, taskContext, type ContextFolder } from '../../shared/pm/context'
import type { Template } from '../../shared/pm/workflow'
import type { Project } from '../../shared/pm/project'

// Reuses the worktree of an earlier attempt; else a new branch from the base,
// origin's as fetched now when origin has it (a local one may be stale: a
// chained task needs the task merged before it; and with no local one, git
// would check out a new local base branch instead of the task's), not
// tracking it: the agent's git status must not read as being on the base. Records where the
// branch started (its fork from the base), once: verify counts only the
// commits made on it since. $5: where a new branch starts instead (origin/<branch>
// of a task that continues one); a local branch of that name that it is ahead of
// is moved up to it (a stale local copy would not push), one with commits of its
// own is kept. A branch taken over (moved up or kept) starts at its fork from the base, and its tip
// then is recorded (branch.<b>.wherdrtaken): the commits it had ahead are the task's.
// $6 set: the base is the workspace's. Not fetched yet, it is fetched (a
// single-branch clone, a new branch); missing on origin (asked, or no origin)
// and locally, the repository's current branch instead, said on a line
// `wherdr-base-missing <it>`. Origin unreachable: kept, the worktree fails and the task waits.
export const WORKTREE_SCRIPT = `repo=$1 dir=$2 branch=$3 base=$4
[ -e "$dir/.git" ] && exit 0
has() { git -C "$repo" rev-parse -q --verify "$1" >/dev/null; }
if [ -n "$6" ] && [ -n "$base" ] && ! has "refs/remotes/origin/$base"; then
  git -C "$repo" fetch -q origin "+refs/heads/$base:refs/remotes/origin/$base" 2>/dev/null
  if ! has "refs/remotes/origin/$base" && ! has "refs/heads/$base"; then
    if git -C "$repo" remote get-url origin >/dev/null 2>&1; then git -C "$repo" ls-remote --exit-code origin "refs/heads/$base" >/dev/null 2>&1; gone=$?; else gone=2; fi
    if [ "$gone" = 2 ]; then base=$(git -C "$repo" symbolic-ref -q --short HEAD); echo "wherdr-base-missing $base"; fi
  fi
fi
mkdir -p "$(dirname "$dir")" || exit 1
from=$base
if [ -n "$base" ] && git -C "$repo" rev-parse -q --verify "refs/remotes/origin/$base" >/dev/null; then
  git -C "$repo" fetch -q origin "$base" 2>/dev/null; from=origin/$base; fi
tgt=$from; [ -z "$5" ] || from=$5
if [ -n "$5" ] && git -C "$repo" merge-base --is-ancestor "refs/heads/$branch" "$5" 2>/dev/null; then
  git -C "$repo" worktree add --no-track -B "$branch" "$dir" "$5" 2>&1 && base=HEAD
elif git -C "$repo" rev-parse -q --verify "refs/heads/$branch" >/dev/null; then git -C "$repo" worktree add "$dir" "$branch" 2>&1
else git -C "$repo" worktree add --no-track -b "$branch" "$dir" \${from:+"$from"} 2>&1 && base=HEAD; fi || exit 1
if [ -n "$5" ] && [ -n "$tgt" ]; then base=$tgt
  git -C "$repo" config "branch.$branch.wherdrtaken" >/dev/null || git -C "$repo" config "branch.$branch.wherdrtaken" "$(git -C "$dir" rev-parse HEAD)"; fi
k="branch.$branch.wherdrstart"
[ -z "$base" ] || git -C "$repo" config "$k" >/dev/null || git -C "$repo" config "$k" "$(git -C "$dir" merge-base HEAD "$base")"`
// The agents' temp folder in the worktree ($2 under $1), ignored through the
// repository's info/exclude (shared by its worktrees), and its short link $3
// (shortTmp) in a folder only this user can enter; prints the KB free in /tmp.
export const TMP_SCRIPT = `dir=$1 name=$2 link=$3
mkdir -p "$dir/$name" || exit 1
own=$(dirname "$link")
mkdir -p "$own" && [ ! -L "$own" ] && [ -O "$own" ] && chmod 700 "$own" || exit 1
if [ "$(readlink "$link")" != "$dir/$name" ]; then rm -f "$link" && ln -s "$dir/$name" "$link" || exit 1; fi
x=$(git -C "$dir" rev-parse --git-path info/exclude) || exit 1
case $x in /*) ;; *) x=$dir/$x;; esac
if ! grep -qxF "/$name/" "$x" 2>/dev/null; then
  mkdir -p "$(dirname "$x")" || exit 1
  [ -s "$x" ] && [ -n "$(tail -c1 "$x")" ] && echo >> "$x"
  printf '/%s/\\n' "$name" >> "$x" || exit 1
fi
df -Pk /tmp | awk 'NR==2 {print $4}'`
// The workspace root's skills ($2, its .claude/skills) in a member task's
// worktree ($1): a link per skill (a folder with a SKILL.md) at
// .claude/skills/<name>, ignored through the repository's info/exclude, so
// nothing reaches its commits and an edit at the root is read at once. A name
// the worktree already has is its own and stays (said `own <name>`); a link
// whose skill left the root goes, and with $3 = off (turned off) every link
// to the root goes, nothing linked. Prints `linked <name>` for each linked one.
export const SKILLS_SCRIPT = `dir=$1 src=$2 d=$1/.claude/skills
for l in "$d"/*; do [ -L "$l" ] && { [ "$3" = off ] || [ ! -e "$l" ]; } && case $(readlink "$l") in "$src"/*) rm -f "$l";; esac; done
[ "$3" != off ] && [ -d "$src" ] || exit 0
x=$(git -C "$dir" rev-parse --git-path info/exclude) || exit 1
case $x in /*) ;; *) x=$dir/$x;; esac
for s in "$src"/*/; do
  s=\${s%/}; n=\${s##*/}
  [ -f "$s/SKILL.md" ] || continue
  if [ -L "$d/$n" ] && [ "$(readlink "$d/$n")" = "$s" ]; then echo "linked $n"; continue; fi
  if [ -e "$d/$n" ] || [ -L "$d/$n" ]; then echo "own $n"; continue; fi
  mkdir -p "$d" && ln -s "$s" "$d/$n" || exit 1
  if ! grep -qxF "/.claude/skills/$n" "$x" 2>/dev/null; then
    mkdir -p "$(dirname "$x")" || exit 1
    [ -s "$x" ] && [ -n "$(tail -c1 "$x")" ] && echo >> "$x"
    printf '/.claude/skills/%s\\n' "$n" >> "$x" || exit 1
  fi
  echo "linked $n"
done`
// Links the workspace root's skills into a member task's worktree (before each
// worker or reviewer start): the log line to keep, if any. home: read when the root needs it.
export async function linkSkills(deps: Pick<CoreAdminDeps, 'call'>, store: PmStore, on: string | undefined, p: Project, machine: string, worktree: string, home?: string) {
  if (!p.workspace) return ''
  const list = await store.projects(), at = workspaceSkills(p, list, machine, '~')
  if (!at) return ''
  const src = at.dir.startsWith('~/') ? workspaceSkills(p, list, machine, home ?? await homeOf(deps, on))!.dir : at.dir
  const r = await exec(deps, on, SKILLS_SCRIPT, [worktree, src, ...(at.off ? ['off'] : [])]).catch((e: Error) => ({ code: 1, out: e.message }))
  if (r.code !== 0) return `Workspace skills: could not link them (${r.out.split('\n').pop() || 'failed'})`
  const of = (k: string) => r.out.split('\n').filter(l => l.startsWith(`${k} `)).map(l => l.slice(k.length + 1))
  const linked = of('linked'), own = of('own')
  return linked.length || own.length ? `Workspace skills: ${linked.join(', ') || 'none'}${own.length ? ` (the project's own kept: ${own.join(', ')})` : ''}` : ''
}
// A branch to continue, fetched now. Exits 2 only when the remote answers and no
// longer has it; any other failure (remote unreachable…) is not that.
export const FETCH_BRANCH_SCRIPT = `git -C "$1" ls-remote -q --exit-code origin "refs/heads/$2" >/dev/null 2>&1; c=$?
[ $c = 2 ] && exit 2; [ $c = 0 ] || { echo "origin unreachable (git ls-remote exit $c)"; exit 1; }
git -C "$1" fetch -q origin "+refs/heads/$2:refs/remotes/origin/$2" 2>&1 || exit 1`
// The branch a task type starts from (TaskType.start), at the task's first
// start: fetched from origin, or the local one when there is no origin. Prints
// its full ref (a tag of the same name is never taken for it); exits 2 when it
// is not there (the remote answers without it, or no local one).
export const START_BRANCH_SCRIPT = `if ! git -C "$1" remote get-url origin >/dev/null 2>&1; then git -C "$1" rev-parse -q --verify "refs/heads/$2" >/dev/null || exit 2; echo "refs/heads/$2"; exit 0; fi
${FETCH_BRANCH_SCRIPT}
echo "refs/remotes/origin/$2"`
// A read-only snapshot of a member's base branch for context folders ($1 its
// clone, $2 the folder of its snapshots, $3 the base branch; '' the repository's
// default, $4 a commit it pinned at an earlier start, or ''). A pinned commit is
// used as is (`pinned`), fetched from origin by its id when the clone lacks it: a
// task stays at its first start's commits, and one that is gone exits 5 (never
// the base's commit instead). Else origin's branch is fetched when the clone has an origin; a failed
// fetch is not hidden (the branch the clone has is used, said `not-fetched`), nor
// is a clone without origin (`local`). The commit becomes a detached worktree at
// $2/<sha>, read-only, complete only once $2/<sha>.ok exists: it is built under a
// lock ($2/<sha>.lock, one creator at a time, a stale one broken after 5 minutes),
// and a folder without the marker (a creator that died) is removed and built again.
// A snapshot is reused only when intact: at its commit, no change (git status
// clean) and nothing writable; else it is built again and the output says
// `changed`, which the task's log shows.
// Every use touches the folder and the marker: the sweep removes a snapshot not
// used for an hour. Prints `<commit> fetched|not-fetched|local|pinned`; exits 4 when the
// branch is nowhere or is no branch name.
export const CONTEXT_SCRIPT = `clone=$1 root=$2 base=$3 sha=
git -C "$clone" rev-parse --git-dir >/dev/null 2>&1 || { echo "no git repository at $clone"; exit 3; }
[ -n "$root" ] || exit 1
case $4 in *[!0-9a-f]*) ;; ?*)
  git -C "$clone" cat-file -e "$4^{commit}" 2>/dev/null || git -C "$clone" fetch -q origin "$4" 2>/dev/null
  git -C "$clone" cat-file -e "$4^{commit}" 2>/dev/null || { echo "commit $(printf %.7s "$4") pinned at the task's first start is gone"; exit 5; }
  sha=$4 how=pinned;;
esac
if [ -z "$sha" ]; then
if [ -n "$base" ]; then
  case $base in -*|@*) echo "no branch $base"; exit 4;; esac
  git check-ref-format --branch "$base" >/dev/null 2>&1 || { echo "no branch $base"; exit 4; }
fi
how=local
if git -C "$clone" remote get-url origin >/dev/null 2>&1; then
  # Tried 3 times: starts fetching into one clone together lose the race for its refs.
  how=not-fetched
  for t in 1 2 3; do
    if [ -n "$base" ]; then git -C "$clone" fetch -q origin -- "$base" 2>/dev/null; else git -C "$clone" fetch -q origin 2>/dev/null; fi && { how=fetched; break; }
    [ $t = 3 ] || sleep 1
  done
fi
if [ -n "$base" ]; then
  ref=
  for c in "refs/remotes/origin/$base" "refs/heads/$base"; do
    git -C "$clone" rev-parse -q --verify "$c^{commit}" >/dev/null && { ref=$c; break; }
  done
  [ -n "$ref" ] || { echo "no branch $base"; exit 4; }
else
  ref=refs/remotes/origin/HEAD
  git -C "$clone" rev-parse -q --verify "$ref^{commit}" >/dev/null 2>&1 || ref=HEAD
fi
sha=$(git -C "$clone" rev-parse "$ref^{commit}") || exit 1
fi
case $sha in ''|*[!0-9a-f]*) exit 1;; esac
dir=$root/$sha lock=$root/$sha.lock
mkdir -p "$root" || exit 1
changed=
used() { touch "$dir" "$dir.ok" 2>/dev/null; echo "$sha $how$changed"; }
intact() {
  [ -f "$dir.ok" ] && [ -e "$dir/.git" ] || return 1
  [ "$(git -C "$dir" rev-parse HEAD 2>/dev/null)" = "$sha" ] || { changed=' changed'; return 1; }
  st=$(git -C "$dir" status --porcelain --untracked-files=all 2>/dev/null) && [ -z "$st" ] || { changed=' changed'; return 1; }
  [ -z "$(find "$dir" -path "$dir/.git" -prune -o ! -type l -perm -u+w -print 2>/dev/null | head -n 1)" ] || { changed=' changed'; return 1; }
}
if intact; then used; exit 0; fi
n=0
until mkdir "$lock" 2>/dev/null; do
  [ -n "$(find "$lock" -maxdepth 0 -mmin +5 2>/dev/null)" ] && { rmdir "$lock" 2>/dev/null; continue; }
  n=$((n + 1))
  [ $n -le 60 ] || { echo "the snapshot of $sha stays locked by another start"; exit 1; }
  sleep 1
done
state=
trap 'if [ "$state" = building ]; then chmod -R u+w "$dir" 2>/dev/null; git -C "$clone" worktree remove --force "$dir" >/dev/null 2>&1; rm -rf "$dir" "$dir.ok"; git -C "$clone" worktree prune >/dev/null 2>&1; fi; rmdir "$lock" 2>/dev/null' EXIT
trap 'exit 1' HUP INT TERM
if intact; then used; exit 0; fi
state=building
if [ -e "$dir" ] || [ -e "$dir.ok" ]; then
  chmod -R u+w "$dir" 2>/dev/null
  git -C "$clone" worktree remove --force "$dir" >/dev/null 2>&1
  rm -rf "$dir" "$dir.ok"
fi
git -C "$clone" worktree prune >/dev/null 2>&1
git -C "$clone" -c core.hooksPath=/dev/null worktree add -q --detach "$dir" "$sha" 2>&1 || exit 1
chmod -R a-w "$dir" || exit 1
: > "$dir.ok" || exit 1
state=
used`

// The task's worker terminal exists (a launch that timed out is not confirmed until
// reconciliation finds it).
export const launched = async (store: PmStore, t: Task) => t.state === 'working' && !!t.run && !!(await store.runs()).find(r => r.id === t.run)?.terminal

export const WRITE_SCRIPT = 'mkdir -p "$(dirname "$1")" && cat > "$1"'
// The same, only when the file is missing: an agent's own file is never overwritten.
// An existing file still reads its input, so the writer never hits a closed pipe.
export const CREATE_SCRIPT = `if [ -e "$1" ]; then cat > /dev/null; else ${WRITE_SCRIPT}; fi`
// Makes the temp folder: why the agent may not start, or undefined.
export async function prepareTmp(deps: Pick<CoreAdminDeps, 'call'>, on: string | undefined, worktree: string) {
  const r = await exec(deps, on, TMP_SCRIPT, [worktree, TMP_DIR, shortTmp(worktree)])
  const why = r.code !== 0 ? `Could not make the agents' temp folder ${TMP_DIR} in the worktree, or its link ${shortTmp(worktree)}` : tmpRefusal(r.out)
  if (why) console.warn(`[pm] ${worktree}: ${why}`)
  return why
}
const NOT_FOUND = '127' // the shell found no such program: starting again cannot help

// The line a task's agent terminal runs: the PATH set up, agy's model checked first, then `start` (agentLine).
export const taskAgentLine = (agent: { program: string, model: string }, start: string) => `${PATH_SETUP}; ${agent.program === 'agy' ? agyModelCheck(agent.model) : ''}${start}`

export const EXEC_TIMEOUT_SECS = 60
export async function exec(deps: Pick<CoreAdminDeps, 'call'>, on: string | undefined, script: string, args: string[], input?: string, timeout = EXEC_TIMEOUT_SECS) {
  const r = await deps.call<{ code: number | null, stdout: string, stderr?: string, timed_out?: boolean }>('machine.exec', {
    argv: ['sh', '-c', script, 'sh', ...args], ...(on ? { on } : {}), timeout,
    ...(input !== undefined ? { input: Buffer.from(input).toString('base64') } : {}),
  }, (timeout + 10) * 1000)
  const text = (b?: string) => Buffer.from(b || '', 'base64').toString('utf8').trim()
  return { code: r.timed_out ? null : r.code, out: text(r.stdout), err: text(r.stderr), ...(r.timed_out ? { timedOut: true } : {}) }
}

// The same, each command run there with this env too.
export const withEnv = <D extends Pick<CoreAdminDeps, 'call'>>(deps: D, env: Record<string, string>): D => ({
  ...deps,
  call: (method: string, params: Record<string, unknown>, timeout: number) => deps.call(method, method === 'machine.exec' ? { ...params, argv: ['env', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), ...params.argv as string[]] } : params, timeout),
})

// A member task's workspace instructions files, read again at each use (a
// worker's start or step, each review round), so an edit reaches the next one.
// What they gave is kept on the task (Task.wsFiles), a change logged once with
// its missing or cut files. worker: the worker gets them (wsFiles.worker
// records what it got); changed: they differ from what it got last.
export async function workspaceFiles(deps: PmLaunchDeps, task: Task, p: Project, worker = false) {
  const src = workspaceInstructions(p, await deps.store.projects())
  let r: ReturnType<typeof parseWsFiles> = { files: [], log: [] }
  if (src) {
    try {
      const out = await exec(deps, machineOn(deps, src.machine).on, WS_FILES_SCRIPT, [src.root, String(INSTRUCTIONS_CAP * 4 + 1), ...src.paths])
      r = out.code === 0 ? parseWsFiles(out.out, INSTRUCTIONS_CAP, src.first) : { files: [], log: ['Workspace instructions: could not read them at the workspace\'s root'] }
    } catch (e) { r.log.push(`Workspace instructions: not read (${(e as Error).message})`) }
  }
  const lines = wsFilesSection(r.files), names = r.files.map(f => f.path), was = task.wsFiles
  const hash = r.files.length || r.log.length ? createHash('sha1').update(JSON.stringify(r)).digest('hex').slice(0, 16) : ''
  const changed = worker && hash !== (was?.worker ?? '')
  if (hash === (was?.hash ?? '') && !changed) return { lines, task, changed }
  const { wsFiles: _old, ...rest } = task
  const kept = { names, hash, ...(worker ? (hash ? { worker: hash } : {}) : was?.worker ? { worker: was.worker } : {}) }
  const next = { ...rest, ...(hash || kept.worker ? { wsFiles: kept } : {}) }
  if (hash === (was?.hash ?? '')) return { lines, task: await deps.store.saveTask(next), changed }
  const said = [names.length ? `Workspace instructions: ${names.join(', ')}` : 'Workspace instructions: none', ...r.log].join('; ')
  return { lines, task: await deps.store.logTask(next, 'engine', said), changed }
}

// The read-only context folders of a run (context.ts) on its machine: for each
// member the task's setting names, a snapshot of its base branch. A member that
// cannot give one (no clone on that machine, no such branch…) is skipped, never
// a reason not to start. Says what it got in the task's log, once per start.
// pinned: the folders of the task's previous run, whose commits it keeps.
export async function contextFolders(deps: PmLaunchDeps, task: Task, p: Project, t: Template | null, machine: string, pinned: ContextFolder[] = []) {
  const spec = taskContext(t, task)
  if (!spec || (Array.isArray(spec) && !spec.length)) return { task, folders: [] as ContextFolder[], lines: [] as string[] }
  const list = await deps.store.projects()
  const { members, skipped } = contextMembers(spec, p, list)
  const folders: ContextFolder[] = []
  try {
    const { on, m: { label } } = machineOn(deps, machine)
    const home = await homeOf(deps, on)
    const ws = workspaceOf(p, list)
    await Promise.all(members.map(async (m, i) => {
      const clone = home && cloneOn(m, machine, home)
      if (!clone) return void skipped.push({ key: shownKey(m), why: `no clone on ${label}` })
      const root = contextRoot(home, pmDir(), m.key)
      const pin = pinned.find(f => f.member === shownKey(m))
      const r = await exec(deps, on, CONTEXT_SCRIPT, contextArgs(clone, root, m.base ?? '', pin?.sha), undefined, 120).catch((e: Error) => ({ code: 1, out: e.message, err: '' }))
      const [sha = '', said, changed] = r.code === 0 ? r.out.split('\n').pop()!.split(' ') : []
      const how = said === 'pinned' ? pin?.how : said
      if (!/^[0-9a-f]{40}$/.test(sha)) return void skipped.push({ key: shownKey(m), why: r.out.split('\n').pop()?.slice(0, 200) || 'timeout' })
      folders[i] = { member: shownKey(m), repo: ws ? repoPath(m, ws) : m.path, sha, dir: `${root}/${sha}`, ...(how === 'not-fetched' || how === 'local' ? { how } : {}), ...(changed ? { changed: true as const } : {}) }
    }))
  } catch (e) {
    skipped.push(...members.map(m => ({ key: shownKey(m), why: (e as Error).message })))
  }
  const got = folders.filter(Boolean)
  return { task: await deps.store.logTask(task, 'engine', contextLine(got, skipped)), folders: got, lines: contextSection(got) }
}

// origin: the address the user reached wherdr at (the start request's).
export interface PmLaunchDeps extends CoreAdminDeps { store: PmStore, origin?: string }

// Where an agent reaches wherdr: on wherdr's own machine, loopback; elsewhere,
// the app's address (APP_URL), else the one the user started the task from.
export function wherdrBase(machine: string, origin = '', appUrl = process.env.APP_URL || '', port = process.env.NITRO_PORT || process.env.PORT || '3000') {
  if (!machine) return `http://127.0.0.1:${port}`
  return (appUrl || origin).replace(/\/+$/, '')
}

// The herdr-core target of the machine a run is on (undefined: the wherdr
// host). Everything done for a started task goes there, never to the project's
// machine. Throws when that machine is unknown or unreachable, or its name now a temporary one's.
export function runOn(deps: Pick<CoreAdminDeps, 'machines'>, run: Pick<Run, 'machine'>) {
  noTemporary(deps, [run.machine])
  return machineOn(deps, run.machine).on
}

// The task and role of each agent being started now: a second start of the
// same one, from anywhere (user, coordinator, the engine's chain, a held start,
// a revive), is refused while the first runs, never run beside it; a start
// hung past 10 minutes no longer holds it (pmHold.ts).
const starting = new Holds('start of', 10 * 60_000)
export async function oneStart<T>(task: string, role: Run['role'], fn: () => Promise<T>): Promise<T> {
  const release = starting.take(`${task} ${role}`, `the ${role}'s start`)
  if (!release) throw new HerdrError('busy', `The ${role} of ${task} is already starting`)
  try { return await fn() } finally { release() }
}

// A worker run of the task whose terminal still runs: a new one would share its worktree.
async function liveWorker(deps: PmLaunchDeps, id: string, variant?: AttemptKey) {
  for (const r of (await deps.store.runs()).filter(x => x.task === id && x.role === 'worker' && x.variant === variant && x.state !== 'ended' && x.terminal)) {
    const st = await deps.call<{ state?: string }>('terminal.get', { terminal: r.terminal }, 3000).catch(() => null)
    if (st && st.state !== 'finished') return r
  }
}

// Tasks that only wait for their merge (past their work and review), from each
// one's plan: their files no longer hold others (shared/pm/files.ts).
export async function mergingOf(store: Pick<PmStore, 'readWorkflowSnapshot'>): Promise<(t: Task) => boolean> {
  const { projects, flows, types } = await store.readWorkflowSnapshot(async (read) => {
    const projects = await read.projects()
    const [flows, tasks] = await Promise.all([Promise.all(projects.map(async p => [p.key, await read.workflow(p.key).catch(() => null)] as const)), read.tasks()])
    return { projects, flows: new Map(flows), types: new Map(tasks.map(t => [t.id, t.type])) }
  })
  return (t) => {
    const flow = flows.get(t.project)
    const type = types.get(t.id) ?? t.type
    return !!flow && !!t.step && pastAgents(taskPlan(flow, type === t.type ? t : { ...t, type }, projects.find(p => p.key === t.project)), t.step.at)
  }
}

// The tasks and which of them only wait for their merge, of one moment: a step's place is read in its own plan.
export const filesNow = (store: Pick<PmStore, 'settled'>) => store.settled(async read =>
  ({ tasks: await read.tasks(), merging: await mergingOf({ readWorkflowSnapshot: fn => fn(read) }) }))

// Says once in the project's log that its tasks take their base from the workflow.
export async function noteWorkflowBase(store: PmStore, key: string, base: string) {
  const text = workflowBaseNote(base)
  if (!(await store.projectLog(key)).some(e => e.text === text)) await store.logProject(key, { by: 'engine', text })
}

const wait = (store: PmStore, task: Task, reason: string, waitKind?: Task['waitKind']) => store.saveTask({ ...task, state: 'waiting', waiting: reason, waitKind, held: undefined, sameFiles: undefined, machineWait: undefined, startWait: undefined })

// Its machine out of reach: herdr-core's inventory, or an answer of herdr-core midway.
// A terminal.run whose answer never came: the agent may have started all the same.
export const unconfirmed = (e: unknown) => e instanceof CoreError && ['timeout', 'disconnected', 'protocol'].includes(e.kind)
export const outOfReach = (e: unknown) => (e instanceof HerdrError && (e.code === 'unreachable' || e.code === 'offline')) || (e instanceof CoreError && (e as { kind?: string }).kind === 'unreachable')

// The engine's first start of a task, its machine out of reach (found offline,
// or gone midway): never a failure for the user. An open offline incident on
// that machine takes it (in its tasks, the task recovering: resumeInterrupted
// starts it once the machine is back); else it is to do again, held like a start
// that waits for room (startHeld, startChained start it once a machine that fits is back).
async function machineHold(deps: PmLaunchDeps, task: Task, machine: string, now = Date.now()): Promise<Task> {
  const label = deps.machines().find(m => m.key === machine)?.label ?? machine
  const tasks = await deps.store.tasks()
  const i = (await deps.store.incidents()).filter(x => x.machine === machine && x.cause === 'offline' && isOpen(x, tasks)).at(-1)
  const base = { ...task, waitKind: undefined, sameFiles: undefined, held: undefined, machineWait: undefined, startWait: undefined }
  if (!i) return deps.store.saveTask({ ...base, state: 'todo', waiting: undefined, held: `Waits for ${label} (unreachable)`, machineWait: machine })
  await deps.store.linkIncident(i.id, task.id)
  const recovery: Recovery = { incident: i.id, cause: 'offline', machine, label, ...(task.run ? { run: task.run } : {}), at: now, n: 1, waits: true }
  return deps.store.saveTask({ ...base, state: 'waiting', waiting: `Waits for ${label} (unreachable, incident ${i.id}): wherdr starts it once it is back`, recovery })
}

// Starts the worker of a task to do (or waiting, to try again). Any reason it
// cannot start puts the task in 'waiting' with that reason, after one attempt.
// handover: a note for a worker that takes up a stopped task (stop.ts). A
// stopped task stays stopped until its agent starts: never seen as a failure meanwhile.
// revive: the worker the engine released (release.ts) starts again in its
// worktree, whatever the task's state and the holder of its current step.
// on: the machine key placement selected for a new task; a started task
// always goes back to its own (taskMachine). startOn: the explicit request
// to retain if the first start is deferred (e.g. behind another task's files).
// anyway: the user's start of a task whose files a started task touches (files.ts);
// any other first start of it stays to do, behind that task (the engine starts it then).
// by: who starts it (the log's 'back to work' line, when that clears a timeout or a stall).
// resume: a Claude worker's conversation taken up again (crash recovery), with
// that first message, or none (no text: the user opens a released worker);
// an omp or a Codex worker's too, when its session is known (program: the session's,
// never handed to another program; agent, model: an omp session's, never handed to
// another of those either); failing at once, a new conversation reads the instructions.
// only: that conversation or nothing: when it cannot be taken up, the task waits, no new one starts.
// moving: the move's own start (pmMove.ts); any other is refused while a task moves.
// force: the user's own start, past ordinary room; any other is refused beside an attempt that leaves it no room
// (RoomTaken, nothing changed): its caller keeps it waiting. weight: its work when not the task's usual weight.
// attempt: one of the task's attempts (pmAttemptStart.ts), whose `deps` show it as the task's only
// worker: its letter, whether it still has to work, what makes its worktree and gives its env, and its part of the instructions.
export type StartOpts = { attempt?: { key: AttemptKey, tried?: true, atWork: (run: Run) => Promise<boolean>, offline: (run: Run, predecessor?: string) => Promise<void>, place: (on: string | undefined, repo: string, paths: Pick<Run, 'worktree' | 'branch' | 'instructions'>) => Promise<{ env: Record<string, string> } | { why: string }>, text: (instructions: string) => string[] }, handover?: string, revive?: true, moving?: true, on?: string, startOn?: string, force?: boolean, weight?: Weight, by?: string, anyway?: true, resume?: { session: string, text?: string, program?: string, agent?: string, model?: string, only?: true } }
export const AGENT_CHANGED = 'the task\'s agent or model was changed'
export class RoomTaken extends HerdrError {
  constructor() { super('busy', ATTEMPT_THERE) }
}
export async function startTask(deps: PmLaunchDeps, id: unknown, opts: StartOpts = {}): Promise<Task> {
  return oneStart(String(id), 'worker', async () => {
    const { store } = deps
    const task = await store.task(id)
    if (!task) throw new HerdrError('not_found', 'Unknown task')
    return store.withWorkflowPlan(task.project, async () => {
      const before = await store.task(task.id)
      if (!before) throw new HerdrError('not_found', 'Unknown task')
      let started: (() => void) | undefined
      try { return await startOnce(deps, before, opts, (machine) => { started = startingOn({ task: before.id, machine, agent: before.prefs?.agent ?? 'worker' }) }) } catch (e) {
        // The engine's first start, its machine out of reach: the task as it was before, held for it.
        if (!outOfReach(e) || opts.attempt || (opts.by ?? 'engine') !== 'engine' || opts.revive || before.step?.started || before.state === 'working') throw e
        const p = (await store.projects()).find(x => x.key === before.project)
        const placed = p ? taskMachine(before, p, opts.on) : undefined
        if (!placed || 'refused' in placed) throw e
        const now = (await store.task(before.id)) ?? before
        return machineHold(deps, { ...now, step: before.step, run: before.run, state: before.state, startOn: now.machine === undefined ? opts.startOn ?? now.startOn : undefined }, placed.machine)
      } finally { started?.() }
    })
  })
}

async function startOnce(deps: PmLaunchDeps, asRead: Task, { handover, revive, moving, on: asked, startOn, force, weight, by = 'engine', anyway, resume, attempt }: StartOpts, goesOn: (machine: string) => void): Promise<Task> {
  const { store } = deps
  const race = racingRefusal(asRead)
  if (race) throw new HerdrError('refused', race)
  const busy = moving ? undefined : movingRefusal(asRead)
  if (busy) throw new HerdrError('busy', busy)
  if (asRead.kind === 'feature') throw new HerdrError('refused', `${asRead.id} is a feature: it runs no agent, start its sub-tasks`)
  let task = asRead.machine === undefined && !asRead.run && startOn !== undefined ? { ...asRead, startOn } : asRead
  if (task.state === 'working' && !revive) throw new HerdrError('busy', 'This task is already working')
  const found = (await store.projects()).find(x => x.key === asRead.project)
  if (!found) throw new HerdrError('not_found', 'Unknown project')
  const placed = taskMachine(task, found, asked)
  if ('refused' in placed) throw new HerdrError('refused', placed.refused)
  // Its place and its files are taken here, before anything is made for it; an attempt's place was, where it was placed.
  if (!attempt) goesOn(placed.machine)
  const now = task.step?.started || revive || anyway ? undefined : await filesNow(store)
  const same = now && fileConflict(task, now.tasks, now.merging)
  if (same) {
    if (task.state === 'todo' && task.sameFiles === same.task && task.startOn === asRead.startOn) return task
    return store.logTask({ ...task, state: 'todo', waiting: undefined, waitKind: undefined, sameFiles: same.task }, 'engine', `waits for ${same.task}: same files (${same.files.join(', ')})`)
  }
  const { project: current, error: unchecked } = found.git === false ? await refreshGit(deps, found) : { project: found, error: undefined }
  if (current.git === false) {
    if (!unchecked) return wait(store, task, 'The project folder is not a git repository: a task needs git for its own worktree')
    if (by === 'engine' && !revive && !asRead.step?.started && outOfReach(unchecked)) throw unchecked // startTask holds it
    return wait(store, task, `Could not check whether the project folder is a git repository: ${unchecked instanceof Error ? unchecked.message : String(unchecked)}. Start the task again once its machine answers`)
  }
  const p = await ensureVisibility(deps, current)
  const t = p ? await store.workflow(p.key) : null
  if (!t) return wait(store, task, `The project has no workflow: ask its coordinator to propose one in ${projectPlace(task.project, 'workflow')}`)
  const named = await namedAgents()
  const plan = workerPlan(t, task, named)
  if ('reason' in plan) return wait(store, task, plan.reason)
  // Stopped at a step the worker does not hold (the review): no new worker. That
  // step's holder is told again (the reviewer started again) by the next advance
  // pass, and an action step's action runs again.
  const s = task.step
  const steps = s?.started && !s.done ? taskPlan(t, task, p) : undefined
  const held = steps?.[s!.at]
  const back = held && held.holder !== 'worker' && !revive
  // Such a step goes on where its worker was, as the advance pass does (context in pmAdvance.ts).
  const there = back ? taskWorker(await store.runs(), task) : undefined
  try { noTemporary(deps, [there?.machine ?? placed.machine]) } catch (e) { return wait(store, task, (e as Error).message) }
  if (back) {
    const { told: _told, ...step } = actAgain(steps!, s!, Date.now())
    const saved = await store.saveTask({ ...task, state: 'working', waiting: undefined, waitKind: undefined, stopped: undefined, held: undefined, sameFiles: undefined, machineWait: undefined, startWait: undefined, step })
    return noteBack(store, saved, taskPlan(t, saved, p), by, `started again by the ${by}`)
  }
  // Only where a worker is launched: a running one would share its worktree.
  const live = await liveWorker(deps, task.id, attempt?.key)
  if (live) throw new HerdrError('busy', `This task's worker is still running (${live.program} ${live.model}): stop the task first`)
  const { machine } = placed
  let on: string | undefined, label = ''
  try { ({ on, m: { label } } = machineOn(deps, machine)) } catch (e) {
    if (by === 'engine' && !revive && !asRead.step?.started && outOfReach(e)) throw e // startTask holds it
    return wait(store, task, (e as Error).message)
  }
  if (!(await kindsOf(deps, on)).includes(plan.program)) return wait(store, task, `${plan.program} is not installed on ${label}`)
  const lacking = agentsMissing(taskAgents(t, task, named), named, machine)
  if (lacking) return wait(store, task, `${label}: ${lacking}`)
  // The one check every start passes, whoever placed it and when: its own place is taken above, so an attempt sees it or is seen here.
  if (!attempt && !force && await besideAttempt(deps, p, task, machine, weight)) throw new RoomTaken()
  const home = await homeOf(deps, on)
  if (!home) return wait(store, task, `${label}: home folder not found`)
  const repo = cloneOn(p, machine, home)
  if (!repo) return wait(store, task, `wherdr knows no clone of the project on ${label}: allow that machine again in the project's settings`)
  // A new task on another machine than home: refused (left as it was) while that machine is not ready.
  if (task.machine === undefined && !task.run && machine !== p.machine) await ensureReady(deps, p, t, task, machine, repo)
  // A task that continues a branch (a v2 task's): at its first start, that branch when the remote still has it, else the base, saying so.
  // Any other fetch failure waits and tries again: the branch may still be there.
  const fetched = !task.branch && !task.run && task.fromBranch ? await exec(deps, on, FETCH_BRANCH_SCRIPT, [repo, task.fromBranch]) : undefined
  if (fetched && fetched.code !== 0 && fetched.code !== 2) return wait(store, task, `Could not fetch branch \`${task.fromBranch}\` to continue: ${fetched.out.split('\n').slice(-2).join(' ') || 'timeout'}`)
  const cont = fetched?.code === 0
  const contLine = fetched?.code === 2 ? `Branch \`${task.fromBranch}\` is no longer on the remote: this task starts from the base branch instead.` : ''
  if (contLine) task = await store.logTask(task, 'engine', contLine)
  // A promotion's type starts from its own branch, pinned at the first start (the task's branch keeps that commit); never the working branch instead.
  const start = cont ? undefined : t.taskTypes[task.type]?.start
  const at = start && !attempt && !task.branch && !task.run ? await exec(deps, on, START_BRANCH_SCRIPT, [repo, start]) : undefined
  if (at && at.code !== 0) return wait(store, task, startMissing(start!, at.code === 2 ? '' : at.out.split('\n').slice(-2).join(' ') || 'timeout'))
  const startRef = at ? at.out.trim().split('\n').pop() || start : start
  // Named at the first start (a task started before has task/<id>): a later title, tag or template change leaves it alone.
  // An attempt started again: its branch is recorded with its letter, which taskPaths adds.
  const ownBranch = attempt && attempt.key !== 'a' && task.branch?.endsWith(`.${attempt.key}`) ? task.branch.slice(0, -2) : task.branch
  const paths = taskPaths(home, task.id, ownBranch || (cont ? task.fromBranch : task.run ? undefined : branchFor(p.branchName, { ...task, id: shownTaskId([p], task.id) })), pmDir(), attempt?.key)
  // Recorded at the first start: changing the project's branch later leaves this task alone.
  const started = startBase(t, task, p)
  if (started.fromWorkflow) await noteWorkflowBase(store, p.key, started.base!)
  let base = started.base ?? ''
  // The workspace's working branch (not the member's own, nor the task's): a repository without it starts from its current branch.
  const shared = !start && !!base && !started.fromWorkflow && task.base === undefined && !!p.workspace && !(p.overrides ?? []).includes('base')
  const own = await attempt?.place(on, repo, paths)
  if (own && 'why' in own) return wait(store, task, own.why)
  const wt = own ? { code: 0, out: '' } : await exec(deps, on, WORKTREE_SCRIPT, [repo, paths.worktree, paths.branch, startRef ?? base, cont ? `origin/${task.fromBranch}` : '', ...(shared ? ['1'] : [])])
  if (wt.code !== 0) return wait(store, task, `git worktree failed: ${wt.out.split('\n').slice(-3).join(' ') || 'timeout'}`)
  const missing = /^wherdr-base-missing ?(.*)$/m.exec(wt.out)
  if (missing) {
    task = await store.logTask(task, 'engine', missingBaseNote(base, missing[1]!.trim()))
    base = missing[1]!.trim()
    task = { ...task, base } // its instructions name that branch too
  }
  // Its worktree is there now: the task stays on this machine.
  if (task.machine !== machine) task = await store.saveTask({ ...task, machine, startOn: undefined })
  const tmpWhy = await prepareTmp(deps, on, paths.worktree)
  if (tmpWhy) return wait(store, task, tmpWhy)
  const skills = await linkSkills(deps, store, on, p, machine, paths.worktree, home)
  if (skills) task = await store.logTask(task, 'engine', skills)
  // The project's worktree setup (files copied, folders shared, its command); a failed command: the user's turn.
  const setup = await prepareWorktree(own ? withEnv(deps, own.env) : deps, on, repo, paths.worktree, t, {
    dir: storeDir(home, p), base: startBase(t, { type: task.type }, p).base ?? '', fresh: !task.run, projects: () => store.projects() })
  if (setup.log) task = await store.logTask(task, 'engine', setup.log)
  if (setup.failed) return wait(store, task, setup.failed)
  const depsLine = setup.note
  // A visual task: the worker's key to upload its screenshots, kept with the task.
  const shotToken = shotStep(t, task.type) ? task.shotToken || randomBytes(16).toString('hex') : undefined
  const leakCheck = isPublic(p) ? (await readLeakCheck(deps, on, paths).catch(() => ({ check: undefined }))).check : undefined
  const ws = await workspaceFiles(deps, task, p, true)
  task = ws.task
  // A later start keeps the commits of the first one.
  const planFile = task.refs?.length && task.feature ? (await store.task(task.feature))?.plan?.file : undefined
  const ctx = await contextFolders(deps, task, p, t, machine, (await store.runs()).find(r => r.id === task.run)?.context)
  task = ctx.task
  const planned = taskPlan(t, task, p), noChange = !!planned[task.step?.started ? task.step.at : planned.findIndex(s => s.ends)]?.allowNoChange
  const text = showIds([p], instructionsText(p, t, task, paths, shotToken ? { base: wherdrBase(machine, deps.origin), token: shotToken } : undefined, leakCheck, [...ws.lines, ...ctx.lines], planFile)
    + ['', ...filesSection(runFiles(paths.instructions).files, task.files), ...(depsLine ? [depsLine, ''] : []), ...(contLine ? [contLine, ''] : []), ...(handover ? [handover] : []), ...(attempt?.text(paths.instructions) ?? []), ...doneSection(runFiles(paths.instructions).note, noChange)].join('\n'))
  if ((await exec(deps, on, WRITE_SCRIPT, [paths.instructions], text)).code !== 0) return wait(store, task, 'Could not write the instructions file')

  // The engine's start: the task enters its first step (the worker's); the
  // instructions file already tells the worker what to do.
  // Its first step's text is in the instructions file: told already.
  const first = onEvent(taskPlan(t, task, p), initialState(), { kind: 'start' }, Date.now()).state
  const step = task.step?.started ? task.step : { ...first, told: first.since }
  const install = await store.install()
  // Claude's conversation id, pinned: a later resume takes it up again. Codex: only one found.
  // omp's: checked on the plan started here, which may have changed since the caller read the task.
  const changed = resume?.program === 'omp' && !sameAgent(resume, plan)
  if (resume?.only && (changed || resume.program !== plan.program)) return wait(store, task, `its conversation could not be taken up again (${AGENT_CHANGED})`)
  if (changed) task = await store.logTask(task, 'engine', `its conversation could not be taken up again (${AGENT_CHANGED}): a new agent reads a handover note`)
  const taken = !changed && (resume?.program ?? 'claude') === plan.program && ['claude', 'codex', 'omp'].includes(plan.program) ? resume : undefined
  const session = () => (plan.program === 'claude' ? { session: randomUUID() } : {})
  const { command: _command, ...who } = plan
  let run: Run = { id: randomUUID().replace(/-/g, '').slice(0, 12), task: task.id, role: 'worker', ...who, machine, ...paths, attempt: 1, state: 'starting', startedAt: Date.now(), ...(attempt ? { variant: attempt.key } : {}), ...(taken ? { session: taken.session } : session()), ...(ctx.folders.length ? { context: ctx.folders } : {}) }
  // herdr-core resumes the worker's conversation itself after a reboot or a crash (OSC 7577, programResume.ts):
  // only a core that says so; older ones get the line as before, and the engine resumes the task.
  const program = plan.program
  const coreResumes = resumable(program) && (await coreCaps(deps))?.programResume === true
  const dirs = [...ctx.folders.map(f => f.dir), ...tmpDirs(program, shortTmp(paths.worktree))]
  // Claude's SessionStart hook writes down the conversation it is in (/clear, /resume): the reporter reports it.
  const extra = coreResumes && program === 'claude' ? ['--settings', CLAUDE_HOOK] : []
  let predecessor: string | undefined
  for (;;) {
    await store.saveRun(run) // the receipt, before the terminal exists
    await store.saveTask({ ...task, state: 'working', waiting: undefined, waitKind: undefined, stopped: undefined, held: undefined, sameFiles: undefined, machineWait: undefined, startWait: undefined, run: run.id, step, base, branch: paths.branch, branchStart: task.branchStart ?? paths.branch, ...(shotToken ? { shotToken } : {}) })
    const start = agentLine(plan, plan.model, paths.instructions, run.session ? { id: run.session, ...(taken && run.session === taken.session ? { resume: taken.text ?? true } : {}) } : undefined, undefined, dirs, extra)
    // A fresh Codex's id is found by the reporter once Codex opens its conversation.
    const kept = coreResumes
      ? withResume({ program, setup: PATH_SETUP, start, cwd: paths.worktree, sessionFile: `${paths.worktree}/${TMP_DIR}/session-${run.id}`, ...(run.session ? { id: run.session } : {}),
          resume: idArg(agentLine(plan, plan.model, paths.instructions, { id: ID, resume: resumeText({ cause: 'restart' }, paths.instructions) }, undefined, dirs, extra)) })
      : undefined
    let address: string
    try {
      address = (await deps.call<{ address: string }>('terminal.run', {
        cwd: paths.worktree, ...(on ? { on } : {}), no_parent: true, wait: false,
        env: { ...agentEnv(paths.worktree, shortTmp(paths.worktree)), ...kept?.env, ...own?.env }, labels: runLabels(install, run),
        line: kept?.line ?? taskAgentLine(plan, start),
      }, 30000)).address
    } catch (e) {
      // Unconfirmed: it may run anyway. The watchdog finds it by its labels, or ends the run (staleStarts).
      if (unconfirmed(e)) return (await store.task(task.id))!
      await store.saveRun({ ...run, state: 'ended', endedBy: 'exit', gone: true })
      if (attempt && outOfReach(e)) {
        await attempt.offline(run, predecessor)
        return (await store.task(task.id))!
      }
      if (by === 'engine' && !revive && !asRead.step?.started && outOfReach(e)) throw e // startTask holds it
      return wait(store, attempt ? { ...task, run: run.id, branch: run.branch } : task, `herdr-core refused to start ${plan.program}: ${(e as Error).message}`)
    }
    run = { ...run, terminal: address, state: 'running', startedAt: Date.now() }
    await store.saveRun(run)
    const failed = await launchFailure(deps, address, deps.launchWatchMs ?? 5000, run.program === 'agy', attempt ? async term => {
      if (attemptTerminal(install, run, { ...term, address: term.address ?? address })) return attempt.atWork(run)
      await ignoreAttemptEvent(store, task, run, 'a terminal exit')
      return false
    } : undefined)
    if (!failed) {
      const now = (await store.task(task.id))!
      return task.step?.started ? noteBack(store, now, taskPlan(t, now, p), by, `started again by the ${by}`) : now
    }
    // It reported, or its task was stopped, while it was watched: ended on purpose.
    if (attempt && !await attempt.atWork(run)) return (await store.task(task.id))!
    await store.saveRun({ ...run, state: 'ended', endedBy: 'exit' })
    // An agent that exits at once gets one more attempt, never a loop.
    if (attempt?.tried || run.attempt > 1 || failed.code === NOT_FOUND || (resume?.only && !(plan.program === 'omp' && failed.killed)))
      return wait(store, attempt ? { ...task, run: run.id, branch: run.branch } : task, `${plan.program} stopped right after starting (exit code ${failed.code}). Last output:\n${failed.lines || '(none)'}`, isAuthFailure(failed.lines) ? 'auth' : undefined)
    // Killed (a signal), it refused nothing: the one more attempt takes the same conversation up again.
    const again = taken && plan.program === 'omp' && failed.killed ? { session: taken.session } : undefined
    if (taken && plan.program === 'omp') {
      const said = await store.logTask((await store.task(task.id))!, 'engine', again
        ? `omp was killed as it took its conversation up again (${failed.code}): tried once more`
        : `omp could not take its conversation up again (exit code ${failed.code}): a new agent reads a handover note`)
      task = { ...task, log: said.log }
    }
    predecessor = run.id
    run = { ...run, id: randomUUID().replace(/-/g, '').slice(0, 12), terminal: undefined, attempt: 2, state: 'starting', startedAt: Date.now(), session: undefined, ...(again ?? session()) }
  }
}

// A known address can prove that an outage ended, never move because a label changed.
export async function adoptAttemptStart(deps: PmLaunchDeps, install: string, run: Run, term: LabelledTerminal | undefined) {
  if (!term || !attemptTerminal(install, run, term) || !inAttemptWorktree(run, term)) return
  const { store } = deps, task = await store.task(run.task), a = attemptOfRun(task, run)
  if (!task || !a || (run.terminal && !a.away) || a.branch !== run.branch || await checkAttemptBranch(deps, runOn(deps, run), run, task)) return
  const incident = a.away && (await store.incidents()).findLast(i => i.runs.includes(run.id))
  await store.updateRun(run.id, x => x.state !== 'ended' && x.terminal === run.terminal
    ? { ...x, terminal: term.address, state: 'running', ...(incident?.cause === 'offline' ? { recoveredIncident: incident.id } : {}) } : null)
  if (a.away) await store.updateTask(run.task, t => attemptOfRun(t, run)?.away ? withAttempt(t, a.key, { away: undefined, why: undefined }) : null)
}

// After a restart: unfinished runs find their terminal by wherdr.run. Found =
// it goes on; ended or gone while wherdr was stopped = an incident (pmIncidents.ts)
// and the task waits, with its cause.
export async function reconcileRuns(deps: PmLaunchDeps) {
  const { store } = deps
  if (!(await store.enabled())) return []
  const install = await store.install()
  const list = await deps.call<CoreList>('terminal.list', { all: true, labels: { [LABEL.install]: install } }, 8000)
  const live = (await store.runs()).filter(r => r.state !== 'ended')
  const found = reconcile(ownLast(live, await store.tasks()), list.terminals, install)
  // Why each agent is gone, from facts: recorded as incidents, the task waits with it.
  const why = await recordGone(deps, found.filter(f => f.state !== 'running').map(f => f.run), list).catch(() => new Map<string, Incident>())
  for (const f of found) {
    const task = await store.task(f.run.task)
    if (f.state === 'running') {
      if (f.run.variant) {
        await adoptAttemptStart(deps, install, f.run, list.terminals.find(t => t.address === f.terminal))
        continue
      }
      await store.saveRun({ ...f.run, terminal: f.terminal, state: 'running' })
      if (task && task.run === f.run.id && task.state !== 'working' && !(task.state === 'todo' && task.held))
        await store.saveTask({ ...task, state: 'working', waiting: undefined })
      continue
    }
    if (f.run.variant && task?.attempts) continue // its machine may only be late: the attempts' own pass tells (pmAttemptStart.ts)
    await store.saveRun({ ...f.run, state: 'ended', endedBy: f.state })
    if (task?.run !== f.run.id || task.state !== 'working') continue
    // An incident: the engine resumes it once its cause is gone (pmRecovery.ts).
    const i = why.get(f.run.id)
    await (i ? interruptTask(deps, task, i) : wait(store, task, f.state === 'exit' ? 'The agent ended while wherdr was stopped' : 'The agent\'s terminal is gone (not found after a restart)'))
  }
  return found
}
