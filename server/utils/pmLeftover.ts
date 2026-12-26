// Saves what is left in a finished task's folder in its own clone, then moves the folder
// aside, into a folder of wherdr's own on the same disk; a day later, unchanged, it is
// deleted there. Until then the restore moves it back; after that, it makes it again from
// what was saved. Nothing is ever killed, the branch is never touched, and any doubt keeps
// the folder. shared/pm/leftover.ts decides which folder may be looked at.
//
// Moved aside, a folder is <private folder>/<name of the saved work>/folder, and beside it:
//   record   where it was, its identity, and the commit it is saved in; dated when the save began
//   files    names, modes and digests, including ignored files, never their contents
//   moved    when it was moved
//   checked  a day later, all of it was found unchanged: it is deleting/ from now on
// Each step can be cut short anywhere: the next call of the same script goes on from there.
import { quote } from '../../shared/codexLaunch'
import { ARCHIVE, ARCHIVE_COPY, LEFTOVER_DAY, LEFTOVER_MAX_KB, NO_SECRET, SECRET } from '../../shared/pm/leftover'
import { ADMIN_OF, DU_TIMEOUT, REAL_DIR } from './pmCleanup'

// The lock on a folder moved aside, before its place there.
export const MOVED_LOCK = 'wherdr: moved aside to'

// One operation in the private folder at a time, including recovery of a cut-short one.
// Keep its descriptor open across exec: the last process to close it releases the lock.
const locked = (arg: 1 | 4, script: string) => `${arg === 4
  ? '(umask 077; mkdir -p "$4") || { echo "the private folder cannot be used"; exit 3; }'
  : '[ -d "$1" ] && [ ! -L "$1" ] || { echo "nothing is in $1/$2"; exit 3; }'}
exec perl -MFcntl=:flock,O_RDONLY,O_NOFOLLOW,O_NONBLOCK,F_SETFD -MCwd=abs_path -e '
  sub refuse { print "the private folder cannot be used\\n"; exit 3 }
  my $script = shift;
  my $path = $ARGV[${arg - 1}];
  $path =~ s{/+$}{};
  -d $path && sysopen(my $lock, $path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK) or refuse();
  -d $lock && -O $lock or refuse();
  flock($lock, LOCK_EX | LOCK_NB) or do { print "the private folder is busy\\n"; exit 3 };
  my $real = abs_path($path) or refuse();
  my @dir = stat($lock);
  my @named = lstat($real);
  @dir && @named && $dir[0] == $named[0] && $dir[1] == $named[1] or refuse();
  chmod(0700, $lock) && fcntl($lock, F_SETFD, 0) or refuse();
  $ARGV[${arg - 1}] = $real;
  exec "/bin/sh", "-c", $script, "sh", @ARGV or refuse();
' -- ${quote(script)} "$@"`

const COMMON = `stay() { printf '%s\\n' "$1"; exit 3; }
unset $(git rev-parse --local-env-vars)
export LC_ALL=C GIT_AUTHOR_NAME=wherdr GIT_AUTHOR_EMAIL=wherdr@localhost GIT_COMMITTER_NAME=wherdr GIT_COMMITTER_EMAIL=wherdr@localhost
free() { [ ! -e "$1" ] && [ ! -L "$1" ]; }
# The disk and the number of a folder, in $id.
inode() { id=$(stat -c '%d %i' "$1" 2>/dev/null || stat -f '%d %i' "$1") && [ -n "$id" ]; }
# What the record of $slot says of $1.
of() { sed -n "s/^$1 //p" "$slot/record"; }
# A disk renumbered after a reboot is a reason to keep the folder, not to guess.
recorded() { [ ! -L "$1" ] && inode "$1" && [ "$id" = "$(of device) $(of inode)" ]; }
same_folder() { recorded "$slot/$1" || stay "$slot/$1 is not the folder that was moved there"; }
# $1 is a direct reference to the commit $2.
holds() { ! git -C "$repo" symbolic-ref -q "$1" > /dev/null && [ "$(git -C "$repo" rev-parse -q --verify "$1")" = "$2" ]; }
# The folder $at is the worktree $admin, not another one put at its path.
own() { [ -f "$at/.git" ] && [ ! -L "$at/.git" ] && p=$(sed -n 's/^gitdir: //p' "$at/.git") && [ -n "$p" ] && p=$(cd "$at" && cd "$p" 2>/dev/null && pwd -P) && [ "$p" = "$(cd "$admin" && pwd -P)" ]; }
# Git moves folder $1 to $2: one rename. Its notes on where to may be missing after it (note),
# and only this folder's are written: 'worktree repair' looks at all of them.
move() { git -C "$repo" -c worktree.useRelativePaths=false worktree move -f -f "$1" "$2" 2>&1 || [ -d "$2" ]; }
note() { own || stay "$at: its .git file leads elsewhere"; [ "$(cat "$admin/gitdir")" = "$at/.git" ] || printf '%s\n' "$at/.git" > "$admin/gitdir" || exit 1; }
# Git knows the folder is in $slot, and since when it is there.
settle() {
  same_folder folder; admin=$(of admin) at=$slot/folder; note
  [ -s "$slot/moved" ] || { date +%s > "$slot/moved.new" && [ -s "$slot/moved.new" ] && mv "$slot/moved.new" "$slot/moved"; } || exit 1
}
# The lock on its index a deletion that was cut short left.
unlock() { [ "$(cat "$admin/index.lock" 2>/dev/null)" != wherdr ] || rm -f "$admin/index.lock"; }
# The folder is at its own path, not moved yet or moved back.
back() { free "$slot/folder" && free "$slot/deleting" && [ -d "$dir" ] && recorded "$dir"; }
# Then nothing is left of $slot.
undo() {
  admin=$(of admin) at=$dir; note; unlock
  [ "$(cat "$admin/locked" 2>/dev/null)" != "${MOVED_LOCK} $slot" ] || git -C "$repo" worktree unlock "$dir" || exit 1
  clear
}
# The record goes first: without it, the rest is nothing.
clear() { rm -f "$slot/record" && rm -f "$slot/record.new" "$slot/moved.new" "$slot/moved" "$slot/checked" "$slot/files" && rmdir "$slot"; }`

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

// What both steps check. The folder is $at, git's own folder for it $admin.
const CHECKS = `ix= x=$(mktemp -d) || exit 1
trap 'rm -rf "$x"' EXIT; trap 'exit 1' HUP INT TERM
g() { GIT_INDEX_FILE=\${ix:-$admin/index} git --git-dir="$admin" --work-tree="$at" -C "$at" -c submodule.recurse=false -c core.fsmonitor=false -c core.fileMode=true -c core.splitIndex=false -c core.hooksPath=/dev/null -c core.fsync=all "$@"; }
# names <file> <git command> <arguments>: the names it gives, one per line as they are (scan refuses control characters in one).
names() { o=$1 q=$2; shift 2; g "$q" -z "$@" > "$x/z" && tr '\\0' '\\n' < "$x/z" > "$o" || exit 1; }
nul() { tr '\\n' '\\0' < "$1"; }
# Some of git's settings decide what a file holds. Those of the folder are the clone's, the ones
# it would be restored with, and none of them depends on a folder or a branch (includeIf).
settings() {
  [ ! -s "$common/objects/info/alternates" ] || stay 'the clone borrows from another one, which may drop what is saved'
  for f in a b; do
    if [ $f = a ]; then git --git-dir="$admin" config --list; else git -C "$repo" config --list; fi > "$x/t" && awk '!/^(core[.](bare|worktree|sparsecheckout|sparsecheckoutcone)|index[.]sparse|(user|branch)[.].*)=/' "$x/t" > "$x/$f" || exit 1
  done
  cmp -s "$x/a" "$x/b" || stay 'git has other settings in it than in the clone'
  git -C "$repo" config -z --type=path --get-regexp '^includeif[.].*[.]path$' > "$x/z"; [ $? -le 1 ] && tr '\\0\\n' '\\n\\t' < "$x/z" | cut -f2 > "$x/t" || exit 1
  while IFS= read -r f; do
    case $f in /*) ;; *) stay "git has settings for some folders or branches only ($f)";; esac
    [ ! -e "$f" ] || { git config --file "$f" --name-only --list > "$x/a" && awk '!/^(user|author|committer|commit|tag|gpg|credential|url|alias|init|branch)[.]/ {bad=1} END {exit bad}' "$x/a"; } || stay "git has settings for some folders or branches only ($f)"
  done < "$x/t"
}
# A process works in it, or something is mounted in it.
procs() {
  l=$(${PROCESSES})
  case $l in ok) ;; ok*) stay "a process works in it (pid\${l#ok})";; *) stay 'the processes working in it could not be listed';; esac
  m=$(mount) && [ -n "$m" ] || stay 'what is mounted could not be listed'
  case $m in *" on $at "*|*" on $at/"*) stay 'it is a mount, or something is mounted in it';; esac
}
# Git is at work in it.
busy() {
  [ ! -e "$admin/index.lock" ] || stay 'git is at work in it'
  [ -f "$admin/index" ] || stay 'its git index is missing'
  # What git keeps for any worktree. All else is something under way (a merge, a rebase), or new to us.
  ls -A "$admin" > "$x/t" && f=$(awk '!/^(HEAD|index|gitdir|commondir|logs|refs|modules|info|locked|config[.]worktree|(ORIG|FETCH|REBASE)_HEAD|COMMIT_EDITMSG|MERGE_RR|AUTO_MERGE|sharedindex[.][0-9a-f]+)$/ {print; exit}' "$x/t") || exit 1
  [ -z "$f" ] || stay "a merge, a rebase or the like is under way in it ($f)"
  for f in refs modules; do [ ! -d "$admin/$f" ] || { o=$(find "$admin/$f" -type f) && [ -z "$o" ]; } || stay 'git keeps more for it (a submodule, or references of its own)'; done
}
# A copy can preserve dates. Remember even ignored files without putting them into git.
# After a partial deletion only missing entries are allowed, never new or different ones.
inventory() {
  (cd "$at" && find . ! -path . ! -path ./.git -print0) > "$x/paths" || exit 1
  (cd "$at" && perl -MDigest::SHA=sha256_hex -0ne '
    chomp; my @s = lstat or die;
    my $hash;
    if (-l _) { my $to = readlink; defined $to or die; $hash = sha256_hex($to) }
    elsif (-d _) { $hash = "-" }
    elsif (-f _) { open my $in, "<", $_ or die; $hash = Digest::SHA->new(256)->addfile($in)->hexdigest; close $in or die }
    else { die }
    print unpack("H*", $_), " $s[2] $hash\\n" or die;
    END { close STDOUT or die }
  ' < "$x/paths") > "$x/files.now" || exit 1
}
unchanged() {
  inventory
  awk -v partial="$1" 'FILENAME == ARGV[1] {old[$1]=$0; next}
    !($1 in old) || old[$1] != $0 {exit 1} {delete old[$1]}
    END {if (!partial) for (f in old) exit 1}' "$slot/files" "$x/files.now"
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
# ignores, but the secrets the clone has too.
# Any other secret, ignored or not, a repository, a file that cannot be read or that git does
# not see keeps the folder.
scan() {
  : > "$x/e"; look -name '*[[:cntrl:]]*' > "$x/odd"
  [ ! -s "$x/odd" ] || stay 'a name in it has a control character (a tab, a line break)'
  look \\( -name .git ! \\( -path ./.git -type f \\) -o -name .hg -o -name .jj -o -name .svn -o -name .bzr -o -name .sl -o -name _darcs -o -name .fslckout -o -name HEAD -o -type d ! -perm -700 -o -type f ! -perm -400 -o \\( -type d -o -type f \\) ! -user "$(id -u)" \\) > "$x/odd"
  look \\( -type f -o -type l \\) ! -path ./.git > "$x/found"; look ! -type d ! -type f ! -type l > "$x/other"
  [ ! -s "$x/other" ] || stay "$(head -n 1 "$x/other") is no file, folder or link"
  [ ! -s "$x/e" ] || stay "not everything in it can be read: $(head -n 1 "$x/e" | cut -c1-200)"
  while IFS= read -r f; do
    case $f in */.git|*/.hg|*/.jj|*/.svn|*/.bzr|*/.sl|*/_darcs|*/.fslckout) k=1;; */HEAD) [ -d "$at/\${f%HEAD}objects" ] && k=1 || k=;; *) k=;; esac
    [ -z "$k" ] || stay "another repository is in it: $f"
    [ -L "$at/$f" ] || { [ -r "$at/$f" ] && { [ ! -d "$at/$f" ] || [ -w "$at/$f" ]; }; } || stay "$f cannot be read or removed"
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
    if [ -L "./$f" ]; then readlink "./$f" > "$x/l" && k=$(cksum < "$x/l") && [ -n "$k" ] && k="l $k" || exit 1; elif [ -f "./$f" ]; then [ -x "./$f" ] && k=x || k=f; elif [ -e "./$f" ]; then k=d; else k=-; fi
    printf '%s\\t%s\\n' "$k" "$f"
  done < "$x/tracked"
)
# $s: the first name in $3 whose line in $1 is not the one in $2.
differs() { s=$(awk 'FILENAME == ARGV[1] {a[FNR]=$0; next} FILENAME == ARGV[2] {b[FNR]=$0; next} !(FNR in a) || !(FNR in b) || a[FNR] != b[FNR] {sub(/^[.]\\//, ""); print; exit}' "$1" "$2" "$3") || exit 1; }
# $s: the first file of $1, what the index $ix holds, that would not come back as it is on the
# disk, byte for byte, whatever git thinks of it (a filter, line endings, links): $1 is brought
# back elsewhere, as the restore does.
same() {
  names "$x/tracked" ls-files
  rm -rf "$x/back" "$x/j"; mkdir "$x/back" && (at=$x/back ix=$x/j; g -c core.sparseCheckout=false read-tree -u --reset "$1") 2>&1 || exit 1
  kinds "$at" > "$x/a" && kinds "$x/back" > "$x/b" || exit 1
  differs "$x/a" "$x/b" "$x/tracked"; [ -z "$s" ] || return 0
  awk -F'\\t' '/^[fx]/ {print "./" $2}' "$x/a" > "$x/files" || exit 1
  raw "$at" "$x/a"; raw "$x/back" "$x/b"; differs "$x/a" "$x/b" "$x/files"
}
raw() { g -C "$1" hash-object --no-filters --stdin-paths < "$x/files" > "$2" || exit 1; }`

// $1 clone, $2 folder, $3 where to save (archiveRef), $4 the private folder. Prints `saved
// <ref>`, `ignored <KB> <path>` for each large one that is not saved, and `moved <place>`.
// Exit 3: the folder stays, the last line says why. Saved as git stash does, always: a commit
// of the files whose first parent is the folder's commit and whose second holds the staged
// ones; under two names. What is in the folder is read from the disk, never taken from git alone.
export const LEFTOVER_SAVE_SCRIPT = locked(4, `repo=$1 dir=$2 ref=$3 aside=$4
${COMMON}
[ -L "$dir" ] && stay 'its folder is a link'
${REAL_DIR}
${CHECKS}
: > "$x/start" || exit 1
# A try before this one was cut short: after the move, or before it.
for slot in "$aside"/*; do
  [ ! -L "$slot" ] || stay 'the private folder cannot be used'
  [ -f "$slot/record" ] && [ "$(of dir)" = "$dir" ] || continue
  if [ -d "$slot/folder" ]; then free "$dir" || continue; settle; echo "saved $(of ref)"; echo "moved $slot"; exit; fi
  ! back || undo || exit 1
done
${ADMIN_OF}
[ -n "$admin" ] || stay 'the folder is not a worktree of the project'
at=$dir
[ ! -f "$admin/locked" ] || stay "locked: $(head -c 200 "$admin/locked")"
[ -d "$dir" ] || stay 'its folder is gone'
[ -e "$dir/.git" ] || stay 'its .git file is missing'
own || stay 'the folder there is not the one git knows: its .git file leads elsewhere'
procs; busy; settings
head=$(g rev-parse -q --verify 'HEAD^{commit}') || stay 'it has no commit'
o=$(g ls-files -u) && [ -z "$o" ] || stay 'it has conflicts'
g ls-files -v > "$x/flags" && none '^[^H]' "$x/flags" || stay 'files of it are hidden from git (assume-unchanged or skip-worktree)'
index=$(staged) || exit 1
fresh "$x/w" "$index"
# Added with -N, a file is in the index and in no tree.
g ls-files > "$x/tree" && awk 'FILENAME == ARGV[1] {n++; next} {n--} END {exit n != 0}' "$x/tree" "$x/flags" || stay 'files of it are added without their content (git add -N)'
# What is staged, then what is new or changed since: each is kept.
names "$x/big" ls-files -o -m --exclude-standard; g diff-tree -r --no-renames --diff-filter=d "$head" "$index" > "$x/diff" || exit 1
awk '$2 !~ /^160/ {print $4}' "$x/diff" > "$x/want" && g cat-file --batch-check='%(objectsize)' < "$x/want" > "$x/sizes" || exit 1
while IFS= read -r f; do [ ! -e "$dir/$f" ] && [ ! -L "$dir/$f" ] || printf '%s\\n' "$f"; done < "$x/big" > "$x/there" || exit 1
[ ! -s "$x/there" ] || { (cd "$dir" && nul "$x/there" | xargs -0 ls -dlnq --) > "$x/t" && awk '{print $5}' "$x/t" >> "$x/sizes" && cat "$x/there" >> "$x/want"; } || exit 1
# One size for each.
kb=$(awk 'FILENAME == ARGV[1] {n++; next} !/^[0-9]+$/ {bad=1} {n--; s += $1} END {if (bad || n) exit 1; printf "%d", (s + 1023) / 1024}' "$x/want" "$x/sizes") || { echo 'its new and changed files could not be measured'; exit 1; }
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
b=$(g symbolic-ref -q HEAD); case $b in ''|refs/heads/*) ;; *) stay "it is on $b, not on a branch";; esac
m=$(echo "wherdr: left in \${dir##*/}"; [ -z "$b" ] || printf '\\nBranch: %s\\n' "\${b#refs/heads/}")
want=$(printf '%s\\n' "$files" "$head" "$index" "$m")
r=$ref n=1
# The first name that is free, or that a try before this one saved the same work under.
work() { g rev-parse "$c^{tree}" "$c^1" "$c^2^{tree}" 2>/dev/null; g log -1 --format=%B "$c"; }
other() { printf '%s\\n' "${ARCHIVE_COPY}\${1#"${ARCHIVE}"}"; }
held() { if git -C "$repo" symbolic-ref -q "$1" > /dev/null; then echo alias; else g rev-parse -q --verify "$1"; fi; }
while v=$(held "$r"); w=$(held "$(other "$r")"); c=\${v:-$w}; [ -n "$c" ]; do
  [ "$c" = "\${w:-$c}" ] && [ "$c" != alias ] && [ "$(work)" = "$want" ] && break
  n=$((n + 1)); r=$ref-$n
done
[ -n "$c" ] || { i=$(echo 'wherdr: the staged files' | g commit-tree "$index" -p "$head") && c=$(printf '%s\\n' "$m" | g commit-tree "$files" -p "$head" -p "$i"); } || exit 1
for f in "$r" "$(other "$r")"; do holds "$f" "$c" || g update-ref --no-deref "$f" "$c" '' 2>&1 && holds "$f" "$c" || exit 1; done
[ "$(work)" = "$want" ] || { echo "git did not keep $r"; exit 1; }
g rev-list --objects "$c" "^$head" > "$x/list" && awk '{print $1}' "$x/list" > "$x/want" && g cat-file --batch-check < "$x/want" > "$x/has" && awk 'FILENAME == ARGV[1] {n++; next} {n--} /missing$/ {n=-1; exit} END {exit n != 0}' "$x/want" "$x/has" || { echo "git did not keep all of $r"; exit 1; }
echo "saved $r"
if t=$(command -v timeout || command -v gtimeout); then
  ix=; (cd "$dir" && g ls-files -o -i --exclude-standard --directory -z | "$t" ${DU_TIMEOUT} xargs -0 du -sk -- 2>/dev/null | awk -F'\\t' '$1 >= 10240 && $2 != "." {print "ignored " $1 " " $2}')
fi
inventory
look ! -path ./.git -newer "$x/start" > "$x/t"; [ ! -s "$x/e" ] || exit 1
[ ! -s "$x/t" ] || stay "$(head -n 1 "$x/t") was written while it was saved, or its date is to come"
inode "$aside" && disk=\${id% *} && inode "$dir" && [ "\${id% *}" = "$disk" ] || stay 'the private folder is on another disk'
slot=$aside/\${r##*/}
free "$slot" || [ -f "$slot/record" ] || clear 2> /dev/null; mkdir "$slot" 2>&1 || stay "$slot is in the way"
cp "$x/files.now" "$slot/files" && cmp -s "$x/files.now" "$slot/files" || { clear; exit 1; }
record=$(printf '%s\\n' "repo $repo" "dir $dir" "admin $admin" "ref $r" "commit $c" "device $disk" "inode \${id#* }")
printf '%s\\n' "$record" > "$slot/record.new" && [ "$(cat "$slot/record.new")" = "$record" ] && touch -r "$x/start" "$slot/record.new" && mv "$slot/record.new" "$slot/record" && { sync "$slot/record" 2> /dev/null || sync; } || { clear; exit 1; }
# One rename, never a copy; git writes down where to.
git -C "$repo" worktree lock --reason "${MOVED_LOCK} $slot" "$dir" 2>&1 && move "$dir" "$slot/folder" || { undo; stay 'it could not be moved'; }
settle; echo "moved $slot"`)

// $1 the private folder, $2 a name in it. Deletes that folder a day after it was moved there,
// if it is that one, nothing was written in it since, it is what was saved, no process uses it
// and both names of the saved work still hold it. Prints `freed <KB>`. Exit 3: it stays, the
// last line says why.
export const LEFTOVER_DELETE_SCRIPT = locked(1, `slot=$1/$2 mine= freed= checked=
kept() { for f in "$r" "${ARCHIVE_COPY}\${r#"${ARCHIVE}"}"; do holds "$f" "$c" || stay "$f is no longer what was saved"; done; }
${COMMON}
case $2 in ''|.|..|*/*) stay 'not a name in the private folder';; esac
[ ! -L "$slot" ] && [ -d "$slot" ] || stay "nothing is in $slot"
[ -f "$slot/record" ] || { free "$slot/folder" && free "$slot/deleting" && free "$slot/making" && { clear 2> /dev/null; exit; }; } || stay "$slot has no record"
repo=$(of repo) dir=$(of dir)
! back || { undo; stay 'it was moved back'; }
dir=$slot/folder c=$(of commit) r=$(of ref)
${CHECKS}
if free "$slot/deleting" && { [ ! -f "$slot/checked" ] || ! free "$slot/folder"; }; then
  [ -d "$slot/folder" ] || stay "$slot/folder is gone"
  settle
  moved=$(cat "$slot/moved") && now=$(date +%s) && [ "$((now - moved))" -ge ${LEFTOVER_DAY} ] || stay 'it was moved there less than a day ago'
  common=$(cd "$admin/../.." && pwd) || exit 1
  # Git's index for it cannot change from here on.
  unlock; procs; busy; settings
  trap '[ -z "$mine" ] || rm -f "$admin/index.lock"; rm -rf "$x"' EXIT
  (set -C; echo wherdr > "$admin/index.lock") 2> /dev/null && mine=1 || stay 'git is at work in it'
  look ! -path ./.git -newer "$slot/record" > "$x/t"; [ ! -s "$x/t" ] || stay "$(head -n 1 "$x/t") was written since it was saved"
  [ "$(g rev-parse HEAD)" = "$(g rev-parse "$c^1")" ] && [ "$(staged)" = "$(g rev-parse "$c^2^{tree}")" ] || stay 'its commit or its staged files changed since it was saved'
  fresh "$x/c" "$c"; scan; [ ! -s "$x/keep" ] || stay "$(head -n 1 "$x/keep") is not in what was saved"
  same "$c"; [ -z "$s" ] || stay "$s is not what was saved"
  unchanged 0 || stay 'its files changed since it was saved'
  kept; : > "$slot/checked" && mv "$slot/folder" "$slot/deleting" || exit 1
  mine= checked=1
fi
if ! free "$slot/deleting"; then
  same_folder deleting; at=$slot/deleting; kept; procs
  o=$(find "$slot/deleting" ! -type d -newer "$slot/checked") && [ -z "$o" ] || stay "$slot/deleting was written to while it was being deleted"
  [ -f "$slot/checked" ] && { [ "$checked" = 1 ] || unchanged 1; } || stay "$slot/deleting was written to while it was being deleted"
  ! t=$(command -v timeout || command -v gtimeout) || freed="freed $("$t" ${DU_TIMEOUT} du -sk "$slot/deleting" 2>/dev/null | cut -f1)"
  rm -rf "$slot/deleting" || exit 1
fi
admin=$(of admin)
free "$slot/folder" || stay "$slot/folder is in the way"
[ "$(cat "$admin/gitdir" 2>/dev/null)" != "$slot/folder/.git" ] || git -C "$repo" worktree remove -f -f "$slot/folder" 2>&1 || exit 1
clear && { [ -z "$freed" ] || echo "$freed"; }`)

// $1 clone, $2 folder, $3 the saved work, $4 the private folder: the folder again. Still
// aside, it is moved back as it was, its index too. Deleted, it is made again from what was
// saved: its files, staged ones staged, on its branch (made again when gone); on none
// (`detached`) when that one moved on or is in use, or the folder was on none. Exit 3:
// nothing done, and why.
export const LEFTOVER_RESTORE_SCRIPT = locked(4, `repo=$1 dir=$2 ref=$3 slot=$4/\${3##*/}
${COMMON}
[ ! -L "$slot" ] || stay 'the private folder cannot be used'
g() { git -C "$repo" -c core.hooksPath=/dev/null -c submodule.recurse=false "$@"; }
mkdir -p "$(dirname "$dir")" || exit 1
${REAL_DIR}
on() { b=$(git -C "$dir" symbolic-ref -q --short HEAD) && printf 'branch %s\\n' "$b" || echo detached; }
if [ -f "$slot/record" ]; then
  slot=$(cd "$slot" && pwd -P) || exit 1
  if [ -d "$slot/folder" ]; then
    free "$dir" || stay 'its folder is already there'
    settle; unlock; move "$slot/folder" "$dir" || stay 'it could not be moved back'
  fi
  # Or by a try that was cut short.
  if back; then undo || exit 1; on; exit; fi
  # Its deletion was cut short: git still has it on its branch.
  [ "$(cat "$(of admin)/gitdir" 2>/dev/null)" != "$slot/folder/.git" ] || g worktree remove -f -f "$slot/folder" 2>&1 || exit 1
elif [ -d "$slot" ] && free "$slot/folder" && free "$slot/deleting" && free "$slot/making"; then clear; fi
# Made again by a try cut short right after its move, before git noted where to.
if [ -f "$dir/.git" ] && admin=$(sed -n 's/^gitdir: //p' "$dir/.git") && [ "$(cat "$admin/gitdir" 2>/dev/null)" = "$slot/making/.git" ]; then at=$dir; note; fi
free "$dir" || stay 'its folder is already there'
copy=${ARCHIVE_COPY}\${ref#"${ARCHIVE}"}
# The first of its two names that still holds what was saved.
for f in "$ref" "$copy"; do c=$(g rev-parse -q --verify "$f^{commit}") && ! g symbolic-ref -q "$f" > /dev/null && case $(g log -1 --format=%s "$c") in 'wherdr: left in '*) ;; *) false;; esac && break; c=; done
[ -n "$c" ] && index=$(g rev-parse -q --verify "$c^2^{tree}") && head=$(g rev-parse -q --verify "$c^1") || stay "nothing is saved in $ref"
b=$(g log -1 --format=%B "$c" | sed -n 's/^Branch: //p')
# Made in the private folder, then moved to its place once it is whole. A try before
# this one may have left work there: never remove it or check out over it.
(umask 077; mkdir -p "$slot") && slot=$(cd "$slot" && pwd -P) || exit 1
new=$slot/making
fail() { echo "git could not bring back $ref"; exit 1; }
keep() { stay "$new is not as it was left"; }
if free "$new"; then g -c worktree.useRelativePaths=false worktree add -q -f -f --detach --no-checkout "$new" "$head" 2>&1 || fail; fi
[ -d "$new" ] && [ ! -L "$new" ] || keep
dest=$dir dir=$new
${ADMIN_OF}
dir=$dest at=$new
[ -n "$admin" ] && own && free "$admin/index.lock" || keep
w() { git -C "$new" -c core.hooksPath=/dev/null -c core.sparseCheckout=false -c submodule.recurse=false "$@"; }
[ "$(w rev-parse --verify HEAD)" = "$head" ] || keep
branch=$(w symbolic-ref -q HEAD) || [ "$?" = 1 ] || keep
[ -z "$branch" ] || [ "$branch" = "refs/heads/$b" ] || keep
# Only an empty checkout with no index may be populated. All its files at once,
# with their own attributes, whatever part of itself the clone shows.
if free "$admin/index"; then
  other=$(cd "$new" && find . ! -name . -prune ! -name .git -print) && [ -z "$other" ] || keep
  w read-tree -u --reset "$c" 2>&1 || fail
fi
[ -f "$admin/index" ] && [ ! -L "$admin/index" ] || keep
files=$(g rev-parse --verify "$c^{tree}") && tree=$(w write-tree) || keep
[ "$tree" = "$files" ] || [ "$tree" = "$index" ] || keep
# Compare against a fresh index, even when the real one already holds the staged
# files. An interrupted checkout can leave files missing or only partly written.
x=$(mktemp -d) || fail
trap 'rm -rf "$x"' EXIT
(
  export GIT_INDEX_FILE=$x/files
  w read-tree "$c" && w update-index -q --refresh && w diff-files --quiet &&
    other=$(w ls-files -o) && [ -z "$other" ]
) || keep
[ "$tree" = "$index" ] || w read-tree --reset "$index" 2>&1 || fail
if [ -n "$b" ]; then
  tip=$(g rev-parse -q --verify "refs/heads/$b") || { g update-ref "refs/heads/$b" "$head" '' 2>&1 && tip=$head; } || fail
  # Let git refuse a branch in use (including a rebase), but never let checkout
  # write to the files or index being restored.
  if [ "$tip" = "$head" ] && [ -z "$branch" ]; then
    mkdir "$x/empty" || fail
    (export GIT_INDEX_FILE=$x/branch; w --git-dir="$admin" --work-tree="$x/empty" checkout -q "$b" --) 2> /dev/null
  fi
fi
[ "$(w rev-parse --verify HEAD)" = "$head" ] && [ "$(w write-tree)" = "$index" ] || keep
move "$new" "$dir" || fail
at=$dir admin=$(sed -n 's/^gitdir: //p' "$dir/.git"); note
[ -f "$slot/record" ] || rmdir "$slot"
git -C "$dir" update-index -q --refresh > /dev/null
on`)
