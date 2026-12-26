// What Put to sleep (agentSleep.ts) runs on the agent's machine, beside its keeper (shared/sleepKeeper.ts).
import { HOLD, SLEEP_DIR } from '../../shared/sleepKeeper'

// hold: has the keeper hold its input back and say what it last gave it, freezes it, and says which
// conversation it is in; end: writes the record (its input), from which on it sleeps, and ends the agent; go:
// lets it go on. Prints `why` or `ok`, then details. Each has the lock on "<record>.hold" while it runs: the
// keeper lets nothing go on under it, and none of them undoes what another does. No signal leaves it but to
// the only child of the terminal's own keeper, at its end to what that child started, and SIGWINCH, which
// only has it look, to the keeper.
export const SCRIPT = String.raw`
use strict; use File::Glob "bsd_glob"; use Fcntl qw(:DEFAULT :flock); use POSIX (); use Time::HiRes ();
my ($do, $root, $id, $app, $known, $cwd, $frozen, $token) = @ARGV;
my $dir = "$ENV{HOME}/${SLEEP_DIR}"; my $rec = "$dir/$id"; my $hold = "$rec.hold"; my $mac = $^O eq "darwin"; $ENV{PATH} .= ":/usr/sbin" if $mac;
my (%p, %kids, $keeper, $agent, @self, $lock); my $done = "ok";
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
my $cold = $do ne "hold";
# Without its agent in sight, the hold stays: the keeper lets its child go on once it is too old.
sub go { kill "CONT", -$agent if $agent && $cold; unlink "$rec.new", "$rec.fed", $agent || !$cold ? $hold : (); say_(@_) }
# Its record is written: it sleeps, whatever comes, and only its end is missing.
sub finish {
  my %left = map { $_ => $p{$_}{args} } grep { my $k = $_; !grep { $_ == $k } @self } under($agent);
  kill "KILL", -$agent;
  my $there = 1; for (1 .. 50) { last if !($there = kill 0, $agent); select undef, undef, undef, 0.1 }
  # Still ending: the keeper sees to it.
  say_($done) if $there;
  # What it started with it, and would have ended itself (its MCP servers).
  look(); my @left = grep { $p{$_} && $p{$_}{args} eq $left{$_} } keys %left; kill "TERM", @left if @left;
  unlink "$rec.fed", $hold; say_($done);
}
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
# Where its input comes from and its output goes.
sub ends {
  my ($k) = @_; return map { readlink("/proc/$k/fd/$_") // "" } 0, 1 if !$mac;
  my (%e, $f); for (qx(lsof -a -p $k -d 0,1 -Fft 2>/dev/null)) { if (/^f(\d+)/) { $f = $1 } elsif (/^t(\S+)/) { $e{$f} = $1 } }
  return map { $e{$_} // "" } 0, 1;
}
# The MCP servers that this program starts in this folder, by its own settings, as the commands they show
# as. One that is off, or not known for certain to be on, is none of them.
sub json { my $x; if (open my $in, "<", $_[0]) { local $/; $x = eval { require JSON::PP; JSON::PP->new->utf8->decode(<$in>) } } return ref $x eq "HASH" ? $x : {} }
sub hash { return ref $_[0] eq "HASH" ? $_[0] : {} }
sub list { return map { $_ => 1 } ref $_[0] eq "ARRAY" ? @{$_[0]} : () }
sub servers {
  my @said; my $h = $ENV{HOME}; my %off;
  my $add = sub {
    my ($set, $name, $root) = (hash($_[0]), $_[1] // "", $_[2]);
    for my $n (keys %$set) {
      my $x = hash($set->{$n}); next if $off{"$name$n"} || !defined $x->{command} || ref $x->{command};
      next if exists $x->{enabled} && !$x->{enabled} || $x->{disabled};
      my @w = ($x->{command}, ref $x->{args} eq "ARRAY" ? @{$x->{args}} : ());
      for (@w) { s/\$\{HOME\}/$h/g; s/\$\{CLAUDE_PLUGIN_ROOT\}/$root/g if defined $root }
      push @said, \@w if !grep { ref || /\$/ } @w;
    }
  };
  if ($app eq "claude") {
    my $all = json("$h/.claude.json"); my $here = hash(hash($all->{projects})->{$cwd});
    my @set = ($here, map { json($_) } "$h/.claude/settings.json", "$cwd/.claude/settings.json", "$cwd/.claude/settings.local.json",
      # What its organisation or its computer sets goes before these.
      "$h/.claude/remote-settings.json", $mac ? "/Library/Application Support/ClaudeCode/managed-settings.json" : "/etc/claude-code/managed-settings.json");
    %off = map { list($_->{disabledMcpServers}) } @set; $add->($all->{mcpServers}); $add->($here->{mcpServers});
    $add->(json("/etc/claude-code/managed-mcp.json")->{mcpServers});
    # Those of the project, once the user let them.
    my %on = map { list($_->{enabledMcpjsonServers}) } @set; my %no = map { list($_->{disabledMcpjsonServers}) } @set;
    my $any = grep { $_->{enableAllProjectMcpServers} } @set; my $its = hash(json("$cwd/.mcp.json")->{mcpServers});
    $add->({ map { $_ => $its->{$_} } grep { !$no{$_} && ($any || $on{$_}) } keys %$its });
    my %plugs = map { %{hash($_->{enabledPlugins})} } @set; my $in = hash(json("$h/.claude/plugins/installed_plugins.json")->{plugins});
    for my $plug (grep { $plugs{$_} } keys %plugs) {
      (my $name = $plug) =~ s/\@.*//;
      for my $x (map { hash($_) } ref $in->{$plug} eq "ARRAY" ? @{$in->{$plug}} : ()) {
        my $root = $x->{installPath} // next; next if defined $x->{projectPath} && $x->{projectPath} ne $cwd;
        my $own = json("$root/.mcp.json"); $add->($own->{mcpServers} // $own, "plugin:$name:", $root);
        $add->(json("$root/.claude-plugin/plugin.json")->{mcpServers}, "plugin:$name:", $root);
      }
    }
  } elsif ($app eq "omp") {
    my @set = map { json($_) } "$h/.omp/agent/mcp.json", "$cwd/.omp/mcp.json";
    %off = map { list($_->{disabledServers}) } @set; $add->($_->{mcpServers}) for @set;
  } elsif (open my $in, "<", "$h/.codex/config.toml") {
    local $/; my $t = <$in>;
    while ($t =~ /^\[mcp_servers\.[^\].\n]+\][^\n]*\n((?:(?!\[)[^\n]*\n?)*)/mg) {
      my $b = $1; my $str = qr/"([^"\\]*)"|'([^']*)'/; next if $b =~ /^enabled\s*=\s*false/m; $b =~ /^command\s*=\s*$str/m or next; my @w = $1 // $2;
      if ($b =~ /^args\s*=\s*\[(.*?)\]\s*$/ms) { my $a = $1; push @w, $1 // $2 while $a =~ /$str/g }
      push @said, \@w;
    }
  }
  return map {
    my ($c, @w) = @$_; $c =~ s{.*/}{};
    if ($c eq "npx") { shift @w while @w && $w[0] =~ /^(?:-y|--yes)$/; ($c, @w) = ("npm", "exec", @w) }
    my $w = join " +", map { quotemeta } $c, @w;
    # A script shows behind what runs it.
    @w || $c !~ /^(?:node|python[\d.]*|bun|deno|(?:ba|z|da)?sh)$/ ? qr{^(?:(?:\S*/)?(?:node|python[\d.]*|bun|(?:ba|da)?sh) )?(?:\S*/)?$w\s*$} : ();
  } @said;
}
# A program it started is work, but for its helpers: an idle Python of omp's and what runs Codex's
# scripts (what these started is work), and its MCP servers with all they started: one for each in the
# settings, started by itself, with it, and talked to over their input and output.
my %helper = (omp => qr{/omp-python-runner}, codex => qr{^\S*/codex-code-mode-host(?:\s|$)});
sub busy {
  my @own = @self; my $known;
  for my $me (@own) {
    my $itself = grep { $_ == $me } @self;
    for my $k (grep { my $k = $_; !grep { $_ == $k } @self } @{$kids{$me} || []}) {
      my $a = $p{$k}{args};
      if ($itself && $helper{$app} && $a =~ $helper{$app}) { push @own, $k; next }
      return 1 if !$itself || $p{$k}{age} < $p{$agent}{age} - 60 || 2 != grep { /^(?:pipe:|socket:|PIPE|unix)/ } ends($k);
      $known ||= [servers()];
      my ($n) = grep { $a =~ $known->[$_] } 0 .. $#$known; return 1 if !defined $n;
      splice @$known, $n, 1;
    }
  }
}
# A message it was woken with and has not taken yet, or others.
sub waits { return -e $rec || -e "$rec.wait" }

if ($do eq "go") {
  my $there = locked(0, 5); look();
  # Its end came through, only the answer did not.
  if ($keeper && !$agent && -s $rec) { unlink "$rec.fed", $hold; say_("asleep") }
  if ($there && $agent && -s $rec) { $done = "asleep"; finish() }
  go("ok") if $there; say_("ok");
}

if ($do eq "end") {
  my $words = do { local $/; <STDIN> } // "";
  say_("late") if (locked(0, 1) || 0) != $token;
  look(); go("gone") if !$agent;
  go("late") if abs(time - (stat $lock)[9]) > ${HOLD} || !still();
  go("child") if busy(); go("input") if waits();
  my $back = "";
  if (open my $f, ">", "$rec.new") { print $f $words; if (close $f and open $f, "<", "$rec.new") { local $/; $back = <$f> // "" } }
  $SIG{$_} = "IGNORE" for qw(HUP INT TERM);
  go("record") if $words eq "" || $back ne $words || !rename "$rec.new", $rec;
  finish();
}

look(); say_("gone") if !$agent;
my $made = ""; for (split m{/}, $dir) { $made .= "$_/"; mkdir $made, 0700 }
say_("input") if waits();
$token = locked(O_CREAT, 0) or say_("record");
$SIG{$_} = sub { go("late") } for qw(HUP INT TERM);
go("input") if waits(); go("child") if busy();
unlink "$rec.fed"; utime undef, undef, $hold;
# What the keeper says for this very hold: from then on it gives the agent nothing.
my @fed;
for (1 .. 30) {
  kill "WINCH", $keeper; select undef, undef, undef, 0.1;
  open my $f, "<", "$rec.fed" or next; local $/; @fed = split /\0/, <$f> // "", 5;
  last if @fed == 5 && $fed[0] == $token && $fed[1] == $agent; @fed = ();
}
go("mute") if !@fed; go("typed") if $fed[3];
utime undef, undef, $hold;
$cold = 1; kill "STOP", -$agent or go("gone");
select undef, undef, undef, 0.35;
my $was = $agent; look();
if ($agent != $was) { $agent = 0; go("gone") }
go("moved") if !still(); go("child") if busy();
my $uuid = qr/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/; my %found;
if ($app eq "claude") {
  # What Claude keeps of the conversation each of its processes is in: not one that had its number before.
  for (@self) {
    my $c = "$ENV{HOME}/.claude/sessions/$_.json"; next if ((Time::HiRes::stat($c))[9] || 0) <= born($_);
    open my $f, "<", $c or next; local $/;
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
say_("ok", $agent, $token, $fed[2], keys %found, unpack "H*", $fed[4]);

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
