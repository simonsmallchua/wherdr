// What Put to sleep and Wake (agentSleep.ts, wake.ts) run on the agent's machine, beside its keeper
// (shared/sleepKeeper.ts).
import { HOLD, SLEEP_DIR } from '../../shared/sleepKeeper'

// It only looks, and leaves files for the keeper, which alone freezes, ends and starts the agent.
// hold: has the keeper freeze the agent and say what it was given; refuses if a program runs under it; says
// which conversation it is in. end: hands over the record (its input), on which the keeper ends it. go: lets
// it go on. wake: leaves the message (its input, may be empty) that starts it again. back: the message that
// did not wake it, let go of once the user has it (its input is that message).
// Prints `why` or `ok`, then details.
export const SCRIPT = String.raw`
use strict; use File::Glob "bsd_glob"; use Fcntl; use Errno (); use POSIX (); use Cwd (); use Time::HiRes ();
my ($do, $id, $app, $known, $cwd, $token) = @ARGV; my $root;
my $dir = "$ENV{HOME}/${SLEEP_DIR}"; my $rec = "$dir/$id"; my $mac = $^O eq "darwin";
sub say_ { print join("\t", @_), "\n"; exit }
sub get { open my $f, "<", $_[0] or return undef; local $/; return <$f> // "" }
sub put { my ($to, $t) = @_; open my $f, ">", $to or return 0; return print($f $t) && close $f }
sub nap { select undef, undef, undef, $_[0] }
sub input { local $/; return <STDIN> // "" }

if ($do eq "wake") {
  say_("awake") if !-s $rec; say_("kept") if -e "$rec.wait";
  my $new = "$rec.new$$";
  # In one step, and only if no other message is there.
  put($new, input()) or say_("record"); my $ok = link $new, "$rec.wake"; unlink $new; say_("waking") if !$ok;
  # Taken by the keeper; not taken, it is taken back: nothing was sent then.
  for (1 .. 60) { say_("ok") if !-e "$rec.wake"; nap(0.05) }
  say_(unlink("$rec.wake") ? "mute" : "ok");
}
if ($do eq "back") {
  my ($has, $kept) = (input(), get("$rec.wait")); say_("none") if !defined $kept;
  say_("kept", unpack "H*", $kept) if $kept ne $has; say_(unlink("$rec.wait") ? "ok" : "record");
}
if ($do eq "go") {
  my $on; unlink "$rec.hold"; for (1 .. 200) { last if -s $rec; last if $on = (get("$rec.fed") // "") !~ /\0given\0/; nap(0.05) }
  say_("asleep") if -s $rec; say_("mute") if !$on; unlink "$rec.fed", "$rec.end"; say_("ok");
}
if ($do eq "end") {
  put("$rec.end~", "$token\0" . input()) && rename "$rec.end~", "$rec.end" or say_("record");
  for (1 .. 60) { say_("ok") if -s $rec; my ($of, $why) = split /\0/, get("$rec.fed") // ""; say_($why) if defined $why && $of eq $token && $why ne "given"; nap(0.05) }
  say_("late");
}

my (%p, %kids);
sub look {
  %p = %kids = ();
  for (qx(ps -A -o pid= -o ppid= -o stat= -o tty= -o args=)) {
    my ($pid, $up, $st, $tty, $args) = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)/ or next;
    $p{$pid} = { up => $up, st => $st, tty => $tty, args => $args }; push @{$kids{$up}}, $pid if $st !~ /^Z/;
  }
}

# The MCP servers this program starts in this folder, by its own settings, as commands. One that is off, or
# that is not known for certain, is none of them; settings that cannot be read refuse.
sub json {
  my $t = get($_[0]); if (!defined $t) { return {} if $!{ENOENT} || $!{ENOTDIR}; no_("settings") }
  my $x = eval { require JSON::PP; JSON::PP->new->utf8->decode($t) }; return ref $x eq "HASH" ? $x : no_("settings");
}
sub hash { return $_[0] // {} if !defined $_[0] || ref $_[0] eq "HASH"; no_("settings") }
sub list { return () if !defined $_[0]; no_("settings") if ref $_[0] ne "ARRAY"; return map { $_ => 1 } @{$_[0]} }
# On, or off, as a setting says it; anything else is not known.
sub yes { my ($x, $not_said) = @_; return $not_said if !defined $x; no_("settings") if ref $x ne "JSON::PP::Boolean"; return $x ? 1 : 0 }
sub servers {
  my (%said, %off); my $h = $ENV{HOME};
  my $add = sub {
    my ($set, $name, $root) = (hash($_[0]), $_[1] // "", $_[2]);
    for my $n (keys %$set) {
      my $x = hash($set->{$n}); next if $off{"$name$n"} || !yes($x->{enabled}, 1) || yes($x->{disabled}, 0) || !defined $x->{command};
      my @w = ($x->{command}, defined $x->{args} ? ref $x->{args} eq "ARRAY" ? @{$x->{args}} : no_("settings") : ());
      for (@w) { no_("settings") if !defined $_ || ref $_; s/\$\{HOME\}/$h/g; s/\$\{CLAUDE_PLUGIN_ROOT\}/$root/g if defined $root }
      # Two of one name: which one is on is not known.
      push @{$said{"$name$n"}}, grep({ /\$/ } @w) || defined hash($x->{env})->{PATH} ? undef : \@w;
    }
  };
  if ($app eq "claude") {
    my $all = json("$h/.claude.json"); my $here = hash(hash($all->{projects})->{$cwd});
    my $managed = $mac ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code";
    my @set = ($here, map { json($_) } "$h/.claude/settings.json", "$cwd/.claude/settings.json", "$cwd/.claude/settings.local.json", "$h/.claude/remote-settings.json", "$managed/managed-settings.json");
    %off = map { list($_->{disabledMcpServers}) } @set;
    $add->($all->{mcpServers}); $add->($here->{mcpServers}); $add->(json("$managed/managed-mcp.json")->{mcpServers});
    # Those of the project, once the user let them.
    my %on = map { list($_->{enabledMcpjsonServers}) } @set; my %no = map { list($_->{disabledMcpjsonServers}) } @set;
    my $any = grep { yes($_->{enableAllProjectMcpServers}, 0) } @set; my $its = hash(json("$cwd/.mcp.json")->{mcpServers});
    $add->({ map { $_ => $its->{$_} } grep { !$no{$_} && ($any || $on{$_}) } keys %$its });
    # A plugin is on when a setting says so, and none says no.
    my %plugs; for my $s (@set) { my $x = hash($s->{enabledPlugins}); for (keys %$x) { $plugs{$_} = yes($x->{$_}, 0) && ($plugs{$_} // 1) } }
    my $in = hash(json("$h/.claude/plugins/installed_plugins.json")->{plugins});
    for my $plug (grep { $plugs{$_} } keys %plugs) {
      (my $name = $plug) =~ s/\@.*//;
      for my $x (map { hash($_) } ref $in->{$plug} eq "ARRAY" ? @{$in->{$plug}} : ()) {
        my $root = $x->{installPath} // next; next if defined $x->{projectPath} && $x->{projectPath} ne $cwd;
        my $own = json("$root/.mcp.json"); $add->($own->{mcpServers} // $own, "plugin:$name:", $root);
        my $more = json("$root/.claude-plugin/plugin.json")->{mcpServers}; $add->($more, "plugin:$name:", $root) if ref $more eq "HASH";
      }
    }
  } else {
    my @set = map { json($_) } "$h/.omp/agent/mcp.json", "$cwd/.omp/mcp.json";
    %off = map { list($_->{disabledServers}) } @set; $add->($_->{mcpServers}) for @set;
  }
  return map { @$_ == 1 && $_->[0] ? $_->[0] : () } values %said;
}
# Where a command is, as the agent finds it, and its file.
my $path;
sub which {
  my ($c) = @_; return $c if $c =~ m{^/}; return undef if $c =~ m{/} || $mac;
  if (!defined $path) { ($path) = map { /^PATH=(.*)/s ? $1 : () } split /\0/, get("/proc/$root/environ") // ""; $path //= "" }
  for (split /:/, $path) { return "$_/$c" if m{^/} && -f "$_/$c" && -x _ } return undef;
}
sub real { return defined $_[0] ? Cwd::realpath($_[0]) : undef }
# What a program was started as: its file, and its words after the first.
sub runs {
  my ($k) = @_; return (undef) if $mac && $p{$k}{args} =~ /\s{2}/;
  if ($mac) { chomp(my $f = qx(ps -p $k -o comm=)); my @w = split / /, $p{$k}{args}; shift @w; return ($f, @w) }
  my ($f, @w) = (readlink("/proc/$k/exe"), split /\0/, get("/proc/$k/cmdline") // "", -1); pop @w; shift @w; return ($f, @w);
}
# The same for a server's command: a script is run by the program its first line names.
sub would {
  my ($c, @w) = @{$_[0]}; my $f = which($c) // return; open my $in, "<", $f or return; my $n = read $in, my $l, 512;
  return (real($f), @w) if !$n || $l !~ /^#!/;
  return if $l !~ /^#!\s*(\/\S+)(?:[ \t]+(\S+))?[ \t]*\n/; my ($by, $with) = ($1, $2);
  if ($by =~ m{/env$}) { return if !defined $with || $with =~ /^-|=/; return (real(which($with)), $f, @w) }
  return (real($by), defined $with ? $with : (), $f, @w);
}
# A program it started is work, but for its own helpers: one for each server that is on in its settings, the
# same file with the same words, and with none under it.
sub busy {
  my @k = @{$kids{$root} || []} or return 0; my @known = map { my @w = would($_); defined $w[0] ? [@w] : () } servers();
  for my $k (@k) {
    return 1 if @{$kids{$k} || []}; my ($f, @w) = runs($k); return 1 if !defined $f || $mac && !defined($f = real($f));
    my ($n) = grep { my @x = @{$known[$_]}; @x == @w + 1 && join("\0", @x) eq join("\0", $f, @w) } 0 .. $#known;
    return 1 if !defined $n; splice @known, $n, 1;
  }
  return 0;
}

my $made = ""; for (split m{/}, $dir) { $made .= "$_/"; mkdir $made, 0700 }
say_("input") if grep { -e "$rec$_" } "", ".wait", ".wake";
$token = sprintf "%d.%d", Time::HiRes::time() * 1000, $$;
# One look at a time: another's is over by itself.
sysopen my $h, "$rec.hold", O_CREAT | O_EXCL | O_WRONLY, 0600 or say_("mute"); print $h $token; close $h;
sub no_ { unlink "$rec.hold"; say_(@_) }
$SIG{$_} = sub { no_("late") } for qw(HUP INT TERM);
my @fed; for (1 .. 60) { nap(0.05); @fed = split /\0/, get("$rec.fed") // "", -1; last if @fed > 1 && $fed[0] eq $token; @fed = () }
no_("mute") if !@fed; no_($fed[1]) if $fed[1] ne "given"; no_("typed") if $fed[4]; $root = $fed[2];
look(); no_("gone") if !$p{$root} || $root < 2 || $p{$p{$root}{up}}{args} !~ /^wherdr-keeper \Q$id\E(?:\s|$)/; no_("moved") if $p{$root}{st} !~ /^T/;
no_("child") if busy();
my $uuid = qr/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/; my %found;
if ($app eq "claude") {
  # What Claude keeps of the conversation its process is in: not one that had its number before.
  my $c = "$ENV{HOME}/.claude/sessions/$root.json";
  if (((Time::HiRes::stat($c))[9] || 0) > born($root) && (get($c) // "") =~ /"sessionId"\s*:\s*"($uuid)"/) { $found{$1} = 1 if grep { -s } bsd_glob("$ENV{HOME}/.claude/projects/*/$1.jsonl") }
} else {
  # The session omp notes for its terminal: noted once this omp ran, clear of what the
  # clocks round, or the one its own command takes up. Another omp had this terminal's name before it.
  (my $t = $p{$root}{tty}) =~ s{/}{-}g; $t = "tty$t" if $t =~ /^s\d/;
  my $c = "$ENV{HOME}/.omp/agent/terminal-sessions/$t"; my (undef, $s) = split /\n/, get($c) // "";
  $found{$s} = 1 if defined $s && -s $s && $s =~ m{^/.*/sessions/.*\.jsonl$} && ((Time::HiRes::stat($c))[9] > born($root) || $s eq $known && $p{$root}{args} =~ /\s--resume=\Q$s\E(?:\s|$)/);
}
no_("session") if keys %found != 1;
say_("ok", $token, $fed[3], keys %found, map { unpack "H*", $_ } @fed[5 .. $#fed]);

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
