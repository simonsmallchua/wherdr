// Put to sleep: an agent at rest is ended, its memory given back, while its keeper
// (shared/sleepKeeper.ts) holds its terminal and starts the same conversation again with the next
// message. Only the user's click does it, never a rule. Whatever cannot be read counts as not at rest.
// Its input is what could lose a message: the agent is frozen first, so that what comes stays
// unread in its terminal, where the keeper finds it. Unread input, or a state or a screen that moved
// since a moment before the freeze, and the agent goes on. Should wherdr stop halfway, the keeper lets
// it go on (HOLD).
import { asksIn } from '../../shared/questions'
import { isAgentMessage } from '../../shared/agentMessage'
import { programRuns, type CoreTerminal } from '../../shared/coreInventory'
import { quote } from '../../shared/codexLaunch'
import { HOLD, KEEP, KEEPER_LABEL, SESSION_LABEL, SLEEP_DIR, asleepOf, canSleep, sleepRecord } from '../../shared/sleepKeeper'
import type { Pane } from '../../shared/types'
import type { CoreAdminDeps } from './coreCreate'
import { failure } from './coreInput'
import { machineOfAddress } from './coreTranscripts'
import { HerdrError } from './herdr'
import { exec } from './pmLaunch'
import { inTurn, typingInto } from './terminalTurns'
import { ownInput } from './unqueue'

export type SleepDeps = Pick<CoreAdminDeps, 'call' | 'panes' | 'machines' | 'chat' | 'openJobs' | 'settle'> & {
  /** The colored screen of a terminal (corePaint). */
  paint: (address: string) => Promise<string>
  /** How long it must not have moved before the freeze. */
  stillMs?: number
}

// Runs on the agent's machine. hold: freezes the agent and says which conversation it is in; end:
// writes the record (its input) and ends the agent; go: lets it go on. Prints `why` or `ok`, then details.
const SCRIPT = String.raw`
use strict; use File::Glob "bsd_glob";
my ($do, $root, $id, $app, $known, $frozen) = @ARGV;
my $dir = "$ENV{HOME}/${SLEEP_DIR}"; my $rec = "$dir/$id"; my $hold = "$rec.hold";
my (%p, %kids);
sub look {
  %p = %kids = ();
  for (qx(ps -A -o pid= -o ppid= -o stat= -o etime= -o tty= -o args=)) {
    my ($pid, $up, $st, $e, $tty, $args) = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)/ or next;
    my ($s, $m, $h, $d) = reverse split /[-:]/, $e;
    $p{$pid} = { st => $st, age => $s + 60 * $m + 3600 * ($h || 0) + 86400 * ($d || 0), tty => $tty, args => $args };
    push @{$kids{$up}}, $pid if $st !~ /^Z/;
  }
}
sub under { map { ($_, under($_)) } @{$kids{$_[0]} || []} }
look();
my ($keeper) = grep { ($p{$_}{args} || "") =~ /^wherdr-keeper/ } $root, under($root);
my ($agent) = @{$kids{$keeper || 0} || []};
sub say_ { print join("\t", @_), "\n"; exit }
sub go { kill "CONT", -$agent if $agent; unlink "$rec.new", $rec, $hold; say_(@_) }
go("ok") if $do eq "go";
say_("gone") if !$agent || $frozen && $frozen != $agent;
# The agent, and itself again under it (Codex's launcher).
my @self = ($agent);
for (@self) { push @self, grep { $p{$_}{args} =~ m{^(?:\S*/)?(?:node\s+\S*/)?$app(?:\s|$)} } @{$kids{$_} || []} }
# What waits unread in a terminal, in bytes; one that cannot be read has something.
sub unread {
  my $t = $p{$_[0]}{tty}; $t = "tty$t" if $t =~ /^s\d/; my $n = pack "i", 0;
  my $f; sysopen($f, "/dev/$t", 2 | ($^O eq "darwin" ? 0x20004 : 0x900)) && ioctl($f, $^O eq "darwin" ? 0x4004667F : 0x541B, $n) or return 1;
  return unpack "i", $n;
}
sub still { look(); !grep { ($p{$_}{st} || "") !~ /^T/ } @self }

if ($do eq "end") {
  my $words = do { local $/; <STDIN> } // "";
  my $since = (stat $hold)[9];
  go("late") if !$since || abs(time - $since) > ${HOLD - 4} || !still();
  go("input") if unread($agent) || unread($keeper);
  my $back = "";
  if (open my $f, ">", "$rec.new") { print $f $words; if (close $f and rename "$rec.new", $rec and open $f, "<", $rec) { local $/; $back = <$f> // "" } }
  go("record") if $words eq "" || $back ne $words;
  go("input") if unread($agent) || unread($keeper);
  my @left = grep { my $k = $_; !grep { $_ == $k } @self } under($agent);
  kill "KILL", -$agent;
  for (1 .. 50) { last if !kill 0, $agent; select undef, undef, undef, 0.1 }
  # What it started with it, and would have ended itself (its MCP servers).
  kill "TERM", @left if @left; unlink $hold;
  say_("ok");
}

# A program it started later than itself is work, but for its own helpers: an idle Python of omp's,
# what runs Codex's scripts (and what that one started counts).
my $slack = $app eq "codex" ? 10 : 60; my @own = @self;
for my $me (@own) {
  for my $k (grep { my $k = $_; !grep { $_ == $k } @self } @{$kids{$me} || []}) {
    if ($p{$k}{args} =~ m{omp-python-runner|^\S*/codex-code-mode-host(?:\s|$)}) { push @own, $k; next }
    say_("child", substr $p{$k}{args}, 0, 60) if $p{$k}{age} < $p{$agent}{age} - $slack;
  }
}
my $made = ""; for (split m{/}, $dir) { $made .= "$_/"; mkdir $made, 0700 }
unlink $rec; open my $f, ">", $hold or say_("record"); close $f;
$SIG{$_} = sub { go("late") } for qw(HUP INT TERM);
kill "STOP", -$agent or go("gone");
select undef, undef, undef, 0.35;
go("moved") if !still(); go("input") if unread($agent) || unread($keeper);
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
  # The session omp notes for its terminal; one from before this omp is another's, unless it took it up.
  (my $t = $p{$agent}{tty}) =~ s{/}{-}g; $t = "tty$t" if $t =~ /^s\d/;
  my $c = "$ENV{HOME}/.omp/agent/terminal-sessions/$t";
  if (open my $f, "<", $c) { <$f>; my $s = <$f> // ""; chomp $s; $found{$s} = 1 if -s $s && $s =~ /\.jsonl$/ && ($s eq $known || (stat $c)[9] >= time - $p{$agent}{age} - 1) }
}
go("session") if keys %found != 1;
say_("ok", $agent, keys %found);
`

const REST = {
  gone: 'This agent has ended.',
  input: 'A message is on its way to it.',
  moved: 'It is still doing something: try again in a moment.',
  late: 'It took too long: the agent goes on. Try again.',
  session: 'Its conversation is not known for certain, so it could not be started again.',
  record: 'Its sleep record could not be written on its computer.',
  child: 'A program it started is still running.',
}
const refuse = (text: string): never => { throw new HerdrError('awake', text) }

// Why an agent is not at rest, from what wherdr already shows of it; undefined: nothing against it.
export function notAtRest(p: Pane, machines: { key: string, status: string }[]): string | undefined {
  if (p.sleeps === undefined) return 'This one cannot sleep.'
  if (!p.sleeps) return 'It was started before agents could sleep: restart it once.'
  if (p.machine && machines.find(m => m.key === p.machine)?.status !== 'online') return 'Its computer is not connected.'
  if (p.asleep) return p.asleep === 'waking' ? 'It is waking up.' : 'A message still waits for it: open its terminal.'
  if (p.installing || p.restart || p.stopped || p.lostToRestart) return 'It is updating or starting again.'
  if (p.status === 'working') return 'It is working.'
  if (p.prompt || p.menu || p.wait || p.status === 'blocked') return 'It waits for your answer.'
  if (p.status !== 'idle' && p.status !== 'done') return 'Its state is not known.'
  if (p.background) return 'It has a background job.'
  if (p.queued?.length || p.pendingPrompt || p.sending) return REST.input
  if (p.draft) return FIELD
  if (p.usageLimit) return 'It waits for its usage limit.'
}
const FIELD = 'There is text in its own input field: send it or clear it first.'

// Options of the launch lines that take the next word as their value (coreCreate.ts, coordinatorArgs).
const VALUED = new Set(['--model', '--add-dir', '--tools', '--append-system-prompt', '-C', '-c'])
// The words that start `program` again in `session`, with the options of its launch line: not its first
// message, nor the conversation it took up then. undefined: no such line.
export function wakeArgv(line: string, program: string, session: string): string[] | undefined {
  const at = line.lastIndexOf(`${KEEP} `)
  if (at < 0) return
  const words: string[] = []
  const word = /\s*((?:'[^']*'|\\'|[^\s;'"\\$|&()<>])+)/y
  word.lastIndex = at + KEEP.length
  for (let m; (m = word.exec(line));) words.push(m[1]!.replace(/'([^']*)'|\\(')/g, '$1$2'))
  if (words[0] !== program) return
  const argv = [program]
  for (let i = 1; i < words.length && words[i] !== '--'; i++) {
    const w = words[i]!
    if (VALUED.has(w) && !(program === 'claude' && w === '-c')) argv.push(w, words[++i] ?? '')
    else if (w.startsWith('-') && !/^(?:-c|--last|--continue|--resume(?:=.*)?)$/.test(w)) argv.push(w)
  }
  return [...argv, ...(program === 'claude' ? ['--resume', session] : program === 'codex' ? ['resume', session] : [`--resume=${session}`])]
}

const attempts = new Map<string, Promise<{ ok: true }>>()
// { pane_id }: from the user only (a token is an agent's). A second click shares the first one's attempt.
export async function sleepAgent(deps: SleepDeps, body: { pane_id?: unknown }, user: boolean): Promise<{ ok: true }> {
  if (!user) throw new HerdrError('forbidden', 'Only you can put an agent to sleep')
  const p = deps.panes().find(x => x.id === body.pane_id), terminal = p?.coreAddress
  if (!p || !terminal) throw new HerdrError('bad_pane', 'Pane not found')
  const running = attempts.get(terminal)
  if (running) return running
  if (p.asleep === 'asleep') return { ok: true }
  if (typingInto(terminal)) refuse(REST.input)
  // wherdr's own messages to it wait until this is over, then go to the agent or wake it.
  const run = inTurn(terminal, () => putToSleep(deps, p.id, terminal), 0).finally(() => attempts.delete(terminal))
  attempts.set(terminal, run)
  return run
}

type Terminal = CoreTerminal & { pid?: number, created_ms?: number }
async function putToSleep(deps: SleepDeps, id: string, terminal: string): Promise<{ ok: true }> {
  const machine = machineOfAddress(terminal)
  const pane = () => {
    const p = deps.panes().find(x => x.id === id) ?? refuse(REST.gone)
    const why = notAtRest(p, deps.machines())
    return why ? refuse(why) : p
  }
  // Its state and its screen, from herdr-core now.
  const look = async () => {
    const [t, screen] = await Promise.all([
      deps.call<Terminal>('terminal.get', { terminal }, 4000), deps.call<{ text?: string }>('terminal.read', { terminal, lines: 0 }, 4000),
    ])
    if (!programRuns(t)) refuse(REST.gone)
    if (!canSleep(t) || asleepOf(t) || !['idle', 'done'].includes(t.status?.state ?? '')) refuse(REST.moved)
    return { t, seen: JSON.stringify([t.status, t.status_ms, t.turn, screen.text]) }
  }
  const p = pane(), program = p.agent!
  let args: string[] | undefined
  const script = async (what: string, input?: string, more: string[] = []) => {
    const r = await exec(deps, machine || undefined, `exec perl -e ${quote(SCRIPT)} "$@"`, [what, ...args!, ...more], input, HOLD)
    return r.code === 0 ? r.out.split('\t') : refuse(REST.late)
  }
  try {
    const before = await look()
    const still = new Promise(r => setTimeout(r, deps.stillMs ?? 1500))
    const t = before.t, since = t.created_ms ?? 0
    const [items, jobs, field, others] = await Promise.all([
      Promise.resolve(deps.chat?.(p)).catch(() => null), Promise.resolve(deps.openJobs?.(p, since)).catch(() => null),
      deps.paint(terminal).then(s => ownInput(s, program)),
      deps.call<{ terminals: CoreTerminal[] }>('terminal.list', {}, 4000),
    ])
    if (field === null) refuse('Its input field could not be read: is something open on its screen?')
    if (field) refuse(FIELD)
    if (jobs === null || !items?.length) refuse(REST.session)
    if (jobs) refuse('It has a background job.')
    const last = items!.slice(items!.findLastIndex(i => i.role === 'user' || isAgentMessage(i)) + 1)
    if (last.some(i => i.toolPending)) refuse('A tool of it is still running.')
    const asks = asksIn(last.findLast(i => i.role === 'assistant')?.text ?? '')
    if (asks.card || asks.question) refuse('Its last reply asks you something.')
    if (others.terminals.some(x => machineOfAddress(x.address) === machine && programRuns(x) && x.parent && x.parent.split('/').pop() === terminal.split('/').pop())) refuse('An agent it started is still running.')
    await still
    args = [String(t.pid), t.labels![KEEPER_LABEL]!, program, t.labels![SESSION_LABEL] ?? '']
    const [held, agent, session] = await script('hold')
    if (held !== 'ok') refuse(REST[held as keyof typeof REST] ?? REST.moved)
    const argv = wakeArgv(t.argv?.at(-1) ?? '', program, session!) ?? refuse(REST.session)
    if ((await look()).seen !== before.seen) refuse(REST.moved)
    pane()
    // What its history is read from while it sleeps.
    await deps.call('terminal.label', { terminal, labels: { [SESSION_LABEL]: session! } }, 4000)
    const [ended] = await script('end', sleepRecord(argv), [agent!])
    if (ended !== 'ok') refuse(REST[ended as keyof typeof REST] ?? REST.moved)
    args = undefined
  } catch (e) {
    // Frozen, maybe: the keeper does it when this cannot.
    if (args) await script('go').catch(() => {})
    failure(e)
  }
  await deps.settle().catch(() => {})
  return { ok: true }
}
