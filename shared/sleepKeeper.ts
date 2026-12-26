// The keeper of a terminal: a small Perl program that runs the agent in a terminal of its own inside
// this one, passes everything on both ways, and ends as it ends. It alone freezes, ends and starts the agent.
// All its input goes through it, so it alone knows which messages the agent was given: it says so when
// wherdr looks whether the agent is at rest ("<record>.hold"), with the agent frozen, and ends it only when
// wherdr has the proof ("<record>.end") and nothing was typed meanwhile. The keeper stays: the terminal keeps
// its address and shows as idle.
// Asleep, the terminal takes no typing. wherdr leaves the message that wakes it, or none, beside the record
// ("<record>.wake"). It is given to one start only: from then on it is "<record>.wait", until the agent
// wrote it down as the user's in its conversation, or the user took it back.
import { quote } from './codexLaunch'

// The programs that take a conversation up again with a message on their command line.
export const KEPT_PROGRAMS: readonly string[] = ['claude', 'omp']
export const kept = (program: string) => KEPT_PROGRAMS.includes(program)

// The program a keeper runs, from the name it gives itself: the command a terminal shows for it.
export const keptBy = (argv: string[] | undefined) => /^wherdr-keeper \S+ (\S+)/.exec(argv?.[0] ?? '')?.[1]

// The label of a terminal started through the keeper: the name of its sleep record.
export const KEEPER_LABEL = 'wherdr.keeper'
// How that name begins with this keeper. The ones before it are woken by a message typed into their terminal.
export const KEEPER_ID = 'w'
export const canSleep = (terminal: { labels?: Record<string, string> }) => !!terminal.labels?.[KEEPER_LABEL]?.startsWith(KEEPER_ID)
// The conversation a sleeping agent is in, on its terminal: its id, or omp's session file.
export const SESSION_LABEL = 'wherdr.asleep'
// What the keeper says in its status while it stands in for the agent.
const SAYS = { asleep: 'Asleep', waking: 'Waking', failed: 'Not resumed' } as const
export type Asleep = keyof typeof SAYS
export const asleepOf = (terminal: { labels?: Record<string, string>, status?: { msg?: string } | null }) =>
  terminal.labels?.[KEEPER_LABEL] ? (Object.keys(SAYS) as Asleep[]).find(k => SAYS[k] === terminal.status?.msg) : undefined
// Under the home of the terminal's machine: <SLEEP_DIR>/<KEEPER_LABEL's value>.
export const SLEEP_DIR = '.local/state/wherdr/sleep'
// A record: the words of the command that takes the conversation up again, without a message.
export const sleepRecord = (argv: string[]) => argv.join('\0')

// A longer message goes through a file: Linux refuses an argument of 128 KiB.
const MAX_ARG = 100_000
// Seconds an agent may stay frozen: past it, it goes on.
export const HOLD = 15
// Seconds until somebody should look at an agent that is waking.
const LOOK = 15
// How a child ended or stopped, as wait(2) gives it ($? leaves a stop out).
const NATIVE = '${^CHILD_ERROR_NATIVE}'
const KEEPER = String.raw`
use strict; use POSIX (); use Time::HiRes (); use File::Glob "bsd_glob";
# Whatever fails before the agent runs: the agent, without a keeper.
$SIG{__DIE__} = sub { $SIG{TTOU} = "DEFAULT"; delete @ENV{qw(WHERDR_KEEPER WHERDR_KEEPER_CODE)}; no warnings; exec { $ARGV[0] } @ARGV };
my $id = delete $ENV{WHERDR_KEEPER}; my $rec = "$ENV{HOME}/${SLEEP_DIR}/$id"; delete $ENV{WHERDR_KEEPER_CODE};
my ($app) = $ARGV[0] =~ m{([^/]+)$};
my ($pid, $end, @cmd) = (0, undef, @ARGV);
my @sig = qw(HUP INT QUIT TERM USR1 USR2);
$0 = "wherdr-keeper $id $app"; $| = 1;
my $tty = POSIX::Termios->new; my $has = defined $tty->getattr(0);
sub mode { $tty->setattr(0, POSIX::TCSANOW()) if $has }
sub raw {
  return if !$has;
  my $t = POSIX::Termios->new; $t->getattr(0); $t->setiflag(0); $t->setlflag(0);
  $t->setoflag($t->getoflag & ~POSIX::OPOST()) if $_[0];
  $t->setcc(POSIX::VMIN(), 1); $t->setcc(POSIX::VTIME(), 0); $t->setattr(0, POSIX::TCSANOW());
}
# One escape sequence that is no paste, and those that a terminal sends by itself.
my $seq = qr/\e(?:\[(?!20[01]~)[0-?]*[ -\/]*[@-~]|[\]P_^X][^\a\e]*(?:\a|\e\\)|O[^\e]|[^\[\]OP_^X\e])/;
my $auto = qr/\e(?:\[[IO]|\[\??[0-9;]*\$y|\[\?[0-9;]*[cnu]|\[>[0-9;]*c|\[[0-9;]*[Rnt]|\[<(?:(?:3[2-9]|[4-9]\d|1[01]\d|12[0-7]);\d+;\d+M|\d+;\d+;\d+m)|[\]P_^X][^\a\e]*(?:\a|\e\\))/;
sub status { print "\e]7501;state=$_[0]:app=$app:msg=$_[1]\e\\" }
# A signal for the terminal goes to the agent; with no agent, it ends the keeper.
for my $s (@sig) { $SIG{$s} = sub { if ($pid) { kill $s, $pid } else { $SIG{$s} = "DEFAULT"; kill $s, $$ } } }
$SIG{TTOU} = "IGNORE";

# A signal (the window's size changed) can interrupt these on some file systems: again, then.
sub drop { for my $f (@_) { 1 while !unlink($f) && $! == POSIX::EINTR() } }
sub put {
  my ($to, $t) = @_;
  while (1) {
    if (open my $f, ">", "$to~") { return 1 if print($f $t) && close $f && rename "$to~", $to }
    return 0 if $! != POSIX::EINTR();
  }
}
sub get { while (1) { if (open my $f, "<", $_[0]) { local $/; return <$f> // "" } return undef if $! != POSIX::EINTR() } }

# How the agent ended, once it has.
sub ended { $end = ${NATIVE} if !defined $end && $pid && waitpid($pid, POSIX::WNOHANG()) == $pid; return defined $end }

# The messages this agent was given, each with its time, and whether anything came after the last one, which
# the agent may still hold. What a terminal sends by itself does not count.
my (@sent, $typed, $mark, $loose, $raw, $inside, $size);
sub forget { @sent = (); ($typed, $mark, $loose, $raw, $inside, $size) = ("", undef, 0, "", 0, 0) }
sub note {
  $raw .= $_[0];
  while ($raw ne "") {
    if ($inside) {
      my $i = index($raw, "\e[201~");
      if ($i < 0) { my $n = length($raw) - 5; $typed .= substr($raw, 0, $n, "") if $n > 0; last }
      $typed .= substr($raw, 0, $i, ""); substr($raw, 0, 6, ""); $inside = 0;
    }
    elsif ($raw =~ s/^$auto//) {}
    # Keys before a paste may have been for a dialog: its text alone counts too.
    elsif ($raw =~ s/^\e\[200~//) { $inside = $loose = 1; $mark //= length $typed }
    elsif ($raw =~ s/^\r//) {
      if ($typed =~ /\S/) { push @sent, Time::HiRes::time(), $typed, $mark ? substr($typed, $mark) : ""; $size += 2 * length $typed; $loose = 0 }
      ($typed, $mark) = ("", undef);
    }
    # Shift+Enter: a new line of its text.
    elsif ($raw =~ s/^(?:\n|\e\r|\e\[13;2u)//) { $typed .= "\n"; $loose = 1 }
    elsif ($raw =~ s/^([^\x00-\x1f\x7f]+)//) { $typed .= $1; $loose = 1 }
    # Erased again: a character, or the line.
    elsif ($raw =~ s/^[\x7f\x08]//) { $typed =~ s/[^\x80-\xbf][\x80-\xbf]*\z//s; $loose = 1 }
    elsif ($raw =~ s/^\x15//) { $typed =~ s/[^\n]*\z//; $loose = 1 }
    elsif ($raw =~ s/^$seq//) { $loose = 1 }
    elsif ($raw =~ /^\e/ && length $raw < 65536) { last }
    # A key: what it did to the text is not known, the agent's conversation will tell.
    else { substr($raw, 0, 1, ""); $loose = 1 }
    $mark = undef if defined $mark && $mark > length $typed;
  }
}

# wherdr looks whether the agent is at rest: "$rec.hold" is there, with a word of its own. The agent is
# frozen, and what it was given is said in "$rec.fed" ($_[0]: what it was not given yet; $_[1]: it was woken).
# "$rec.end" has that word and the record: all is proven. If nothing was typed meanwhile, the agent is
# ended. In every other case, and when wherdr is gone, it goes on. True while its input waits.
my ($hold, $since, $frozen, $done) = ("", 0, 0, "");
sub free { kill "CONT", $pid if $frozen && !ended(); drop("$rec.hold", "$rec.end"); put("$rec.fed", "$hold\0$_[0]"); $done = $hold; $frozen = 0; $hold = ""; return 0 }
sub held {
  my $w = get("$rec.hold"); $w = "" if !defined $w || $w eq $done;
  if ($w ne $hold) {
    if ($frozen) { kill "CONT", $pid if !ended(); $frozen = 0 }
    $hold = $w; $since = Time::HiRes::time(); drop("$rec.fed", "$rec.end");
  }
  return 0 if $w eq "";
  return free("late") if ended() || Time::HiRes::time() - $since > ${HOLD};
  if (!$frozen) {
    return 1 if $_[0] ne "";
    kill "STOP", $pid;
    for (1 .. 100) { my $k = waitpid($pid, POSIX::WNOHANG() | POSIX::WUNTRACED()); if ($k == $pid) { my $s = ${NATIVE}; if (POSIX::WIFSTOPPED($s)) { $frozen = 1 } else { $end = $s } last } select undef, undef, undef, 0.01 }
    return free("late") if !$frozen;
    return free("record") if !put("$rec.fed", join "\0", $hold, "given", $pid, $_[1] ? 1 : 0, $loose || $raw ne "" || $size > 2e6 ? 1 : 0, map { tr/\0//dr } @sent);
  }
  my $said = get("$rec.end"); return 1 if !defined $said;
  my ($of, $argv) = split /\0/, $said, 2; return 1 if $of ne $hold;
  my ($late, $r) = ("");
  while (1) { vec($r = "", 0, 1) = 1; last if select($r, undef, undef, 0) < 1; sysread(STDIN, $late, 65536, length $late) or last }
  if ($late =~ s/$auto//gr ne "") { $_[0] = $late; note($late); return free("input") }
  return free("record") if !put($rec, $argv) || (get($rec) // "") ne $argv;
  kill "KILL", $pid; $frozen = 0; drop("$rec.hold", "$rec.end", "$rec.fed"); $hold = ""; return 1;
}

# The conversation file of the agent that is started again, and where it ended then.
my ($conv, $pos, $line);
sub conversation {
  my $s = $_[-1] =~ /^--\w+=(.*)/s ? $1 : $_[-1];
  ($conv) = $app eq "omp" ? $s : grep { -e } bsd_glob("$ENV{HOME}/.claude/projects/*/$s.jsonl");
  ($conv, $pos, $line) = ($conv // "", -s($conv // "") || 0, "");
}
# A message as its words, whatever the program put around it.
sub words { my ($t) = @_; $t =~ s/<\/?pasted_content[^>]*>|\[Image #\d+[^\]]*\]/ /g; $t =~ s/\s+/ /g; $t =~ s/^ | $//g; return $t }
# The strings that a record of the user's own holds as text; none for any other record.
sub texts {
  return if $_[0] !~ /"role"\s*:\s*"user"|"type"\s*:\s*"queued_command"/ || $_[0] =~ /"type"\s*:\s*"tool_result"|"is(?:Meta|Sidechain)"\s*:\s*true/;
  my @t; my %c = (n => "\n", r => "\n", t => "\t", b => "", f => "");
  while ($_[0] =~ /"(?:text|content|prompt)"\s*:\s*"/g) {
    my $s = "";
    while ($_[0] =~ /\G(?:([^"\\]+)|\\u([dD][89abAB]..)\\u(....)|\\u(....)|\\(.))/gc) {
      if (defined $1) { $s .= $1; next }
      if (defined $5) { $s .= $c{$5} // $5; next }
      my $u = defined $4 ? hex $4 : 0x10000 + ((hex($2) & 0x3FF) << 10) + (hex($3) & 0x3FF);
      my $w = chr $u; utf8::encode($w); $s .= $w;
    }
    push @t, $s;
  }
  return @t;
}
# Has the agent written this message down since?
sub taken {
  open my $f, "<", $conv or return 0; seek $f, $pos, 0;
  while (my $n = read $f, my $b, 1 << 20) { $line .= $b; $pos += $n }
  my ($from, $got, $m) = (0, 0, words($_[0])); my ($do) = $m =~ m{^/(\S+)};
  while (!$got && (my $to = index($line, "\n", $from)) >= 0) {
    $got = grep { $_ eq $m || defined $do && index($_, "<command-name>/$do</command-name>") >= 0 } map { words($_) } texts(substr($line, $from, $to - $from));
    $from = $to + 1;
  }
  substr($line, 0, $from, ""); return $got;
}

# Asleep, or not woken ($_[0]): waits for what wherdr leaves, "$rec.wake". Nothing typed here is kept.
sub rest {
  raw(0);
  # Off: other screen, mouse, focus reports, key protocols. On: cursor.
  print "\e[?1049l\e[?1000l\e[?1002l\e[?1003l\e[?1006l\e[?1004l\e[?2004l\e[<u\e[>4m\e[0m\e[?25h\e[999;1H\r\n";
  if ($_[0]) {
    my $m = get("$rec.wait") // ""; $m =~ s/[\x00-\x08\x0b-\x1f\x7f]//g;
    print "It did not wake.", $m eq "" ? "" : " This message waits for you in wherdr, and is not sent again:\r\n$m", "\r\n"; status("error", "${btoa(SAYS.failed)}");
  }
  else { print "Asleep. Write to it in wherdr, or press Wake there.\r\n"; status("idle", "${btoa(SAYS.asleep)}") }
  my ($b, $told) = ("", 0);
  while (!-e "$rec.wake") {
    my $in = ""; vec($in, 0, 1) = 1; my $n = select($in, undef, undef, 0.5);
    next if $n < 0;
    if (!$n) { $b = ""; next }
    my $r = sysread(STDIN, $b, 65536, length $b);
    next if !defined $r && $! == POSIX::EINTR();
    exit 0 unless $r;
    $b =~ s/$auto//g;
    next if $b eq "" || $b =~ /^\e[^\a]*\z/ && length $b < 4096 && $b !~ /^\e\[20/;
    print "Asleep: what is typed here is not kept. Write to it in wherdr, or press Wake there.\r\n" if !$told++; $b = "";
  }
}

# A terminal of its own for the agent: its two ends, or nothing while there is none to have.
my ($get, $set, $own) = $^O eq "darwin" ? (0x40087468, 0x80087467, 0x20007461) : (0x5413, 0x5414, 0x540E);
sub pty {
  open my $m, "+<", "/dev/ptmx" or return;
  my $name;
  if ($^O eq "darwin") {
    $name = "\0" x 128; ioctl($m, 0x20007454, 0) && ioctl($m, 0x20007452, 0) && ioctl($m, 0x40807453, $name) or return;
    $name = unpack "Z*", $name;
  } else {
    my ($lock, $n) = (pack("i", 0), pack("I", 0)); ioctl($m, 0x40045431, $lock) && ioctl($m, 0x80045430, $n) or return;
    $name = "/dev/pts/" . unpack "I", $n;
  }
  open my $s, "+<", $name or return;
  $tty->setattr(fileno $s, POSIX::TCSANOW()); size($m);
  return ($m, $s);
}
sub size { my $w = "\0" x 8; ioctl(STDIN, $get, $w) && ioctl($_[0], $set, $w) }

# Passes everything on between the terminal and the agent's own, until the agent ends. $text: what it was
# woken with; none, a first start. Until it is awake, its own state is held back. True when it was.
sub relay {
  my ($m, $text) = @_; my ($q, $out, $last, $state, $was) = ("", "", "", "", ""); undef $end; forget();
  my $woken = defined $text; my $up = !$woken; my ($ended, $look, $max) = (0, 0, Time::HiRes::time() + ${LOOK});
  my $awake = sub {
    return if $up || !($text eq "" ? $state =~ /^(?:idle|done|working)$/ : !-e "$rec.wait" || taken($text));
    $up = 1; drop($rec, "$rec.wait", "$rec.txt"); print $last;
  };
  raw(1); $m->blocking(0); my $fd = fileno $m;
  local $SIG{WINCH} = sub { size($m) }; local $SIG{CHLD} = sub {}; size($m);
  while (1) {
    if (!$ended && ended()) { $ended = Time::HiRes::time() }
    my $now = Time::HiRes::time();
    if (!$up && $now >= $look) {
      $awake->(); $look = $now + ($now < $max ? 0.1 : 1);
      my $s = $state eq "blocked" || $now >= $max ? "blocked" : "working";
      if (!$up && $s ne $was) { status($s, "${btoa(SAYS.waking)}"); $was = $s }
    }
    my $wait = $up && held($q, $woken);
    my ($r, $w) = ("", ""); vec($r, 0, 1) = 1 if length $q < 65536 && !$wait; vec($r, $fd, 1) = 1; vec($w, $fd, 1) = 1 if $q ne "" && !$frozen;
    my $n = select($r, $w, undef, defined $end ? 0 : $wait ? 0.02 : $up ? 0.5 : 0.1);
    next if $n < 0;
    # Its last output first, but not what a program it left behind goes on printing.
    last if defined $end && (!$n || $now > $ended + 1);
    next if !$n;
    if (vec($r, $fd, 1)) {
      my $k = sysread($m, my $o, 65536);
      if ($k) {
        if (!$up) {
          $o = $out . $o;
          # Only its states: its question whether this terminal shows them is passed on, or it would never say one.
          $o =~ s{(\e\]7501;([^\a\e]*)(?:\a|\e\\))}{ my ($all, $s) = ($1, $2); $s =~ /(?:^|:)state=(\w+)/ ? do { ($last, $state) = ($all, $1); "" } : $all }ge;
          $out = $o =~ s/(\e(?:\](?:7(?:5(?:0(?:1(?:;[^\a\e]{0,4096}\e?)?)?)?)?)?)?)\z// ? $1 : "";
        }
        print $o;
      }
      # Closed at its end: the agent is ending, if it has not.
      elsif (defined $k || $! == POSIX::EIO()) { if (!defined $end) { waitpid($pid, 0); $end = ${NATIVE} } last }
    }
    if ($q ne "" && vec($w, $fd, 1)) { my $k = syswrite($m, $q); substr($q, 0, $k, "") if $k }
    if (vec($r, 0, 1)) {
      my $k = sysread(STDIN, my $i, 65536);
      next if !defined $k && $! == POSIX::EINTR();
      # The terminal is gone, and so is the agent's.
      if (!$k) { close $m; waitpid($pid, 0) if !defined $end; exit 0 }
      $q .= $i; note($i);
    }
  }
  $awake->(); print $out; return $up;
}

my ($text, @argv);
my ($m, $s) = $has && $^O =~ /^(?:darwin|linux)$/ ? pty() : (); die "no terminal\n" if !$s;
while (1) {
  until (defined($pid = fork)) { die "fork: $!\n" if !defined $text; sleep 1 }
  $SIG{__DIE__} = "DEFAULT";
  if (!$pid) {
    POSIX::setsid(); ioctl($s, $own, 0); POSIX::dup2(fileno $s, $_) for 0 .. 2;
    $SIG{$_} = "DEFAULT" for @sig, "TTOU";
    { no warnings; exec { $cmd[0] } @cmd }
    my $e = $! + 0; print STDERR "$cmd[0]: $!\n"; POSIX::_exit($e == POSIX::ENOENT() ? 127 : 126);
  }
  close $s; my $up = relay($m, $text); undef $m;
  my $st = $end; $pid = 0; mode();
  # Its record is there: put to sleep, or not woken.
  @argv = split /\0/, get($rec) // "";
  if (!@argv) {
    if (POSIX::WIFSIGNALED($st)) { my $s = POSIX::WTERMSIG($st); $SIG{$_} = "DEFAULT" for @sig; kill $s, $$; exit 128 + $s }
    exit POSIX::WEXITSTATUS($st);
  }
  rest(!$up);
  status("working", "${btoa(SAYS.waking)}");
  # None to have now, or a disk that takes no name: the message waits where it is.
  until (($m, $s) = pty()) { sleep 1 }
  $text = get("$rec.wake") // "";
  # Given once: from here on it is no more a message to give.
  if ($text eq "") { drop("$rec.wake") } else { sleep 1 until rename "$rec.wake", "$rec.wait" }
  if (length $text > ${MAX_ARG}) {
    if (put("$rec.txt", $text)) { $text = "Read the message in $rec.txt and answer it: it was too long to pass on." }
  }
  # A first word that would read as an option or a file.
  $text =~ s/^(?=[-\@])/ /; conversation(@argv);
  @cmd = (@argv, $text eq "" ? () : $app eq "omp" ? $text : ("--", $text));
}
`

// Shell words before a kept program's command, and the ones that run it through the keeper:
// `${keeperSetup(id)}; exec ${KEEP} claude`. Where Perl is missing or cannot compile it, the program runs as it is.
export const keeperSetup = (id: string) => `export WHERDR_KEEPER=${quote(id)} WHERDR_KEEPER_CODE=${quote(KEEPER.replace(/^\s*#.*\n/gm, '').trim())}; `
  + `perl -C0 -c -e "$WHERDR_KEEPER_CODE" 2>/dev/null || unset WHERDR_KEEPER WHERDR_KEEPER_CODE`
export const KEEP = '${WHERDR_KEEPER_CODE:+perl -C0 -e "$WHERDR_KEEPER_CODE"}'
