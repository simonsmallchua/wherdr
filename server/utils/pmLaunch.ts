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
import { actAgain, initialState, onEvent, type PlannedStep } from '../../shared/pm/steps'
import { DONE_CMD, appendLine, doneSection, dueText, runFiles } from '../../shared/pm/advance'
import { isBlockedOn } from '../../shared/pm/park'
import { handoverText } from '../../shared/pm/stop'
import { NO_MODEL } from '../../shared/pm/watchdog'
import { correctionMisfit, isCorrectionModel } from '../../shared/pm/workflow'
import { reviveWeight, weightOf } from '../../shared/pm/weight'
import { isPublic } from '../../shared/pm/visibility'
import { cloneOn, isPaused, taskMachine } from '../../shared/pm/project'
import { ensureVisibility, readLeakCheck } from './pmVisibility'
import { prepareWorktree } from './pmDeps'
import { rebuildableTerminalRefusal, terminalRuns } from './pmRebuildable'
import { storeDir } from './pmInstalls'
import { ensureReady } from './pmReady'
import { refreshGit } from './pmFolder'
import { fileConflict, filesSection, pastAgents } from '../../shared/pm/files'
import { branchFor } from '../../shared/pm/branchName'
import { showIds, shownKey, shownTaskId } from '../../shared/pm/projectKey'
import { namedAgents } from './settings'
import { agentsMissing, commandWords, type AgentRef, type NamedAgent } from '../../shared/pm/namedAgents'
import { LABEL, TMP_DIR, WS_FILES_SCRIPT, parseWsFiles, wsFilesSection, agentEnv, agentLine, correctionRound, isAuthFailure, instructionsText, shotStep, startBase, taskPlan, workflowBaseNote, missingBaseNote, startMissing, reconcile, runLabels, sameAgent, sameCorrection, taskPaths, tmpDirs, tmpRefusal, taskAgents, workerPlan, prefOf, reviewerPlan, waitOf, type CorrectionRound, type LabelledTerminal, type Run, type Task } from '../../shared/pm/run'
import { ownLast, taskWorker } from '../../shared/pm/attempts'
import { paceOf, placeFor } from './pmPlace'
import { forgetMemory } from './pmMemory'
import { killTerminal, terminalOver } from './pmProcs'
import { noteSession } from './pmSession'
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
  const kept = { names, hash, ...(worker ? (hash ? { worker: hash } : {}) : was?.worker ? { worker: was.worker } : {}) }
  const said = [names.length ? `Workspace instructions: ${names.join(', ')}` : 'Workspace instructions: none', ...r.log].join('; ')
  return { lines, task: await noteTask(deps, task, hash === (was?.hash ?? '') ? undefined : said, { wsFiles: hash || kept.worker ? kept : undefined }), changed }
}

// What a start found while it got ready, written on the task as it is now (a
// Stop or an answer meanwhile stays), and on the copy the start works with.
async function noteTask(deps: PmLaunchDeps, task: Task, text: string | undefined, set: Partial<Task> = {}): Promise<Task> {
  const saved = await deps.store.updateTask(task.id, x => ({ ...x, ...set }), text ? { by: 'engine', text } : undefined)
  return { ...task, ...set, ...(saved?.log ? { log: saved.log } : {}) }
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
  return { task: await noteTask(deps, task, contextLine(got, skipped)), folders: got, lines: contextSection(got) }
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
export const START_HOLD_MS = 10 * 60_000
const starting = new Holds('start of', START_HOLD_MS)
export async function oneStart<T>(task: string, role: Run['role'], fn: () => Promise<T>): Promise<T> {
  const release = holdStart(task, role, `the ${role}'s start`)
  if (!release) throw new HerdrError('busy', `The ${role} of ${task} is already starting`)
  try { return await fn() } finally { release() }
}

// Cleanup can hold a task's agent starts, or skip it while one starts.
export const holdStart = (task: string, role: Run['role'], what: string) => starting.take(`${task} ${role}`, what)

// The branch when not taking over a remote branch; taskPaths supplies the old default.
export const worktreeBranch = (p: Project | undefined, task: Task) =>
  task.branch || (p && !task.run ? branchFor(p.branchName, { ...task, id: shownTaskId([p], task.id) }) : undefined)

// Why no agent of that role may start for the task: the kill of one was sent (Run.ending, its run
// ended since or not) and its end is still not certain. No answer proves nothing.
async function unended(deps: PmLaunchDeps, id: string, role: Run['role']) {
  for (const r of (await deps.store.runs()).filter(x => x.task === id && x.role === role && x.ending && x.terminal)) {
    if (await terminalOver(deps, r.terminal!)) continue
    let how = 'close its terminal, then try again'
    try { machineOn(deps, r.machine) } catch (e) { how = `${(e as Error).message}. Try again once it answers, or archive the task if that machine is gone for good` }
    return `Could not confirm that this task's ${role} ended (${r.program} ${r.model}): ${how}`
  }
}

// A worker run of the task whose terminal still runs: a new one would share its worktree.
async function liveWorker(deps: PmLaunchDeps, id: string) {
  for (const r of (await deps.store.runs()).filter(x => x.task === id && x.role === 'worker' && x.state !== 'ended' && x.terminal)) {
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

// Stopped since the start read the task: the stop stays.
const wait = async (store: PmStore, task: Task, reason: string, waitKind?: Task['waitKind']) =>
  (await store.updateTask(task.id, now => (now.stopped && now.stopped.at !== task.stopped?.at ? null
    : { ...task, state: 'waiting', waiting: reason, waitKind, held: undefined, sameFiles: undefined, machineWait: undefined, startWait: undefined }))) ?? (await store.task(task.id))!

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
// correction: the automatic send-back the advance pass hands over (startCorrection). handoff: what else a
// correction worker started again is told, or (true) nothing at all: the user opens its conversation.
// asked: what this start is to do first, kept with its receipt (Run.asked).
// current: still the turn this start is for, checked in the write that claims it (an automatic one: never over a stop).
type StartOpts = { asked?: string, current?: (task: Task) => boolean, handover?: string, revive?: true, moving?: true, on?: string, startOn?: string, by?: string, anyway?: true, resume?: { session: string, text?: string, program?: string, agent?: string, model?: string, only?: true }, correction?: CorrectionRound, handoff?: string | true }
export const AGENT_CHANGED = 'the task\'s agent or model was changed'
// A conversation taken up again does not read the instructions file: it is told itself.
const warned = <T extends { text?: string }>(resume: T | undefined, warn?: string): T | undefined =>
  resume && warn ? { ...resume, text: [resume.text, warn].filter(Boolean).join('\n\n') } : resume
// Start pressed by the user, not a resume, a revive or a move.
const plainUserStart = (o: StartOpts) => o.by === 'user' && !o.revive && !o.moving && o.resume === undefined && o.handover === undefined
const launching = new Map<string, Promise<Task>>()
export async function startTask(deps: PmLaunchDeps, id: unknown, opts: StartOpts = {}): Promise<Task> {
  const asked = String(id), running = starting.has(`${asked} worker`)
  // The user's own start, asked for while another one runs: that one's worker is what they asked for.
  const other = running && plainUserStart(opts) ? launching.get(asked) : undefined
  if (other) {
    await other.catch(() => {})
    return startTask(deps, id, opts) // working: as it is; else it starts now, or says why it cannot
  }
  const mine = startHere(deps, asked, opts)
  if (running) return mine // refused: the hold is another's
  launching.set(asked, mine)
  try { return await mine } finally { if (launching.get(asked) === mine) launching.delete(asked) }
}

function startHere(deps: PmLaunchDeps, id: string, opts: StartOpts): Promise<Task> {
  return oneStart(id, 'worker', async () => {
    const { store } = deps
    const task = await store.task(id)
    if (!task) throw new HerdrError('not_found', 'Unknown task')
    // Asked for by another name: the start is held under the task's own id, the one the cleanup holds.
    if (task.id !== id) return await startTask(deps, task.id, opts)
    return store.withWorkflowPlan(task.project, async () => {
      const before = await store.task(task.id)
      if (!before) throw new HerdrError('not_found', 'Unknown task')
      try { return await startOnce(deps, before, opts) } catch (e) {
        // The engine's first start, its machine out of reach: the task as it was before, held for it.
        if (!outOfReach(e) || (opts.by ?? 'engine') !== 'engine' || opts.revive || before.step?.started || before.state === 'working') throw e
        const p = (await store.projects()).find(x => x.key === before.project)
        const placed = p ? taskMachine(before, p, opts.on) : undefined
        if (!placed || 'refused' in placed) throw e
        const now = (await store.task(before.id)) ?? before
        return machineHold(deps, { ...now, step: before.step, run: before.run, state: before.state, startOn: now.machine === undefined ? opts.startOn ?? now.startOn : undefined }, placed.machine)
      }
    })
  })
}

async function startOnce(deps: PmLaunchDeps, asRead: Task, opts: StartOpts): Promise<Task> {
  const { handover, revive, moving, on: asked, startOn, by = 'engine', anyway, resume, correction, handoff, asked: toDo, current: still } = opts, { store } = deps
  const busy = moving ? undefined : movingRefusal(asRead)
  if (busy) throw new HerdrError('busy', busy)
  if (asRead.kind === 'feature') throw new HerdrError('refused', `${asRead.id} is a feature: it runs no agent, start its sub-tasks`)
  let task = asRead.machine === undefined && !asRead.run && startOn !== undefined ? { ...asRead, startOn } : asRead
  if (task.state === 'working' && plainUserStart(opts)) return task // the engine's start came first
  if (task.state === 'working' && !revive) throw new HerdrError('busy', 'This task is already working')
  const found = (await store.projects()).find(x => x.key === asRead.project)
  if (!found) throw new HerdrError('not_found', 'Unknown project')
  const placed = taskMachine(task, found, asked)
  if ('refused' in placed) throw new HerdrError('refused', placed.refused)
  const now = task.step?.started || revive || anyway ? undefined : await filesNow(store)
  const same = now && fileConflict(task, now.tasks, now.merging)
  if (same) {
    if (task.state === 'todo' && task.sameFiles === same.task && task.startOn === asRead.startOn) return task
    return store.logTask({ ...task, state: 'todo', waiting: undefined, waitKind: undefined, sameFiles: same.task }, 'engine', `waits for ${same.task}: same files (${same.files.join(', ')})`)
  }
  // Why a correction cannot start stays with its step's visit: a restart that finds the reviewer running keeps it (reconcileRuns).
  const hold = (reason: string, since = correction?.since) => wait(store, since === undefined ? task : { ...task, handoffWait: since }, reason)
  const { project: current, error: unchecked } = found.git === false ? await refreshGit(deps, found) : { project: found, error: undefined }
  if (current.git === false) {
    if (!unchecked) return hold('The project folder is not a git repository: a task needs git for its own worktree')
    if (by === 'engine' && !revive && !asRead.step?.started && outOfReach(unchecked)) throw unchecked // startTask holds it
    return hold(`Could not check whether the project folder is a git repository: ${unchecked instanceof Error ? unchecked.message : String(unchecked)}. Start the task again once its machine answers`)
  }
  const p = await ensureVisibility(deps, current)
  const t = p ? await store.workflow(p.key) : null
  if (!t) return hold(`The project has no workflow: ask its coordinator to propose one in ${projectPlace(task.project, 'workflow')}`)
  const named = await namedAgents()
  const plan = workerPlan(t, task, named)
  // Stopped at a step the worker does not hold (the review): no new worker. That
  // step's holder is told again (the reviewer started again) by the next advance
  // pass, and an action step's action runs again.
  const s = task.step
  const steps = s?.started && !s.done ? taskPlan(t, task, p) : undefined
  const held = steps?.[s!.at]
  const runs = await store.runs()
  const active = steps && dueCorrection(steps, task, runs)
  if (correction && (!active || !sameCorrection(active, correction) || s?.told === s?.since || !autoCorrection(task))) return task
  if ('reason' in plan) return hold(plan.reason, active?.since)
  const back = held && held.holder !== 'worker' && !revive
  // Such a step goes on where its worker was, as the advance pass does (context in pmAdvance.ts).
  const there = back ? taskWorker(runs, task) : undefined
  try { noTemporary(deps, [there?.machine ?? placed.machine]) } catch (e) { return hold((e as Error).message, active?.since) }
  if (back) {
    const unsure = held.holder === 'reviewer' && await unended(deps, task.id, 'reviewer')
    if (unsure) throw new HerdrError('busy', unsure)
    const { told: _told, ...step } = actAgain(steps!, s!, Date.now())
    const saved = await store.saveTask({ ...task, state: 'working', waiting: undefined, waitKind: undefined, stopped: undefined, held: undefined, sameFiles: undefined, machineWait: undefined, startWait: undefined, step })
    return noteBack(store, saved, taskPlan(t, saved, p), by, `started again by the ${by}`)
  }
  // A review that escalates its corrections: a later round goes to its own model and conversation.
  // Nor beside a start a stop left unconfirmed: the watchdog settles it first.
  if ((task.stopped || steps?.some(x => x.correctionModel)) && runs.some(r => r.task === task.id && r.role === 'worker' && r.state === 'starting'))
    throw new HerdrError('busy', 'This task has an unconfirmed worker start')
  if (active) {
    const worker = taskWorker(runs, task)
    if (!worker) return hold('Cannot change the correction model: the original worker is missing', active.since)
    return startCorrection(deps, task, p, t, steps!, named, plan, worker, active, !!correction, handoff ?? resume?.text, toDo)
  }
  // Only where a worker is launched: a running one would share its worktree.
  const unsure = await unended(deps, task.id, 'worker')
  if (unsure) throw new HerdrError('busy', unsure)
  const live = await liveWorker(deps, task.id)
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
  const at = start && !task.branch && !task.run ? await exec(deps, on, START_BRANCH_SCRIPT, [repo, start]) : undefined
  if (at && at.code !== 0) return wait(store, task, startMissing(start!, at.code === 2 ? '' : at.out.split('\n').slice(-2).join(' ') || 'timeout'))
  const startRef = at ? at.out.trim().split('\n').pop() || start : start
  // Named at the first start (a task started before has task/<id>): a later title, tag or template change leaves it alone.
  const paths = taskPaths(home, task.id, cont ? task.fromBranch : worktreeBranch(p, task), pmDir())
  // Recorded at the first start: changing the project's branch later leaves this task alone.
  const started = startBase(t, task, p)
  if (started.fromWorkflow) await noteWorkflowBase(store, p.key, started.base!)
  let base = started.base ?? ''
  // The workspace's working branch (not the member's own, nor the task's): a repository without it starts from its current branch.
  const shared = !start && !!base && !started.fromWorkflow && task.base === undefined && !!p.workspace && !(p.overrides ?? []).includes('base')
  const wt = await exec(deps, on, WORKTREE_SCRIPT, [repo, paths.worktree, paths.branch, startRef ?? base, cont ? `origin/${task.fromBranch}` : '', ...(shared ? ['1'] : [])])
  if (wt.code !== 0) return wait(store, task, `git worktree failed: ${wt.out.split('\n').slice(-3).join(' ') || 'timeout'}`)
  const missing = /^wherdr-base-missing ?(.*)$/m.exec(wt.out)
  if (missing) {
    task = await store.logTask(task, 'engine', missingBaseNote(base, missing[1]!.trim()))
    base = missing[1]!.trim()
    task = { ...task, base } // its instructions name that branch too
  }
  // Its worktree is there now: the task stays on this machine.
  if (task.machine !== machine) task = await store.saveTask({ ...task, machine, startOn: undefined })
  // A later start keeps the context commits of the first one.
  const ready = await prepareWorker(deps, task, p, t, { on, home, machine, repo, paths, pinned: (await store.runs()).find(r => r.id === task.run)?.context, notes: [contLine, handover] })
  task = ready.task
  if (ready.failed !== undefined) return wait(store, task, ready.failed)
  const planned = taskPlan(t, task, p)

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
  const taken = !changed && (resume?.program ?? 'claude') === plan.program && ['claude', 'codex', 'omp'].includes(plan.program) ? warned(resume, ready.warn) : undefined
  const session = () => newConversation(plan.program, planned.some(s => s.correctionModel))
  const { command: _command, ...who } = plan
  const run: Run = { id: runId(), task: task.id, role: 'worker', ...who, machine, ...paths, attempt: 1, state: 'starting', startedAt: Date.now(), ...(toDo ? { asked: toDo } : {}), ...(taken ? { session: taken.session } : session()), ...(ready.folders.length ? { context: ready.folders } : {}) }
  return launchWorker(deps, task, run, plan, {
    on, install, taken, retry: session, current: still,
    set: { step, base, branch: paths.branch, branchStart: task.branchStart ?? paths.branch },
    firstAuto: by === 'engine' && !revive && !asRead.step?.started,
    started: task.step?.started ? now => noteBack(store, now, taskPlan(t, now, p), by, `started again by the ${by}`) : undefined,
  })
}

interface WorkerPlace {
  on?: string
  home: string
  machine: string
  repo: string
  paths: Pick<Run, 'worktree' | 'branch' | 'instructions'>
  pinned?: ContextFolder[] // the context folders of its run before, whose commits it keeps
  live?: boolean // its agent runs: it keeps the context folders it was allowed at its start
  notes?: (string | undefined)[] // sections of its own, before how it ends
}

// What a worker reads and works with, brought up to date in its worktree: temp
// folder, skills, setup, workspace instructions, context folders, then its
// instructions file with the task's spec as it is now. failed: why it cannot start.
async function prepareWorker(deps: PmLaunchDeps, task: Task, p: Project, t: Template, { on, home, machine, repo, paths, pinned, live, notes = [] }: WorkerPlace):
Promise<{ task: Task, folders: ContextFolder[], warn?: string, failed?: string }> {
  const { store } = deps, folders: ContextFolder[] = pinned ?? []
  const tmpWhy = await prepareTmp(deps, on, paths.worktree)
  if (tmpWhy) return { task, folders, failed: tmpWhy }
  const skills = await linkSkills(deps, store, on, p, machine, paths.worktree, home)
  if (skills) task = await noteTask(deps, task, skills)
  // The project's worktree setup (files copied, folders shared, its command); a failed command: the user's turn.
  const place = { task: task.id, machine, worktree: paths.worktree }
  const setup = await prepareWorktree(deps, on, repo, paths.worktree, t, {
    dir: storeDir(home, p), base: startBase(t, { type: task.type }, p).base ?? '', fresh: !task.run, continues: paths.branch === task.fromBranch, projects: () => store.projects() },
    async () => rebuildableTerminalRefusal(deps, on, place, terminalRuns(place, await store.runs())))
  if (setup.outcome) {
    if (setup.outcome !== 'shared' && !task.setupFallback) task = await noteTask(deps, task, undefined, { setupFallback: setup.outcome })
    await store.recordSetup(p, machine, setup.outcome, setup.decided)
  }
  if (setup.log) task = await noteTask(deps, task, setup.log)
  if (setup.failed) return { task, folders, failed: setup.failed }
  // A visual task: the worker's key to upload its screenshots, kept with the task.
  const shotToken = shotStep(t, task.type) ? task.shotToken || randomBytes(16).toString('hex') : undefined
  if (shotToken && shotToken !== task.shotToken) task = await noteTask(deps, task, undefined, { shotToken })
  const leakCheck = isPublic(p) ? (await readLeakCheck(deps, on, paths).catch(() => ({ check: undefined }))).check : undefined
  const ws = await workspaceFiles(deps, task, p, true)
  const planFile = task.refs?.length && task.feature ? (await store.task(task.feature))?.plan?.file : undefined
  const ctx = live ? { task: ws.task, folders, lines: contextSection(folders) } : await contextFolders(deps, ws.task, p, t, machine, pinned)
  task = ctx.task
  const files = runFiles(paths.instructions), planned = taskPlan(t, task, p)
  const noChange = !!planned[task.step?.started ? task.step.at : planned.findIndex(s => s.ends)]?.allowNoChange
  // Corrections rewrite this file at any worker step: the instructions of the one it works at now.
  // After a send-back too: the setting may have been taken out before it.
  const at = task.step?.started && (task.step.backFrom || planned.some(s => s.correctionModel)) ? planned.slice(0, task.step.at + 1).findLast(s => s.holder === 'worker')?.id : undefined
  const text = showIds([p], instructionsText(p, t, task, paths, shotToken ? { base: wherdrBase(machine, deps.origin), token: shotToken } : undefined, leakCheck, [...ws.lines, ...ctx.lines], planFile, at)
    + ['', ...filesSection(files.files, task.files), ...[setup.note, ...notes].flatMap(x => (x ? [x, ''] : [])), ...doneSection(files.note, noChange)].join('\n'))
  const failed = (await exec(deps, on, WRITE_SCRIPT, [paths.instructions], text)).code !== 0 ? 'Could not write the instructions file' : undefined
  return { task, folders: ctx.folders, ...(setup.warn ? { warn: setup.warn } : {}), ...(failed ? { failed } : {}) }
}

const runId = () => randomUUID().replace(/-/g, '').slice(0, 12)
// Claude's id is pinned; omp's session file is recorded once written (pmSession.ts). Codex names its own: in a
// workflow that escalates corrections, its first message names the run, which finds exactly that conversation.
const newConversation = (program: string, escalates: boolean): Pick<Run, 'session' | 'codexPrompt'> =>
  program === 'claude' ? { session: randomUUID() } : escalates && program === 'codex' ? { codexPrompt: true } : {}

interface WorkerLaunch {
  on?: string
  install: string
  set?: Partial<Task> // what the start changes on the task; one that fails leaves it as it was
  taken?: Pick<NonNullable<StartOpts['resume']>, 'session' | 'text' | 'only'> // the conversation taken up again
  retry?: () => Pick<Run, 'session' | 'codexPrompt'> // one more attempt, in this new conversation; none: it waits at once
  firstAuto?: boolean // the engine's first start of the task: out of reach, startTask holds it
  started?: (task: Task) => Promise<Task>
  current?: (task: Task) => boolean // still the turn this start is for, checked in the write that claims it
  handover?: string // said after the instructions, in the same first message
}

// The worker's terminal, from its saved receipt to its first seconds: `run.model`, whatever the plan's own model.
async function launchWorker(deps: PmLaunchDeps, task: Task, run: Run, plan: AgentRef,
  { on, install, set, taken, retry, firstAuto, started, current, handover }: WorkerLaunch): Promise<Task> {
  const { store } = deps, pause = run.unparks === undefined ? undefined : task.parked, { program } = plan, link = shortTmp(run.worktree)
  // herdr-core resumes the worker's conversation itself after a reboot or a crash (OSC 7577, programResume.ts):
  // only a core that says so; older ones get the line as before, and the engine resumes the task.
  const coreResumes = resumable(program) && (await coreCaps(deps))?.programResume === true
  const dirs = [...(run.context ?? []).map(f => f.dir), ...tmpDirs(program, link)]
  // Claude's SessionStart hook writes down the conversation it is in (/clear, /resume): the reporter reports it.
  const extra = coreResumes && program === 'claude' ? ['--settings', CLAUDE_HOOK] : []
  for (;;) {
    await store.saveRun(run) // the receipt, before the terminal exists
    // A pause it ends stays until the start is confirmed (endPause).
    const working = (ready: Task): Task => ({ ...ready, ...set, state: 'working', waiting: undefined, waitKind: undefined, stopped: undefined,
      held: undefined, sameFiles: undefined, machineWait: undefined, startWait: undefined, handoffWait: undefined, run: run.id, ...(run.correction ? { step: { ...ready.step!, told: ready.step!.since } } : {}) })
    const holds = current
    if (holds) {
      const claimed = await store.updateTask(task.id, ready => holds(ready) ? working(ready) : null)
      if (!claimed) {
        await store.saveRun({ ...run, state: 'ended', endedBy: 'stopped', ...unstarted })
        return (await store.task(task.id))!
      }
      const holder = (await store.task(task.id))!
      if (run.correction && mustStop(holder, run)) {
        await store.saveRun({ ...run, state: 'ended', endedBy: 'stopped', ...unstarted })
        return holder
      }
    } else if (!(await store.updateTask(task.id, now => (now.stopped && now.stopped.at !== task.stopped?.at ? null : working(task))))) {
      // Stopped since the start read the task: the stop stays.
      await store.saveRun({ ...run, state: 'ended', endedBy: 'stopped', ...unstarted })
      return (await store.task(task.id))!
    }
    const said = [run.codexPrompt ? `Worker run ${run.id}.` : '', handover].filter(Boolean).join('\n\n') || undefined
    const start = agentLine(plan, run.model, run.instructions, run.session ? { id: run.session, ...(taken && run.session === taken.session ? { resume: taken.text ?? true } : {}) } : undefined, said, dirs, extra)
    // A fresh Codex's id is found by the reporter once Codex opens its conversation.
    const kept = coreResumes
      ? withResume({ program, setup: PATH_SETUP, start, cwd: run.worktree, sessionFile: `${run.worktree}/${TMP_DIR}/session-${run.id}`, ...(run.session ? { id: run.session } : {}),
          resume: idArg(agentLine(plan, run.model, run.instructions, { id: ID, resume: resumeText({ cause: 'restart' }, run.instructions) }, undefined, dirs, extra)) })
      : undefined
    let address: string
    try {
      address = (await deps.call<{ address: string }>('terminal.run', {
        cwd: run.worktree, ...(on ? { on } : {}), no_parent: true, wait: false,
        env: { ...agentEnv(run.worktree, link), ...kept?.env }, labels: runLabels(install, run),
        line: kept?.line ?? taskAgentLine({ program, model: run.model }, start),
      }, 30000)).address
    } catch (e) {
      // Unconfirmed: it may run anyway. The watchdog finds it by its labels, or ends the run (staleStarts).
      if (unconfirmed(e)) return (await store.task(task.id))!
      await store.saveRun({ ...run, state: 'ended', endedBy: 'exit', gone: true, ...(run.correction ? unstarted : {}) })
      if (firstAuto && outOfReach(e)) throw e // startTask holds it
      return launchWait(`herdr-core refused to start ${program}: ${(e as Error).message}`)
    }
    run = { ...run, terminal: address, state: 'running', startedAt: Date.now() }
    // Saved first: a stop from now on ends it itself; one while herdr-core started it knew no terminal of it yet.
    await store.saveRun(run)
    const holder = (await store.task(task.id))!
    if (mustStop(holder, run)) {
      await settleStopped(deps, run, address)
      return holder
    }
    await endPause(store, run)
    const failed = await launchFailure(deps, address, deps.launchWatchMs ?? 5000, run.program === 'agy')
    if (!failed) {
      const now = (await store.task(task.id))!
      return started ? started(now) : now
    }
    await store.saveRun({ ...run, state: 'ended', endedBy: 'exit', ...(run.correction ? { spare: true } : {}) })
    // An agent that exits at once gets one more attempt, never a loop.
    if (!retry || run.attempt > 1 || failed.code === NOT_FOUND || (taken?.only && !(program === 'omp' && failed.killed)))
      return launchWait(`${program} stopped right after starting (exit code ${failed.code}). Last output:\n${failed.lines || '(none)'}`, isAuthFailure(failed.lines) ? 'auth' : undefined)
    // Killed (a signal), it refused nothing: the one more attempt takes the same conversation up again.
    const again = taken && program === 'omp' && failed.killed ? { session: taken.session } : undefined
    if (taken && program === 'omp') {
      const said = await store.logTask((await store.task(task.id))!, 'engine', again
        ? `omp was killed as it took its conversation up again (${failed.code}): tried once more`
        : `omp could not take its conversation up again (exit code ${failed.code}): a new agent reads a handover note`)
      task = { ...task, log: said.log }
    }
    // Its own claim now holds the task: the second attempt follows that one.
    const was = run.id
    if (current) current = t => t.run === was && t.state === 'working' && !t.stopped && !t.step?.done
    run = { ...run, id: runId(), terminal: undefined, attempt: 2, state: 'starting', startedAt: Date.now(), session: undefined, ...(again ?? retry()) }
  }

  async function launchWait(reason: string, kind?: Task['waitKind']) {
    if (!current) return wait(store, task, reason, kind)
    return (await store.updateTask(task.id, latest => latest.run === run.id && latest.state === 'working' && !latest.stopped && !latest.step?.done
      ? { ...latest, state: 'waiting', waiting: reason, waitKind: kind, held: undefined, ...(pause ? { parked: latest.parked ?? pause } : {}) } : null)) ?? (await store.task(task.id))!
  }
}

// A correction receipt no terminal ever ran for: the worker before it stays the one to take up again.
const unstarted = { gone: true, spare: true } as const

// A correction's start is confirmed: the pause it was to end, if still that one, is over.
// Until then the task stays paused, so a start that never ran is tried again with what it waited for.
export const endPause = async (store: PmStore, run: Run) => {
  if (run.unparks !== undefined) await store.updateTask(run.task, x => (x.run === run.id && x.parked?.at === run.unparks ? { ...x, parked: undefined } : null))
}

// The correction round the task's next worker start is for: its step's, also one that ran out of time once its worker had it.
export function dueCorrection(steps: PlannedStep[], task: Pick<Task, 'id' | 'step'>, runs: Run[]): CorrectionRound | undefined {
  const s = task.step
  if (s?.yourTurn?.reason !== 'timeout') return correctionRound(steps, s)
  const interrupted = correctionRound(steps, { ...s, yourTurn: undefined })
  return interrupted && runs.some(r => r.task === task.id && r.role === 'worker' && sameCorrection(r.correction, interrupted)) ? interrupted : undefined
}
const autoCorrection = (task: Task) => task.state === 'working' && !task.stopped && !task.parked && !task.waitKind && !task.recovery?.waits
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// Codex assigns its own ID. Only a unique hit for this launch's first prompt
// can identify the session; the instructions path alone is shared by all rounds.
const EXACT_CODEX_SESSION = `d="\${CODEX_HOME:-$HOME/.codex}/sessions"; [ -d "$d" ] || exit 1
find "$d" -name 'rollout-*.jsonl' -mmin "-$2" | while IFS= read -r f; do
  head -n 80 "$f" | grep -qF "\\"text\\":\\"$1" || continue
  basename "$f" .jsonl | sed -n 's/.*\\([0-9a-f]\\{8\\}-[0-9a-f]\\{4\\}-[0-9a-f]\\{4\\}-[0-9a-f]\\{4\\}-[0-9a-f]\\{12\\}\\)$/\\1/p'
done`

// The one conversation that worker was in, as it can be taken up again; undefined: not known for certain.
export async function exactWorkerSession(deps: PmLaunchDeps, worker: Run) {
  // omp's session file (pmSession.ts), still on its machine.
  if (worker.program === 'omp')
    return worker.session && (await exec(deps, runOn(deps, worker), '[ -s "$1" ] || exit 3', [worker.session])).code === 0 ? worker.session : undefined
  if (worker.session && UUID.test(worker.session)) return worker.session
  if (worker.program !== 'codex' || !worker.codexPrompt) return
  const mins = Math.max(1, Math.ceil((Date.now() - worker.startedAt) / 60_000) + 1)
  const found = await exec(deps, runOn(deps, worker), EXACT_CODEX_SESSION, [`Read ${worker.instructions} and follow it. Worker run ${worker.id}.`, String(mins)])
  if (found.code === 0 && UUID.test(found.out)) return found.out
}

type AgentTerminal = LabelledTerminal & { status?: string | { state?: string } | null }

// An agent at work, or waiting on an answer: not one to end or to type into.
export const agentBusy = (terminal: AgentTerminal) => {
  const status = typeof terminal.status === 'string' ? terminal.status : terminal.status?.state
  return status === 'working' || status === 'blocked' || waitOf(terminal) !== undefined || isBlockedOn(terminal.labels?.[LABEL.report])
}

// A text its agent may not have got, told already for the engine: never sent
// again alone (it may have arrived), so the task waits with why. The agent's
// own "done" for this step shows that it did (pmAdvance.ts signal).
export const holdHandoff = async (deps: PmLaunchDeps, id: string, since: number | undefined, reason: string) =>
  (await deps.store.updateTask(id, x => (since !== undefined && x.step?.since === since && !x.step.done && x.state === 'working' && !x.stopped
    ? { ...x, state: 'waiting', waiting: reason, waitKind: undefined, held: undefined, handoffWait: since, refusal: undefined } : null), { by: 'engine', text: reason })) ?? (await deps.store.task(id))!

const HANDOFF_UNSURE = 'The correction handoff was not confirmed: the worker may not have it. If it is idle, stop the task, then continue it'

async function startCorrection(deps: PmLaunchDeps, task: Task, p: Project, t: Template, steps: PlannedStep[], named: NamedAgent[],
  baseline: AgentRef & { model: string }, asRead: Run, round: CorrectionRound, automatic: boolean, handoff?: string | true, asked?: string) {
  let worker = asRead
  const { store } = deps
  const { model } = round
  const delivered = sameCorrection(worker.correction, round)
  const sameTurn = (fresh: Task) => {
    const before = task.step!, after = fresh.step
    return !!after && fresh.run === task.run && fresh.state === task.state && fresh.stopped?.at === task.stopped?.at
      && fresh.waitKind === task.waitKind && fresh.parked?.at === task.parked?.at && (!automatic || autoCorrection(fresh))
      && fresh.branch === task.branch && fresh.machine === task.machine && fresh.type === task.type
      && after.at === before.at && after.told === before.told && after.backFrom === before.backFrom
      && !after.done && after.yourTurn?.reason === before.yourTurn?.reason && !after.agent && !after.fix && after.since === before.since
      && after.rounds[round.review] === round.round
      // Its instructions file is written for this spec: a change meanwhile starts over.
      && fresh.title === task.title && fresh.description === task.description && fresh.specNotes?.length === task.specNotes?.length
  }
  const refuse = async (reason: string) => (await store.updateTask(task.id,
    fresh => sameTurn(fresh) ? { ...fresh, state: 'waiting', waiting: reason, waitKind: undefined, held: undefined, machineWait: undefined, startWait: undefined, handoffWait: round.since } : null, { by: 'engine', text: reason })) ?? (await store.task(task.id))!
  const main = reviewerPlan(t, task, undefined, named)
  const fallback = prefOf(t, task, 'reviewFallbackAgent') || prefOf(t, task, 'reviewFallbackModel') ? reviewerPlan(t, task, 'configured fallback', named) : undefined
  if ('reason' in main || (fallback && 'reason' in fallback)) return refuse('Cannot start the correction worker: check the independent reviewer and fallback settings')
  if (!isCorrectionModel(model) || [baseline.model, main.model, fallback?.model].some(other => other?.toLowerCase() === model.toLowerCase()))
    return refuse(`Cannot use correction model "${model}": it must differ from the baseline worker, reviewer and fallback models`)
  const misfit = correctionMisfit(baseline.program, model)
  if (misfit) return refuse(`Cannot use correction model "${model}": it ${misfit}`)
  if (worker.program !== baseline.program || worker.agent !== baseline.agent)
    return refuse('Cannot start the correction worker: its configured worker agent changed')
  if (task.machine !== undefined && task.machine !== worker.machine) return refuse('Cannot start the correction worker: the task is on another machine than its worker')
  const command = commandWords(baseline.command ?? baseline.program)
  if (command.slice(1).some(arg => /^(?:--(?:model|session-id|resume|session|continue|restore|fork|no-session)(?:=|$)|-[rc]$)/.test(arg)))
    return refuse('Cannot start the correction worker: its configured command supplies a competing model or session option')
  const on = runOn(deps, worker), install = await store.install()
  const inventory = async () => {
    const r = await deps.call<CoreList>('terminal.list', { all: true, labels: { [LABEL.install]: install } }, 8000)
    if (on && r.machines && !r.machines.some(m => m.name === on && m.state === 'connected')) throw new HerdrError('offline', 'The worker machine is offline')
    return (r.terminals as AgentTerminal[]).filter(x => x.state !== 'finished' && (x.address === worker.terminal
      || (x.labels?.[LABEL.task] === task.id && x.labels?.[LABEL.role] === 'worker')))
  }
  try {
    const terminals = await inventory()
    const live = terminals.find(x => x.address === worker.terminal)
    if (terminals.some(x => x !== live)) return refuse('Cannot start the correction worker: another worker terminal is still running')
    if (live && !automatic) throw new HerdrError('busy', 'The task worker is still running')
    if (live && agentBusy(live)) return task
    const reuse = live && worker.model === model && round.round === 4 && worker.correction?.review === round.review
      && (worker.correction.round === 3 || delivered)
    const files = runFiles(worker.instructions)
    const due = dueText(steps, { ...task.step!, told: undefined, yourTurn: undefined })!
    if (!reuse) {
      if (isPaused(p, worker.machine)) return refuse('Cannot start the correction worker: its machine is paused for this project')
      // Started again by hand, or by the engine after an incident or a release: its caller already placed it.
      if (automatic) {
        const weight = reviveWeight(weightOf(t, task).weight, steps[task.step!.at], task.step!.shots)
        const placed = await placeFor(deps, task, { weight, waits: (await paceOf(store, p, task)).waits, replace: !!live })
        if ('hold' in placed) {
          return (await store.updateTask(task.id,
            fresh => sameTurn(fresh) && fresh.held !== placed.hold ? { ...fresh, held: placed.hold, handoffWait: round.since } : null,
            task.held && task.handoffWait === round.since ? undefined : { by: 'engine', text: `Correction worker: ${placed.hold}` })) ?? (await store.task(task.id))!
        }
        if (placed.machine !== worker.machine) return refuse('Cannot start the correction worker on another machine')
      }
      if (!(await kindsOf(deps, on)).includes(baseline.program)) return refuse(`${baseline.program} is not installed on the worker machine`)
      const lacking = agentsMissing(baseline.agent ? [baseline.agent] : [], named, worker.machine)
      if (lacking) return refuse(`Cannot start the correction worker: ${lacking}`)
      const ready = await exec(deps, on, `${PATH_SETUP}; exe=$3; case "$exe" in "~/"*) exe="$HOME/\${exe#??}";; esac; test -d "$1" && test -r "$2" && command -v "$exe" >/dev/null`,
        [worker.worktree, worker.instructions, command[0]!])
      if (ready.code !== 0) return refuse('Cannot start the correction worker: its worktree, instructions or agent command is unavailable')
    }
    const resume = !reuse && (round.round <= 4 || delivered)
    if (resume && live) worker = await noteSession(deps, worker) // as it is now: /clear or /resume may have changed it
    const session = resume ? await exactWorkerSession(deps, worker) : undefined
    if (resume && !session) return refuse(`Cannot resume the exact ${worker.program} worker conversation for correction round ${round.round}`)
    // The old worker's report stays in place. Do not count any report already
    // written in this round against a baseline refreshed after a restart.
    if (!delivered && (await exec(deps, on, 'if [ -s "$1" ]; then cp -f "$1" "$2"; else rm -f "$2"; fi', [files.note, files.before])).code !== 0)
      return refuse('Could not preserve the earlier worker report before correction')
    // The spec, the workspace's instructions or its skills may have changed since the worker read them.
    const home = await homeOf(deps, on), repo = home && cloneOn(p, worker.machine, home)
    if (!home || !repo) return refuse('Cannot start the correction worker: the project\'s clone was not found on its machine')
    const ready = await prepareWorker(deps, task, p, t, { on, home, machine: worker.machine, repo, paths: worker, pinned: worker.context, ...(reuse ? { live: true } : {}) })
    if (ready.failed !== undefined) return refuse(ready.failed)
    const current = await inventory()
    if (current.some(x => x.address !== worker.terminal)) return refuse('Cannot start the correction worker: another worker terminal is still running')
    const old = current[0], fresh = (await store.task(task.id))!
    if (!sameTurn(fresh) || (old && (!automatic || agentBusy(old)))) return fresh
    if (reuse && old) {
      await deps.call('terminal.label', { terminal: old.address, labels: { [LABEL.report]: '' } }, 8000)
      // Told before it is sent, so it is never sent twice; handoffWait until it is confirmed, for a restart in between (reconcileRuns).
      const claimed = await store.updateTask(task.id,
        current => sameTurn(current) ? { ...current, held: undefined, handoffWait: round.since, run: worker.id, step: { ...current.step!, told: round.since } } : null)
      if (!claimed) return (await store.task(task.id))!
      await store.saveRun({ ...worker, correction: round })
      try {
        await deps.call('terminal.send', { terminal: old.address, text: showIds([p], `${due.text}\n\nRead ${worker.instructions} again first: it holds the task's spec and instructions as they are now.\n\n${appendLine(files.note)}`) }, 30000)
      } catch (e) {
        return holdHandoff(deps, task.id, round.since, unconfirmed(e) ? HANDOFF_UNSURE : `Could not send the correction handoff: ${(e as Error).message}`)
      }
      return (await store.updateTask(task.id, x => (x.handoffWait === round.since ? { ...x, handoffWait: undefined } : null),
        { by: 'engine', text: `Correction round ${round.round}: handed to the worker (${model})` })) ?? (await store.task(task.id))!
    }
    // A same-conversation reuse that ended during preflight must be looked up
    // again, not treated as permission to start one without its exact ID.
    if (reuse) return fresh
    if (old) {
      await killTerminal(deps, old.address)
      if ((await inventory()).length) return refuse('Could not confirm the previous worker stopped; no correction worker was started')
    }
    if (worker.state !== 'ended') await store.saveRun({ ...worker, state: 'ended', endedBy: old ? 'stopped' : 'exit' })
    const latest = (await store.task(task.id))!
    if (!sameTurn(latest)) return latest
    forgetMemory(worker.machine)
    const text = showIds([p], `${handoverText({ ...latest, stopped: { by: 'the engine', why: `correction round ${round.round} of ${round.review}`, at: Date.now() } }, steps, worker.branch)}\n${appendLine(files.note)}\n\n${typeof handoff === 'string' ? `${handoff}\n\n` : ''}Follow the current handover above. When done: ${DONE_CMD}`)
    const run: Run = { id: runId(), task: task.id, role: 'worker', program: baseline.program, agent: baseline.agent, model, machine: worker.machine,
      branch: worker.branch, worktree: worker.worktree, instructions: worker.instructions, ...(ready.folders.length ? { context: ready.folders } : {}),
      attempt: 1, state: 'starting', startedAt: Date.now(), ...(asked ? { asked } : {}), correction: round, ...(latest.parked ? { unparks: latest.parked.at } : {}), ...(session ? { session } : newConversation(baseline.program, true)) }
    const first = delivered && handoff === true ? undefined : `Read ${worker.instructions} and follow it.\n\n${text}`
    return await launchWorker(deps, latest, run, baseline, {
      on, install, taken: session ? warned({ session, text: first }, ready.warn) : undefined, handover: session ? undefined : text, current: sameTurn,
      started: async () => (await store.updateTask(task.id, now => now.run === run.id && now.state === 'working' && !now.stopped ? now : null,
        { by: 'engine', text: `Correction round ${round.round}: started the worker (${model})${session ? ' in its conversation' : ' in a fresh conversation'}` })) ?? (await store.task(task.id))!,
    })
  } catch (e) {
    if (e instanceof HerdrError && e.code === 'busy') throw e
    return refuse(`Could not prepare or replace the correction worker: ${(e as Error).message}`)
  }
}

// A start not confirmed yet whose task was stopped or is done; a correction's, whose turn
// is over too: paused, or its step left (taken as it is, sent back again). A confirmed worker
// is not judged by this: it stays through the review and the CI fixes that follow.
export const mustStop = (task: Task | null | undefined, run: Run) => {
  const s = task?.step, c = run.correction
  if (!c) return !task || !!task.stopped || !!s?.done
  return !task || !s || task.run !== run.id || !!task.stopped || (!!task.parked && task.parked.at !== run.unparks) || !!s.done
    || s.since !== c.since || s.backFrom !== c.review || s.rounds[c.review] !== c.round
}

// A receipt discovered after Stop must not wake the task or let its terminal
// keep working. Until the stop is confirmed the watchdog keeps the receipt.
export async function settleStopped(deps: PmLaunchDeps, run: Run, terminal: string) {
  const { store } = deps
  let stopped = false
  try {
    await killTerminal(deps, terminal)
    const on = runOn(deps, run)
    const list = await deps.call<CoreList>('terminal.list', { all: true, labels: { [LABEL.install]: await store.install() } }, 8000)
    stopped = (!on || !list.machines || list.machines.some(m => m.name === on && m.state === 'connected'))
      && !list.terminals.some(t => t.state !== 'finished' && (t.address === terminal || t.labels?.[LABEL.run] === run.id))
  } catch { /* An unconfirmed stop remains an unresolved receipt. */ }
  await store.saveRun(stopped ? { ...run, terminal, state: 'ended', endedBy: 'stopped' } : { ...run, terminal, state: 'starting' })
}

// No terminal of a start seen, but its machine does not answer: it may still run there.
export function mayStillRun(deps: PmLaunchDeps, run: Run, machines: CoreList['machines']) {
  let on: string | undefined
  try { on = runOn(deps, run) } catch { return !!run.correction || deps.machines().some(m => m.key === run.machine) }
  return !!on && !!machines && !machines.some(m => m.name === on && m.state === 'connected')
}

// A correction whose start was never confirmed and has no agent now: no terminal,
// or one that failed (as launchFailure). It has no conversation to take up again.
export const neverStarted = (f: { run: Run, state: string }, terminals: (LabelledTerminal & { exit_code?: number | null })[]) =>
  !!f.run.correction && f.run.state === 'starting'
  && (f.state === 'lost' || (f.state === 'exit' && terminals.find(x => x.labels?.[LABEL.run] === f.run.id)?.exit_code !== 0))

// After a restart: unfinished runs find their terminal by wherdr.run. Found =
// it goes on; ended or gone while wherdr was stopped = an incident (pmIncidents.ts)
// and the task waits, with its cause.
export async function reconcileRuns(deps: PmLaunchDeps) {
  const { store } = deps
  if (!(await store.enabled())) return []
  const install = await store.install()
  // Read before the terminals, and without the agents being started now: a start since the restart is
  // its own launch's to settle, and the list may be older than its terminal.
  const live = (await store.runs()).filter(r => r.state !== 'ended' && !starting.has(`${r.task} ${r.role}`))
  const list = await deps.call<CoreList>('terminal.list', { all: true, labels: { [LABEL.install]: install } }, 8000)
  const found = reconcile(ownLast(live, await store.tasks()), list.terminals, install)
  // Why each agent is gone, from facts: recorded as incidents, the task waits with it.
  const why = await recordGone(deps, found.filter(f => f.state !== 'running' && !f.run.ending).map(f => f.run), list).catch(() => new Map<string, Incident>())
  for (const f of found) {
    const task = await store.task(f.run.task)
    if (f.state === 'running') {
      const adopted = { ...f.run, terminal: f.terminal, state: 'running' as const }
      if (f.run.state === 'starting' && mustStop(task, f.run)) {
        await settleStopped(deps, f.run, f.terminal)
        continue
      }
      await store.saveRun(adopted)
      await endPause(store, f.run)
      if (!task || task.run !== f.run.id) continue
      // wherdr stopped between clearing its "done" and telling it what is missing.
      if (task.refusal && task.refusal.since === task.step?.since && task.state === 'working') {
        await holdHandoff(deps, task.id, task.refusal.since, task.refusal.text)
        continue
      }
      const pending = task.handoffWait !== undefined && task.handoffWait === task.step?.since
      // Its other role's agent had no model (watchdog.ts): that wait is not this one's to end.
      const other = task.state === 'waiting' && task.noModel && task.noModel.role !== f.run.role && (!task.noModel.told || task.waiting?.startsWith(NO_MODEL))
      // wherdr stopped between a handoff's claim and its answer.
      if (pending && f.run.correction && task.step!.told === task.step!.since) await holdHandoff(deps, task.id, task.handoffWait, HANDOFF_UNSURE)
      // A correction refused, or a text not confirmed: its reason stays, whichever agent runs.
      else if (task.state !== 'working' && !(task.state === 'todo' && task.held) && !f.run.correction && !pending && !other) await store.saveTask({ ...task, state: 'working', waiting: undefined })
      continue
    }
    if (f.run.ending) continue // the watchdog goes on with its end
    if (f.run.state === 'starting' && f.state === 'lost' && (f.run.correction || mustStop(task, f.run)) && mayStillRun(deps, f.run, list.machines)) continue
    await store.saveRun({ ...f.run, state: 'ended', endedBy: f.state, ...(neverStarted(f, list.terminals) ? { spare: true } : {}) })
    if (task?.run !== f.run.id || task.state !== 'working') continue
    // Still paused: its scheduler starts it again (pmPark.ts).
    if (f.run.unparks !== undefined && task.parked?.at === f.run.unparks) continue
    // An incident: the engine resumes it once its cause is gone (pmRecovery.ts).
    const i = why.get(f.run.id)
    await (i ? interruptTask(deps, task, i) : wait(store, task, f.state === 'exit' ? 'The agent ended while wherdr was stopped' : 'The agent\'s terminal is gone (not found after a restart)'))
  }
  return found
}
