# Home and agent list

[Documentation](README.md) · [Project](../README.md)

## Features

### Agents on herdr-core

- **Live list** of every hc terminal, on this machine and on each core machine, refreshed from
  core's events. Terminals are placed as herdr-app places them: by their `herdr.space` /
  `herdr.tab` labels, else by the tab of the machine's herdr-app layout that holds them (space
  and tab names and the tab order come from it). Other terminals are grouped by machine and
  folder. Details in [herdr-core › Inventory](core.md#inventory).
- **States**: **Your turn** (something needs your attention), **Working**, **Waiting** and
  **Ready** (idle or done; an agent that reports no status also counts as Ready, as in v2.5).
  **Waiting** shows the reason and how long the agent has been waiting for a confirmed external
  event, such as checks, a review or a dependency. A question, permission or other request for
  your attention takes precedence. An agent still working while checks run stays in **Working**.
  Once the wait ends or its evidence expires, the row returns to the agent's current state.
  A space with several terminals follows its most urgent one. Four counters at the top (your
  turn, working, waiting, ready) count what the tab lists: the same rows as the headings, plus Alfred and
  the tab's running coordinators (one waiting for your answer counts in your turn). When core does not answer, the last
  list stays visible, marked offline, and the home says **herdr-core is not responding**.
  An omp card also shows its context usage as a thin line along its bottom edge (green, ochre
  from 60 %, rose from 85 %; paler when it is the last reading); the figures are in the
  conversation header. omp's own status line, gauge and welcome screen never stand as the card's
  preview.
- **Quick answers**: an agent asking for your attention shows its question and options; **answer in one tap**
  without opening it. The question is read again before the answer is sent; if the agent now
  asks something else, the answer is refused. The same request still takes it, whatever the
  terminal's size or a live line such as Claude's auto-block countdown: a permission is known by
  its tool call in the transcript (Claude, Codex, omp), whose full command the card shows.
- **Rows**: one line per card; an agent outside a task adds its current activity on a second
  line, and terminal spaces are filed under Ready. Every agent terminal is its own row, with its
  pane or tab label.
- **Task agents**: an agent the [project engine](project-management.md) started for a task keeps
  its own status, but its row is named after its task: the task id badge, the
  task title (cut when long; a pane you renamed keeps your name, in the conversation header and
  search too) and how long it has been in its state (`8 min`, `2 h`). A second line gives its
  role, then its machine (when the list mixes several) and its last message: **DEV** (working on
  the task), **REVIEW**, **FIX** (sent back by the review, red CI or you) or **CATCH-UP** (merging
  the base branch). The line starts with the small icon of the agent that runs the role (Claude,
  Codex…); a reviewer's verdict reads as a short line (`Passed, 0 findings`, `2 findings: 1 major,
  1 minor`), never its raw JSON. Several agents of the
  same task (the worker and its reviewer) share one row, in the group of the most urgent: the
  title line, then one line per agent with its own state, which opens that agent; the row's menu
  lists each agent's actions under its role. A reviewer kept between rounds shows dimmed. A
  row keeps its task look after a restart of wherdr or herdr-core: an agent is found by its
  task and role, even when it was resumed or its terminal re-attached.
- **Order**: the header (logo, version, Search, Board, Settings; when the list is too
  narrow, Search, then Board move into a ⋯ menu, Settings always stays a button), the counters, the quotas (a
  machine's own quotas under them), Alfred, the [Tasks to review](#tasks-to-review) card, the
  [coordinators](#coordinators), then the agents of
  the machines shown, in one *AGENTS* section. *Group by*, on its title line, sorts them under
  *Status* (the default: Your turn, Working, Waiting, Ready) or *Project & status*: the projects in the
  coordinators' order, each with its statuses inside, agents of no project last under *No project*.
  Every heading has its count, and a status its color and square (pulsing for Your turn and Working). The choice is kept on each device. When the list mixes several machines,
  each card carries its machine's name. There is no section per machine. The list never scrolls
  sideways: long titles and badges are cut with an ellipsis, and its scrollbar stays thin, shown
  while the pointer is over the list.
- **Long press**: on a phone, a long press on a row or card of the list (Alfred, Tasks to review,
  a coordinator, an agent) opens its menu only: no text selection, no iOS callout, no icon drag.
  Conversations, notes and fields keep their text selectable.
- **First load**: until the quotas, Alfred, the coordinators, the tasks to review and the task
  agents have all been read once, the list shows the shapes of its sections (headings and rows at their real
  size) and the counters show no number, then everything appears at once in its final order.
  Later refreshes keep what is shown. A read that fails, or has not answered after 10 seconds,
  shows *Part of the list did not load* and **Try again**, never the list without that section.
  The list kept on this device shows alone only while the network is down.

### Alfred

Alfred, wherdr's assistant, is always the first row of the agent list, even
with no agent and projects off. Its row is a card of its own: its emblem (the
wherdr ram in a bow tie, also in its conversation's header), *wherdr assistant*,
and its state (*Not started*, *Ready*, *Working*…) with its
agent. A tap on it opens its conversation. Its card keeps a faint mauve
wash; like other rows, it looks selected (a mauve edge and left bar) only while its
conversation is the one open. It helps you get started and, with projects
on, coordinates all of them when you ask it: it has no autopilot, each
project's coordinator runs its own. The first *Start* asks which agent (Claude,
Codex, OMP…, those offered in Settings › Agents) runs it; the choice is kept, and wherdr
never changes it on its own: if that agent is no longer offered, the **Agent**
button in Alfred's conversation opens a window that says so, and you pick another there. The same window
changes Alfred's agent for its next conversation. It runs with that agent's default
model: change the model inside Alfred. Its menu (right click, or long press on a touch
screen), *Restart with…*, moves it
to another agent at once (when an account runs out of tokens, for instance): the old session
stops and the new one carries on from the same home folder, `alfred/` in
wherdr's data folder. Picking the agent it already runs (Claude, Codex or OMP) resumes
its conversation instead of starting a new one. There, `AGENTS.md` (and `CLAUDE.md`, `GEMINI.md`,
`QWEN.md`, which point to it) is wherdr's and rewritten at each start; `identity.md` (its name and tone) and `memory.md` (what it learns about
you, cleaned up at each start) are its own. Give it another name and the row
shows it as soon as its turn ends. Its replies are headed with its name, and the message field
says *Message to Alfred…*. Its start instructions, sent by wherdr, show as a collapsed *Start instructions
sent by wherdr* line, never as your message nor as the conversation's title. Alfred reads and changes projects, coordinators and settings with
[`wherdr alfred`](alfred.md): it shows you each
change first and makes it only after your yes.

With no project yet, Alfred's first message also offers to set up the first one
with you: here, one question at a time, or with the New › Project form, which it can open
for you (Settings › Projects › *Add project*). A user coming from wherdr v2 gets
the offer to set up their v2 projects instead. Alfred asks one question per message: with
such an offer, it asks whether you want to give it another name only once the offer is answered.
Home's empty list says so too: *Set up a project with Alfred* opens Alfred's conversation with the
setup asked of it, and *Open the setup window* opens the same window. Coming from wherdr v2, it
counts the v2 projects not set up yet instead (*3 projects from wherdr v2: set them up with Alfred.*),
and *Set up with Alfred* asks Alfred to set them up.

### Coordinators

Under Alfred and [Tasks to review](#tasks-to-review), while project management is on, one row per running project coordinator, its
project's key badge in the project's color, then its name: the project's, unless you named it
in the project's General tab (*[WHR] wherdr*; the tooltip reads *Coordinator of wherdr*)
([Project management](project-management.md)). A tap opens its conversation, shown as selected
while it is open. A coordinator, Alfred included, whose terminal ended in a restart (a reboot, herdr-core restarting) resumes by
itself within 30 seconds: its last conversation again, with the agent that ran it, once per
restart, as soon as its machine can run it (always logged in the project's log, Alfred's in its own, and on the restart
incident when a task's agent ended too). One whose terminal ended any other way (you closed or killed it, an agent that
exited), or that herdr-core kept across its restart with *Keep after restart* (a bare shell, its program gone), stays, marked
*Stopped*; wherdr never types a message into such a shell, and a message for that coordinator
starts it again (the shell ended): a tap offers *Resume the conversation* (its last one, with the agent that ran it and
the same options) or *New conversation*. One whose machine is offline keeps its place with a grey square and
*Offline · mac-mini* (*Reconnecting… · mac-mini* while core reconnects) in place of its last
state, the conversation header's words, back to normal by itself once the machine is online. One that never started (a workspace just added whose
start failed, say) shows *Not started* with **Start**, which launches it with its saved agent; right
after a failed start its row says *Did not start* and herdr-core's reason in full, with
**Start again**. One whose first message never reached its session
(running or stopped) says *First message not delivered*, and its menu starts with *Send again*
(a new conversation when its session ended). If delivery is uncertain instead,
*Check delivery* checks the conversation without sending the message twice.
Its menu (right click on a computer, long press on a
phone, where it opens as a sheet) offers, in order: *Open the board* (filtered on its project),
*Project settings* (its General tab), *Autopilot* (its tab, with a check while autopilot is on),
*Rename…* (an inline field; empty gives it its project's name back), *Mute notifications* /
*Unmute notifications* (the conversation header's levels, kept across its restarts), *Restart
with…*, which picks another agent that becomes its default (its folder and memory stay, the
current session stops; picking Claude, Codex or OMP again resumes its conversation), and *Stop the coordinator*, after a short confirm: its agent ends; its wakes
start it again only with [*Wake stopped coordinators*](project-management.md#wake-a-stopped-coordinator) on. Mute and Stop show while it runs. Alfred's row keeps
its own menu. A coordinator shows only in its own row, never again among the agents. Its
conversation header's ⋯ menu (on a phone and a computer) starts with the same three entries,
*Open the board*, *Project settings* (*Workspace settings* for a workspace) and *Autopilot*,
before the conversation's own; Alfred's and other agents' menus have none of them.

To opt in to Antigravity for a project coordinator, choose **Restart with… › Antigravity**.
The model field starts at Neon Medium (`gemini-4-neon-medium`); enter the exact model ID
from `agy models` on the project's home machine, where the native `agy` CLI must be
installed and signed in. It starts a fresh conversation on every restart with Antigravity,
keeping the coordinator's folder and memory. See [Restarting with Antigravity](project-management.md#restarting-with-antigravity).

A row says after its state how many of its project's tasks need you (*OMP · Stopped · 2 need you*), whatever
that state, then how many are *working*, on a next line when it is short (never a parked task: no agent works on it). *n need you* is a link: one task opens its sheet;
several open *Tasks to review* on the project's chip.

At its right, a row shows the memory the coordinator and its active tasks
take and, under it, the processor cores they use (*2.5 GB*, *0.4 cores*); a workspace's covers its members'
tasks. The CPU figure is the average of the last 5 minutes, so it shows a little after the memory.
On a very narrow list the cores are not shown. When a machine is offline, it is left out of
the figures, and *offline* takes the cores' place, with its name where there is room; *–* means the figure
cannot be read now. Tap a figure for one line per agent, with memory and CPU: the coordinator, then
each task's worker, reviewer and what it left running, with its machine; an offline line says when
it was last read. What an agent started that now runs on its own is listed apart, outside the
total. *Settings › Appearance › Home screen* has a switch, *Show memory and CPU usage on
coordinators* (on by default, on every device), to turn it off.

#### Usage history

Off by default. *Settings › Appearance › Home screen › Usage history* keeps the memory and CPU of
each coordinator and each task, with its machine, for 7, 14 or 30 days. The usage window then has
**Now** and **History**: a chart of one coordinator or task over 24 hours, 7 days or 30 days (when
more than 7 are kept), average and peak (a coordinator with nothing running shows **History** in
place of its figures, which opens it directly), and what used the most in that period, in every project;
tap one to chart it. A break in the line means it was not running or could not be read (wherdr
stopped, its machine offline), never zero. History loads only when you open it.

wherdr saves the figures it already reads once a minute, as one average and one peak every 5
minutes, with the number of readings and the processor time behind them, in `DATA_DIR/usage-history/`: one file per day (UTC), at most 2 MB each, only ids, machine
names, numbers and times. Older days are deleted by themselves; choosing fewer days deletes the
older ones within a minute. Off, or with the figures on coordinators turned off, nothing more is saved and
the days already saved are deleted as they pass 30 days. A damaged line or file is skipped.

A [workspace](workspaces.md)'s coordinator is its **workspace row**, in the same list (its
members have none of their own): its key badge and name, its coordinator's state, then its
members' key badges with how many tasks are *working*; *n need you* stands on the row itself (both count
its members' and its own features'). A member with a task waiting has a small
orange square on its badge. A tap on the badges lists the members, each opening its board and
showing its own counts. *n need you* counts what *Tasks to review* lists (not what you snoozed or dismissed; a task whose agent works counts as *working*). It is a link: one task opens its sheet; several open
the workspace's board, or, on a member's line, *Tasks to review* opened on that member's chip. Its menu is a coordinator's, with *Workspace settings* for *Project settings*;
*Open the board* shows the workspace's features and every member's tasks. It reorders and hides
like any coordinator.

**Show**, on the *COORDINATORS* line (kept on each device), chooses which coordinators are listed:

- **All** (the default): every one.
- **Active**: the running ones, even if idle (not *Stopped*, not *Not started*), and any that *Working* keeps.
- **Working**: those working now, and those with a task of their project working or waiting for you
  now, stopped or not. An idle conversation, however recent, is not enough.

The tooltip of each option says the same in a few words. With *Active* or *Working* the count reads *5 of 12*. A workspace counts its members' tasks as its own, and
lists the members the same rule keeps (*Active*: all of them while its coordinator runs).

Their order is yours and follows you to every device: drag a row by the ⠿ handle that shows on
hover (or with the up and down arrows on it), or long press it on a phone, then drag. The menu's
*Move to hidden* puts a coordinator in the **Hidden** group at the end of the section, as does
dropping it there; the group stays collapsed behind a muted *Show hidden (3)* link, which opens
it (*Hide* closes it again). Hidden rows look the same, a little muted; drag one back up, or
pick *Move back* in its menu. A hidden coordinator still works as usual (wakes, tasks); when it
needs you (a question, a block), its row comes back in the main list until you answer.

Coordinators and **Tasks to review** follow the [machine tab](#machines-as-tabs): a tab shows the
projects whose allowed machines it holds (a project on machines of several groups shows on each
of those tabs), **All** shows every project, and Alfred shows on every tab. A workspace shows
under its tab group (unless its *Shown in* says otherwise), and its members' tasks to review show
where it does. An open coordinator
conversation stays open on the tabs that show its project. The board follows the tab too when
its picker is on *Follow machine tab* ([Board](project-management.md#board)); notifications stay
global.

### Tasks to review

Right under Alfred, above the coordinators, while something waits for you on the tab's projects, one **Tasks to
review** card with its count: tasks to approve, an agent's question, a failure to try again, a
decision. Under its title, the ids of the first ones as their project's key badge, in its color, on
one line (… when they do not all fit). A tap opens them one at a time (a sheet on the phone), with what to open ([To review](project-management.md#to-review): its links, files and screenshots, one tap each), Approve, Reject and each
item's own answers, and Snooze or Dismiss to hide an item for a while or until something new happens
([Tasks to review](project-management.md#tasks-to-review)). When you answered a task's agent in its own session, its entry
says *You replied to the agent at 14:32* until the agent reports again
([answering the agent directly](project-management.md#answering-the-agent-directly)).

### Offered agents

Settings › Agents › **Offered agents** is the one list behind every agent choice: the New
sheet, a project coordinator's agent, Alfred's. Uncheck a program to hide it everywhere; drag
a row by its ⠿ handle (or use its arrows) to reorder: the first is the default and comes first
in every picker. Programs only: each starts with its own default model, changed inside the
agent. Alfred runs with any of Claude, Codex, OMP, Pi, OpenCode, Kimi, Gemini CLI, Qwen Code,
Copilot, Amp and Droid (other programs are left out of its picker: wherdr knows no instructions
file they read). A project's coordinator runs with Claude, Codex or omp only: those are the ones that
can be kept out of the project's repository. wherdr does it for Claude (a deny rule) and Codex (the
sandbox). omp is kept out by its tool list: it starts without an edit tool (and without
`ast_edit`, `eval`, `task`, `debug` and `lsp`; the `write` tool left only reaches omp's internal devices, not files), but its shell can still write, as Claude's can. So omp
is offered for a project's coordinator but never picked for you: with no explicit choice, the first
offered Claude or Codex is the default, even when omp is first in your order (omp is the default
only when neither is offered). Choices and order follow you on every device.

### Named agents

Settings › Agents › **Named agents** gives a name to a command on some machines: an
executable on the machine's PATH (often a wrapper script) and its fixed options, for a second
account of the same program (a subscription and an API key) or launch options such as
`--thinking medium`. Each one has a name (`omp-sub`), the program it runs (claude, codex or
omp: wherdr reads its conversation, choices and status as that program's), the command
(`omp-sub --thinking medium`) and the machines that have it; *Add named agent*, then edit or
remove a row. A workflow names it in `prefs.agent`, `reviewAgent` or `reviewFallbackAgent`
([Worker and reviewer agents](project-management.md#worker-and-reviewer-agents)). The list
follows you on every device and is read by the engine.

**No secret ever goes in wherdr**: only a name and a command line (a command naming a key,
token, secret or password, as `--api-key VALUE` or `TOKEN=…`, is refused). Options are split
on spaces and passed as typed, so quotes are refused: an option whose value has spaces goes
in the wrapper script. The wrapper script reads its key itself, from the
keychain for instance:

```sh
#!/bin/sh
# ~/bin/omp-sub: omp on the API account, its key from the keychain.
OMP_API_KEY="$(secret-tool lookup service omp-api)" exec omp "$@"
# macOS: security find-generic-password -s omp-api -w
```

### Machines as tabs

The **machine tabs** at the top of the list are **All**, then one tab per machine (the host, the
machine wherdr runs on, shown by its host name with a **HOST** badge, and each core machine,
online or offline) with its count: its rows by default; **Settings › Machine tabs › Show coordinators in machine count**
also adds the live Alfred and project coordinators running on that machine (never stopped ones; their rows
stay where they are). A machine's tab shows the initials of its name, split on `-`, `_`, `.` and
spaces (`build-box-east`: **BBE**); its full name, then its state, show in a tooltip on hover or
keyboard focus, and screen readers read the full name; a name of one
part (`laptop`) stays as it is. Machines with the same initials get more letters, else a number.
Groups and **All** keep their names, and so do machines everywhere else.
A tap shows that machine alone, with its projects' coordinators
and tasks to review,
with its Claude and Codex quotas at the top; an offline or reconnecting machine says so there.
The tabs hide when they would show a single machine. A machine's actions (New agent here, Keep awake,
Reconnect, Machine settings) open on a right click or long press of its tab. With the tabs hidden,
the list shows no machine chips while every machine is online: the New sheet picks the machine.
An offline or reconnecting machine gets one compact line at the bottom (state, name, known
agents) with **Reconnect**. A task's agent on it keeps its card in its group (Working, say), with *Offline · mac-mini* in place of its last message, until the machine is back. Claude quota setup lives in Settings › Agents only.
Settings › Appearance › Home screen › **Machine tabs** orders the tabs, hides some of them, or
hides them all. In **Groups**, create a named selection of machines; groups follow you across
devices; deleting a group puts the projects shown in it back to Automatic.
Machines themselves are managed in [Settings › Machines](machines.md#manage-machines).

A project's coordinator and its tasks to review show on the tabs holding one of its machines
(**All** shows every project); a machine paused for the project counts only while one of its
tasks still runs there. The project sheet's **Shown in** (General tab) keeps it on one
group or on all tabs instead ([General](project-management.md#general)). Push notifications are
not filtered by tab; the board is, when its picker follows the machine tab.

### New agents and tabs

- **New** opens a sheet: an agent (Claude Code, Codex…, those installed on that machine and offered
  in Settings › Agents, in the order set there: the first is preselected) or
  a plain terminal, the machine (the current machine tab's first online machine; on **All**, or
  when none is online, the host), a folder (recent folders, a folder browser, Git detection), a
  name, **resume** the last conversation, and an optional first message. The terminal is started
  by core in that folder; it joins the space whose folder holds it, else a new space.
- The **folder browser** (New sheet, project and workspace forms) shows the machine's folders as a
  tree under its home, opened on the current folder with its parents expanded; a folder's
  subfolders are read the first time it opens, Git repositories carry a **git** mark, and a big
  tree draws only its visible rows. The path field at the top takes a pasted or typed path (Enter
  opens it in the tree); past 8 subfolders, a field filters the selected folder's subfolders.
  **Choose this folder** takes the selected one; a folder the system refuses to list says why
  (macOS privacy protection, permissions).
- **+** in a space's tab row starts at once a terminal like the space's current one (same kind,
  same folder) in a new tab of that space. The new terminal carries the space's labels, so it
  also appears in herdr-app.
- A tab's menu (right click, or long press on its chip) has **New tab like this one** (same kind
  and folder as that tab, when its folder is known), **New tab…** (opens the sheet), **Rename
  tab** (a tab of one terminal not named in herdr-app's layout: the name is stored as that
  terminal's name in core) and **Close tab**.
- A space's menu (right click, or long press on its card; on an agent's row, its Space group)
  has **Close space**, except for a project coordinator's or a task agent's space: its project
  manages it.
- Close tab and Close space first say how many terminals stop and how many agents are
  interrupted, then close each terminal as **Close this terminal** does; one that could not be
  closed is named, the others close all the same. Closing an agent's pane ends its program.
- Splitting a pane is in its **…** menu ([Terminal](terminal.md)); move of tabs stays in herdr-app.
- Worktrees are v2 only.

### Search

The magnifier (⌘K / Ctrl+K; in the header's ⋯ menu when the list is narrow) opens one palette
for everything, full screen on a phone and a square window on a computer:

- **Conversations**: the agents whose name, task or folder match; below the settings, the messages of the Claude
  Code and Codex agents of online machines, grouped by agent, the match highlighted. Choosing a
  message opens its conversation at that message. A coordinator shows its project's key badge and a
  task's agent its task id, in the project's color, as on the home cards; a plain agent has none.
- **Tasks**: by id or title, the id in its project's colored badge; opens the task's sheet.
- **Projects**: opens the project's board.
- **Settings**: each section and each setting an agent can point at (`ui targets`), a project's settings once per project; a setting opens
  its section with the setting highlighted.
- **Actions**: New agent, New task, Tasks to review, Notes and Keyboard shortcuts.

With nothing typed it shows the recent conversations and the actions. ↑/↓ move, Enter opens, Esc
closes.

### Notes

The Notes button in a conversation's header, beside Search (Mod+Alt+P on a computer), opens
and closes the [notes](alfred.md#notes); it shows as pressed while they are open. When the
header is narrow (a phone, a side-by-side cell, a narrow window) Notes is the first entry of
the header's ⋯ menu instead (after a coordinator's board, settings and autopilot entries). Alfred and the coordinators write them for you:
read-only, a short whiteboard. On a computer of
at least 1280 px they open beside the conversation or Home's list, like Settings (drag the panel's left edge
to resize it); otherwise in a sheet. On a page without the panel (the board, a settings page) the open
panel hides rather than turning into a sheet, and is back beside the next conversation. The panel stays open after a reload, on the linked file it
showed if that file still exists, kept on each device (the sheet does not reopen). They follow the home tab by default (**Follow
tab**), with a muted line saying which (*Work · following the tab*); the menu at the top shows
**All** or one tab instead (every group and every machine shown as its own tab, in the bar's
order), and the choice follows you across devices. A tab shows its own notes and the ones
scoped All; a group's tab also shows the notes of its machines, so a machine's note stays
there when the machine joins a group. A tab with no note of its own says so (*No notes for
Work yet*) above the All notes. Each note shows its title, its
scope and its lines: headings, `---` separators drawn as a thin rule, checkboxes you cannot tick, project key badges (a task id opens its
sheet), the agents' own badges, and links. A link to a place in wherdr opens it in place, a
link to another note scrolls to it. A link to a Markdown file the agents wrote under the
notes folder (`plans/x.md`, see [notes file put](alfred.md#notes)) opens it rendered in the
same panel or sheet, with a back arrow to the notes; a long file scrolls there. Links in the
file work the same way, relative to it (`steps.md`, `../other-note.md`), never outside the
notes folder. A link that leads nowhere, or outside the folder, is muted; its tooltip says why. An agent's change shows
within a few seconds, without a reload.

### Also

**Quotas** (remaining Claude and Codex usage, see [quotas](quotas.md)), **notifications**
([Notifications](notifications.md)), the **passkey lock** (Face ID, Touch ID, Windows Hello,
Android…) and optional [wherdr plugins](plugins.md#wherdr-plugins).

Herdr sessions and Herdr plugin actions are v2 only.
