// Saves what is left in a finished task's folder in its own clone, checks the saved
// copy against the folder, then removes the folder; and brings it back. Nothing is
// ever killed, the branch is never touched, and any doubt keeps the folder.
// shared/pm/leftover.ts decides which folder may be looked at.
import { LEFTOVER_MAX_KB, NO_SECRET, SECRET } from '../../shared/pm/leftover'
import { ADMIN_OF, DU_TIMEOUT, REAL_DIR } from './pmCleanup'

// The lock on a folder being removed, with where its work is: one stopped halfway is
// finished by the next try, never saved again with half of its files.
export const REMOVING_SAVED = 'wherdr: removing it, saved in'

// `ok`, then the pid of each process with a file, its program or its working folder in $at,
// or started with a path in it or in $dir (a script is not kept open). This shell and what
// it starts are left out; the ones that started it are not, but for the folder's own path
// among their arguments. Its working folder is always there: without it nothing is known, and no `ok`.
const PROCESSES = `{ ps -A -ww -o pid= -o ppid= -o args= | sed 's/^/a /'; if [ "$(uname -s)" = Darwin ]; then lsof -nP -Fpn 2>/dev/null
  else find /proc/[0-9]*/cwd /proc/[0-9]*/exe /proc/[0-9]*/fd -type l -printf 'p%h\\nn%l\\n' 2>/dev/null; grep -lF -- "$at/" /proc/[0-9]*/maps 2>/dev/null | sed 's/^/m /'; fi; } |
  at=$at dir=$dir awk -v me=$$ 'function in_(n, d) {return n==d || index(n,d "/")==1}
    BEGIN {d=ENVIRON["at"]; e=ENVIRON["dir"]} /^a / {up[$2]=$3; if (index($0,d "/") || index($0,e "/")) s[$2]; else if (index($0 " ",d " ") || index($0 " ",e " ")) named[$2]; next}
    /^m / {gsub(/[^0-9]/,""); s[$0]; next} /^p/ {p=$0; gsub(/[^0-9]/,"",p); if (p==me) ok="ok"} /^n/ {if (in_(substr($0,2),d)) s[p]}
    END {if (!(me in up)) ok=""; for (p=me; p>1; p=up[p]) own[p]; for (p in named) if (!(p in own)) s[p]; for (p in s) {for (q=p; q>1 && q!=me; q=up[q]); if (q!=me) l=l " " p} print ok l}'`

// $1 clone, $2 folder, $3 where to save (archiveRef). Prints `saved <ref>`, `ignored <KB>
// <path>` for each large one thrown away and `freed <KB>`. Exit 3: the folder stays, the
// last line says why. Saved as git stash does, always: a commit of the files whose first
// parent is the folder's commit and whose second holds the staged ones. What is in the
// folder is read from the disk, never taken from git alone. For the last check it is
// renamed (\`.removing-<name>\` beside it), so that nothing can write to it by its path; it
// gets its name back unless it goes.
export const LEFTOVER_SAVE_SCRIPT = `repo=$1 dir=$2 ref=$3 mine= ix= r=
stay() { printf '%s\\n' "$1"; exit 3; }
unset $(git rev-parse --local-env-vars)
[ -L "$dir" ] && stay 'its folder is a link'
${REAL_DIR}
${ADMIN_OF}
[ -n "$admin" ] || stay 'the folder is not a worktree of the project'
at=$dir away=\${dir%/*}/.removing-\${dir##*/}
export LC_ALL=C GIT_AUTHOR_NAME=wherdr GIT_AUTHOR_EMAIL=wherdr@localhost GIT_COMMITTER_NAME=wherdr GIT_COMMITTER_EMAIL=wherdr@localhost
free() { [ ! -e "$1" ] && [ ! -L "$1" ]; }
end() {
  rm -rf "$x"
  if [ "$at" = "$away" ] && [ -d "$away" ]; then free "$dir" && mv "$away" "$dir" || { echo "it is now in $away: its own name is taken"; return; }; fi
  [ -z "$mine" ] || git -C "$repo" worktree unlock "$dir"
}
x=$(mktemp -d) || exit 1
trap end EXIT; trap 'exit 1' HUP INT TERM
g() { GIT_INDEX_FILE=\${ix:-$admin/index} git --git-dir="$admin" --work-tree="$at" -C "$at" -c submodule.recurse=false -c core.fsmonitor=false -c core.fileMode=true -c core.splitIndex=false -c core.hooksPath=/dev/null -c core.fsync=all "$@"; }
# names <file> <git command> <arguments>: the names it gives, one per line as they are (scan refuses control characters in one).
names() { o=$1 c=$2; shift 2; g "$c" -z "$@" > "$x/z" && tr '\\0' '\\n' < "$x/z" > "$o" || exit 1; }
nul() { tr '\\n' '\\0' < "$1"; }
# Someone or something is at work in it.
busy() {
  l=$(${PROCESSES})
  case $l in ok) ;; ok*) stay "a process works in it (pid\${l#ok})";; *) stay 'the processes working in it could not be listed';; esac
  for f in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG rebase-merge rebase-apply sequencer; do [ ! -e "$admin/$f" ] || stay 'a merge, rebase or the like is under way'; done
  m=$(mount) && [ -n "$m" ] || stay 'what is mounted could not be listed'
  case $m in *" on $at "*|*" on $at/"*) stay 'it is a mount, or something is mounted in it';; esac
  [ ! -e "$admin/index.lock" ] || stay 'git is at work in it'
  [ -f "$admin/index" ] || stay 'its git index is missing'
  for f in refs modules; do [ ! -d "$admin/$f" ] || { o=$(find "$admin/$f" -type f) && [ -z "$o" ]; } || stay 'git keeps more for it (a submodule, or references of its own)'; done
}
# The staged files as a tree, from a copy: the folder's own index is never written.
staged() { cp "$admin/index" "$x/i" && ix=$x/i && g write-tree; }
# An index of $2 without git's notes on dates and sizes: every file is read again.
fresh() { rm -f "$1"; ix=$1; g read-tree "$2" || exit 1; g update-index -q --refresh > /dev/null; }
# No line of $2 matches $1; false too when that cannot be told.
none() { awk "/$1/ {bad=1; exit} END {exit bad}" "$2"; }
# The names in these files that look like a secret, in $x/secrets.
secrets() { awk '{n=tolower($0)} n ~ /${SECRET.replaceAll('/', '\\/')}/ && n !~ /${NO_SECRET.replaceAll('/', '\\/')}/' "$@" > "$x/secrets" || exit 1; }
changed() { secrets "$1"; [ ! -s "$x/secrets" ] || stay "$(head -n 1 "$x/secrets") looks like a secret, and it was changed"; }
look() { (cd "$at" && find . "$@") 2>> "$x/e" || echo find >> "$x/e"; }
# What is on the disk, against the index $ix: $x/keep, to save, is all git neither tracks nor
# ignores, but the secrets the clone has too. Any other secret, ignored or not, a repository,
# a file that cannot be read or that git does not see keeps the folder.
scan() {
  : > "$x/e"; look -name '*[[:cntrl:]]*' > "$x/odd"
  [ ! -s "$x/odd" ] || stay 'a name in it has a control character (a tab, a line break)'
  look \\( -name .git ! \\( -path ./.git -type f \\) -o -name .hg -o -name .jj -o -name HEAD -o -type d ! -perm -700 -o -type f ! -perm -400 -o \\( -type d -o -type f \\) ! -user "$(id -u)" \\) > "$x/odd"
  look \\( -type f -o -type l \\) ! -path ./.git > "$x/found"
  [ ! -s "$x/e" ] || stay "not everything in it can be read: $(head -n 1 "$x/e" | cut -c1-200)"
  while IFS= read -r f; do
    case $f in */HEAD) [ -d "$at/\${f%HEAD}objects" ];; */.git|*/.hg|*/.jj) ;; *) [ -r "$at/$f" ] && { [ ! -d "$at/$f" ] || [ -w "$at/$f" ]; } || stay "$f cannot be read or removed"; false;; esac && stay "another repository is in it: $f"
  done < "$x/odd"
  names "$x/tracked" ls-files; names "$x/new" ls-files -o --exclude-standard; names "$x/ignored" ls-files -o -i --exclude-standard
  awk 'FILENAME != ARGV[4] {known[$0]; next} !(substr($0, 3) in known) {print substr($0, 3)}' "$x/tracked" "$x/new" "$x/ignored" "$x/found" > "$x/odd" || exit 1
  [ ! -s "$x/odd" ] || stay "git does not see $(head -n 1 "$x/odd") (another name differs only in its case?)"
  secrets "$x/new" "$x/ignored"; : > "$x/drop"
  while IFS= read -r f; do
    # The clone's own copy: a file, not a link that leads back here.
    [ -f "$at/$f" ] && [ ! -L "$repo/$f" ] && up=$(cd "$repo/$(dirname "./$f")" 2>/dev/null && pwd -P) && case $up/ in "$at"/*) false;; esac && cmp -s "$at/$f" "$repo/$f" || stay "$f looks like a secret, and the clone does not have the same one"
    [ -L "$at/$f" ] || printf '%s\\n' "$f" >> "$x/drop"
  done < "$x/secrets"
  awk 'FILENAME == ARGV[1] {drop[$0]; next} !($0 in drop)' "$x/drop" "$x/new" > "$x/keep" || exit 1
}
# What each file of $x/tracked is in folder $1: a link and where to, a program, a file.
kinds() (
  cd "$1" && while IFS= read -r f; do
    if [ -L "./$f" ]; then k="l $(readlink "./$f" | cksum)"; elif [ -f "./$f" ]; then [ -x "./$f" ] && k=x || k=f; elif [ -e "./$f" ]; then k=d; else k=-; fi
    printf '%s\\t%s\\n' "$k" "$f"
  done < "$x/tracked"
)
# $s: the first name in $3 whose line in $1 is not the one in $2.
differs() { s=$(awk 'FILENAME == ARGV[1] {a[FNR]=$0; next} FILENAME == ARGV[2] {b[FNR]=$0; next} !(FNR in a) || !(FNR in b) || a[FNR] != b[FNR] {sub(/^[.]\\//, ""); print; exit}' "$1" "$2" "$3") || exit 1; }
# $s: the first file of $1, what the index $ix holds, that would not come back as it is on the
# disk, byte for byte, whatever git thinks of it (a filter, line endings, links): $1 is brought
# back elsewhere, as the restore does. $2: files that are gone are fine.
same() {
  names "$x/tracked" ls-files
  [ -d "$x/back" ] || { mkdir "$x/back" && (at=$x/back ix=$x/j; g -c core.sparseCheckout=false read-tree -u --reset "$1") 2>&1; } || exit 1
  kinds "$at" > "$x/a" && kinds "$x/back" > "$x/b" || exit 1
  if [ -n "$2" ]; then awk 'FILENAME == ARGV[1] {if (/^-/) gone[FNR]; next} !(FNR in gone)' "$x/a" "$x/tracked" > "$x/t" && mv "$x/t" "$x/tracked" && kinds "$at" > "$x/a" && kinds "$x/back" > "$x/b" || exit 1; fi
  differs "$x/a" "$x/b" "$x/tracked"; [ -z "$s" ] || return 0
  awk -F'\\t' '/^[fx]/ {print "./" $2}' "$x/a" > "$x/files" || exit 1
  raw "$at" "$x/a"; raw "$x/back" "$x/b"; differs "$x/a" "$x/b" "$x/files"
}
raw() { g -C "$1" hash-object --no-filters --stdin-paths < "$x/files" > "$2" || exit 1; }
# The folder is what $r holds; $1: but for the files a removal stopped halfway deleted.
check() {
  [ "$(g rev-parse HEAD)" = "$(g rev-parse "$r^1")" ] && [ "$(staged)" = "$(g rev-parse "$r^2^{tree}")" ] || return 1
  fresh "$x/c" "$r"
  scan; [ ! -s "$x/keep" ] || return 1
  same "$r" "$1"; [ -z "$s" ]
}
if [ -f "$admin/locked" ]; then
  l=$(cat "$admin/locked")
  case $l in "${REMOVING_SAVED} $ref"|"${REMOVING_SAVED} $ref"-[0-9]*) r=\${l#"${REMOVING_SAVED} "};; *) stay "locked: $(printf %s "$l" | head -c 200)";; esac
fi
# Killed before it could give the folder its name back.
free "$away" || { [ -n "$r" ] && free "$dir" && mv "$away" "$dir"; } || stay "$away is in the way"
[ -n "$r" ] || [ -d "$dir" ] || stay 'its folder is gone'
[ -d "$dir" ] || { echo "saved $r"; git -C "$repo" worktree remove -f -f "$dir" 2>&1; exit; }
busy
if [ -n "$r" ]; then half=1; else half=
  [ -e "$dir/.git" ] || stay 'its .git file is missing'
  head=$(g rev-parse -q --verify 'HEAD^{commit}') || stay 'it has no commit'
  o=$(g ls-files -u) && [ -z "$o" ] || stay 'it has conflicts'
  g ls-files -v > "$x/flags" && none '^[a-zS]' "$x/flags" || stay 'files of it are hidden from git (assume-unchanged or skip-worktree)'
  index=$(staged) || exit 1
  fresh "$x/w" "$index"
  # Added with -N, a file is in the index and in no tree.
  g ls-files > "$x/tree" && awk 'FILENAME == ARGV[1] {n++; next} {n--} END {exit n != 0}' "$x/tree" "$x/flags" || stay 'files of it are added without their content (git add -N)'
  # What is staged, then what is new or changed since: each is kept.
  names "$x/big" ls-files -o -m --exclude-standard; g diff-tree -r --no-renames --diff-filter=d "$head" "$index" > "$x/diff" || exit 1
  kb=$({ awk '$2 !~ /^160/ {print $4}' "$x/diff" | g cat-file --batch-check='%(objectsize)'; cd "$dir" && nul "$x/big" | xargs -0 ls -dlnq -- 2>/dev/null | awk '{print $5}'; } | awk '!/^[0-9]+$/ {bad=1} {s += $1} END {if (bad) print "?"; else printf "%d", (s + 1023) / 1024}')
  [ "$kb" -le ${LEFTOVER_MAX_KB} ] || stay "its new and changed files are over ${LEFTOVER_MAX_KB / 1024} MB ($((kb / 1024)) MB)"
  names "$x/names" diff-tree -r --no-renames --diff-filter=d --name-only "$head" "$index"; changed "$x/names"
  names "$x/names" diff-files --diff-filter=d --name-only; changed "$x/names"; scan
  g add -u 2>&1 && nul "$x/keep" | g update-index --add --replace -z --stdin 2>&1 && files=$(g write-tree) || exit 1
  names "$x/names" diff-tree -r --no-renames --diff-filter=d --name-only "$head" "$files"; changed "$x/names"
  g diff-tree -r --no-renames --diff-filter=d "$head" "$files" > "$x/diff" || exit 1
  none '^:[0-9]* 160000' "$x/diff" || stay 'a submodule of it was changed'
  same "$files"; why='as it is (line endings, a filter or links)'
  [ -z "$s" ] || stay "git would not keep $s $why"
  # Each changed file is in git itself, not in what a filter (LFS) stores beside it.
  awk '$2 ~ /^100/ {print $4}' "$x/diff" > "$x/b" && names "$x/names" diff-tree -r --no-renames --diff-filter=d "$head" "$files" && awk 'NR % 2 {m=$2; next} m ~ /^100/ {print "./" $0}' "$x/names" > "$x/files" || exit 1
  raw "$at" "$x/a"; differs "$x/a" "$x/b" "$x/files"
  [ -z "$s" ] || stay "git would not keep $s $why"
  b=$(g symbolic-ref -q HEAD)
  m=$(echo "wherdr: left in \${dir##*/}"; [ -z "$b" ] || printf '\\nBranch: %s\\n' "\${b#refs/heads/}")
  want=$(printf '%s\\n' "$files" "$head" "$index" "$m")
  r=$ref n=1
  # The first name that is free, or that a try before this one saved the same work under.
  while g rev-parse -q --verify "$r" > /dev/null && [ "$(g rev-parse "$r^{tree}" "$r^1" "$r^2^{tree}" 2>/dev/null; g log -1 --format=%B "$r")" != "$want" ]; do n=$((n + 1)); r=$ref-$n; done
  g rev-parse -q --verify "$r" > /dev/null || {
    i=$(echo 'wherdr: the staged files' | g commit-tree "$index" -p "$head") && c=$(printf '%s\\n' "$m" | g commit-tree "$files" -p "$head" -p "$i") && g update-ref "$r" "$c" '' 2>&1
  } || exit 1
  g rev-list --objects "$r" "^$head" > "$x/list" && cut -d' ' -f1 "$x/list" | g cat-file --batch-check > "$x/has" && none 'missing$' "$x/has" || { echo "git did not keep all of $r"; exit 1; }
fi
echo "saved $r"
if t=$(command -v timeout || command -v gtimeout); then
  ix=; (cd "$dir" && g ls-files -o -i --exclude-standard --directory -z | "$t" ${DU_TIMEOUT} xargs -0 du -sk -- 2>/dev/null | awk -F'\\t' '$1 >= 10240 && $2 != "." {print "ignored " $1 " " $2}')
  freed="freed $("$t" ${DU_TIMEOUT} du -sk "$dir" 2>/dev/null | cut -f1)"
fi
# Fails on a lock someone else put meanwhile.
[ -n "$half" ] || { git -C "$repo" worktree lock --reason "${REMOVING_SAVED} $r" "$dir" 2>&1 && mine=1; } || exit 3
# From here only who already has it open could still write, and busy finds that one.
at=$away; mv "$dir" "$away" 2>&1 || { at=$dir; exit 3; }
busy
check $half || stay "it changed since it was saved in $r"
mine=
rm -rf "$away" 2>&1 && git -C "$repo" worktree remove -f -f "$dir" 2>&1 || exit 1
echo "$freed"`

// $1 clone, $2 folder, $3 the saved work: the folder again, its uncommitted files too,
// staged ones staged. On its branch (made again when gone); on none (`detached`) when that
// one moved on or is in use, or the folder was on none. Exit 3: nothing done, and why.
export const LEFTOVER_RESTORE_SCRIPT = `repo=$1 dir=$2 ref=$3
stay() { printf '%s\\n' "$1"; exit 3; }
unset $(git rev-parse --local-env-vars)
g() { git -C "$repo" -c core.hooksPath=/dev/null -c submodule.recurse=false "$@"; }
[ ! -e "$dir" ] && [ ! -L "$dir" ] || stay 'its folder is already there'
c=$(g rev-parse -q --verify "$ref^{commit}") && index=$(g rev-parse -q --verify "$c^2^{tree}") && head=$(g rev-parse -q --verify "$c^1") || stay "nothing is saved in $ref"
b=$(g log -1 --format=%B "$c" | sed -n 's/^Branch: //p')
if [ -z "$b" ]; then set -- --detach "$dir" "$head"
elif ! tip=$(g rev-parse -q --verify "refs/heads/$b"); then set -- -b "$b" "$dir" "$head"
elif [ "$tip" != "$head" ] || g worktree list --porcelain | grep -qxF "branch refs/heads/$b"; then b=; set -- --detach "$dir" "$head"
else set -- "$dir" "$b"; fi
# All its files at once, with their own attributes, whatever part of itself the clone shows.
g worktree add -q --no-checkout "$@" 2>&1 || exit 1
w() { git -C "$dir" -c core.sparseCheckout=false -c submodule.recurse=false "$@"; }
w read-tree -u --reset "$c" 2>&1 && w read-tree --reset "$index" 2>&1 || { g worktree remove -f "$dir"; echo "git could not bring back $ref"; exit 1; }
w update-index -q --refresh > /dev/null
[ -n "$b" ] && printf 'branch %s\\n' "$b" || echo detached`
