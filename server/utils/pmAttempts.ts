// Where one attempt at a task works, when several run side by side (shared/pm/attempts.ts):
// its own worktree and branch, all from one commit however late or wherever each starts,
// and git hooks that refuse its pushes until it is picked.
import { dirname } from 'node:path'
import { ATTEMPT_PUSH, GATE_SCRIPT, gateArgs, gateEnv } from '../../shared/pm/mergeGate'
import { cloneOn } from '../../shared/pm/project'
import type { LabelledTerminal, Run, Task, taskPaths } from '../../shared/pm/run'
import type { CoreTerminal } from '../../shared/coreInventory'
import { homeOf } from './coreCreate'
import { START_BRANCH_SCRIPT, exec, type PmLaunchDeps } from './pmLaunch'

type Deps = Pick<PmLaunchDeps, 'call'>
const last = (out: string) => out.split('\n').pop()!.trim()

// The commit the attempts start from: the base branch ($2, '' the repository's current one)
// as origin has it now, else the local one when origin has none. Origin out of reach:
// no commit, never an older one. Built when called: pmLaunch.ts imports this file too.
const startCommitScript = () => `ref=HEAD
if [ -n "$2" ]; then
  ref=$(${START_BRANCH_SCRIPT}
) || { c=$?; [ $c = 2 ] || { echo "$ref"; exit $c; }; ref=refs/heads/$2; }
  ref=$(printf '%s\\n' "$ref" | tail -n 1)
fi
git -C "$1" rev-parse -q --verify "$ref^{commit}" || { echo "no branch $2"; exit 2; }`

// Read once, for the caller to keep: every attempt gets this same one (placeAttempt).
export async function startCommit(deps: Deps, on: string | undefined, repo: string, base: string): Promise<{ commit: string } | { why: string }> {
  const r = await exec(deps, on, startCommitScript(), [repo, base]), commit = last(r.out)
  return r.code === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? { commit } : { why: `Could not read the commit to start from: ${commit || 'timeout'}` }
}

// $3 on $4, a commit fetched by its id when the clone lacks it: gone, exit 5, never the
// base's instead. $5: its hooks folder (HOLD_SCRIPT), in force here already: the repository's
// own post-checkout may push. A worktree already there is taken again only on this attempt's own
// branch, from this commit, else exit 6. One that git's log shows as renamed or copied, or that has
// no log, may lack the work: refused, with the way back. In a rebase git keeps the name.
// $6: verify an existing checkout without installing hooks or preparing a missing worktree.
export const ATTEMPT_SCRIPT = `repo=$1 dir=$2 branch=$3 from=$4 k="branch.$3.wherdrstart"
if [ "$6" != verify ]; then
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0="$5"
fi
[ -n "$from" ] || { echo "no commit to start from"; exit 1; }
[ -L "$dir" ] && { echo "its folder is a link"; exit 6; }
old=$(git -C "$repo" rev-parse -q --verify --short "refs/heads/$branch") && old=" && git branch -m $branch $branch-old-$old"
lost="its branch was renamed or copied, or git has no log of it; to go on, with its work checked out: git switch --detach$old && git switch -c $branch && git config $k $from"
made() { git -C "$repo" rev-parse -q --verify "refs/heads/$branch" >/dev/null; }
own() { log=$(git -C "$repo" log -g --format=%gs "refs/heads/$branch" --); [ -n "$log" ] && ! printf '%s\\n' "$log" | grep -qE '^Branch: (renamed|copied) '; }
made && ! own && { echo "$lost"; exit 6; }
if [ -e "$dir/.git" ]; then
  at=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
  common() { cd "$1" && cd "$(git rev-parse --git-common-dir)" && pwd -P; }
  [ "$(common "$dir")" = "$(common "$repo")" ] || { echo "its folder is another repository's"; exit 6; }
  on=$(git -C "$dir" symbolic-ref -q --short HEAD || cat "$at"/rebase-*/head-name 2>/dev/null); on=\${on#refs/heads/}
  made || { echo "$lost"; exit 6; }
  [ "$on" = "$branch" ] || { echo "its folder is on another branch; there: git switch $branch"; exit 6; }
  [ "$(git -C "$repo" config "$k")" = "$from" ] || { echo "its folder was made from another commit"; exit 6; }
  exit 0
fi
[ "$6" != verify ] || { echo "its original worktree is missing"; exit 6; }
has() { git -C "$repo" cat-file -e "$from^{commit}" 2>/dev/null; }
has || git -C "$repo" fetch -q origin "$from" 2>/dev/null
has || { echo "commit $(printf %.7s "$from") is not in this clone nor on origin"; exit 5; }
mkdir -p "$(dirname "$dir")" || exit 1
made && [ "$(git -C "$repo" config "$k")" != "$from" ] && { echo "branch $branch was made from another commit"; exit 6; }
# Before the branch: stopped halfway, the next try knows it. Attempts starting together share the config's lock.
for t in 1 2 3 4 5; do git -C "$repo" config "$k" "$from" && break; [ $t = 5 ] && exit 1; sleep 1; done
if made; then git -C "$repo" worktree add "$dir" "$branch" 2>&1
else git -C "$repo" -c core.logAllRefUpdates=true worktree add --no-track -b "$branch" "$dir" "$from" 2>&1; fi`

// The hooks folder ($1, see GATE_SCRIPT), then the proof that it holds: a pre-push git may
// run (it skips one it may not), and git in the repository ($3) reading the folder from the
// agent's env (one older than 2.31 ignores it). Either way it would push.
export const HOLD_SCRIPT = `${GATE_SCRIPT} || { echo "its git hooks could not be written"; exit 7; }
[ -x "$d/pre-push" ] || { echo "its pre-push hook cannot run"; exit 7; }
[ "$(GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0="$d" git -C "$3" config core.hooksPath)" = "$d" ] || { echo "git is older than 2.31"; exit 7; }`

// The attempt's pushes refused, then its worktree at `from`: what its agent's env gets, or why
// it may not start. paths: taskPaths with its letter. The hooks' folder is hidden from its files.
export async function placeAttempt(deps: Deps, on: string | undefined, repo: string, paths: ReturnType<typeof taskPaths>, from: string): Promise<{ env: Record<string, string> } | { why: string }> {
  const hooks = `${dirname(paths.instructions)}/.attempt-hooks`
  const held = await exec(deps, on, HOLD_SCRIPT, [...gateArgs(hooks), repo], ATTEMPT_PUSH)
  if (held.code !== 0) return { why: `Could not hold its pushes: ${last(held.out) || 'timeout'}` }
  const wt = await exec(deps, on, ATTEMPT_SCRIPT, [repo, paths.worktree, paths.branch, from, hooks])
  return wt.code === 0 ? { env: gateEnv(hooks) } : { why: `git worktree failed: ${last(wt.out) || 'timeout'}` }
}

// The launch path alone is not evidence about the process that now occupies the terminal.
export function inAttemptWorktree(run: Run, term: LabelledTerminal & Partial<Pick<CoreTerminal, 'cwd' | 'foreground'>>) {
  const cwd = term.foreground?.cwd
  return term.cwd === run.worktree && (cwd === undefined || cwd === run.worktree)
}

// Core adoption and reports take the existing checkout only; never create it to validate it.
export async function checkAttemptBranch(deps: Pick<PmLaunchDeps, 'call' | 'store'>, on: string | undefined, run: Run, task: Task): Promise<string | undefined> {
  const p = await deps.store.project(task.project)
  const home = p && await homeOf(deps, on)
  const repo = p && home && cloneOn(p, run.machine, home)
  if (!repo) return 'its project clone is not known on this machine'
  const r = await exec(deps, on, ATTEMPT_SCRIPT, [repo, run.worktree, run.branch, task.attempts!.from, '', 'verify'])
  if (r.code !== 0) return last(r.out) || 'could not verify its existing worktree'
}
