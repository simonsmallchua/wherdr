// "Move to…": a started task goes on on another machine its project allows. Its
// agent is stopped, its uncommitted work committed (WIP) and pushed, its
// worktree made there from the pushed branch, its conversation copied there
// (carry.ts), and its agent started there. Until that agent runs, everything stays
// at the source, where the task goes on when a step fails. The user asks for it, or a
// coordinator (task move), never the engine. Pure: server/utils/pmMove.ts carries it out.
import type { Task } from './run'
import type { BoardMachine } from './board'
import type { PlannedStep } from './steps'
import type { Stopped } from './stop'
import { canTakeUp } from './park'
import { recovering } from './incident'
import { racingRefusal } from './attempts'

// A move under way, or (failed) the last one that did not go through.
export interface Move {
  to: string // machine key
  toLabel: string
  from: string
  fromLabel: string
  by: string // who asked, as the task's log names them
  why?: string // a coordinator's reason
  at: number
  run?: string // the source's worker run, taken up again when the move fails
  was?: Stopped // it was stopped when the move began: stopped again when it fails
  base?: string // its branch's last commit before this move: only a commit made on it is this move's
  wip?: string // the commit that holds the work not committed at the source
  made?: { repo: string, worktree: string, head: string } // the worktree this move makes on the target, at that commit: removed when it fails
  left?: string[] // ignored files that stay at the source
  stays?: string[] // files beside its conversation that stay there: not part of it, or with a key or a login
  fresh?: string // why its conversation does not go across: a new agent reads a handover note
  talk?: { file: string, session: string } // its conversation's copy on the target, and its Run.session there
  back?: string // the step that failed, and why: the task is on its way back to the source
  waits?: string // what the end of the move, or that way back, waits for
  failed?: string // the same as back, once the task is back
}

// What the task's sheet offers: the other machines, or why not now; the last failure.
// fresh: its agent is one whose conversation does not go across.
export interface CardMove { from: string, to: BoardMachine[], fresh?: true, refused?: string, failed?: string }

export const movingNow = (t: Pick<Task, 'move'>) => (t.move && !t.move.failed ? t.move : undefined)
export const movingText = (m: Pick<Move, 'toLabel' | 'fromLabel' | 'back' | 'waits'>) => `${m.back ? `Going back to ${m.fromLabel}` : `Moving to ${m.toLabel}`}${m.waits ? `: ${m.waits}` : ''}`
// Why anything else may not touch the task meanwhile, or undefined.
export const movingRefusal = (t: Pick<Task, 'id' | 'move'>) => {
  const m = movingNow(t)
  return m && `${t.id} is moving to ${m.toLabel}: wait until it is done`
}

type Worker = { program: string, session?: string }
// Why the task cannot move now, or undefined: only at its worker's step, its agent at work or
// stopped. worker: its last worker; live: that one still runs.
export function moveRefusal(task: Task, step: PlannedStep | undefined, worker: Worker | undefined, live: boolean): string | undefined {
  if (task.kind === 'feature') return `${task.id} is a feature: it runs no agent`
  if (task.step?.done) return `${task.id} is done`
  if (!task.step?.started || !worker) return `${task.id} has not started: use Start on…`
  const moving = racingRefusal(task) ?? movingRefusal(task)
  if (moving) return moving
  if (step?.holder !== 'worker') return `${task.id} is at the step ${step?.id ?? '?'}, which its worker does not hold: a task moves only at its worker's step`
  if (task.parked) return task.parked.room ? `${task.id} is paused for room: resume it first` : `${task.id} waits for ${task.parked.on}: it moves once that is over`
  if (task.stopped) return
  if (recovering(task)) return `${task.id} waits for its agent to start again: move it then, or stop it first`
  if (task.state === 'waiting' || task.step.yourTurn) return `${task.id} waits for you: answer it, or stop it, first`
  if (task.state !== 'working' || !live) return `${task.id} has no agent running now: wait for it to start again, or stop the task first`
  if (worker.program === 'omp' && !canTakeUp(worker)) return `wherdr does not know the session of ${task.id}'s omp agent yet (omp writes it with its first reply), so a failed move could not go back to it: try again in a minute`
}

const HEAD = `export GIT_TERMINAL_PROMPT=0
no() { echo "$1"; exit 3; }
`
// The worktree ($dir) is on the task's branch ($b), and all its changes can be in a commit of it.
const STILL = `[ -e "$dir/.git" ] || no "its worktree is gone"
on=$(git -C "$dir" symbolic-ref -q --short HEAD)
[ "$on" = "$b" ] || no "its worktree is on \${on:-no branch}, not on the task's branch $b"
g=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
for f in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do [ -e "$g/$f" ] && no "a rebase or a merge is under way in its worktree"; done
sub=$(git -C "$dir" status --porcelain=v2 --ignore-submodules=none | awk '$1 != "?" && $3 ~ /^S/ && $3 != "S..." { print $9; exit }')
[ -z "$sub" ] || no "it has changes inside the submodule $sub: they would not travel"`

// Read-only, before the agent is touched: may the branch ($2) of the worktree ($1) be
// pushed? $3…: the protected branches wherdr knows; the remote's default branch is one too.
export const MOVE_CHECK_SCRIPT = `${HEAD}dir=$1 b=$2; shift 2
${STILL}
git -C "$dir" remote get-url origin >/dev/null 2>&1 || no "the project has no remote (origin) to carry the branch"
main=$(git -C "$dir" ls-remote --symref origin HEAD 2>/dev/null | awk '$1 == "ref:" { sub("refs/heads/", "", $2); print $2; exit }')
for p in "$main" "$@"; do [ "$b" = "$p" ] && no "$b is a protected branch: wherdr never pushes to it"; done
out=$(git -C "$dir" push --no-verify --dry-run origin "HEAD:refs/heads/$b" 2>&1) || no "the push of $b would be refused: $(printf %s "$out" | tail -n 3 | tr '\\n' ' ')"
exit 0`

// The work not committed becomes one commit, the repository's own hooks included.
// Prints \`left <path>\` per ignored file or folder, \`wip <sha>\` when it committed, then
// \`start <sha>\` and \`taken <sha>\` (WORKTREE_SCRIPT's records) and \`head <sha>\`.
// Refused, the changes are as they were, only unstaged. $3: the message, $4: the agents' temp folder.
// The agent may have changed branch before it ended: checked again.
export const MOVE_COMMIT_SCRIPT = `${HEAD}cd "$1" || exit 1
dir=$1 b=$2 wip=
${STILL}
git -c core.quotePath=false ls-files -o -i --exclude-standard --directory | while IFS= read -r f; do
  [ "$f" = "$4/" ] || [ -L "\${f%/}" ] || echo "left $f"
done
back() { git reset -q; no "$1"; }
git add -A 2>/dev/null || back "git could not add its changes"
if ! git diff --cached --quiet; then
  sub=$(git diff --cached --raw --abbrev | awk -F'\\t' '{ split($1, m, " "); if (m[2] == "160000") { print $2; exit } }')
  [ -z "$sub" ] || back "$sub is another git repository inside the worktree: its content would not travel"
  out=$(git -c commit.gpgsign=false commit -q -m "$3" 2>&1) || back "git commit was refused: $(printf %s "$out" | tail -n 3 | tr '\\n' ' ')"
  wip=$(git rev-parse HEAD)
fi
rest=$(git status --porcelain --ignore-submodules=none) || no "git status failed"
[ -z "$rest" ] || { [ -z "$wip" ] || git reset -q "$wip^"; no "changes were left out of the commit (a hook, or a submodule)"; }
[ -z "$wip" ] || echo "wip $wip"
for k in start taken; do v=$(git config "branch.$b.wherdr$k") && echo "$k $v"; done
echo "head $(git rev-parse "refs/heads/$b")"`

// All that pushing the commit $2 of the worktree $1 makes public: the messages and the added
// lines of each commit that is not where the push goes, binary files too. What is there is asked
// of it now (every push URL): the clone's own origin/* may be another repository's, from before. Written to a file, \`<bytes> <path>\` printed.
export const MOVE_OUTGOING_SCRIPT = `${HEAD}export LC_ALL=C
t=$(mktemp) || exit 1
fail() { rm -f "$t"; no "$1"; }
trap 'set +f; rm -f "$t".?' EXIT
n=0 IFS='
'
set -f
for u in $(git -C "$1" remote get-url --push --all origin); do
  n=$((n + 1))
  git -C "$1" ls-remote "$u" > "$t.r" || fail "what the remote already has could not be read"
  cut -f 1 "$t.r" | sort -u > "$t.u"
  # Its branches' commits this clone lacks: fetched, or all that is under them would count as new.
  awk '$2 ~ "^refs/heads/" { print $1 }' "$t.r" | git -C "$1" cat-file --batch-check | awk '$2 == "missing" { print $1 }' > "$t.f"
  [ ! -s "$t.f" ] || xargs -n 200 git -C "$1" fetch -q --no-tags "$u" < "$t.f" >/dev/null 2>&1
  cat "$t.u" >> "$t.s"
done
[ "$n" -gt 0 ] || fail "the project has no remote (origin)"
sort "$t.s" | uniq -c | awk -v n="$n" '$1 == n { print $2 }' | git -C "$1" cat-file --batch-check | awk '$2 == "commit" { print "^" $1 }' > "$t.x"
echo "$2" >> "$t.x"
git -C "$1" log --format=%B --stdin < "$t.x" > "$t.m" || fail "the commits to push could not be read"
{ echo "+++ a commit message"; echo "@@"; sed 's/^/+/' "$t.m"; } > "$t"
git -C "$1" -c log.showRoot=true log --format= -p --cc -U0 --text --no-color --no-ext-diff --no-textconv --no-renames --submodule=short --stdin < "$t.x" >> "$t" || fail "the commits to push could not be read"
n=$(($(wc -c < "$t")))
[ "$n" -le 60000000 ] || fail "the commits to push are too large to be checked for leaks ($((n / 1000000)) MB)"
echo "$n $t"`

// The commit $3 as the branch $2. Never forced: origin refuses what is not ahead of it.
export const MOVE_PUSH_SCRIPT = `${HEAD}out=$(git -C "$1" push --no-follow-tags origin "$3:refs/heads/$2" 2>&1) || no "git push was refused: $(printf %s "$out" | tail -n 3 | tr '\\n' ' ')"`

// The WIP commit ($2; '': its answer was lost, known by its message $4) undone, its changes
// back as they were: only this move's, on the task's branch ($3) right after its last commit ($5).
// Kept when the remote has it (or cannot say): the branch then keeps it, or its
// next push would be refused. Prints undone or kept.
export const MOVE_UNDO_SCRIPT = `${HEAD}cd "$1" || exit 1
kept() { echo kept; exit 0; }
[ -n "$5" ] && [ "$(git symbolic-ref -q --short HEAD)" = "$3" ] || kept
h=$(git rev-parse HEAD) w=$2
[ "$h" != "$5" ] || { echo undone; exit 0; }
[ -n "$w" ] || [ "$(git log -1 --format=%s)" != "$4" ] || w=$h
[ "$h" = "$w" ] && [ "$(git rev-parse HEAD^)" = "$5" ] || kept
IFS='
'
set -f
for u in $(git remote get-url --push --all origin); do
  r=$(git ls-remote "$u" "refs/heads/$3" 2>/dev/null) || kept
  case $r in "$w"*) kept;; esac
done
git reset -q "$5" && echo undone`

// The worktree on the target ($1 its clone, $2 the folder, $3 the branch, $4 the pushed
// commit, $5 and $6 the source's wherdrstart and wherdrtaken). One already there (the task was
// here before) or a local branch is only moved forward, to that very commit.
export const MOVE_WORKTREE_SCRIPT = `${HEAD}repo=$1 dir=$2 b=$3 sha=$4
out=$(git -C "$repo" fetch -q origin "+refs/heads/$b:refs/remotes/origin/$b" 2>&1) || no "git fetch failed there: $(printf %s "$out" | tail -n 2 | tr '\\n' ' ')"
[ "$(git -C "$repo" rev-parse "refs/remotes/origin/$b")" = "$sha" ] || no "origin's $b is not at the commit just pushed"
if [ -e "$dir/.git" ]; then
  [ "$(git -C "$dir" symbolic-ref -q --short HEAD)" = "$b" ] && [ -z "$(git -C "$dir" status --porcelain)" ] || no "an older worktree of the task there has changes or another branch: $dir"
  git -C "$dir" merge-base --is-ancestor HEAD "$sha" && git -C "$dir" merge -q --ff-only "$sha" >/dev/null 2>&1 || no "an older worktree of the task there has commits of its own: $dir"
else
  mkdir -p "$(dirname "$dir")" || exit 1
  if git -C "$repo" rev-parse -q --verify "refs/heads/$b" >/dev/null; then
    git -C "$repo" merge-base --is-ancestor "refs/heads/$b" "$sha" || no "the clone there has a branch $b with commits of its own"
    new=-B
  else new=-b; fi
  out=$(git -C "$repo" worktree add --no-track $new "$b" "$dir" "$sha" 2>&1) || no "git worktree failed there: $(printf %s "$out" | tail -n 2 | tr '\\n' ' ')"
fi
[ "$(git -C "$dir" rev-parse HEAD)" = "$sha" ] || no "its worktree there is not at the commit just pushed: $dir"
[ -z "$5" ] || git -C "$repo" config "branch.$b.wherdrstart" "$5"
[ -z "$6" ] || git -C "$repo" config "branch.$b.wherdrtaken" "$6"
exit 0`

// A failed move's worktree on the target: gone with its branch, unless something new is in it
// (git refuses then). $4: the commit it was made at, $5: its temp folder's short link.
export const MOVE_UNMAKE_SCRIPT = `[ ! -e "$2" ] || git -C "$1" worktree remove "$2" 2>&1 || exit 3
[ "$(git -C "$1" rev-parse -q --verify "refs/heads/$3")" = "$4" ] && git -C "$1" branch -q -D "$3"
[ -L "$5" ] && rm -f "$5"
exit 0`

export function parseCommit(out: string) {
  const of = (k: string) => out.split('\n').filter(l => l.startsWith(`${k} `)).map(l => l.slice(k.length + 1))
  return { left: of('left'), wip: of('wip')[0], start: of('start')[0] ?? '', taken: of('taken')[0] ?? '', head: of('head')[0] ?? '' }
}

// Paths only, the first ones: a large project ignores many (all of them: leftLines).
const IGNORED = 'ignored files left behind'
export const BESIDE = 'files beside its conversation left behind'
export const leftText = (left: string[] | undefined, what = IGNORED) =>
  left?.length ? `${what} on it: ${left.slice(0, 20).join(', ')}${left.length > 20 ? ` and ${left.length - 20} more` : ''}` : ''

// Every such path, in log lines of a readable size; none when leftText names them all. A
// task's log keeps 200 lines: past 30 of these, the last one says how many more there are.
export function leftLines(left: string[] | undefined, what = IGNORED): string[] {
  if (!left || left.length <= 20) return []
  const lines: string[] = []
  let named = 0
  for (const path of left) {
    const last = lines.at(-1)
    if (last !== undefined && last.length + path.length < 8000) lines[lines.length - 1] = `${last}, ${path}`
    else if (lines.length < 30) lines.push(path)
    else break
    named++
  }
  return lines.map((l, i) => `${what} (${i + 1} of ${lines.length}): ${l}${i === lines.length - 1 && named < left.length ? ` and ${left.length - named} more` : ''}`)
}

const workLine = (m: Move) => (m.wip ? `The work that was not committed is in the commit ${m.wip.slice(0, 10)} (WIP), already pushed: go on from it, never amend it.` : 'Everything was committed.')

// Added to the handover note of the agent that starts on the target.
export const movedNote = (m: Move, was: string, now: string) => [
  '## Moved to another machine', '',
  `This task was moved from ${m.fromLabel} to ${m.toLabel}. ${workLine(m)}`,
  ...(was !== now ? [`Its worktree was \`${was}\`; it is now \`${now}\`.`] : []),
  ...(m.left?.length ? [`Not carried, because git ignores them: ${m.left.slice(0, 20).join(', ')}. Say so if you need one.`] : []), '',
].join('\n')

// The first message of its conversation, taken up again on the target.
export const movedText = (m: Move, was: string, now: string) => [
  `This task was moved from ${m.fromLabel} to ${m.toLabel}, another machine: you go on there, in the same conversation. ${workLine(m)}`,
  ...(was !== now ? [`Your worktree was ${was}; it is now ${now}: use the new path from now on.`] : []),
  ...(m.left?.length ? [`Not carried, because git ignores them: ${m.left.slice(0, 20).join(', ')}. Say so if you need one.`] : []),
  ...(m.stays?.length ? [`Not carried from your session folder, as they are not part of the conversation or may hold a key or a login: ${m.stays.slice(0, 20).join(', ')}${m.stays.length > 20 ? ` and ${m.stays.length - 20} more` : ''}.`] : []),
  'Programs you left running did not follow. Check git status, then go on with your task where you left it.',
].join('\n')

// The first message of the source's conversation, taken up again.
export const moveFailedText = (m: Move, kept: boolean) =>
  `This task was being moved to ${m.toLabel}, but that failed (${m.failed}): it goes on here, where you left it.${kept && m.wip ? ` Your uncommitted changes are now in the commit ${m.wip.slice(0, 10)} (WIP): go on from it.` : ''} Check git status first.`
