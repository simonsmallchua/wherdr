// The keeper of a terminal: a small Perl program that runs the agent as the terminal's
// foreground program and ends as it ends. When the agent ends while a sleep record exists,
// the keeper stays instead: the terminal keeps its address, shows as idle, and the next
// message starts the recorded command again with that message as its prompt.
// A starting agent drops what is typed before it reads its input (Claude for about 0.6 s, omp for
// 0.9 s), so a woken one runs in a terminal of its own inside this one: the keeper passes
// everything on both ways, and holds further messages until the agent is ready.
// Nothing in wherdr writes a record yet, so no agent sleeps: an exit is an exit.
import { quote } from './codexLaunch'

// The programs that take a conversation up again with a message on their command line.
export const KEPT_PROGRAMS: readonly string[] = ['claude', 'codex', 'omp']
export const kept = (program: string) => KEPT_PROGRAMS.includes(program)

// The label of a terminal started through the keeper: the name of its sleep record.
export const KEEPER_LABEL = 'wherdr.keeper'
// Under the home of the terminal's machine: <SLEEP_DIR>/<KEEPER_LABEL's value>.
export const SLEEP_DIR = '.local/state/wherdr/sleep'
// A record: the words of the command that takes the conversation up again, without a message.
export const sleepRecord = (argv: string[]) => argv.join('\0')

// A longer message goes through a file: Linux refuses an argument of 128 KiB.
const MAX_ARG = 100_000

// How a child ended or stopped, as wait(2) gives it ($? leaves a stop out).
const NATIVE = '${^CHILD_ERROR_NATIVE}'
// Seconds from a woken agent's first status to the held messages, and the longest without a status.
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
my $seq = qr/\e(?:\[(?!20[01]~)[0-?]*[ -\/]*[@-~]|[\]P_^X][^\a\e]*(?:\a|\e\\)|O[^\e]|[^\[\]OP_^X\e])/;
sub status { print "\e]7501;state=$_[0]:app=$app\e\\" }
# A signal for the terminal goes to the agent; with no agent, it ends the keeper.
for my $s (@sig) { $SIG{$s} = sub { if ($pid) { kill $s, $pid } else { $SIG{$s} = "DEFAULT"; kill $s, $$ } } }
$SIG{TTOU} = "IGNORE";

# Waits for a message: a paste or typed text, then Enter. Enter alone wakes with none. What a
# viewer's terminal sends by itself (focus, mouse, answers to queries) never counts.
sub message {
  raw(0);
  # Off: other screen, mouse, focus reports, key protocols. On: cursor, bracketed paste.
  print "\e[?1049l\e[?1000l\e[?1002l\e[?1003l\e[?1006l\e[?1004l\e[<u\e[>4m\e[0m\e[?25h\e[?2004h\e[999;1H\r\nAsleep. A message wakes it.\r\n";
  status("idle");
  my ($b, $t, $paste, $sent, @got) = ("", "", 0, 0);
  while (1) {
    # Enter came: only what is already on its way still belongs here.
    my $wait = $paste ? undef : $sent ? ($t eq "" ? 0.1 : 2) : $b ne "" ? 0.5 : undef;
    my $in = ""; vec($in, 0, 1) = 1;
    my $n = select($in, undef, undef, $wait);
    next if $n < 0;
    if (!$n) { $b = ""; next unless $sent; push @got, $t if $t ne ""; last }
    my $r = sysread(STDIN, $b, 65536, length $b);
    next if !defined $r && $! == POSIX::EINTR();
    exit 0 unless $r;
    while ($b ne "") {
      if ($paste) {
        my $i = index($b, "\e[201~");
        if ($i < 0) { my $n = length($b) - 5; $t .= substr($b, 0, $n, "") if $n > 0; last }
        $t .= substr($b, 0, $i, ""); substr($b, 0, 6, ""); $paste = 0;
        $t =~ s/\r\n?/\n/g;
      }
      elsif ($b =~ s/^\e\[200~//) { $paste = 1 }
      elsif ($b =~ s/^[\r\n]//) { push @got, $t if $t =~ /\S/; $t = ""; $sent = 1 }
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
  return join "\n\n", @got;
}

# A terminal of its own for a woken agent: its two ends, or nothing where there is none to have.
my ($get, $set, $own) = $^O eq "darwin" ? (0x40087468, 0x80087467, 0x20007461) : (0x5413, 0x5414, 0x540E);
sub pty {
  return if !$has || $^O !~ /^(?:darwin|linux)$/;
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

# Passes everything on between the terminal and the agent's own, until the agent ends.
sub relay {
  my ($m) = @_; my ($end, $q, $held, $tail, $from, $at, @h) = (undef, "", "", "", 0, 0);
  my ($max, $done) = (Time::HiRes::time() + ${READY_MAX}, 0);
  raw(1); $m->blocking(0); my $fd = fileno $m;
  local $SIG{WINCH} = sub { size($m) }; local $SIG{CHLD} = sub {}; size($m);
  while (1) {
    if (!defined $end && waitpid($pid, POSIX::WNOHANG()) == $pid) { $end = ${NATIVE}; $done = Time::HiRes::time() }
    my $now = Time::HiRes::time(); my $ready = $from ? $now >= $from : $now >= $max;
    # Whole messages only, and Enter a moment after its text, as herdr-core types them.
    if ($ready && $held ne "") { push @h, $1 while $held =~ s/^(\e\[200~.*?\e\[201~|\r|[^\r\e]+|\e(?!\[))//s }
    if (@h && $q eq "" && $now >= $at) { $q = shift @h; $at = $now + 0.2 }
    my ($r, $w) = ("", ""); vec($r, 0, 1) = 1 if length $q < 65536; vec($r, $fd, 1) = 1; vec($w, $fd, 1) = 1 if $q ne "";
    my $n = select($r, $w, undef, defined $end ? 0 : @h || $held ne "" ? 0.05 : 5);
    next if $n < 0;
    # Its last output first, but not what a program it left behind goes on printing.
    last if defined $end && (!$n || $now > $done + 1);
    next if !$n;
    if (vec($r, $fd, 1)) {
      my $k = sysread($m, my $o, 65536);
      if ($k) {
        print $o;
        if (!$from) { $tail .= $o; $from = $now + ${READY} if $tail =~ /\e\]7501;state=/; $tail = substr($tail, -20) if length $tail > 20 }
      }
      # Closed at its end: the agent is ending, if it has not.
      elsif (defined $k || $! == POSIX::EIO()) { if (!defined $end) { waitpid($pid, 0); $end = ${NATIVE} } last }
    }
    if (vec($w, $fd, 1)) { my $k = syswrite($m, $q); substr($q, 0, $k, "") if $k }
    if (vec($r, 0, 1)) {
      my $k = sysread(STDIN, my $i, 65536);
      next if !defined $k && $! == POSIX::EINTR();
      # The terminal is gone, and so is the agent's.
      if (!$k) { close $m; waitpid($pid, 0) if !defined $end; exit 0 }
      if ($ready && $held eq "" && !@h) { $q .= $i; next }
      # Held in order, but answers to the starting agent's own questions go to it at once.
      my $all = $held . $i; $held = "";
      while ($all =~ /\G(?:($seq)|(\e\[200~.*?\e\[201~|\e\[200~.*|[^\e]+|\e))/gs) { if (defined $1) { $q .= $1 } else { $held .= $2 } }
    }
  }
  return $end;
}

my $woken = 0;
while (1) {
  my ($m, $s) = $woken ? pty() : ();
  mode() if !$s;
  $pid = fork; defined $pid or die "fork: $!\n";
  $SIG{__DIE__} = "DEFAULT";
  if (!$pid) {
    if ($s) { POSIX::setsid(); ioctl($s, $own, 0); POSIX::dup2(fileno $s, $_) for 0 .. 2 }
    else { POSIX::setpgid(0, 0); POSIX::tcsetpgrp(0, $$) }
    $SIG{$_} = "DEFAULT" for @sig, "TTOU";
    { no warnings; exec { $cmd[0] } @cmd }
    my $e = $! + 0; print STDERR "$cmd[0]: $!\n"; POSIX::_exit($e == POSIX::ENOENT() ? 127 : 126);
  }
  my $st;
  if ($s) { close $s; $st = relay($m) }
  else {
    while (1) {
      my $r = waitpid($pid, POSIX::WUNTRACED()); $st = ${NATIVE};
      next if $r < 0 && $! == POSIX::EINTR();
      last if $r < 0 || POSIX::WIFEXITED($st) || POSIX::WIFSIGNALED($st);
      # No shell to bring it back: only a SIGSTOP (somebody froze it on purpose) keeps it stopped.
      next if !POSIX::WIFSTOPPED($st) || POSIX::WSTOPSIG($st) == POSIX::SIGSTOP();
      POSIX::tcsetpgrp(0, $pid); kill "CONT", -$pid;
    }
  }
  $pid = 0; POSIX::tcsetpgrp(0, POSIX::getpgrp()); mode();
  my @next;
  if (open my $f, "<", $rec) { local $/; @next = split /\0/, <$f> // "" }
  if (!@next) {
    if (POSIX::WIFSIGNALED($st)) { my $s = POSIX::WTERMSIG($st); $SIG{$_} = "DEFAULT" for @sig; kill $s, $$; exit 128 + $s }
    exit POSIX::WEXITSTATUS($st);
  }
  my $text = message(); $text =~ tr/\0//d;
  status("working") if $text ne "";
  unlink $rec;
  if (length $text > ${MAX_ARG}) {
    open my $f, ">", "$rec.txt" or die "$rec.txt: $!\n"; print $f $text; close $f or die "$rec.txt: $!\n";
    $text = "Read the message in $rec.txt and answer it: it was too long to pass on.";
  }
  # A first word that would read as an option or a file.
  $text =~ s/^(?=[-\@])/ /;
  $woken = 1;
  @cmd = (@next, $text eq "" ? () : $app eq "omp" ? $text : ("--", $text));
}
`

// Shell words before a kept program's command, and the ones that run it through the keeper:
// `${keeperSetup(id)}; exec ${KEEP} claude`. In the environment, so that a Codex started again in
// the same terminal takes it up (the keeper takes both variables out of the agent's own). Where
// Perl is missing or cannot compile it, the program runs as it is.
export const keeperSetup = (id: string) => `export WHERDR_KEEPER=${quote(id)} WHERDR_KEEPER_CODE=${quote(KEEPER.replace(/^\s*#.*\n/gm, '').trim())}; `
  + `perl -C0 -c -e "$WHERDR_KEEPER_CODE" 2>/dev/null || unset WHERDR_KEEPER WHERDR_KEEPER_CODE`
export const KEEP = '${WHERDR_KEEPER_CODE:+perl -C0 -e "$WHERDR_KEEPER_CODE"}'
