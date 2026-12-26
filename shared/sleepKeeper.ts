// The keeper of a terminal: a small Perl program that runs the agent as the terminal's
// foreground program and ends as it ends. When the agent ends while a sleep record exists,
// the keeper stays instead: the terminal keeps its address, shows as idle, and the next
// message starts the recorded command again with that message as its prompt.
// A starting agent drops what is typed before it reads its input (Claude for about 0.6 s, omp for
// 0.9 s) and a dialog takes it as its answer, so a woken one runs in a terminal of its own inside
// this one: the keeper passes everything on both ways, and holds further messages until the agent
// says it is ready.
// Only server/utils/agentSleep.ts writes a record: any other exit is an exit.
import { quote } from './codexLaunch'

// The programs that take a conversation up again with a message on their command line.
export const KEPT_PROGRAMS: readonly string[] = ['claude', 'codex', 'omp']
export const kept = (program: string) => KEPT_PROGRAMS.includes(program)

// The label of a terminal started through the keeper: the name of its sleep record.
export const KEEPER_LABEL = 'wherdr.keeper'
// How that name begins when its keeper can hold a frozen agent and a message that woke none (below).
export const KEEPER_ID = 's'
export const canSleep = (terminal: { labels?: Record<string, string> }) => !!terminal.labels?.[KEEPER_LABEL]?.startsWith(KEEPER_ID)
// The conversation a sleeping agent is in, on its terminal: its id, or omp's session file.
export const SESSION_LABEL = 'wherdr.asleep'
// What the keeper says in its status while it stands in for the agent.
const SAYS = { asleep: 'Asleep', waking: 'Waking', failed: 'Not resumed' } as const
export type Asleep = keyof typeof SAYS
export const asleepOf = (terminal: { labels?: Record<string, string>, status?: { msg?: string } | null }) =>
  canSleep(terminal) ? (Object.keys(SAYS) as Asleep[]).find(k => SAYS[k] === terminal.status?.msg) : undefined
// Under the home of the terminal's machine: <SLEEP_DIR>/<KEEPER_LABEL's value>.
export const SLEEP_DIR = '.local/state/wherdr/sleep'
// A record: the words of the command that takes the conversation up again, without a message.
export const sleepRecord = (argv: string[]) => argv.join('\0')

// A longer message goes through a file: Linux refuses an argument of 128 KiB.
const MAX_ARG = 100_000

// Seconds an agent may stay frozen: past it nobody is finishing the job, and it goes on.
export const HOLD = 10
// How a child ended or stopped, as wait(2) gives it ($? leaves a stop out).
const NATIVE = '${^CHILD_ERROR_NATIVE}'
// Seconds from a woken agent being ready to the held messages, and without any status until its keys
// go through: messages still wait.
const READY = 0.5, READY_MAX = 15
const KEEPER = String.raw`
use strict; use POSIX (); use Time::HiRes ();
# Whatever fails before the agent runs: the agent, without a keeper.
$SIG{__DIE__} = sub { $SIG{TTOU} = "DEFAULT"; delete @ENV{qw(WHERDR_KEEPER WHERDR_KEEPER_CODE)}; no warnings; exec { $ARGV[0] } @ARGV };
my $rec = "$ENV{HOME}/${SLEEP_DIR}/" . delete $ENV{WHERDR_KEEPER}; delete $ENV{WHERDR_KEEPER_CODE};
my ($app) = $ARGV[0] =~ m{([^/]+)$};
my ($pid, @cmd) = (0, @ARGV);
my @sig = qw(HUP INT QUIT TERM USR1 USR2);
$0 = "wherdr-keeper"; $| = 1;
my $tty = POSIX::Termios->new; my $has = defined $tty->getattr(0);
sub mode { $tty->setattr(0, POSIX::TCSANOW()) if $has }
sub raw {
  return if !$has;
  my $t = POSIX::Termios->new; $t->getattr(0); $t->setiflag(0); $t->setlflag(0);
  $t->setoflag($t->getoflag & ~POSIX::OPOST()) if $_[0];
  $t->setcc(POSIX::VMIN(), 1); $t->setcc(POSIX::VTIME(), 0); $t->setattr(0, POSIX::TCSANOW());
}
# One escape sequence that is no paste: a key, or what a terminal sends by itself.
my $char = qr/[^\x00-\x1f\x7f-\xbf][\x80-\xbf]*/;
my $seq = qr/\e(?:\[(?!20[01]~)[0-?]*[ -\/]*[@-~]|[\]P_^X][^\a\e]*(?:\a|\e\\)|O[^\e]|[^\[\]OP_^X\e])/;
sub status { print "\e]7501;state=$_[0]:app=$app", defined $_[1] ? ":msg=$_[1]" : "", "\e\\" }
# A signal for the terminal goes to the agent; with no agent, it ends the keeper.
for my $s (@sig) { $SIG{$s} = sub { if ($pid) { kill $s, $pid } else { $SIG{$s} = "DEFAULT"; kill $s, $$ } } }
$SIG{TTOU} = "IGNORE";

# wherdr is putting the agent to sleep: "$rec.hold" is there and the agent frozen. Too old, wherdr
# did not finish: no record, and the agent goes on.
sub held {
  my @s = stat "$rec.hold" or return 0;
  return 1 if abs(time - $s[9]) < ${HOLD};
  unlink $rec, "$rec.hold"; kill "CONT", -$pid if $pid;
  return 0;
}

# Waits for a message: a paste or typed text, then Enter. What a viewer's terminal sends by itself
# (focus, mouse, answers to queries) never counts, nor does Enter alone, except to try again with
# the message that woke no agent ($kept). Gives the message and what came after its Enter.
my $saved;
sub message {
  my ($b, $kept) = @_; my ($t, $paste) = ("", 0);
  raw(0);
  # Off: other screen, mouse, focus reports, key protocols. On: cursor, bracketed paste.
  print "\e[?1049l\e[?1000l\e[?1002l\e[?1003l\e[?1006l\e[?1004l\e[<u\e[>4m\e[0m\e[?25h\e[?2004h\e[999;1H\r\n";
  if (defined $kept) {
    # On disk too, for when this terminal is closed, until an agent is up with it.
    my $f; $saved = open($f, ">", "$rec.txt") && print($f $kept) && close $f;
    print "It could not be started again. Your message is kept", $saved ? " in $rec.txt" : "", ": Enter tries again.\r\n";
    status("error", "${btoa(SAYS.failed)}");
  }
  else { print "Asleep. A message wakes it.\r\n"; status("idle", "${btoa(SAYS.asleep)}") }
  for (my $first = $b ne ""; ; $first = 0) {
    if (!$first) {
      my $in = ""; vec($in, 0, 1) = 1;
      my $n = select($in, undef, undef, $b ne "" && !$paste ? 0.5 : undef);
      next if $n < 0;
      if (!$n) { $b = ""; next }
      my $r = sysread(STDIN, $b, 65536, length $b);
      next if !defined $r && $! == POSIX::EINTR();
      exit 0 unless $r;
    }
    while ($b ne "") {
      if ($paste) {
        my $i = index($b, "\e[201~");
        if ($i < 0) { my $n = length($b) - 5; $t .= substr($b, 0, $n, "") if $n > 0; last }
        $t .= substr($b, 0, $i, ""); substr($b, 0, 6, ""); $paste = 0;
        $t =~ s/\r\n?/\n/g;
      }
      elsif ($b =~ s/^\e\[200~//) { $paste = 1 }
      elsif ($b =~ s/^(?:\r\n?|\n)//) {
        my @m = grep { defined && /\S/ } $kept, $t;
        return (join("\n\n", @m), $b) if @m;
        $t = "";
      }
      elsif ($b =~ s/^$seq//) {}
      # Cut short by the next one.
      elsif ($b =~ s/^\e[\]P_^X][^\a\e]*(?=\e[^\\])//) {}
      elsif ($b =~ s/^\e(?=\e)//) {}
      elsif ($b =~ /^\e/) { last }
      elsif ($b =~ s/^[\x7f\x08]//) { print "\b \b" if $t =~ s/[^\x80-\xbf][\x80-\xbf]*\z//s }
      elsif ($b =~ s/^[\x03\x15]//) { $t = ""; print "\r\e[K" }
      elsif ($b =~ s/^([^\x00-\x1f\x7f]+)//) { $t .= $1; print $1 }
      else { substr($b, 0, 1, "") }
    }
  }
}

# A terminal of its own for a woken agent: its two ends, or nothing while there is none to have.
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
  $tty->setattr(fileno $s, POSIX::TCSANOW());
  return ($m, $s);
}
sub size { my $w = "\0" x 8; ioctl(STDIN, $get, $w) && ioctl($_[0], $set, $w) }

# Passes everything on between the terminal and the agent's own, until the agent ends. Until it
# is ready ($open), messages wait in @h, in order; $part: input not sorted yet. Gives how it ended,
# what it was not given, and whether it ever said it was up. While it is put to sleep, input waits
# in the terminal, where its end loses none.
sub relay {
  my ($m, $part) = @_; my ($end, $q, $out, $state, $up, @h) = (undef, "", "", "", 0);
  my ($from, $at, $enter, $open, $told, $done, $cut) = (0, 0, 0, 0, 0, 0, Time::HiRes::time());
  my $max = $cut + ${READY_MAX};
  raw(1); $m->blocking(0); my $fd = fileno $m;
  local $SIG{WINCH} = sub { size($m) }; local $SIG{CHLD} = sub {}; size($m);
  while (1) {
    if (!defined $end && waitpid($pid, POSIX::WNOHANG()) == $pid) { $end = ${NATIVE}; $done = Time::HiRes::time() }
    my $now = Time::HiRes::time(); my $ready = $from && $now >= $from;
    # It asks something, or says nothing: keys go through to answer it, never a message.
    my $late = $state eq "" && $now >= $max; my $keys = $late || $state ne "" && !$from;
    while (!$open && $part ne "") {
      # Keys, and answers to the starting agent's own questions.
      if ($part =~ s/^($seq)//) { $q .= $1 }
      # A message: a paste, or text that came in one piece. The next Enter is its own, however late.
      elsif ($part =~ s/^(\e\[200~.*?\e\[201~|(?:$char){2,})//s) { push @h, $1; $enter = 1 }
      # The rest is on its way.
      elsif ($part =~ /^\e\[200~/ || $part =~ /^\e/ && $now < $cut + 0.05) { last }
      else {
        my $c = $part =~ s/^($char)// ? $1 : substr($part, 0, 1, "");
        if ($keys && !($c eq "\r" && $enter)) { $q .= $c } else { push @h, $c }
        $enter = 0;
      }
    }
    # Waiting with no word from the agent: somebody should look.
    if ($late && @h && !$told++) { status("blocked") }
    $open ||= $ready && !@h && $part eq "" && !$enter;
    my $give = $ready && @h && $q eq "" && $now >= $at; my $held = held();
    my ($r, $w) = ("", ""); vec($r, 0, 1) = 1 if length $q < 65536 && !$held; vec($r, $fd, 1) = 1; vec($w, $fd, 1) = 1 if $q ne "" || $give;
    my $n = select($r, $w, undef, defined $end ? 0 : $held ? 0.05 : $open ? 5 : $part ne "" || $from && (@h || !$ready) ? 0.05 : 1);
    next if $n < 0;
    # Its last output first, but not what a program it left behind goes on printing.
    last if defined $end && (!$n || $now > $done + 1);
    next if !$n;
    if (vec($r, $fd, 1)) {
      my $k = sysread($m, my $o, 65536);
      if ($k) {
        print $o;
        if (!$open) {
          $out .= $o;
          while ($out =~ s/^.*?\e\]7501;([^\a\e]*)(?:\a|\e\\)//s) {
            next if $1 !~ /(?:^|:)state=(\w+)/;
            $state = $1; $from = $state =~ /^(?:idle|done|working)$/ ? $from || Time::HiRes::time() + ${READY} : 0;
            $up ||= $from; if ($up && $saved) { unlink "$rec.txt"; $saved = 0 }
          }
          my $i = index($out, "\e]7501;"); $out = substr($out, $i < 0 || length $out > 65536 ? -7 : $i) if $i >= 0 || length $out > 7;
        }
      }
      # Closed at its end: the agent is ending, if it has not.
      elsif (defined $k || $! == POSIX::EIO()) { if (!defined $end) { waitpid($pid, 0); $end = ${NATIVE} } last }
    }
    # Not if what it just said takes its readiness back. Enter a moment after its text, as herdr-core types them.
    if ($give && vec($w, $fd, 1) && $from && $from <= $now) { $q = shift @h; $at = Time::HiRes::time() + 0.2 }
    if ($q ne "" && vec($w, $fd, 1)) { my $k = syswrite($m, $q); substr($q, 0, $k, "") if $k }
    if (vec($r, 0, 1) && !held()) {
      my $k = sysread(STDIN, my $i, 65536);
      next if !defined $k && $! == POSIX::EINTR();
      # The terminal is gone, and so is the agent's.
      if (!$k) { close $m; waitpid($pid, 0) if !defined $end; exit 0 }
      if ($open) { $q .= $i } else { $part .= $i; $cut = Time::HiRes::time() }
    }
  }
  return ($end, join("", $q, @h, $part), $up);
}

my ($woken, $rest, $m, $s, $text, @last) = (0, "");
while (1) {
  mode() if !$s;
  until (defined($pid = fork)) { die "fork: $!\n" if !$woken; sleep 1 }
  $SIG{__DIE__} = "DEFAULT";
  if (!$pid) {
    if ($s) { POSIX::setsid(); ioctl($s, $own, 0); POSIX::dup2(fileno $s, $_) for 0 .. 2 }
    else { POSIX::setpgid(0, 0); POSIX::tcsetpgrp(0, $$) }
    $SIG{$_} = "DEFAULT" for @sig, "TTOU";
    { no warnings; exec { $cmd[0] } @cmd }
    my $e = $! + 0; print STDERR "$cmd[0]: $!\n"; POSIX::_exit($e == POSIX::ENOENT() ? 127 : 126);
  }
  my ($st, $held, $up) = (0, 0, 1);
  if ($s) { close $s; ($st, $rest, $up) = relay($m, $rest); undef $m }
  else {
    while (1) {
      my $r = waitpid($pid, POSIX::WUNTRACED() | ($held ? POSIX::WNOHANG() : 0)); $st = ${NATIVE};
      if (!$r) { select(undef, undef, undef, 0.1); $held = held(); next }
      next if $r < 0 && $! == POSIX::EINTR();
      last if $r < 0 || POSIX::WIFEXITED($st) || POSIX::WIFSIGNALED($st);
      # No shell to bring it back: only a SIGSTOP (somebody froze it on purpose) keeps it stopped.
      if (!POSIX::WIFSTOPPED($st) || POSIX::WSTOPSIG($st) == POSIX::SIGSTOP()) { $held = held(); next }
      POSIX::tcsetpgrp(0, $pid); kill "CONT", -$pid;
    }
  }
  $pid = 0; POSIX::tcsetpgrp(0, POSIX::getpgrp()); mode();
  my @next;
  # Only where a woken agent can have a terminal of its own.
  if ($has && $^O =~ /^(?:darwin|linux)$/ && open my $f, "<", $rec) { local $/; @next = split /\0/, <$f> // "" }
  # Woken, and gone before it said a word: it took nothing.
  my $kept = !@next && !$up ? $text : undef;
  @next = @last if defined $kept;
  if (!@next) {
    if (POSIX::WIFSIGNALED($st)) { my $s = POSIX::WTERMSIG($st); $SIG{$_} = "DEFAULT" for @sig; kill $s, $$; exit 128 + $s }
    exit POSIX::WEXITSTATUS($st);
  }
  ($text, $rest) = message($rest, $kept); $text =~ tr/\0//d; @last = @next;
  # None to have now: still asleep, the message and those after it wait for one.
  my $told = 0;
  until (($m, $s) = pty()) {
    if (!$told++) { print "No terminal to start it in: the message waits.\r\n"; status("blocked", "${btoa(SAYS.failed)}") }
    my $in = ""; vec($in, 0, 1) = 1;
    next if select($in, undef, undef, 2) < 1;
    my $r = sysread(STDIN, $rest, 65536, length $rest);
    exit 0 if !$r && (defined $r || $! != POSIX::EINTR());
  }
  status("working", "${btoa(SAYS.waking)}");
  unlink $rec;
  my $say = $text;
  if (length $say > ${MAX_ARG}) {
    $saved = 0;
    open my $f, ">", "$rec.txt" or die "$rec.txt: $!\n"; print $f $say; close $f or die "$rec.txt: $!\n";
    $say = "Read the message in $rec.txt and answer it: it was too long to pass on.";
  }
  # A first word that would read as an option or a file.
  $say =~ s/^(?=[-\@])/ /;
  $woken = 1;
  @cmd = (@next, $app eq "omp" ? $say : ("--", $say));
}
`

// Shell words before a kept program's command, and the ones that run it through the keeper:
// `${keeperSetup(id)}; exec ${KEEP} claude`. In the environment, so that a Codex started again in
// the same terminal takes it up (the keeper takes both variables out of the agent's own). Where
// Perl is missing or cannot compile it, the program runs as it is.
export const keeperSetup = (id: string) => `export WHERDR_KEEPER=${quote(id)} WHERDR_KEEPER_CODE=${quote(KEEPER.replace(/^\s*#.*\n/gm, '').trim())}; `
  + `perl -C0 -c -e "$WHERDR_KEEPER_CODE" 2>/dev/null || unset WHERDR_KEEPER WHERDR_KEEPER_CODE`
export const KEEP = '${WHERDR_KEEPER_CODE:+perl -C0 -e "$WHERDR_KEEPER_CODE"}'
