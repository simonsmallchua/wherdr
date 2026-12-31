# Claude and Codex quotas

[Documentation](README.md) · [Project](../README.md)

## Claude and Codex quotas

The home screen shows what is left of the Claude and Codex usage limits (5-hour window and
week, with reset times), for every online machine: **16% left**, or **84% used** when
**Settings › Appearance › Quotas** is on *Used*. wherdr reads each machine's quota files: this
machine's from disk, a core machine's through `machine.exec`, with a 30-second cache.
An account shared by every online machine shows once at the top. Otherwise the machine quotas
come as one block per account (Claude or Codex): its name and the machines that share it as small
chips on the same line (`Codex a0fa` `machine-a` `machine-b`, the chips wrapping only when the line
is full), then its 5-hour and weekly bars with their reset times, or
**Limit reached · resets …**. Right after a Claude 5-hour window ends, Claude reports only the
week: the 5-hour bar then reads **new window**. A Claude Ultra account has no 5-hour window, so it
shows its week alone, one bar across the row (and Pace counts only the week). The plan comes from Claude Code's own
account record, copied by wherdr's status line (the plan name only); with an older status line,
a 5-hour bar is only kept for an account that reported one within its last 5 hours. A machine whose account is unknown (Claude on API billing, an older
reading without an account key) keeps a block of its own, titled with the machine's name.

- **Optional omp readings**: set `WHERDR_OMP_QUOTAS=1` on just the server that should run
  `omp usage --json`. While **Show quotas** is on, it checks every ten minutes for Claude
  and Z.AI/GLM (5 hours and week) and Codex (week). When the account is verified, Home
  shows the newer reading; otherwise the omp row stays separate. A failed check leaves
  the last reading and its age in place. These readings never affect pacing or reviewer
  fallback. No remote machine needs omp installed.
- **Codex**: nothing to do, Codex writes its limits in its session files. Machines on different
  Codex accounts get one block each (told apart by a short hash of the account ID found in the
  session files; `~/.codex/auth.json` is never read). Codex only writes that account ID in
  conversations created with a ChatGPT login by a recent Codex version. A reading without it
  joins another machine's reading only when both show the same 5-hour window and the same
  weekly window (resets within a minute, week already started), a sign of one account: the
  machines then share one Codex row at the top, like Claude. A machine idle for hours shows a
  5-hour window that has ended: it is then left out of the comparison, and the same weekly window
  plus the account ID that machine last showed are enough. An account ID once read stays known
  when a later read of the file fails. Otherwise it stays under its own
  machine and is never merged with another conversation or machine. A new conversation identifies an account switch even before it
  logs limits; until a reading for that account is available, no Codex gauge is shown. Remembered weekly limits cannot cross account
  identities. Without a known fingerprint, remembered weekly corrections are not reused,
  even on the same machine. Session files are read from `~/.codex/sessions`.

  **Limit reached** shows while the reading says Codex hit its limit and its reset time is ahead
  (no reset time given: for 5 hours after the reading). Once that reset has passed, the row
  reads **Reset since the last reading**, never blocked, and automatic work is no longer held.
  When Codex's session files say the account has credits (`rate_limits.credits`: a balance, or
  unlimited), the row shows them (**Credits: 120 credits**), and a reached limit reads
  **Limit reached · work goes on with 120 credits**: automatic work is not held either.
  A **Limit reached** read over an hour ago is no longer stated as fact (the provider may reset
  an account early): the row is muted, not red, and reads **Limit reached 16 h ago · may have
  reset (resets 7:51 PM)**, with how to refresh it on hover. wherdr then asks that machine's Codex
  for the account's current limits when a conversation or an earlier refresh names the account
  (the app-server's `account/rateLimits/read`: no model turn, no quota spent), at most once every
  15 minutes per account. A reply tied to the signed-in account updates the row. Until a fresh
  reading comes, automatic work is not held by the old limit outright: one agent may start to
  find out; if it hits the limit, the fresh reading holds work again, and until then the wait
  reads **the account hit its limit (last read 16 h ago)**.
- **A value no longer known** (its window has reset since the reading, the reading is older
  than the window lasts: 5 hours, a week, or a window read at 100 % over an hour ago) shows **?** on a dashed bar, at the same height as any
  row; hovering it, or tapping it on a phone, says **Last read 2 d ago: send a message to a Codex
  agent to refresh** (Claude rows the same, with a Claude agent). Nothing is written under the row.
- **A failed read** (a machine's files could not be read, a core machine slow to answer) keeps that
  machine's last good reading, with its own age, for as long as the reads fail: a refresh never
  swaps a fresh value for another machine's old one, nor splits a shared account into per-machine
  blocks. Each window turns to **?** once that reading is older than the window lasts, so an old
  value never passes for a current one. Kept readings never count for the pace.
- **Claude Code** only gives them to its status line. On each machine, install wherdr's
  invisible status line (it displays nothing, and chains to your existing status line if you
  have one):

  ```sh
  sh scripts/install-claude-statusline.sh
  ```

  The app offers the same thing in **Settings › Agents › Claude quotas**: each machine with
  Claude, its state (set up, installed, update available, not set up), **Install** or **Update**
  (on a core machine, through `machine.exec`, the installer on its stdin) and **Copy command**. The home list never suggests it: no banner, no menu item. Skipped or declined, it is no
  longer suggested on any device (`data/claude-quotas.json`); Settings still offers it. A machine
  whose quotas show from an older status line reads **Update available**, never "not set up".
  Quotas show after the next exchange with a Claude agent. The status line stores the limits in `~/.cache/herdr-web/claude-status.json`
  and a short hash of the account ID (never a token or email) to tell accounts apart. The hash
  and observation time are stored together with the limits in one atomic snapshot, so a
  new login takes effect on the next status-line update. Machines sharing a known account
  use its newest snapshot; an unknown identity never overrides a known account. A failed
  Claude read is retried once.
  Failed attempts are logged with the machine key and error code, without account data.
  After upgrading from the older status
  line, rerun the install command on each machine (or use **Install**) and exchange a message
  with Claude to produce the new snapshot. The status line also requires `python3` in Claude’s
  `PATH` at runtime.

  **API billing** (API key or Anthropic Console credits): Claude Code passes no rate limits, so
  once a session has had an API response the status line keeps its snapshot without them, and
  the machine reads **API usage (no quota)** in Settings and *Claude · API usage, no quota* on the
  home screen (no gauge, no setup prompt); switching back to a subscription shows the gauges
  again after the next exchange. Status lines installed before this need **Update**.

  **New machine**: run `sh scripts/install-claude-statusline.sh` on it once (or **Install** in
  Settings › Agents › Claude quotas), then send a message to any Claude agent there; its quotas
  appear on the home screen.

## Refresh Codex quotas on demand

An API client can send `POST /api/quotas/refresh` with `Content-Type: application/json` and a
body of `{"machine":""}` for the local machine. For a remote machine, use its key from wherdr's
inventory. The `machine` field is required and must be a known machine key: the hex of the
machine's name (at most 255 bytes), or `""` for the local machine. A missing, malformed or unknown
key is refused with HTTP 400 and code `bad_machine` before any machine read. The route uses the usual
network, app-lock and write-origin checks. It attempts a read for that machine
when its Codex quota is missing, over an hour old, or has an elapsed window or limit. The machine
needs no Codex conversation.

| Outcome | Meaning |
| --- | --- |
| `refreshed` | A matching reply was accepted. `observation` contains the quota in the same shape as a Codex reading from `GET /api/quotas`. The next GET recomputes its snapshot. |
| `current` | The available reading already covers the current windows. |
| `throttled` | This account was already asked in the last 15 minutes, or its read is running on another machine. |
| `unsupported` | The target machine is unavailable for execution. |
| `unbound` | The reply cannot be tied to the signed-in account (signed out, an API key, another workspace or user, a sign-in change during the read, another Codex folder), or the target changed during the read. |
| `failed` | The read failed, returned unusable data, or exceeded the 60-second request deadline. |

Concurrent requests for the same machine and account share the in-flight read. Explicit and
background reads share the 15-minute throttle, including after failures. The route uses the
Codex app-server read with reset credit details excluded and starts no model turn, and never
logs in or out. A Codex CLI that reports no workspace routing (0.172.0 does) cannot publish a
refresh. Failure leaves existing readings at their original times. Missing limits stay unknown.

The app-server itself ties the reply to the account: wherdr reads the signed-in workspace, then
the limits, then the workspace again, and publishes only when all three agree, with no sign-in
change in between. The observation's `at` is the local receipt time in milliseconds; the RPC
supplies no provider sample time. wherdr uses a short hash of the workspace identifier as the
account fingerprint to group a refreshed reading with another machine.

A refreshed reading stands until a conversation that may belong to another account begins on that
machine (a new Desktop conversation included) or an `unbound` read drops it; the next refresh
replaces it. wherdr does not poll
the account, so a sign-in change that no new conversation shows, or a switch away and back between
two reads, may escape detection. The ordinary 30-second GET cache can briefly retain a reading
after a switch.

## Pace

Needs: [Claude and Codex quotas](#claude-and-codex-quotas).

**Settings › Agents › Pace** (also from a project's Autopilot tab) has one row per quota account:
its weekly use against a target line, today's use, the 5-hour window, its name, and whether
automatic work may start now. Its **mode** (a segmented control under the account's name) sets the line: **Free** (the default for a new
account: no line and no reserve, automatic work stops only when the account hits its own 5-hour
or weekly limit; no mode settings), **Free with reserve** (no line: it keeps a weekly reserve
per day left and a 5-hour reserve), **Every day**, or **Working days** (the days you pick). Automatic
work (the autopilot, automations) waits while an account is ahead of its pace; your own starts
never wait. An account with no quota reading is held by task-count limits only. A Codex row also
shows the account's credits, and **Limit reached · work goes on with …** or **Limit reset since
the last reading** when its reading says so.

Under the bar, a **weekly chart** shows the account's week, from the last weekly reset to the
next one: the weekly % used (solid), taken from the readings wherdr kept (the pacing log, 8 days),
the mode's target line or, in **Free with reserve**, the reserve's limit (dashed), and **now**
(a vertical rule). **Free** has no line: usage only. Usage starts at the week's first reading
and ends at the latest one; a reading without a weekly value breaks the line until the next one:
a part of the week without readings stays empty, never a guessed value (**No reading this week yet** before the first). Each machine's
memory state shows below ([Machines](machines.md#manage-machines)).

**End-of-week burn** (under **Mode settings**, per account, in every mode but Free): one switch. On, from now until the
account's weekly reset, automatic work runs with no pace limit: no line or weekly reserve, no
5-hour reserve, and tasks at once are Auto (the machines' room decides). The account's own
limit still stops it (**Limit reached**), and so does a machine with no room. The line under the
switch, and the row, say until when it burns (**Burning until Sun 19:00**); it turns itself off at the
reset. It needs a quota reading, which gives the reset.

A reviewer account near its limit or held by its pace takes no new review:
the project's [reviewer fallback](project-management.md#reviewer-fallback) does it.

## Codex updates

wherdr starts Codex (new agents, task agents, coordinators) with its update check off
(`codex -c check_for_update_on_startup=false`, Codex's own setting for that launch only:
`~/.codex` is never changed), so that an update never ends a fresh conversation. Update Codex
yourself, in a terminal, when no conversation needs it.

- **A message sent while Codex installs or updates itself** is never typed into it: it waits
  as **Queued · sent when Codex is ready** and is typed once Codex is ready. If Codex exits
  instead, it comes back into the message field. The first message of a new Codex agent waits
  the same way, also behind its startup dialog. Waiting messages show on every device that
  opens the conversation and after a reload, and survive a restart of wherdr. Sending one again
  (its answer lost), or the same text while it waits, short or long, never queues it twice: the
  second one reads **Already sent at HH:MM**. If Codex exits, every device that showed the
  message puts it back into its field, even one reloaded meanwhile. If typing it times out, or
  wherdr restarts while typing it, it may have reached Codex: it is never typed again, and
  comes back into the field for you to check, also on a device that was offline meanwhile.
- **If Codex still updates itself and exits** (a new version once it has stopped), the space
  stays open: its terminal becomes a plain `sh`, and the conversation shows a **Your turn**
  card with **Resume conversation** (the same session; Codex's picker when wherdr cannot
  identify it) or **Start fresh**. A message sent meanwhile is refused (**Not sent**): restart
  Codex first. A plain exit of Codex still ends its terminal.

## v2 only: Codex updates and restarts

The Codex **Update** and **Restart Codex** cards below belong to wherdr v2 on Herdr.

- **Codex updates and limits**: in a Codex conversation, a new Codex version shows above the
  field with an **Update** button (runs Codex's official update command on that machine, after
  confirmation), then **Restart to update** on the same conversation. When wherdr cannot run it
  (read-only home), Update exits Codex, runs the command in the agent's own terminal and
  resumes the same conversation (only while Codex is idle). Codex's own weekly-limit warning
  (its footer gauge, or its startup heads-up) is repeated above the field, with its values, while
  Codex shows it.
- **After Codex updates itself and exits**: a **Your turn** card offers **Restart Codex**
  for a new conversation, with the original launch arguments. For an existing conversation,
  choose **Resume conversation** (its exact session, with the original options) or **Start
  fresh**. If wherdr cannot identify the session, Resume opens Codex's picker rather than
  choosing another pane's latest conversation. The usual attention notification applies.
  Nothing restarts automatically: the pane must still show the same empty shell prompt,
  with the shell in the foreground. Unrecognized shell prompts require a manual restart
  in the terminal. wherdr must have observed Codex before it exited.
  **Dismiss** puts the card away for good: the pane is a plain shell again, to use as you like.
  Messages sent meanwhile wait in the queue until the agent returns; if it does not (Dismiss, or
  a Codex that simply left), their text goes back into the pane's message field. Continuation
  prompts (unfinished quotes or heredocs) refuse a restart too. If the final
  transcript read fails, both conversation choices remain available; a session
  contradicted by a guessed match is resumed through Codex's picker.
