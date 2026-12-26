# herdr-core

[Documentation](README.md) · [Project](../README.md)

wherdr v3 runs entirely on herdr-core (`hc`). This page is the reference for what it supports.

## Setup

Build with `npm run build`, and start the server with `HC_SOCKET` pointing to the socket of the
desired hc session
([First launch](quick-start.md#quick-start)). Obtain the endpoint from your hc configuration;
wherdr requires an explicit endpoint and never starts or installs core. This avoids accidentally
selecting an inherited agent session. The browser cannot choose the endpoint or issue arbitrary
RPC calls.

`GET /api/core` checks the configured hc: protocol generation 1 and these methods,
in both advertised lists (`hello` and `rpc.discover`): `terminal.list`, `terminal.get`,
`terminal.run`, `terminal.read`, `terminal.attach`, `terminal.send`, `terminal.keys`,
`terminal.interrupt`, `terminal.put`, `terminal.kill`, `terminal.keep`, `events.subscribe`,
`machine.list`, `machine.add`, `machine.connect`, `machine.rename`, `machine.rm` and
`server.status` (`server/utils/core.ts`). A missing method is reported by name. Files,
transcripts and quotas of core machines also use `machine.exec`.

Only the API routes listed in `shared/coreRoutes.ts` answer; every other `/api/` route returns
"Unavailable with herdr-core". Worktrees, Git changes, model and effort pickers, Herdr sessions,
Herdr plugins, the setup guide and the one-tap update are v2 only.

## Inventory

Core mode uses the existing v2 home, workspace cards, tabs and agent screen.
A core poller reads `terminal.list` and `machine.list` and publishes changes through
the existing state WebSocket. The old Herdr poller and TUI
notifications are disabled. Network and passkey guards remain active; legacy
control routes are unavailable in core mode.

The home has one machine-bar item per machine (this core and each `machine.list`
entry, online or offline) with its counters. Terminals are placed like herdr-app
places them: by their `herdr.space` / `herdr.tab` labels, else by the tab of the
machine's `herdr-app` document whose layout holds them; the document (read only,
never written) gives the space and tab names and the tab order. Terminals with no
such placement are grouped by machine and cwd, one tab and pane per terminal.
"+" in a space's tab row (or header) starts at once a terminal like the space's current one (same kind, same folder; "New tab…" in the tab menu opens the sheet to choose). The header map button lists the space's terminals to switch between. The new terminal carries that
space's `herdr.space`, a new `herdr.tab` and `herdr.seen=0`, so it also appears in
herdr-app. Terminals made from the "New" sheet get the space whose folder holds
their cwd, else a new one. A tab of one terminal not named in herdr-app's layout is renamed
through that terminal's `herdr.title`; closing a tab or a space kills each of its terminals.
**Split right**, **Split down** and **Split with agent…** start the new terminal with its tab's `herdr.space` / `herdr.tab` (from the labels or
the layout); a folder tab gets a wherdr-own `wherdr.tab` label on both terminals, which herdr-app
ignores (a terminal's `cwd` stays its start folder, so the space holds). The split layout is
wherdr's own: a tree per tab (leaves are core addresses) in the synced setting `tabSplits`, never
written to herdr-app's document; a pane missing from it goes at the bottom. Move and renaming a tab
named in the layout stay in herdr-app.
Each pane preserves its full core address behind a stable interface identifier.
Agent identity uses core's `agent` field when supplied, otherwise recognised
application/template/command names. Identity does not gate status: OSC 7501
Working and Blocked lift any program's workspace into Working or Your turn.
Idle and Done appear in Ready; absent or unrecognised status also appears in Ready (as in v2.5).
For online machines, the three home counters (your turn, working, ready) count the same rows as their headings, and the machine tabs count rows too. The Herdr sessions row is hidden; `/api/phone` and a read-only `GET /api/update` (no one-tap update) answer.
A state's time (an agent card's "since") is core's `status_ms`. Cores up to 0.1.22 leave
it empty for another machine's terminals in a subscription snapshot: wherdr then reads it
with `terminal.get`, and shows no time until it has one, never the time it connected.
A mixed workspace follows its most urgent terminal. On connection loss the last
inventory stays visible offline; subsequent polls reconcile it with core.

Opening a terminal attaches to it through `terminal.attach` on a framed connection,
one per viewer, so several viewers (phone, computer, herdr desktop) work at once.
A viewer attaches at its own screen size, which fits the terminal to it, so core paints
the screen at that width. When another viewer then sets its size, it follows that size
and shows a banner, and does not resize the terminal again until the user takes control:
typing in the terminal (or in the composer from the conversation view, never under the
terminal), a key of the keybar, or "Fit to this screen".
A watch-only viewer attaches at the terminal's current size.
The terminal's own answers to a program's queries (cursor position, colors, DECRQSS…)
are not typing: they never take control, and go as `AUTOMATIC_INPUT` when core's hello
and the attach both offer it (core 0.1.18+), so core does not count them as a draft and
later sends do not wait for it; an older core gets them as plain input, as before.
The browser returns credit after xterm has written each chunk (core's 256 KiB window
bounds the relay) and scrolls the history it received locally. In an Antigravity
(`agy`) pane, a program that erases the saved lines (`ESC[3J`, as agy does on a
SIGWINCH) does not wipe the scrollback xterm holds: the current screen first moves
into the scrollback, then clears. A shell's own `clear` keeps its earlier lines only
in an agy pane; other panes keep xterm's stock behavior (see [Terminal](terminal.md)).
The composer sends with `terminal.send` (never retried), Stop calls
`terminal.interrupt` and reports what core observed, keys use `terminal.keys`, and
closing a pane ends its program with `terminal.kill`. Controls that core does not support
yet are disabled or hidden.

Reference: [published 0.1.16 protocol](https://github.com/herdrdev/herdr-core/blob/v0.1.16/schema/README.md).
Generation 1 and both advertised method lists must support the first v3 terminal
milestone; later additive versions are accepted. Plain mode is used here;
terminal streams negotiate framed mode on their own connection. Probe connections close
after each reply and have a three-second deadline and a 16 MiB reply limit.

## Conversations

Claude Code, Codex, Devin and Antigravity terminals open in conversation mode, as in v2, with the same
conversation view, search, queued messages and quotas. The conversation file is found
the way v2 does for Herdr panes, from what core gives: `terminal.get` supplies the
foreground process and pid (Claude Code's `~/.claude/sessions/<pid>.json` names its
transcript), the process tree under the terminal's pid (`ps`, for an agent started by a
shell), the folder and the start time (Codex claims the rollout created right after its
terminal appeared). On a remote core machine the files are read with `machine.exec` on that
machine. A terminal that is not an agent shows only its terminal. Claude Code must keep
saving transcripts: a core started from inside a Claude Code session inherits
`CLAUDE_CODE_CHILD_SESSION`, which turns saving off; start core from a plain shell.

A local Codex attached to the shared app-server (`~/.codex/app-server-control/`) is read
from that daemon's paginated history first, so an older thread selected there shows its
whole conversation. wherdr only reads (`thread/list`, `thread/read`, `thread/items/list`):
it never starts the daemon, resumes a thread or types in the terminal. The terminal title
must match exactly one thread name in the same folder; repeated names are not guessed. A
missing or ambiguous match, another folder, or a failed first read falls back to the
rollout lookup above. Once a terminal has read a daemon thread, a failed read keeps that
thread and its last known messages until the daemon recovers or the conversation changes.
Each read has 1.5 s, a whole request 3 s, and a refused connection is retried after 5 s.
An expired paging cursor reloads the conversation's end. Daemon image attachments are not
shown yet; remote machines keep the rollout reader.

omp terminals are read too: the process's tty (`ps -o tty=`, on its machine) names omp's
`~/.omp/agent/terminal-sessions/<tty>` file, whose second line is the current session file.
omp creates that session file with its first reply, not when it starts, so a new omp's
Conversation reads "No conversation for this agent yet." until then (a missing file is looked
for again every second, where other agents' is kept 8 seconds). A tty is reused by the next
terminal and its file keeps the previous omp's session until the new omp rewrites it, a moment
after starting: a file older than the terminal is ignored, unless omp was started with
`-c`/`--continue`, `-r`/`--resume`, `--restore` or `--session`, which keep the file they find.
Where the tty cannot be read or has no such file, the conversation is the newest file in
omp's session folder for the terminal's folder, once it is no older than the terminal
(`--continue` / `--resume` take up an older one).

Devin CLI (tested with 3000.11.234) is read through its saved ATIF-v1.7 files at
`~/.local/share/devin/cli/transcripts/<session>.json` (24 MiB maximum, transferred
in chunks of at most 4 MiB so remote replies stay below core's transport limit). The reader
matches the process PID to `session_locks/<session>.lock` only when the lock is
strictly newer than a proven upper bound on process birth. Linux process metadata
provides that bound; if it is unavailable, the reader requires an explicit `-r <session>` / `--resume <session>` launch
argument from core's exact argv or Linux's NUL-separated process arguments. It never guesses from the folder or the newest transcript. Two agents
in the same folder are resolved independently. If a process has multiple matching
locks after an in-process `/resume`, or no session can be identified, use Terminal;
the conversation reader cannot resolve that case. Local `DEVIN_SESSIONS_DIR` and
`XDG_DATA_HOME` overrides are honored; remote machines use their home and the
default path. No database, hook or agent configuration is modified.
If a transcript exceeds 24 MiB, use Terminal; Conversation cannot read that checkpoint.

ATIF updates once per turn: while Devin works, Conversation retains the last
saved checkpoint. The current prompt, tools and reply appear after the next save.
Compaction can remove earlier history from ATIF, so scrollback and search cover
only what Devin retained. A tool observation saved in a later step invalidates
older pages that held the call, so reloaded history includes its result. Only
inline image data is shown; image paths in ATIF are never opened. Model metadata comes from that checkpoint too; model
pickers remain v2 only.

Command Code (`cmd`) conversations are Linux-only for now (machines without `/proc` answer `unavailable`, offering **View terminal**): on Linux, terminals open in the same conversation mode: wherdr reads its
project transcripts under `~/.commandcode/projects`, matching the header version 3
format inspected at 1.88.3 and, in one run, 1.88.4 — observed versions, not a live
check. Which file a pane displays follows a process-anchored rule: a candidate's own
header must record the process's exact cwd, or the exact launch arguments must name
it. Cmd's flags accept more — `-r`/`--resume` also takes a session name, `--session`
accepts a transcript path or a unique id prefix, `-c` continues the last session and
`--fork-session` forks one started with `-r`/`-c` — but only a full session id or an
absolute transcript path adds a candidate, and it never pins it.

Exact arguments reach the reader two ways: recorded at a root launch, or sampled live
from a non-root target while its argv still carries them — a retitled foreground
command normally shows nothing but `command-code`, and an exec'd Cmd keeps its
shell's pid and start time. The agent's own environment carries no session identity
either — the `COMMANDCODE_SESSION_ID` it sets belongs to the hook and tool children
it launches. Of the candidates the unique newest one persisted after a conservative
bound on the process's birth is shown — a recorded root launch's birth, or for any
other target the later of birth and its first observation as Cmd; that bound applies
even when sampled argv is exact. A session file already saved when that first
observation happens — or after a reader restart or eviction of the observed evidence —
waits for the next persisted write, not just the first assistant flush. Linux process
evidence backs the bound; without it, with a live Cmd peer in the process's own cwd,
or with an ambiguous newest file, the conversation stays unavailable (the pane offers
**View terminal**) rather than a guess. An interpreter is only a possible peer when
its command line cannot be read: with a readable one, a plain `node`, `bun` or `deno`
process is a proven other (`bun run dev`, `node --enable-source-maps server.js`), while
`command-code`, the package's entrypoint in argv or exe, or a preload of it make it a
peer. A process with no readable command line counts only when it shares the target's
cwd or an eligible header cwd — and one whose own cwd cannot be read blocks
conservatively, since nothing proves it irrelevant — while guessed launch arguments are
never subtracted. Ownership is re-collected after the file and header pass, so a target
lost, moved or reused between the two samples — or a failed refresh — answers
unavailable too; that census judges live peers, not who wrote a disk file: an exited
peer may still own the newest one.

A new process shows no conversation until its first persisted assistant write lands
(the project directory itself may exist from startup). An in-process `/clear` fixes
the new session id, drops the pane back to its untitled `⌘ Command Code · <dir> ·
<model>` and writes nothing to disk at once; checkpoint and metadata files can appear
at the next user message, but the transcript itself lands with the first assistant
flush — until then the prior eligible file is still shown. A resumed session writes
nothing at startup either: it appends to its old file on the next exchange and keeps
its title. A first reply also triggers auto-naming: the session's metadata file gains
a title one to four seconds later (the transcript gains no `session_info` record),
turning the pane's title into `⌘ <Title> · <model>` — display only, never selection
evidence, and an in-process session picker is not covered. What the disk holds is
what shows: a turn appears once Command Code has persisted it, and a reply still
being written arrives with its next flush. Only inline image data is shown, and
sending stays the normal Enter-key terminal send. For model or effort pickers, launch
shortcuts and permission prompts, use the Command Code terminal itself.

Reads are bounded: a 24 MiB logical window aligned to line starts and anchored on
what was already read (overlapping reads can transfer more than the window), remote
chunks of at most 4 MiB, watched-record prefixes of at most 64 KiB, a newest span of
at most 4 MiB, and caps of 4096 watched records and 64 files. The listing of the
project directories forks once per directory, never once per transcript: one `stat`
over a directory and all of its `*.jsonl` entries, NUL-framed and encoded by a single
`base64`, cached between windows while it is unchanged.

A whole-second timestamp's continuity is sampled, not proven byte-for-byte: instead
of a whole-file checksum, Command Code fingerprints the claimed prefix's head and
tail 64 KiB windows — one read of at most 128 KiB when they touch, two disjoint reads
otherwise — at most two reads and 128 KiB per fingerprint, and at most four reads and
256 KiB of fingerprint IO in a request that both captures and validates, on top of the
ordinary bounded reads (other agents keep the whole-file checksum). A rewrite
strictly between the sampled windows can evade the check, and opens are bound to the
observed generation, not yet to the validated header's device and inode — a same-user
rename or symlink swap after validation can still serve other bytes, so this is not
a hostile-user guarantee. The projects root, each project directory and each
transcript file itself may not be a symlink; an ordinary `~/.commandcode` ancestor
link is fine. Once a token's state has settled, an unchanged poll re-reads no
transcript body or fingerprint bytes; the lookup's own census, header and metadata
checks still run.

Antigravity CLI (`agy`, tested with 1.5.8) is read through its saved
conversations at `~/.gemini/antigravity-cli/conversations/<uuid>.db` (SQLite,
WAL mode; locally it is opened in place, read-only, only while agy holds both
`-wal` and `-shm` sidecars — a read-only open creates them otherwise and would
leave them in agy's folder. Otherwise the database and its `-wal` sidecar are
copied to a snapshot before `node:sqlite` opens them, so remote machines read a
consistent view through `machine.exec`, and 256 MiB is the snapshot limit). A remote conversation keeps
one local base copy between reads: the main file ships over again only when
its own identity moves, a WAL still under the same 32-byte header ships only
its grown tail and is appended to the kept copy — but only after the last
frame that copy holds is re-read unchanged, since a rewound savepoint can
rewrite a spilled frame's header in place inside one generation; a restart or
a stale kept frame rewrites the file once. A copy that ends mid-frame is cut
back to the last whole frame (a frame's 24-byte header and its page are
separate writes), so a partial frame is never trusted across reads — and both
files are stat'ed fresh after the copy so a move under it retries rather than
opening a torn pair.
A WAL-mode checkpoint rewrites changed database pages: remote machines ask for
1 MiB block checksums in one POSIX `dd`/`cksum` exec, fetch only the changed blocks,
and verify size, SQLite header and block checksums — falling back to a full copy
when the tools are unavailable or verification fails. Kept
copies live in the system temp dir under `wherdr-agy-<pid>-*` (often tmpfs, up
to 256 MiB each), and the cache is sized so a few viewed panes do not thrash
while staying under a shared 512 MiB byte budget across machines and trimming
concurrent reads back to the limit on completion: startup, periodic
sweeps and shutdown remove the folders whose process no longer runs or belongs
to the exiting server (another live server's copies and pid-less folders stay
untouched), and a pane that goes takes its copy with it. Step
payloads are protobuf blobs decoded by a small bounds-checked reader
(`server/utils/agyProtobuf.ts`).
The session is resolved fail-closed from what the `agy` process holds open —
`conversations/<uuid>.db`, its WAL/SHM sidecars or `presence/<uuid>.lock` —
checked on Linux through `/proc/<pid>/fd` and elsewhere through `lsof`, then the
exact `--conversation <uuid>` launch argument, then nothing: a descriptor set
naming two conversations resolves to nothing rather than a wrong conversation,
and the `conversation_summaries.db` index is never used (a relaunched `agy` in
the same folder would show its previous conversation until the new one is
written). Local `ANTIGRAVITY_APP_DATA_DIR` is honored; remote machines use their home and the
default path. Checkpoints and internal system steps are not rendered; a tool
result stored in a later step invalidates the pages that held the call, and
model metadata comes from `gen_metadata`. `node:sqlite` needs Node 22.13 or
later and is loaded only when an Antigravity conversation is read: on an older
Node the pane stays in Terminal mode (Conversation unavailable), and no other
agent loads or warns about it.

Hermes Agent (`hermes`, NousResearch/hermes-agent) is read from its profile's
`state.db` (SQLite, WAL), built from Hermes' source (v0.23.2, schema 33) and
**not yet tested with a real Hermes**: feedback welcome on
[issue #48](https://github.com/afloury/wherdr/issues/48). The session is the
one the pane shows, never a guess: the TUI's active-session file (named in its
Node process's environment, Linux only), else the session id on the classic
CLI's bottom bar (a bar cut off by a narrow pane gives none). The profile comes
from `-p`/`--profile`, `HERMES_HOME` or `active_profile`, as Hermes resolves
it. Messages are read across compression and `/reset` segments, with rewound
turns and model-only summaries hidden. The database is never written and never
gets sidecars: it opens read-only in place only while Hermes' gateway holds
`-wal` and `-shm`, otherwise with `immutable=1`. Locally through `node:sqlite`
(Node 22.13 or later); on another machine the same read runs there through
Hermes' own Python, without copying the database.

Text left unsent in Claude Code's own input box (a draft or paste never submitted, or the
prompt Claude puts back after an interrupt) shows at the end of the conversation as
**Not sent** once it has stayed unchanged for two seconds and the colored screen (the first
paint of a passive `terminal.attach`) confirms it is typed text, not Claude's gray suggestion. Its photos show above it as on a sent
message (thumbnails for those wherdr sent, an image tile for each other `[Image #N]`), with **Send now** (Enter, pressed
again every ~1 s while the box still holds that text alone, then a check that the box emptied and a turn started) and **Clear**. When Claude's queue offers
"ctrl+enter to send now", the conversation offers **Send now** too (ctrl+enter, then a check
that Claude took its queue), under the queued message it sends: a note wherdr typed itself (a
card's outcome, a wake) shows there as its tagged row, marked *sent when it finishes*. Each action re-reads the screen first and refuses a box that
changed (`server/utils/coreDraft.ts`). **Send now** spins and disables the row's buttons from
the tap until the message leaves the screen; a failure says why under it (*Not sent: … Try
again*). One action runs at a time per terminal: the same one asked again, from a second tap
or device, joins the one in flight, so a message is never sent twice.
A message sent from wherdr that Claude left in that box (a photo message is pasted, and
Claude may keep a paste there; a large photo is read and resized before its `[Image #N]`
shows, and an Enter pressed before that is lost; after a long idle, Claude may also ignore
Enter for a few seconds with the placeholder already shown) is submitted by wherdr. After
every send to Claude, idle or busy, whatever core reports, wherdr looks at the box: empty,
the message was taken (but an empty box with *Pasting…* under it is Claude still reading
the photos, several seconds for three large ones: wherdr keeps waiting). An empty box only
counts on a screen drawn again since the send: a Claude reading nothing (stalled after an
idle, a loaded machine) shows the same screen, and a second message typed behind the first
would reach it in the same read, as one message. Nothing is typed when that screen cannot be
read first. When the screen stays unchanged for those 18 seconds (or the send got no answer),
the next message waits for Claude to draw again, and is refused (**Not sent**,
with Retry) if it does not in time. Otherwise wherdr waits up to 18 seconds from the paste for the box to hold that
message alone, each photo as its placeholder (Claude draws the placeholders before the
text; only their count is compared), presses Enter, and presses it again while the
message is still there (up to ten times over about 16 seconds). A message with photos ends
with a lone `\` on its last line: core presses Enter right after its paste, and Claude,
before it has turned a photo path into `[Image #N]`, would submit the path as plain text;
`\` + Enter is a new line in Claude, so the message waits in the box for wherdr's Enter.
Only when the box keeps the paste as it is: Claude collapses a paste of 3 line breaks or
more, or over 800 characters (counted once it took out the photos it could read), into
`[Pasted text #N +K lines]` (or `[Pasted text #N]`), and a `\` there would sit inside it,
hold no Enter and reach Claude; such a message is sent without it. A stand-in counts as the
message when its line count fits it (its text lines, plus the photos missing from its
`[Image #N]` tags), also for a one-line text, with or without photos.
Claude Code checks and reads a pasted photo path within one second, or keeps it as typed text
for good (after an idle, on a loaded machine): a message whose photo shows as its path is
cleared and pasted once more, only once its field is seen empty; a field that does not empty,
or can no longer be read, after that clear refuses the send (**Not sent**, with Retry for the
whole message), never submitting part of it. A multi-line message shows in the box as
`[Pasted text #N +K lines]`, its photo paths hidden inside: a photo missing from the
`[Image #N]` tags before it is such a path, and is pasted once more the same way. When the
stand-in also hides the `\` (missed photos made a short text long enough to collapse), the
message is pasted once more without it, at once, and goes with its paths if Claude misses
them again.
The 18 seconds count from the first paste, clears and the second paste included: the message
is pasted again only with 6 seconds still left, otherwise it goes as it is at once.
A photo still shown as its path after that, or when the wait ends, is never left there: wherdr takes the
`\` out (Backspace, only while the box ends with it), presses Enter, and the message goes
with its path, which the agent can still open (also a path wider than the box, which Claude
draws over two lines); this leaves one line in the server log (the
wait's duration and the sizes, never the text). A box that never holds the message alone
when the wait ends (part of it, or other text) gets no Enter: the send is refused, so the
message reads **Not sent** with Retry, and that text shows with **Send now** / **Clear**. The whole send (paste, wait, Enters) runs
on the server: switching conversation, closing the page or a phone going to sleep never
stops it. Meanwhile a photo message reads **Sending… adding the photo**, also on another device
or after a reload (the server marks the terminal as sending, with the message), never **Not sent**, and
**Send now** / **Clear** are not offered; the box's text shows as the user's own message, never as
Claude's `[Pasted text #N]` stand-in, also once the send is over and the message is still there. Every change (sending, sent, refused) reaches the open
conversation at once, without leaving it.
A message reading **Not sent** survives a page reload, with its Retry; one still reading
**Sending…** when the page reloaded may have been typed, so it comes back into the message
field to check, never sent again by itself, unless the conversation already shows it. Only
the tab that was sending it takes it back after its own reload: another open tab (a duplicated one included) leaves it alone
(a tab closed mid-send leaves it to the next tab opened after about 20 s). A
**Not sent** or **Sending…** message found in the conversation (a user message from about 10 s
before it on, same text, same photos, as paths, or as the images Claude made of them when the server confirmed it typed that very send) was
delivered: its record is deleted on the device, in every tab, so it never comes back as
**Not sent** once the conversation has moved past it. A **Not sent** message still there a day
after its send, no longer checkable against the conversation, goes. A message typed whose Enter then failed (machine
unreachable) is never **Not sent** with Retry: the text is already in the terminal, a toast
says to check it.
The server remembers each message it typed (the app's id for it and text hashes, three
days, at most 500, kept across a wherdr restart in `delivered.json` of its data folder). The pane
state lists those ids, so a **Not sent** record of a message that did go is dropped on every
device, also in a conversation never opened again. A retry with the same id, terminal and text
is answered as sent while its receipt is kept. While the send is in progress, a matching retry
gets that send's own answer. The server notes each send on disk just before its paste and
records it as sent once it succeeds. One that fails after the paste, or that a wherdr restart
interrupts, may be in the terminal: its retry is refused with "check the terminal before sending
again", never typed a second time. When
only the answer was lost (the network, no answer in 120 s, a proxy's 502/503/504 or an answer
that is not JSON while wherdr restarts), the bubble reads **Not confirmed** with Retry instead of **Not sent**. A new message with uploads or 200 characters or more whose
text matches one typed there in the last three days is refused: its bubble reads **Already sent
at HH:MM** with **Send anyway** and **Cancel** (Cancel puts it back in the field). Short repeats
(*yes*, *continue*) always go. A message a Stop took back into the field, or one still in
Claude's box after every Enter, keeps no receipt: sending it again is no repeat.
A message whose photo still reached Claude as its path is shown as sent, its photo as a
photo, and leaves one line in the server log (photo count and text size, never the text). This also holds for a
message sent while Claude works or ends its turn: Enter then puts it in Claude's own queue.
Enter is only pressed on a box that holds that message alone, so it is never sent twice. A
send that needed more than one Enter, or stayed in the box, leaves one line in the server
log (terminal and Enter count; when it failed, the sizes of what the box held and of what
was expected: characters, images, lines, never the text). A send in progress is noted in
`data/submitting.json` until it ends: if wherdr restarts meanwhile (an update), it resumes
it at startup, the same way and only on a box that holds that message alone.
A message another terminal sent with `hc send` (wrapped in `<hc from="…">`, whatever its other attributes) is another
agent's, not yours: it shows without that wrapper as an *Agent message* notice that names its sender, its photos as
photos ([Notices](conversation.md#settings)). Text of yours that quotes such a wrapper, and a wrapper that is broken or
names no terminal, show as written. Only the display changes: the agent gets the message as it was sent.
A message only tells what wherdr knows: from the tap until it is in the agent's transcript,
its bubble reads **Sending…** with a small turning loader, whatever the send answered or the
screen shows, also on another device or after a reload (the server marks the terminal as
sending while it submits a message, text or photos); it never claims the agent read it.
Held in Claude's own queue, it reads **Queued by Claude · sent when it finishes**. Waiting
messages show in the order they were sent, the oldest on top, whether wherdr or Claude's own
queue lists them. Once in
the transcript, the transcript's own message replaces it. Only once the server is done
(its Enters over) and the message is still in the box does its bubble read **Not sent yet ·
waiting in the agent's input** (the box's **Not sent — still in Claude's input**, with
**Send now** / **Clear**), never while the server still tries; and the box's own bubble is not shown
twice: the box is matched to the message by its text alone, whitespace, `[Image #N]`
placeholders and photo paths left out, since the box may show fewer placeholders than the
message has photos, or a photo still as its path. A new message is never typed into a box that holds text: Claude would submit both
as one message. The send is refused ("Not sent", with Retry): send or clear that text
first (`server/utils/coreInput.ts`).

### Read a message's delivery outcome

Use `GET /api/delivery?pane_id=<pane_id>&client_id=<client_id>` under the same network,
origin and session guard as the other agent routes. Supply the pane ID from
`/api/state` and the ID used with `POST /api/prompt` or text plus Enter in `POST /api/input`.
A client ID is `w-` followed by 1–32 lowercase letters or digits. The read has no
side effects on the terminal and returns no message text.

| `delivery` | Evidence for this pane and client ID |
| --- | --- |
| `sent` | The native send completed successfully and its receipt is still retained. A matching already-delivered retry reads the same receipt. |
| `pending` | Wherdr is handling the send in this process. It may still be waiting for the terminal's writer slot. |
| `queued` | The message is held by wherdr while Codex starts or updates. |
| `unknown` | There is no current confirmation. This includes an unresolved or different pane, an unseen held send, a timeout without a receipt, an unused ID, and an expired or evicted receipt. |

When present, `observed_at` is a Unix timestamp in milliseconds for the receipt,
the start of handling the send, or the queue entry, respectively. The response
always includes `reply: "unknown"`. A successful send records native input
delivery evidence. The terminal's current status, its turn transitions, and
messages in its transcript can reflect other writers or other requests, so the
read contains no correlated turn status or reply.

Generate a fresh ID per message and retry with the same terminal and exact text.
A client ID supplied to `POST /api/prompt`, or to `POST /api/input` with text and
`keys: ["enter"]`, must have that same form. A malformed one (`""`, a wrong prefix,
capitals, other characters, more than 32 characters, or a value that is not a string)
is refused with HTTP 400 and `{ "code": "bad_delivery", "error": "The client ID must
be w- followed by 1–32 lowercase letters or digits, or left out" }`, the code and
status `GET /api/delivery` also uses, before wherdr notes the message, holds it or
types anything, so it is never sent as if it had no ID. The refusal records no
receipt and reserves nothing. Leaving `client_id` out, or sending `null`, keeps
the legacy send: no receipt and no retry protection, so two submissions are
typed twice, and no repeat check against earlier sends, except that a message
held while Codex installs or updates still refuses a repeated long or upload
message (`already_sent`) as before. With or without an ID, a message whose text
already waits there for Codex, short ones included, is refused (`already_sent`,
with the time it was held) unless sent with `force`. Key-only calls to
`POST /api/input` ignore `client_id`. While wherdr knows an ID through a receipt, active request, or held entry,
reusing it for another terminal or text returns `delivery_conflict`. A retry with
the ID and text of a receipt is answered as sent before the pane is looked up,
even if the terminal has closed or moved since. Older receipts
compare text after trimming surrounding whitespace because that is what they
stored. Paste ranges and the prompt's tab are metadata outside the text identity.
A held send that may already have reached the terminal returns
`delivery_unconfirmed` on a matching retry while its failed queue entry remains.

Receipts survive ordinary restarts when the local save succeeds. They expire
after three days, and only the newest 500 are retained. A crash can interrupt
the send before the receipt is saved, and Claude's input recovery after restart
does not establish a receipt for the original client ID. With an `unknown`
outcome, check the terminal before retrying. An explicit retry can type again
if the original send may have reached the terminal and its ID has no surviving
evidence.

## Creating terminals and agents, machines

New opens the usual sheet. A terminal or an agent CLI (Claude, Codex…) is started with
`terminal.run` in the chosen folder, on this machine or on a core machine (`on`), with no
inherited parent, `wait: false` and a request label. Agents run through the machine's shell
with the usual user bin folders on `PATH`. Home, folders (browser, Git detection) and
installed agents of any machine come from `machine.exec`; folders must stay under the
machine's home. When core does not answer in time, the inventory is searched for the label:
found means created, not found is shown as "not confirmed" and is never relaunched blindly.
Resuming the last conversation and a first message are offered: the first message is sent
once the program is ready, waits while it shows a dialog (such as trusting the folder), and the
app says when it was not sent. Worktrees are not offered with core.

Claude and Codex quotas work as in v2 (home rows, Settings › Agents › Claude quotas): the server reads each
machine's quota files, this machine's from disk and core machines' through `machine.exec` (the status line
installer goes on its stdin), with a 30 s cache. The [explicit Codex quota refresh](quotas.md#refresh-codex-quotas-on-demand)
uses the selected machine's Codex app-server, through the same `machine.exec` path for remote machines.

Settings › Machines lists core's machines with their state, reconnects one
(`machine.connect`), renames (`machine.rename`) or forgets (`machine.rm`) one, and adds one over
SSH (`machine.add` with a target and an optional name, like `hc machine add`). The target must already accept this host's SSH login: wherdr never
asks for a password, installs core on the machine, or accepts a `via` command from you (only the environment of a [recipe you approved](environments.md#check-recipe) is linked by one).

### The keeper

Claude and omp, started from New or as a coordinator (Alfred included), run through a small
Perl program, the keeper (`shared/sleepKeeper.ts`): the terminal's own process, with the agent in a terminal
of its own inside it. The keeper passes everything on both ways, and the window's size. It ends as the agent ends, with the same exit code or signal, so nothing
changes in use. The line runs on the terminal's own machine, so an agent started on a core machine has its
keeper there. Where Perl is missing or the keeper fails to start, the agent runs directly. The keeper is
handed over in the line itself, so it needs neither wherdr nor a file: agents go on through a wherdr
restart, update or rollback. Task workers and other programs never go through it.

It is there so that an idle agent can give its memory back. **Put to sleep**, in the agent's **…** menu,
ends the agent and keeps its terminal, address and draft; its conversation stays readable. The next message
sent through wherdr wakes it in the same conversation, and so does **Wake**, in the conversation or the **…** menu, without
one. Nothing else puts an agent to sleep: no timer, no rule, and an agent's or a coordinator's token is
refused. Codex cannot be put to sleep. An agent started before this version must be restarted once first; the entry says so in both cases.

An agent sleeps only on proof, taken while it is frozen (`server/utils/agentSleep.ts`). In every other case,
anything that cannot be read included, wherdr refuses with the reason:

- its conversation file ends with the program's own mark of a turn that ended with a reply, and nothing
  after it but a few records known to mean nothing (`server/utils/turnEnd.ts`): not interrupted, replaced,
  failed or followed by anything new. Every record since it started is of a known kind and state, and has
  a whole, real and past date that does not contradict the others (`server/utils/lineDate.ts`);
- no message is on its way. All its input goes through the keeper, which notes each message given to the
  agent since it started or last woke: each needs a record of its own in that conversation, written since. Two equal messages
  need two. So after an answer typed into a dialog, or `/clear`, it cannot sleep until it is restarted. After
  keys pressed in the agent itself (an arrow, a click, text without its Enter) it cannot sleep until its next
  message is answered; what a terminal sends by itself (focus, the wheel, answers to queries) does not count;
- no permission, update, background job, or wake-up that Claude set itself; a job whose date, state or
  answer is not known counts as open;
- nothing it asked since your last message is open, and for a coordinator no proposal of it and no wake
  on its way;
- no agent and no other program it started still running, but for its own MCP servers: one process for each
  that its program's settings turn on in this folder (Claude's own, its enabled plugins', those its
  organisation turns on, the approved ones of `.mcp.json`; omp's `mcp.json`), the very file and arguments
  of that entry, with nothing running under it. A server started through `npx`, or on a Mac by a name without its
  path, does not match, and settings that cannot be read for certain refuse;
- a conversation known for certain.

wherdr leaves `<id>.hold` beside the sleep record. The keeper, which alone ever freezes, ends or starts the
agent, its only child, freezes it, holds its input back and says what it was given (`<id>.fed`). wherdr checks all of the above
and leaves the record in `<id>.end`; the keeper looks at its input once more, goes on if anything was typed,
and else keeps the record and ends the agent. Without that record it lets the agent go on after 15 s, whatever happened to wherdr. Nothing
else is ended: the agent's MCP servers end by themselves, their input closed.

The record is `~/.local/state/wherdr/sleep/<id>` on the agent's machine (`<id>` is the terminal's
`wherdr.keeper` label; the file holds the words of the command that takes the conversation up again,
separated by NUL bytes). While it sleeps:

- the terminal keeps its address, and core reports it idle. It takes no typing: keys and pastes are neither
  kept nor passed on, and the terminal says so in one line. This includes `hc send` from another agent;
- a message sent through wherdr, by you or by its engine (`server/utils/wake.ts`), is left in `<id>.wake`. The keeper renames it to `<id>.wait`
  before it starts the command with it as its prompt, so it is given to one start only and never sent twice;
- it is awake once the agent wrote the message down as yours in its conversation or, woken without one, once
  it says that it is ready. Until then it shows as waking, and any other message is refused, with nothing typed. Keys
  in its terminal reach it, to answer a dialog; after 15 s it shows as waiting for you;
- when it ends before that, it shows that it could not be woken, and its message stays on disk and on the
  terminal's screen. **Wake** puts the message back in your field and starts the agent without it. Other messages are refused until then;
- when the machine has no terminal to give, the message waits for one.

An agent that an earlier version put to sleep still has the keeper of that version: its next message is typed into its terminal
and wakes it, Codex included.

## Agent actions

The **…** menu of an agent holds Take control of this terminal, Reconnect, **Rename pane**,
**Browse files**, **Put to sleep** or **Wake** ([the keeper](#the-keeper)), **Keep after restart** and Close. All but Put to sleep and Wake are shared with
the other hc clients:

- **Rename** writes the `herdr.title` label; an empty name brings the automatic one back.
- **Read / unread** writes `herdr.seen`: opening a finished agent marks its turn as read.
- **Keep after restart** sets `terminal.keep`: a kept terminal comes back as a shell when core
  restarts or loses it.
- **A task's worker comes back by itself** on a core that resumes programs (it says so in
  `rpc.discover`: terminal.run's `keep` names OSC 7577, herdr-core after 0.1.22). A Claude or Codex
  worker's line starts a small reporter beside the agent: once its conversation id is known, and
  again each time it changes (Claude's `/clear` or `/resume`, read from a SessionStart hook added
  with `--settings` for that launch only; Codex's conversation, fresh or `/new`, from the rollout
  file it keeps open), it reports how to resume it with herdr-core's Program Resume Protocol
  (`ESC ] 7577 ; pid=…:time=…:argv=…:cwd=…:mac=… BEL`, signed with the terminal's
  `OSC7577_TOKEN`), and keeps its terminal once it has. After a reboot, a crash or a core stop, herdr-core
  starts it again in its worktree with no client connected: Claude `--resume <id>`, Codex
  `resume <id>`, told it was interrupted and to check git status and continue. The resumed worker
  reports again, so a second reboot resumes it too. An older core, or one without the token (its
  state folder not private), gets the usual line: nothing is kept, and the engine resumes the
  task ([Project management](project-management.md#the-engine-resumes-the-work)).
- **Answers** to a question (one-tap or typed) re-read the screen first; a question that changed
  meanwhile is refused instead of answered blindly. A choice is sent with `terminal.keys`.
- **Attachments** (photos and files) are copied to the agent's machine with `terminal.put`,
  8 MB per file at most.
- **Files**: the agent's folder is read on this machine, or with `machine.exec` on a core machine
  ([Files](files.md)).

## Notifications

Push alerts come from core's events (`events.subscribe`), with herdr-app's rules: **needs you**
when a terminal becomes blocked (or errors), **finished** when it goes from working to idle or
done. Nothing for a sub-agent (a terminal with a parent), nothing before the first snapshot,
nothing while someone views that agent, one alert per terminal, turn and kind, and only if the
state still holds after a short settle. What the agent is (yours, a coordinator, a task's) gives
the push its type: see [Notifications](notifications.md#a-default-and-exceptions).
