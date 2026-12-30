import { PATH_USERS } from '../../shared/pm/procs'

// In the worktree's git folder: the folders whose removal has begun and not
// ended, one per line. SETUP_SCRIPT (pmDeps.ts) discards what is left of them.
export const REBUILDABLE_REMOVING = 'wherdr-removing'

// argv: the clone, its kept worktree, and the configured rebuildable folders.
// Output: one log line per removal or refusal, no output for missing folders.
// A nonzero result (including halfway through) leaves the sweep able to retry.
export const REBUILDABLE_REMOVE_SCRIPT = String.raw`repo=$1 dir=$2
shift 2 || exit 3
[ "$#" -ne 0 ] || exit 0
keep() { printf 'Rebuildable folders kept: %s\n' "$1"; exit 3; }
nl='
'
cr=$(printf '\r') tab=$(printf '\t')
case "$repo$dir" in *"$nl"*|*"$cr"*|*"$tab"*) keep 'invalid worktree path' ;; esac
case "$dir" in /) keep 'invalid worktree path' ;; /*) ;; *) keep 'invalid worktree path' ;; esac
cd / || keep 'could not inspect the worktree'
vars=$(git rev-parse --local-env-vars) || keep 'could not inspect Git'
unset $vars
export GIT_OPTIONAL_LOCKS=0
repo=$(cd -P "$repo" && pwd -P) || keep 'could not inspect the clone'
[ "$(git -C "$repo" rev-parse --show-toplevel)" = "$repo" ] || keep 'could not identify the clone'
common=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir) || keep 'could not identify the clone'
verify_tree() {
  [ ! -L "$dir" ] && [ "$(cd -P "$dir" 2>/dev/null && pwd -P)" = "$dir" ] &&
    [ -f "$dir/.git" ] && [ ! -L "$dir/.git" ] || keep 'the worktree path is missing or linked'
  admin=$(git -C "$dir" rev-parse --absolute-git-dir) || keep 'could not identify the worktree'
  [ "$(dirname "$admin")" = "$common/worktrees" ] && [ "$(cd -P "$admin" 2>/dev/null && pwd -P)" = "$admin" ] &&
    [ -f "$admin/gitdir" ] && [ ! -L "$admin/gitdir" ] && [ "$(cat "$admin/gitdir")" = "$dir/.git" ] &&
    [ "$(git -C "$dir" rev-parse --show-toplevel)" = "$dir" ] || keep 'not this clone’s registered worktree'
  [ -r "$admin" ] && [ -x "$admin" ] || keep 'could not inspect the worktree registration'
  [ ! -e "$admin/locked" ] && [ ! -L "$admin/locked" ] || keep 'the worktree is locked'
}
verify_tree
platform=$(uname -s) || keep 'could not identify the system'
# A mount at the worktree, between it and the folder, or below the folder is
# unsafe. Read mountpoints, not device IDs: bind mounts can share a device.
mounts_clear() {
  perl -e '
    my ($platform, $dir, $target) = @ARGV;
    sub unknown { print "could not inspect mounts\n"; exit 2 }
    sub under { $_[0] eq $_[1] || index($_[0], "$_[1]/") == 0 }
    my ($in, $seen);
    if ($platform eq "Linux") { open $in, "<", "/proc/self/mountinfo" or unknown() }
    elsif ($platform eq "Darwin") { open $in, "-|", "mount" or unknown() }
    else { unknown() }
    while (<$in>) {
      # On Darwin, check every " on " split: it can occur in either path.
      my @mounts = $platform eq "Linux" ? (/^\d+ \d+ \d+:\d+ \S+ (\/\S*) /) : (/ on (?=(\/.*) \([^()]*\)$)/g);
      @mounts or unknown();
      for my $m (@mounts) {
        $m =~ s/\\(040|011|012|134)/chr(oct($1))/eg if $platform eq "Linux";
        if (under($m, $target) || (under($m, $dir) && under($target, $m))) {
          print "a mount overlaps the folder\n"; exit 1;
        }
      }
      $seen = 1;
    }
    $seen && close $in or unknown();
  ' -- "$platform" "$dir" "$target"
}
${PATH_USERS}
relative_folder() (
  case "$1" in /*|'~'*|*"$nl"*|*"$cr"*|*"$tab"*) exit 1 ;; esac
  IFS=/; set -f; rel=
  for part in $1; do
    case "$part" in ''|.) continue ;; ..|.[gG][iI][tT]) exit 1 ;; esac
    rel=$rel${'$'}{rel:+/}$part
  done
  [ -n "$rel" ] && printf '%s' "$rel"
)
verify_folder() {
  p=$dir rest=$f
  while :; do
    [ -r "$p" ] && [ -x "$p" ] || keep "could not inspect $f"
    p=$p/${'$'}{rest%%/*}
    [ ! -L "$p" ] || keep "$f has a symbolic link in its path"
    [ -e "$p" ] || return 1
    [ -d "$p" ] || keep "$f is not a folder"
    case "$rest" in */*) rest=${'$'}{rest#*/} ;; *) break ;; esac
  done
  command -v perl >/dev/null 2>&1 || keep 'could not inspect mounts and processes (Perl unavailable)'
  reason=$(mounts_clear) || keep "$f: $reason"
  nested=$(find "$1" -xdev -iname .git -print -quit 2>/dev/null) || keep "could not inspect $f"
  [ -z "$nested" ] || keep "$f contains another Git repository"
  verify_tree
  # A staged deletion is no longer in the index, but is still tracked in HEAD.
  tracked=$(git -C "$dir" ls-files -- ":(icase,literal)$f" &&
    git -C "$dir" diff --cached --name-only --no-renames HEAD -- ":(icase,literal)$f") || keep "could not check tracked files in $f"
  [ -z "$tracked" ] || keep "$f contains tracked files"
  git -C "$dir" check-ignore -q -- "./$f/" || keep "$f is not ignored by Git (or could not be checked)"
}
# The folder is gone: nothing of it is left for the next setup to discard.
finished() {
  [ -f "$admin/${REBUILDABLE_REMOVING}" ] || return 0
  grep -Fxv -- "$f" "$admin/${REBUILDABLE_REMOVING}" > "$admin/${REBUILDABLE_REMOVING}.new"
  if [ -s "$admin/${REBUILDABLE_REMOVING}.new" ]; then mv -f -- "$admin/${REBUILDABLE_REMOVING}.new" "$admin/${REBUILDABLE_REMOVING}"
  else rm -f -- "$admin/${REBUILDABLE_REMOVING}" "$admin/${REBUILDABLE_REMOVING}.new"; fi
}
remove_folder() (
  f=$(relative_folder "$1") || keep 'invalid rebuildable folder path'
  target=$dir/$f
  verify_folder "$target" || { finished; exit 0; }
  estimate=$(timer=$(command -v timeout || command -v gtimeout) &&
    size=$("$timer" 30 du -skx "$target" 2>/dev/null) &&
    printf '%s\n' "$size" | awk '$1 ~ /^[0-9]+$/ { print "estimated " $1 " KiB"; exit }')
  reason=$(path_users "$dir") || keep "$f: $reason"
  # Recheck after sizing and process inspection, anchored at the physical parent.
  parent=${'$'}{target%/*} leaf=./${'$'}{target##*/}
  cd -P "$parent" && [ "$(pwd -P)" = "$parent" ] || keep "$f has an unsafe parent"
  verify_folder "$leaf" && [ ! -L "$leaf" ] && [ -d "$leaf" ] || keep "$f changed during cleanup"
  # The next launch must be able to run setup again, including after interruption:
  # the setup marker goes first, so a folder listed as unfinished is always rebuilt.
  rm -f -- "$admin/wherdr-setup" 2>/dev/null || keep 'could not reset the worktree setup marker'
  grep -Fxq -- "$f" "$admin/${REBUILDABLE_REMOVING}" 2>/dev/null || printf '%s\n' "$f" >> "$admin/${REBUILDABLE_REMOVING}" || keep 'could not record the removal'
  if [ "$platform" = Linux ]; then rm -rf --one-file-system -- "$leaf"; else rm -rf -- "$leaf"; fi 2>/dev/null || keep "could not finish removing $f"
  [ ! -e "$leaf" ] && [ ! -L "$leaf" ] || keep "could not finish removing $f"
  finished
  printf 'Removed rebuildable folder: %s (%s)\n' "$f" "${'$'}{estimate:-size unavailable}"
)
rc=0
for f do
  remove_folder "$f" || rc=3
done
exit "$rc"`
