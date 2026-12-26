// The keeper of a terminal: a small Perl program that runs the agent in a terminal of its own inside
// this one, passes everything on both ways, and ends as it ends. When the agent ends while a sleep record exists,
// the keeper stays instead: the terminal keeps its address, shows as idle, and the next
// message starts the recorded command again with that message as its prompt.
// A starting agent drops what is typed before it reads its input (Claude for about 0.6 s, omp for
// 0.9 s) and a dialog takes it as its answer: the keeper holds further messages until a woken agent
// says it is ready. It holds all input while wherdr looks whether the agent is at rest ("<record>.hold"), and
// then says what it last gave the agent ("<record>.fed"): nobody else can know that for certain.
// Nothing is dropped on a guess: a message leaves the disk, and a woken agent its record, only once the
// agent wrote that message down as the user's in its conversation.
// Only server/utils/agentSleep.ts writes a record: any other exit is an exit.
import { quote } from './codexLaunch'

// The programs that take a conversation up again with a message on their command line.
export const KEPT_PROGRAMS: readonly string[] = ['claude', 'codex', 'omp']
export const kept = (program: string) => KEPT_PROGRAMS.includes(program)

// The program a keeper runs, from the name it gives itself: the command a terminal shows for it.
export const keptBy = (argv: string[] | undefined) => /^wherdr-keeper \S+ (\S+)/.exec(argv?.[0] ?? '')?.[1]

// The label of a terminal started through the keeper: the name of its sleep record.
export const KEEPER_LABEL = 'wherdr.keeper'
// How that name begins when its keeper can say what it gave the agent (below).
export const KEEPER_ID = 'y'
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

// Seconds an agent may stay frozen: past it, and with nobody holding the lock on "<record>.hold", it goes on.
export const HOLD = 10
// How a child ended or stopped, as wait(2) gives it ($? leaves a stop out).
const NATIVE = '${^CHILD_ERROR_NATIVE}'
// Seconds from a woken agent being ready to the held messages, and until somebody should look: it said
// nothing at all, or did not take its message.
const READY = 0.5, READY_MAX = 15
const KEEPER = String.raw`
use strict; use POSIX (); use Time::HiRes (); use Fcntl ":flock"; use File::Glob "bsd_glob";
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
# One escape sequence that is no paste: a key, or what a terminal sends by itself.
my $char = qr/[^\x00-\x1f\x7f-\xbf][\x80-\xbf]*/;
my $seq = qr/\e(?:\[(?!20[01]~)[0-?]*[ -\/]*[@-~]|[\]P_^X][^\a\e]*(?:\a|\e\\)|O[^\e]|[^\[\]OP_^X\e])/;
sub status { print "\e]7501;state=$_[0]:app=$app", defined $_[1] ? ":msg=$_[1]" : "", "\e\\" }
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

# How the agent ended, once it has.
sub ended { $end = ${NATIVE} if !defined $end && $pid && waitpid($pid, POSIX::WNOHANG()) == $pid; return defined $end }

# wherdr is putting the agent to sleep: "$rec.hold" is there, and the agent frozen or about to be. Too
# old, wherdr did not finish: the agent goes on, unless its record is there, which wherdr writes only once
# everything is proven: then only its end is missing. Not while the script has the lock: it is ending it.
my $asked;
sub held {
  my @s = stat "$rec.hold"; if (!@s) { $asked = 0; return 0 }
  return 1 if abs(time - $s[9]) < ${HOLD};
  open my $f, "+<", "$rec.hold" or return 1;
  return 1 if !flock $f, LOCK_EX | LOCK_NB;
  my @n = stat "$rec.hold"; return 1 if !@n || $n[1] != $s[1] || $n[9] != $s[9];
  if ($asked && -s $rec) { kill "KILL", -$pid if !ended(); return 1 }
  kill "CONT", -$pid if !ended();
  drop("$rec.hold", "$rec.fed"); return $asked = 0;
}

# What this agent was given: the last message sent into it and when (0: none), and whether anything came
# after it, which the agent may still hold. Only what a terminal sends by itself does not count.
my ($said, $when, $typed, $loose, $raw, $inside) = ("", 0, "", 0, "", 0);
my $auto = qr/\e(?:\[[IO]|\[\??[0-9;]*\$y|\[\?[0-9;]*[cnu]|\[>[0-9;]*c|\[[0-9;]*[Rnt]|\[<(?:(?:3[2-9]|[4-9]\d|1[01]\d|12[0-7]);\d+;\d+M|\d+;\d+;\d+m)|[\]P_^X][^\a\e]*(?:\a|\e\\))/;
sub note {
  $raw .= $_[0];
  while ($raw ne "") {
    if ($inside) {
      my $i = index($raw, "\e[201~");
      if ($i < 0) { my $n = length($raw) - 5; $typed .= substr($raw, 0, $n, "") if $n > 0; last }
      $typed .= substr($raw, 0, $i, ""); substr($raw, 0, 6, ""); $inside = 0;
    }
    elsif ($raw =~ s/^$auto//) {}
    elsif ($raw =~ s/^\e\[200~//) { $inside = $loose = 1 }
    elsif ($raw =~ s/^\r//) {
      if ($typed =~ /\S/) { ($said, $when, $loose) = ($typed, Time::HiRes::time(), 0) } else { $loose = 1 }
      $typed = "";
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
  }
}
# Says it to wherdr, for the hold that is there now.
sub answer {
  my @s = stat "$rec.hold" or return;
  (my $t = $said) =~ s/\r\n?/\n/g;
  $asked = 1 if put("$rec.fed", join "\0", $s[1], $pid, $when, $loose || $raw ne "" ? 1 : 0, $t);
}

# The conversation file of the agent that is started again, and where it ended then.
my ($conv, $pos, $line);
sub conversation {
  my $s = $_[-1] =~ /^--\w+=(.*)/s ? $1 : $_[-1];
  ($conv) = $app eq "omp" ? $s : grep { -e } bsd_glob($app eq "codex" ? "$ENV{HOME}/.codex/sessions/*/*/*/rollout-*$s.jsonl" : "$ENV{HOME}/.claude/projects/*/$s.jsonl");
  ($conv, $pos, $line) = ($conv // "", -s($conv // "") || 0, "");
}
# A message as its words, whatever the program put around it.
sub words { my ($t) = @_; $t =~ s/\e\[20[01]~|<\/?pasted_content[^>]*>|\[Image #\d+[^\]]*\]/ /g; $t =~ s/\s+/ /g; $t =~ s/^ | $//g; return $t }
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
# Which of these messages the agent wrote down since: their places in the list.
sub taken {
  open my $f, "<", $conv or return; seek $f, $pos, 0;
  while (my $n = read $f, my $b, 1 << 20) { $line .= $b; $pos += $n }
  my ($from, %got) = 0;
  while ((my $to = index($line, "\n", $from)) >= 0) {
    my @t = texts(substr($line, $from, $to - $from)); $from = $to + 1;
    my @w = map { words($_) } @t;
    for my $i (grep { !$got{$_} } 0 .. $#_) {
      my $m = words($_[$i]); my ($do) = $m =~ m{^/(\S+)};
      if (grep { $_ eq $m || defined $do && index($_, "<command-name>/$do</command-name>") >= 0 } @w) { $got{$i} = 1; last }
    }
  }
  substr($line, 0, $from, ""); return keys %got;
}

# What no agent has taken yet, on disk too, for when this terminal is closed or its keeper killed:
# the message that wakes, then what came after it, as text.
sub keep {
  my $t = join "\n\n", grep { /\S/ } @_; $t =~ s/\e\[20[01]~|$seq//g; $t =~ s/\r\n?/\n/g;
  if ($t !~ /\S/) { drop("$rec.wait"); return 1 }
  return put("$rec.wait", $t);
}

# Waits for a message: a paste or typed text, then Enter. What a viewer's terminal sends by itself
# (focus, mouse, answers to queries) never counts, nor does Enter alone. Gives the message and what
# came after its Enter. With a message that woke no agent ($kept), only Enter alone tries again, and
# with that one: the others that came wait behind it, each its own.
my $unsaved = "Your message could not be saved on this disk, and waits only here";
sub message {
  my ($b, $kept) = @_; my ($t, $paste, @more) = ("", 0);
  raw(0);
  # Off: other screen, mouse, focus reports, key protocols. On: cursor, bracketed paste.
  print "\e[?1049l\e[?1000l\e[?1002l\e[?1003l\e[?1006l\e[?1004l\e[<u\e[>4m\e[0m\e[?25h\e[?2004h\e[999;1H\r\n";
  if (defined $kept) {
    print keep($kept, $b) ? "It could not be started again. Your message is kept in $rec.wait" : $unsaved, ": Enter tries again.\r\n";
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
        if (!defined $kept) { return ($t, $b) if $t =~ /\S/ }
        elsif ($t =~ /\S/) { push @more, $t; print keep($kept, @more) ? "\r\nAnother message waits too.\r\n" : "\r\n$unsaved.\r\n" }
        # Not an Enter from before it failed.
        elsif (!$first) { return ($kept, join("", map { "\e[200~$_\e[201~\r" } @more) . $b) }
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

# Passes everything on between the terminal and the agent's own, until the agent ends. Until it
# is ready ($open), messages wait in @h, in order; $part: input not sorted yet; @sent: messages typed into
# it that it has not written down yet, $typing: the one being typed. Gives what it was not given or did not
# take, and whether it took the message it was started with ($text, $say as it was told; none: a first
# start, not a woken one). While it is put to sleep, input waits in the terminal, where its end loses none.
sub relay {
  my ($m, $part, $text, $say) = @_; my ($q, $out, $state, $typing, @h, @sent) = ("", "", "", ""); undef $end;
  my $kept = $part; my $open = my $took = !defined $text;
  my ($from, $at, $enter, $told, $done, $look, $let, $cut) = (0, 0, 0, 0, 0, 0, $took, Time::HiRes::time());
  my $max = $cut + ${READY_MAX};
  ($said, $when, $typed, $loose, $raw, $inside) = ($say // "", $took ? 0 : $cut, "", 0, "", 0);
  my $check = sub {
    my @w = ($took ? () : $say, @sent); my %got = map { $_ => 1 } taken(@w); my $n = @w - @sent;
    @sent = @sent[grep { !$got{$_ + $n} } 0 .. $#sent];
    if (!$took && $got{0}) { $took = 1; drop($rec); $kept = undef }
  };
  raw(1); $m->blocking(0); my $fd = fileno $m;
  local $SIG{WINCH} = sub { size($m) }; local $SIG{CHLD} = sub {}; size($m);
  while (1) {
    if (!$done && ended()) { $done = Time::HiRes::time() }
    my $now = Time::HiRes::time(); my $ready = $from && $now >= $from;
    # It asks something, or says nothing: keys go through to answer it, never a message.
    my $late = $state eq "" && $now >= $max; my $keys = $late || $state ne "" && !$from;
    while (!$open && $part ne "") {
      # Keys, and answers to the starting agent's own questions.
      if ($part =~ s/^($seq)//) { $q .= $1; note($1) }
      # A message: a paste, or text that came in one piece. The next Enter is its own, however late.
      elsif ($part =~ s/^(\e\[200~.*?\e\[201~|(?:$char){2,})//s) { push @h, $1; $enter = 1 }
      # The rest is on its way.
      elsif ($part =~ /^\e\[200~/ || $part =~ /^\e/ && $now < $cut + 0.05) { last }
      # It did not take its message, and somebody looked: Enter alone gives them the agent as it is. The
      # message and the record stay on disk.
      elsif (!$took && !$let && $ready && $now >= $max && !$enter && $part =~ s/^\r//) { $let = 1 }
      else {
        my $c = $part =~ s/^($char)// ? $1 : substr($part, 0, 1, "");
        if ($keys && !($c eq "\r" && $enter)) { $q .= $c; note($c) } else { push @h, $c }
        $enter = 0;
      }
    }
    if ((!$took || @sent) && $now >= $look) { $check->(); $look = $now + ($now < $max ? 0.1 : 1) }
    my $wait = join "", @sent, $typing, @h, $part;
    if (!defined $kept || $wait ne $kept) {
      if (keep($took ? "" : $text, $wait)) { $kept = $wait } elsif (!$told++) { status("blocked") }
    }
    # Waiting, with no word from the agent or none of its message: somebody should look.
    if (!$open && $now >= $max && (!$took && $state ne "blocked" || $late && @h) && !$told++) { status("blocked") }
    if (!$open && ($took || $let) && $ready && !@h && $part eq "" && !$enter) { $open = 1; $typing = "" }
    my $give = $ready && ($took || $let) && @h && $q eq "" && $now >= $at; my $held = held();
    answer() if $held && !$asked && $open && $took && !@sent && $q eq "";
    my ($r, $w) = ("", ""); vec($r, 0, 1) = 1 if length $q < 65536 && !$held; vec($r, $fd, 1) = 1; vec($w, $fd, 1) = 1 if $q ne "" || $give;
    my $n = select($r, $w, undef, defined $end ? 0 : $held ? 0.05 : !$took || @sent ? ($now < $max ? 0.05 : 1) : $open ? 5 : $part ne "" || $from && (@h || !$ready) ? 0.05 : 1);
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
          }
          my $i = index($out, "\e]7501;"); $out = substr($out, $i < 0 || length $out > 65536 ? -7 : $i) if $i >= 0 || length $out > 7;
        }
      }
      # Closed at its end: the agent is ending, if it has not.
      elsif (defined $k || $! == POSIX::EIO()) { if (!defined $end) { waitpid($pid, 0); $end = ${NATIVE} } last }
    }
    # Not if what it just said takes its readiness back. Enter a moment after its text, as herdr-core types them.
    if ($give && vec($w, $fd, 1) && $from && $from <= $now) {
      $q = shift @h; $typing .= $q; note($q); $at = Time::HiRes::time() + 0.2;
      if ($q eq "\r") { push @sent, $typing if words($typing) ne ""; $typing = "" }
    }
    if ($q ne "" && vec($w, $fd, 1)) { my $k = syswrite($m, $q); substr($q, 0, $k, "") if $k }
    if (vec($r, 0, 1) && !held()) {
      my $k = sysread(STDIN, my $i, 65536);
      next if !defined $k && $! == POSIX::EINTR();
      # The terminal is gone, and so is the agent's.
      if (!$k) { close $m; waitpid($pid, 0) if !defined $end; exit 0 }
      if ($open) { $q .= $i; note($i) } else { $part .= $i; $cut = Time::HiRes::time() }
    }
  }
  $check->() if !$took || @sent;
  my $left = join "", @sent, $typing, $open || !@sent && $typing eq "" ? $q : "", @h, $part; keep($took ? "" : $text, $open && !@sent ? "" : $left);
  return ($left, $took);
}

my ($rest, $text, $say, @last) = ("");
my ($m, $s) = $has && $^O =~ /^(?:darwin|linux)$/ ? pty() : (); die "no terminal\n" if !$s;
while (1) {
  conversation(@last) if @last;
  until (defined($pid = fork)) { die "fork: $!\n" if !defined $text; sleep 1 }
  $SIG{__DIE__} = "DEFAULT";
  if (!$pid) {
    POSIX::setsid(); ioctl($s, $own, 0); POSIX::dup2(fileno $s, $_) for 0 .. 2;
    $SIG{$_} = "DEFAULT" for @sig, "TTOU";
    { no warnings; exec { $cmd[0] } @cmd }
    my $e = $! + 0; print STDERR "$cmd[0]: $!\n"; POSIX::_exit($e == POSIX::ENOENT() ? 127 : 126);
  }
  close $s; ($rest, my $took) = relay($m, $rest, $text, $say); undef $m;
  my $st = $end; $pid = 0; mode();
  my @next;
  if (open my $f, "<", $rec) { local $/; @next = split /\0/, <$f> // "" }
  # Woken, and gone without a sign of its message: its record is still there.
  my $kept = $took ? undef : $text;
  @next = @last if defined $kept;
  if (!@next) {
    if (POSIX::WIFSIGNALED($st)) { my $s = POSIX::WTERMSIG($st); $SIG{$_} = "DEFAULT" for @sig; kill $s, $$; exit 128 + $s }
    exit POSIX::WEXITSTATUS($st);
  }
  # No agent before it is on disk, for when this terminal closes.
  do { ($text, $rest) = message($rest, $kept); $kept = $text =~ tr/\0//dr } until keep($text = $kept, $rest);
  @last = @next; drop("$rec.hold", "$rec.fed");
  # None to have now: still asleep, the message and those after it wait for one.
  my $told = 0;
  until (($m, $s) = pty()) {
    if (!$told++) { print "No terminal to start it in: the message waits.\r\n"; status("blocked", "${btoa(SAYS.failed)}") }
    my $in = ""; vec($in, 0, 1) = 1;
    next if select($in, undef, undef, 2) < 1;
    my $r = sysread(STDIN, $rest, 65536, length $rest);
    exit 0 if !$r && (defined $r || $! != POSIX::EINTR());
    print "\r\n$unsaved.\r\n" if !keep($text, $rest);
  }
  status("working", "${btoa(SAYS.waking)}");
  $say = $text;
  if (length $say > ${MAX_ARG}) {
    put("$rec.txt", $say) or die "$rec.txt: $!\n";
    $say = "Read the message in $rec.txt and answer it: it was too long to pass on.";
  }
  # A first word that would read as an option or a file.
  $say =~ s/^(?=[-\@])/ /;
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
