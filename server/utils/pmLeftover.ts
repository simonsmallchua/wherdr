// Saves what is left in a finished task's folder in its own clone, checks the saved
// copy against the folder, then removes the folder; and brings it back. Nothing is
// ever killed, the branch is never touched, and any doubt keeps the folder.
// shared/pm/leftover.ts decides which folder may be looked at.
import { LEFTOVER_MAX_KB, NO_SECRET, SECRET } from '../../shared/pm/leftover'
import { TMP_DIR } from '../../shared/pm/run'
import { ADMIN_OF, DU_TIMEOUT, REAL_DIR } from './pmCleanup'

// The lock on a folder being removed, with where its work is: one stopped halfway is
// finished by the next try, never saved again with half of its files.
export const REMOVING_SAVED = 'wherdr: removing it, saved in'

// Not looked into for secrets or repositories where git ignores them: thrown away.
const SKIPPED = ['node_modules', 'site-packages', TMP_DIR]

// `ok`, then the pid of each process with a file, its program or its working folder in
// $d, or started with a path in it (a script is not kept open), but this shell's own
// family. Its working folder is always there: without it nothing is known, and no `ok`.
const PROCESSES = `{ ps -A -ww -o pid= -o ppid= -o args= | sed 's/^/a /'; if [ "$(uname -s)" = Darwin ]; then lsof -nP -Fpn 2>/dev/null
  else find /proc/[0-9]*/cwd /proc/[0-9]*/exe /proc/[0-9]*/fd -type l -printf 'p%h\\nn%l\\n' 2>/dev/null; fi; } |
  awk -v me=$$ 'BEGIN {d=ENVIRON["d"]} /^a / {up[$2]=$3; if (index($0,d "/") || index($0 " ",d " ")) s[$2]; next} /^p/ {p=$0; gsub(/[^0-9]/,"",p); if (p==me) ok="ok"} /^n/ {n=substr($0,2); if (n==d || index(n,d "/")==1) s[p]}
    END {if (!(me in up)) ok=""; for (p=me; p>1; p=up[p]) own[p]; for (p in s) {for (q=p; q>1 && q!=me; q=up[q]); if (q!=me && !(p in own)) l=l " " p} print ok l}'`

// $1 clone, $2 folder, $3 where to save (archiveRef). Prints `saved <ref>`, `ignored <KB>
// <path>` for each large one thrown away and `freed <KB>`. Exit 3: the folder stays, the
// last line says why. Saved as git stash does, always: a commit of the files whose first
// parent is the folder's commit and whose second holds the staged ones. Names go from git
// to git one per line, quoted by git when they must be.
export const LEFTOVER_SAVE_SCRIPT = `repo=$1 dir=$2 ref=$3 mine= ix= r=
stay() { printf '%s\\n' "$1"; exit 3; }
[ -L "$dir" ] && stay 'its folder is a link'
${REAL_DIR}
${ADMIN_OF}
[ -n "$admin" ] || stay 'the folder is not a worktree of the project'
export LC_ALL=C d="$dir" GIT_AUTHOR_NAME=wherdr GIT_AUTHOR_EMAIL=wherdr@localhost GIT_COMMITTER_NAME=wherdr GIT_COMMITTER_EMAIL=wherdr@localhost
x=$(mktemp -d) || exit 1
trap 'rm -rf "$x"; [ -z "$mine" ] || git -C "$repo" worktree unlock "$dir"' EXIT; trap 'exit 1' HUP INT TERM
g() { GIT_INDEX_FILE=\${ix:-$admin/index} git --git-dir="$admin" --work-tree="$dir" -C "$dir" -c core.fsmonitor=false -c core.fileMode=true -c core.quotePath=false -c core.splitIndex=false -c core.hooksPath=/dev/null -c core.fsync=all "$@"; }
# Someone or something is at work in it.
busy() {
  l=$(${PROCESSES})
  case $l in ok) ;; ok*) stay "a process works in it (pid\${l#ok})";; *) stay 'the processes working in it could not be listed';; esac
  for f in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG rebase-merge rebase-apply sequencer; do [ ! -e "$admin/$f" ] || stay 'a merge, rebase or the like is under way'; done
  ! mount | grep -qF " on $dir/" || stay 'something is mounted in it'
  [ ! -e "$admin/index.lock" ] || stay 'git is at work in it'
  [ -f "$admin/index" ] || stay 'its git index is missing'
}
# The staged files as a tree, from a copy: the folder's own index is never written.
staged() { cp "$admin/index" "$x/i" && ix=$x/i && g write-tree; }
# An index of $2 without git's notes on dates and sizes: every file is read again.
fresh() { rm -f "$1"; ix=$1; g read-tree "$2" || exit 1; g update-index -q --refresh > /dev/null; }
# The names of $1 that look like a secret, in $x/secrets.
secrets() { awk '{n=tolower($0)} n ~ /${SECRET.replaceAll('/', '\\/')}/ && n !~ /${NO_SECRET}/' "$1" > "$x/secrets" || exit 1; }
changed() { secrets "$1"; [ ! -s "$x/secrets" ] || stay "$(head -n 1 "$x/secrets") looks like a secret, and it was changed"; }
# What git does not track, against the index $ix: $x/keep, to save, is all of it but the
# secrets the clone has too; any other secret, repository or unreadable file keeps the folder.
scan() {
  g ls-files -o --exclude-standard > "$x/new" 2> "$x/e" && g ls-files -o -i --exclude-standard > "$x/all" 2>> "$x/e" || exit 1
  awk '!/(^"?|\\/)(${SKIPPED.join('|').replaceAll('.', '[.]')})\\//' "$x/all" > "$x/ignored" || exit 1
  (cd "$dir" && find . \\( ${SKIPPED.map(n => `-name ${n}`).join(' -o ')} \\) -prune -o \\( -name .git ! -path ./.git -o -name HEAD -o -type f \\( ! -perm -400 -o ! -user "$(id -u)" \\) \\) -print) > "$x/odd" 2>> "$x/e"
  [ ! -s "$x/e" ] || stay "not everything in it can be read: $(head -n 1 "$x/e" | cut -c1-200)"
  cat "$x/new" "$x/ignored" > "$x/both" && grep -E '/"?$' "$x/both" >> "$x/odd"
  while IFS= read -r f; do
    case $f in */HEAD) [ -d "$dir/\${f%HEAD}objects" ];; */.git|*/|*/\\") ;; *) [ -r "$dir/$f" ] || stay "$f cannot be read"; false;; esac && stay "another git repository is in it: $f"
  done < "$x/odd"
  secrets "$x/both"
  while IFS= read -r f; do
    # The clone's own copy: a file, not a link that leads back here.
    [ -f "$dir/$f" ] && [ ! -L "$repo/$f" ] && up=$(cd "$repo/$(dirname "./$f")" 2>/dev/null && pwd -P) && case $up/ in "$dir"/*) false;; esac && cmp -s "$dir/$f" "$repo/$f" || stay "$f looks like a secret, and the clone does not have the same one"
  done < "$x/secrets"
  awk 'FILENAME == ARGV[1] {s[$0]; next} !($0 in s)' "$x/secrets" "$x/new" > "$x/keep" || exit 1
}
# The folder is what $r holds; $1: but for the files a removal stopped halfway deleted.
check() {
  [ "$(g rev-parse HEAD)" = "$(g rev-parse "$r^1")" ] && [ "$(staged)" = "$(g rev-parse "$r^2^{tree}")" ] || return 1
  fresh "$x/c" "$r"
  o=$(g diff-files --name-only $1) && [ -z "$o" ] || return 1
  scan; [ ! -s "$x/keep" ]
}
if [ -f "$admin/locked" ]; then
  l=$(cat "$admin/locked")
  case $l in "${REMOVING_SAVED} $ref"|"${REMOVING_SAVED} $ref"-[0-9]*) r=\${l#"${REMOVING_SAVED} "};; *) stay "locked: $(printf %s "$l" | head -c 200)";; esac
fi
[ -n "$r" ] || [ -d "$dir" ] || stay 'its folder is gone'
[ -d "$dir" ] || { echo "saved $r"; git -C "$repo" worktree remove -f -f "$dir" 2>&1; exit; }
busy
if [ -n "$r" ]; then half=--diff-filter=d; else half=
  [ -e "$dir/.git" ] || stay 'its .git file is missing'
  head=$(g rev-parse -q --verify 'HEAD^{commit}') || stay 'it has no commit'
  o=$(g ls-files -u) && [ -z "$o" ] || stay 'it has conflicts'
  g ls-files -v > "$x/flags" && ! grep -q '^[a-zS]' "$x/flags" || stay 'files of it are hidden from git (assume-unchanged or skip-worktree)'
  index=$(staged) || exit 1
  # New and changed since its commit, staged or not.
  fresh "$x/h" "$head"; g ls-files -o -m -z --exclude-standard > "$x/big" || exit 1
  kb=$(cd "$dir" && xargs -0 ls -dlnq -- < "$x/big" 2>/dev/null | awk '{s += $5} END {printf "%d", (s + 1023) / 1024}')
  [ "$kb" -le ${LEFTOVER_MAX_KB} ] || stay "its new and changed files are over ${LEFTOVER_MAX_KB / 1024} MB ($((kb / 1024)) MB)"
  fresh "$x/w" "$index"
  # Added with -N, a file is in the index and in no tree.
  g ls-files > "$x/tree" && [ "$(grep -c . "$x/tree")" = "$(grep -c . "$x/flags")" ] || stay 'files of it are added without their content (git add -N)'
  g diff-tree -r --no-renames --diff-filter=d --name-only "$head" "$index" > "$x/names" && g diff-files --diff-filter=d --name-only >> "$x/names" || exit 1
  changed "$x/names"; scan
  g add -u 2>&1 && g update-index --add --replace --stdin < "$x/keep" 2>&1 && files=$(g write-tree) || exit 1
  g diff-tree -r --no-renames --diff-filter=d "$head" "$files" > "$x/diff" || exit 1
  ! grep -q '^:[0-9]* 160000' "$x/diff" || stay 'a submodule of it was changed'
  cut -f2 "$x/diff" > "$x/names"; changed "$x/names"
  # Each changed file is in git, and would come back, byte for byte: no line ending or filter (LFS) in between.
  awk -F'\\t' '{split($1, a, " ")} a[2] ~ /^100/ {print a[4] "\\t" $2}' "$x/diff" > "$x/ids"
  cut -f2 "$x/ids" > "$x/names"; mkdir "$x/back"
  g checkout-index -q --prefix="$x/back/" --stdin < "$x/names" 2>&1 && g hash-object --no-filters --stdin-paths < "$x/names" > "$x/here" && g -C "$x/back" hash-object --no-filters --stdin-paths < "$x/names" > "$x/there" || exit 1
  s=$(paste "$x/here" "$x/there" "$x/ids" | awk -F'\\t' '$1 != $3 || $2 != $3 {print $4; exit}')
  [ -z "$s" ] || stay "git would not keep $s as it is (line endings or a filter)"
  b=$(g symbolic-ref -q HEAD)
  m=$(echo "wherdr: left in \${dir##*/}"; [ -z "$b" ] || printf '\\nBranch: %s\\n' "\${b#refs/heads/}")
  want=$(printf '%s\\n' "$files" "$head" "$index" "$m")
  r=$ref n=1
  # The first name that is free, or that a try before this one saved the same work under.
  while g rev-parse -q --verify "$r" > /dev/null && [ "$(g rev-parse "$r^{tree}" "$r^1" "$r^2^{tree}" 2>/dev/null; g log -1 --format=%B "$r")" != "$want" ]; do n=$((n + 1)); r=$ref-$n; done
  g rev-parse -q --verify "$r" > /dev/null || {
    i=$(echo 'wherdr: the staged files' | g commit-tree "$index" -p "$head") && c=$(printf '%s\\n' "$m" | g commit-tree "$files" -p "$head" -p "$i") && g update-ref "$r" "$c" '' 2>&1
  } || exit 1
  g rev-list --objects "$r" "^$head" > "$x/list" && cut -d' ' -f1 "$x/list" | g cat-file --batch-check > "$x/has" && ! grep -q 'missing$' "$x/has" || { echo "git did not keep all of $r"; exit 1; }
fi
echo "saved $r"
if t=$(command -v timeout || command -v gtimeout); then
  ix=; (cd "$dir" && g ls-files -o -i --exclude-standard --directory -z | "$t" ${DU_TIMEOUT} xargs -0 du -sk -- 2>/dev/null | awk -F'\\t' '$1 >= 10240 && $2 != "." {print "ignored " $1 " " $2}')
  freed="freed $("$t" ${DU_TIMEOUT} du -sk "$dir" 2>/dev/null | cut -f1)"
fi
# Fails on a lock someone else put meanwhile.
[ -n "$half" ] || { git -C "$repo" worktree lock --reason "${REMOVING_SAVED} $r" "$dir" 2>&1 && mine=1; } || exit 3
check $half || stay "it changed since it was saved in $r"
busy; mine=
[ -e "$dir/.git" ] || printf 'gitdir: %s\\n' "$admin" > "$dir/.git" || exit 1
git -C "$repo" worktree remove -f -f "$dir" 2>&1 || exit 1
echo "$freed"`

// $1 clone, $2 folder, $3 the saved work: the folder again, its uncommitted files too,
// staged ones staged. On its branch (made again when gone); on none (`detached`) when that
// one moved on or is in use, or the folder was on none. Exit 3: nothing done, and why.
export const LEFTOVER_RESTORE_SCRIPT = `repo=$1 dir=$2 ref=$3
stay() { printf '%s\\n' "$1"; exit 3; }
g() { git -C "$repo" -c core.hooksPath=/dev/null "$@"; }
[ ! -e "$dir" ] && [ ! -L "$dir" ] || stay 'its folder is already there'
c=$(g rev-parse -q --verify "$ref^{commit}") && index=$(g rev-parse -q --verify "$c^2^{tree}") && head=$(g rev-parse -q --verify "$c^1") || stay "nothing is saved in $ref"
b=$(g log -1 --format=%B "$c" | sed -n 's/^Branch: //p')
if [ -z "$b" ]; then set -- --detach "$dir" "$head"
elif ! tip=$(g rev-parse -q --verify "refs/heads/$b"); then set -- -b "$b" "$dir" "$head"
elif [ "$tip" != "$head" ] || g worktree list --porcelain | grep -qxF "branch refs/heads/$b"; then b=; set -- --detach "$dir" "$head"
else set -- "$dir" "$b"; fi
g worktree add -q "$@" 2>&1 || exit 1
git -C "$dir" read-tree -u --reset "$c" 2>&1 && git -C "$dir" read-tree --reset "$index" 2>&1 || { g worktree remove -f "$dir"; echo "git could not bring back $ref"; exit 1; }
git -C "$dir" update-index -q --refresh > /dev/null
[ -n "$b" ] && printf 'branch %s\\n' "$b" || echo detached`
