// Where one attempt at a task works, when several run side by side (shared/pm/attempts.ts):
// its own worktree and branch, all from one commit however late or wherever each starts,
// and git hooks that refuse its pushes until it is picked.
import { dirname } from 'node:path'
import { ATTEMPT_PUSH, GATE_SCRIPT, gateArgs, gateEnv } from '../../shared/pm/mergeGate'
import type { taskPaths } from '../../shared/pm/run'
import { START_BRANCH_SCRIPT, exec, type PmLaunchDeps } from './pmLaunch'

type Deps = Pick<PmLaunchDeps, 'call'>
const last = (out: string) => out.split('\n').pop()!.trim()

// The commit the attempts start from: the base branch ($2, '' the repository's current one)
// as origin has it now, else the local one when origin has none. Origin out of reach:
// no commit, never an older one.
export const START_COMMIT_SCRIPT = `ref=HEAD
if [ -n "$2" ]; then
  ref=$(${START_BRANCH_SCRIPT}
) || { c=$?; [ $c = 2 ] || { echo "$ref"; exit $c; }; ref=refs/heads/$2; }
  ref=$(printf '%s\\n' "$ref" | tail -n 1)
fi
git -C "$1" rev-parse -q --verify "$ref^{commit}" || { echo "no branch $2"; exit 2; }`

// Read once, for the caller to keep: every attempt gets this same one (placeAttempt).
export async function startCommit(deps: Deps, on: string | undefined, repo: string, base: string): Promise<{ commit: string } | { why: string }> {
  const r = await exec(deps, on, START_COMMIT_SCRIPT, [repo, base]), commit = last(r.out)
  return r.code === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? { commit } : { why: `Could not read the commit to start from: ${commit || 'timeout'}` }
}

// $3 on $4, a commit fetched by its id when the clone lacks it: gone, exit 5, never the
// base's instead. A worktree or a branch already there is taken again only when it was made
// from that commit (kept in the worktree's git folder, as its agent may rename the branch,
// and as the branch's start, which verify counts from): else exit 6, both left as they are.
export const ATTEMPT_SCRIPT = `repo=$1 dir=$2 branch=$3 from=$4 k="branch.$3.wherdrstart"
[ -n "$from" ] || { echo "no commit to start from"; exit 1; }
[ -L "$dir" ] && { echo "its folder is a link"; exit 6; }
start=$(git -C "$repo" config "$k")
if [ -e "$dir/.git" ]; then
  at=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
  [ "$(cat "$at/wherdr-from" 2>/dev/null || echo "$start")" = "$from" ] && exit 0
  echo "its folder was made from another commit"; exit 6
fi
has() { git -C "$repo" cat-file -e "$from^{commit}" 2>/dev/null; }
has || git -C "$repo" fetch -q origin "$from" 2>/dev/null
has || { echo "commit $(printf %.7s "$from") is not in this clone nor on origin"; exit 5; }
mkdir -p "$(dirname "$dir")" || exit 1
if git -C "$repo" rev-parse -q --verify "refs/heads/$branch" >/dev/null; then
  [ "$start" = "$from" ] || { echo "branch $branch was made from another commit"; exit 6; }
  git -C "$repo" worktree add "$dir" "$branch" 2>&1 || exit 1
else
  # Before the branch: stopped halfway, the next try knows it. Attempts starting together share the config's lock.
  for t in 1 2 3 4 5; do git -C "$repo" config "$k" "$from" && break; [ $t = 5 ] && exit 1; sleep 1; done
  git -C "$repo" worktree add --no-track -b "$branch" "$dir" "$from" 2>&1 || exit 1
fi
at=$(git -C "$dir" rev-parse --absolute-git-dir) && printf '%s\\n' "$from" > "$at/wherdr-from"`

// The hooks folder ($1, see GATE_SCRIPT), then the proof that git in the worktree ($3)
// reads it from the agent's env: one older than 2.31 ignores it and would push.
export const HOLD_SCRIPT = `${GATE_SCRIPT}
[ "$(GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0="$d" git -C "$3" config core.hooksPath)" = "$d" ] || { echo "git is older than 2.31"; exit 7; }`

// The attempt's worktree on its branch at `from`, and its pushes refused: what its agent's
// env gets, or why it may not start. paths: taskPaths with its letter. The hooks' folder
// is hidden, so it is not listed among the task's files.
export async function placeAttempt(deps: Deps, on: string | undefined, repo: string, paths: ReturnType<typeof taskPaths>, from: string): Promise<{ env: Record<string, string> } | { why: string }> {
  const wt = await exec(deps, on, ATTEMPT_SCRIPT, [repo, paths.worktree, paths.branch, from])
  if (wt.code !== 0) return { why: `git worktree failed: ${last(wt.out) || 'timeout'}` }
  const hooks = `${dirname(paths.instructions)}/.attempt-hooks`
  const held = await exec(deps, on, HOLD_SCRIPT, [...gateArgs(hooks), paths.worktree], ATTEMPT_PUSH)
  return held.code === 0 ? { env: gateEnv(hooks) } : { why: `Could not hold its pushes: ${last(held.out) || 'timeout'}` }
}
