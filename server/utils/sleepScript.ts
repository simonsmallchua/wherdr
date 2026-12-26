// What Put to sleep (agentSleep.ts) runs on the agent's machine, beside its keeper (shared/sleepKeeper.ts).
import { HOLD, SLEEP_DIR } from '../../shared/sleepKeeper'

// gate: holds its input back and has it draw its screen; hold: freezes it and says which conversation it is
// in; end: writes the record (its input) and ends the agent; go: lets it go on. Prints `why` or `ok`, then
// details. Each has the lock on "<record>.hold" while it runs: the keeper lets nothing go on under it, and
// none of them undoes what another does. No signal leaves it but to the only child of the terminal's own
// keeper, and at its end to what that child started.
export const SCRIPT = String.raw`
use strict; use File::Glob "bsd_glob"; use Fcntl qw(:DEFAULT :flock); use POSIX (); use Time::HiRes ();
my ($do, $root, $id, $app, $known, $cwd, $frozen, $token) = @ARGV;
my $dir = "$ENV{HOME}/${SLEEP_DIR}"; my $rec = "$dir/$id"; my $hold = "$rec.hold"; my $mac = $^O eq "darwin"; $ENV{PATH} .= ":/usr/sbin" if $mac;
my (%p, %kids, $keeper, $agent, @self, $lock);
sub under { map { ($_, under($_)) } @{$kids{$_[0]} || []} }
sub look {
  %p = %kids = @self = (); $keeper = $agent = 0;
  for (qx(ps -A -o pid= -o ppid= -o pgid= -o stat= -o etime= -o tty= -o args=)) {
    my ($pid, $up, $group, $st, $e, $tty, $args) = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)/ or next;
    my ($s, $m, $h, $d) = reverse split /[-:]/, $e;
    $p{$pid} = { st => $st, group => $group, age => $s + 60 * $m + 3600 * ($h || 0) + 86400 * ($d || 0), tty => $tty, args => $args };
    push @{$kids{$up}}, $pid if $st !~ /^Z/;
  }
  return if $root !~ /^\d+$/ || $root < 2 || !$p{$root};
  # macOS may show more after the name it gave itself.
  my @k = grep { $p{$_}{args} =~ /^wherdr-keeper \Q$id\E(?:\s|$)/ } $root, under($root); return if @k != 1;
  $keeper = $k[0]; my @a = @{$kids{$keeper} || []};
  return if @a != 1 || $a[0] < 2 || $p{$a[0]}{group} != $a[0] || $frozen && $frozen != $a[0];
  # The agent, and itself again under it (Codex's launcher).
  $agent = $a[0]; @self = ($agent);
  for (@self) { push @self, grep { $p{$_}{args} =~ m{^(?:\S*/)?(?:node\s+\S*/)?$app(?:\s|$)} } @{$kids{$_} || []} }
}
sub say_ { print join("\t", @_), "\n"; exit }
my $cold = $do !~ /^(?:gate|hold)$/;
# Without its agent in sight, the hold stays: the keeper lets its child go on once it is too old.
sub go { kill "CONT", -$agent if $agent && $cold; unlink "$rec.new", $rec, $agent || !$cold ? $hold : (); say_(@_) }
# The lock, on the file that is there now; false when there is none.
sub locked {
  my ($flags, $wait) = @_;
  for (my $end = time + $wait; ; select undef, undef, undef, 0.05) {
    sysopen $lock, $hold, O_RDWR | $flags, 0600 or return 0;
    if (flock $lock, LOCK_EX | LOCK_NB) { my @a = stat $lock; my @b = stat $hold; return $a[1] if @b && $a[1] == $b[1] }
    elsif (time >= $end) { say_("late") }
  }
}
sub still { !grep { ($p{$_}{st} || "") !~ /^T/ } @self }
sub dev { my $t = $p{$_[0]}{tty}; $t = "tty$t" if $t =~ /^s\d/; "/dev/$t" }
sub terminal { my $f; return sysopen($f, dev($_[0]), 2 | ($mac ? 0x20004 : 0x900)) ? $f : undef }
# What waits unread in a terminal, in bytes; one that cannot be read has something.
sub unread {
  my $n = pack "i", 0; my $f = terminal($_[0]);
  $f && ioctl($f, $mac ? 0x4004667F : 0x541B, $n) or return 1;
  return unpack "i", $n;
}
# When its terminal was last read from and written to, set back to a moment of no use of it: any use since shows.
my $mark = 1_000_000;
sub mark { utime $mark, $mark, dev($agent) or go("gone") }
sub used { my @s = stat dev($agent) or return 1; return int $s[$_[0]] != $mark }
# What waits with the keeper is no reason to go on: the agent's own questions to the terminal are answered
# there as it draws. A message among it wakes the agent again.
sub written { unread($agent) ? "input" : used(8) ? "typed" : "" }
# Has it draw its screen: one row less, then as it was.
sub draws {
  my ($get, $set) = $mac ? (0x40087468, 0x80087467) : (0x5413, 0x5414);
  my ($f, $was) = (terminal($agent), "\0" x 8); $f && ioctl $f, $get, $was or return 0;
  my ($rows, @rest) = unpack "S4", $was;
  my $less = pack "S4", $rows + ($rows > 1 ? -1 : 1), @rest; ioctl $f, $set, $less or return 0;
  my $drew; for (1 .. 60) { last if $drew = used(9); select undef, undef, undef, 0.05 }
  # Not if its terminal took another size meanwhile.
  my $now = "\0" x 8; ioctl $f, $set, $was if ioctl($f, $get, $now) && $now eq $less;
  return $drew;
}
# Where its input comes from and its output goes.
sub ends {
  my ($k) = @_; return map { readlink("/proc/$k/fd/$_") // "" } 0, 1 if !$mac;
  my (%e, $f); for (qx(lsof -a -p $k -d 0,1 -Fft 2>/dev/null)) { if (/^f(\d+)/) { $f = $1 } elsif (/^t(\S+)/) { $e{$f} = $1 } }
  return map { $e{$_} // "" } 0, 1;
}
# The MCP servers named in the settings of the programs, as the commands they show as.
sub servers {
  my @said; my $h = $ENV{HOME};
  for my $f ("$h/.claude.json", "$cwd/.mcp.json", bsd_glob("$h/.claude/plugins/cache/*/*/*/{.mcp,.claude-plugin/plugin}.json"), "/etc/claude-code/managed-mcp.json", "$h/.omp/agent/mcp.json", "$cwd/.omp/mcp.json") {
    open my $in, "<", $f or next; local $/;
    my @todo = eval { require JSON::PP; JSON::PP->new->utf8->decode(<$in>) };
    while (@todo) {
      my $x = shift @todo; if (ref $x eq "ARRAY") { push @todo, @$x; next } next if ref $x ne "HASH";
      push @said, [$x->{command}, ref $x->{args} eq "ARRAY" ? @{$x->{args}} : ()] if defined $x->{command} && !ref $x->{command};
      push @todo, values %$x;
    }
  }
  for my $f ("$h/.codex/config.toml", "$cwd/.codex/config.toml") {
    open my $in, "<", $f or next; local $/; my $t = <$in>;
    while ($t =~ /^\[mcp_servers\.[^\]\n]+\][^\n]*\n((?:(?!\[)[^\n]*\n?)*)/mg) {
      my $b = $1; my $str = qr/"([^"\\]*)"|'([^']*)'/; $b =~ /^command\s*=\s*$str/m or next; my @w = $1 // $2;
      if ($b =~ /^args\s*=\s*\[(.*?)\]\s*$/ms) { my $a = $1; push @w, $1 // $2 while $a =~ /$str/g }
      push @said, \@w;
    }
  }
  return map {
    my ($c, @w) = @$_; $c =~ s{.*/}{};
    if ($c eq "npx") { shift @w while @w && $w[0] =~ /^(?:-y|--yes)$/; ($c, @w) = ("npm", "exec", @w) }
    # A variable in it: whatever it stands for.
    my $w = join " +", map { join '\S*', map { quotemeta } split /\$\{[^}]*\}/, $_, -1 } $c, @w;
    # A script shows behind what runs it.
    @w || $c !~ /^(?:node|python[\d.]*|bun|deno|(?:ba|z|da)?sh)$/ ? qr{^(?:(?:\S*/)?(?:node|python[\d.]*|bun|(?:ba|da)?sh) )?(?:\S*/)?$w\s*$} : ();
  } @said;
}
# A program it started is work, but for its helpers: an idle Python of omp's and what runs Codex's
# scripts (what these started is work), and its MCP servers with all they started: known by the
# settings, started with it, and talked to over their input and output.
sub busy {
  my @own = @self; my $known;
  for my $me (@own) {
    for my $k (grep { my $k = $_; !grep { $_ == $k } @self } @{$kids{$me} || []}) {
      my $a = $p{$k}{args};
      if ($a =~ m{/omp-python-runner|^\S*/codex-code-mode-host(?:\s|$)}) { push @own, $k; next }
      $known ||= [servers()];
      next if (grep { $a =~ $_ } @$known) && $p{$k}{age} >= $p{$agent}{age} - 60 && 2 == grep { /^(?:pipe:|socket:|PIPE|unix)/ } ends($k);
      return 1;
    }
  }
}

if ($do eq "go") {
  my $there = locked(0, 5); look();
  # Its end came through, only the answer did not.
  if ($keeper && !$agent && -s $rec) { unlink $hold; say_("asleep") }
  go("ok") if $there; say_("ok");
}

if ($do eq "end") {
  my $words = do { local $/; <STDIN> } // "";
  say_("late") if (locked(0, 1) || 0) != $token;
  look(); go("gone") if !$agent;
  go("late") if abs(time - (stat $lock)[9]) > ${HOLD} || !still();
  my $in = written(); go($in) if $in; go("child") if busy();
  my $back = "";
  if (open my $f, ">", "$rec.new") { print $f $words; if (close $f and rename "$rec.new", $rec and open $f, "<", $rec) { local $/; $back = <$f> // "" } }
  go("record") if $words eq "" || $back ne $words;
  go("input") if unread($agent);
  my @left = grep { my $k = $_; !grep { $_ == $k } @self } under($agent);
  kill "KILL", -$agent;
  for (1 .. 50) { last if !kill 0, $agent; select undef, undef, undef, 0.1 }
  # What it started with it, and would have ended itself (its MCP servers).
  kill "TERM", @left if @left; unlink $hold;
  say_("ok");
}

if ($do eq "gate") {
  look(); say_("gone") if !$agent;
  # A message it was woken with and has not taken yet.
  say_("input") if -e "$rec.wait";
  my $made = ""; for (split m{/}, $dir) { $made .= "$_/"; mkdir $made, 0700 }
  $token = locked(O_CREAT, 0) or say_("record"); utime undef, undef, $hold; unlink $rec;
  $SIG{$_} = sub { go("late") } for qw(HUP INT TERM);
  go("child") if busy();
  # What the keeper passed on just before.
  for (1 .. 10) { select undef, undef, undef, 0.1; last if !unread($agent) }
  mark(); go("mute") if !draws();
  # Until it is done drawing.
  for (1 .. 8) { last if !used(9); my @s = stat dev($agent); utime $s[8], $mark, dev($agent); select undef, undef, undef, 0.4 }
  my $in = written(); go($in) if $in;
  utime undef, undef, $hold;
  say_("ok", $agent, $token);
}

say_("late") if (locked(0, 1) || 0) != $token;
look(); say_("gone") if !$agent;
go("late") if abs(time - (stat $lock)[9]) > ${HOLD};
utime undef, undef, $hold;
my $in = written(); go($in) if $in; go("child") if busy();
$SIG{$_} = sub { go("late") } for qw(HUP INT TERM);
$cold = 1; kill "STOP", -$agent or go("gone");
select undef, undef, undef, 0.35;
my $was = $agent; look();
if ($agent != $was) { $agent = 0; go("gone") }
go("moved") if !still(); $in = written(); go($in) if $in; go("child") if busy();
my $uuid = qr/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/; my %found;
if ($app eq "claude") {
  # What Claude keeps of the conversation each of its processes is in.
  for (@self) {
    open my $f, "<", "$ENV{HOME}/.claude/sessions/$_.json" or next; local $/;
    $found{$1} = 1 if <$f> =~ /"sessionId"\s*:\s*"($uuid)"/;
  }
  for my $s (keys %found) { delete $found{$s} if !grep { -s } bsd_glob("$ENV{HOME}/.claude/projects/*/$s.jsonl") }
} elsif ($app eq "codex") {
  # Its conversation's file is open in it.
  for my $q (@self) { for (-d "/proc/$q/fd" ? map { readlink || "" } bsd_glob("/proc/$q/fd/*") : qx(lsof -p $q -Fn 2>/dev/null)) { $found{$1} = 1 if /rollout-.*($uuid)\.jsonl$/ } }
} else {
  # The session omp notes for its terminal: noted once this omp ran, clear of what the
  # clocks round, or the one its own command takes up. Another omp had this terminal's name before it.
  (my $t = $p{$agent}{tty}) =~ s{/}{-}g; $t = "tty$t" if $t =~ /^s\d/;
  my $c = "$ENV{HOME}/.omp/agent/terminal-sessions/$t";
  if (open my $f, "<", $c) {
    <$f>; my $s = <$f> // ""; chomp $s;
    $found{$s} = 1 if -s $s && $s =~ m{^/.*/sessions/.*\.jsonl$} && ((Time::HiRes::stat($c))[9] > born($agent) || $s eq $known && $p{$agent}{args} =~ /\s--resume=\Q$s\E(?:\s|$)/);
  }
}
go("session") if keys %found != 1;
say_("ok", keys %found);

# The latest a process can have started, as a file's date shows it; not known: never yet.
sub born {
  my ($q) = @_;
  if ($mac) { my ($mib, $b, $n) = (pack("i4", 1, 14, 1, $q), "\0" x 1024, pack("Q", 1024)); no warnings; return eval { syscall(202, $mib, 4, $b, $n, 0, 0) } == 0 && unpack("Q", $n) ? do { my ($s, $u) = unpack "ql", $b; $s + $u / 1e6 + 0.02 } : 9e99 }
  # Counted from the kernel's boot (clock 7); a container's /proc/uptime counts from its own.
  open(my $f, "<", "/proc/$q/stat") or return 9e99;
  (my $l = <$f>) =~ s/.*\)\s+//;
  my $up = Time::HiRes::clock_gettime(7);
  return Time::HiRes::time() - $up + (split " ", $l)[19] / POSIX::sysconf(POSIX::_SC_CLK_TCK()) + 0.02;
}
`
