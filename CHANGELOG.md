# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Usage history.** *Settings › Appearance › Home screen › Usage history* keeps the memory and CPU of each coordinator and task for 7, 14 or 30 days, off by default. Tap a coordinator's figures on Home, then *History*: a chart over 24 hours, 7 days or 30 days, and what used the most ([Usage history](docs/home.md#usage-history)).
- **Optional performance tracking.** *Settings › About › Performance tracking* records how fast wherdr is (page load, showing a conversation, sending a reply, server requests and resources), never any content. Off by default, one choice per install: a local log, Sentry with your DSN, or any OpenTelemetry endpoint ([Performance tracking](docs/configuration.md#performance-tracking)).
- **Memory and CPU usage on coordinators.** Each coordinator's row on Home shows the memory it and its active tasks use, and their processor use in cores, averaged over the last 5 minutes; tap it for one line per agent. *Show memory and CPU usage on coordinators*, in Settings › Appearance › Home screen, turns it off (on by default) ([Coordinators](docs/home.md#coordinators)).
- **Stop a coordinator that is idle.** *Stop after … hours idle*, in a project's Autopilot settings, stops its coordinator 1, 2, 4, 8 or 24 hours after the last message to it or visit of its conversation, to free its memory. Off by default, one choice per project. Nothing under way or waiting for you is cut, and a wake, a report, *Ask the coordinator*, Alfred or a tap on its row takes the same conversation up again, which uses tokens to read it. A message another agent sends straight to a stopped coordinator's terminal is refused ([Stop an idle coordinator](docs/project-management.md#stop-an-idle-coordinator)).
- **Choose which notifications you get.** *Settings › Notifications* asks for None, All or Custom, and under Custom shows a switch for each of six types: an agent asks you something, a task is ready for you, a task is stuck, an agent you talk to finished, a task's worker or reviewer finished, an automation or scheduled run finished. Custom is the default, with the last two off. A coordinator woken by wherdr or another agent no longer counts as an agent answering you (unless it ends with a question for you), and a task and its agent never both notify for the same thing. Settings you saved keep sending what they did, and going to None or All and back keeps your switches ([Notifications](docs/notifications.md#a-default-and-exceptions)).
- **Move a started task to another machine.** **Move to…** in its sheet relocates it to another machine its project allows: uncommitted work is committed (WIP) and pushed, never forced nor to a protected branch, and a Claude or omp worker goes on there in its conversation (another program: a new agent with a handover note). A coordinator can do the same with `wherdr pm task move`, in a wake only with the autopilot on and at most twice per step. The files git ignores, logins and settings are not carried, and a public repository's commits are checked for leaks before the push. If a step fails, the task goes on where it was, never with two agents: a move that an offline machine interrupts ends once that machine is back. Needs a remote (`origin`) ([Move a task to another machine](docs/project-management.md#move-a-task-to-another-machine)).
- **omp workers keep their conversation.** An omp task can now be paused for room (`task stop --for-room`), and its worker goes on in the same conversation after a pause, a wait on another task, a release, a restart or a crash, and when you continue a stopped omp task. When its session was never recorded, its file is gone, or the task's agent or model was changed, a new agent starts with a handover note and the task's Log says why ([Worker and reviewer agents](docs/project-management.md#worker-and-reviewer-agents)).
- **Tasks to review: the task's other actions.** Each item has a **⋯** menu next to its buttons with what its task sheet offers: *Mark done*, *Stop* while its agent runs, *Resume now* on a task paused for room, and *Open the task*. *Mark done* and *Stop* ask first, with the sheet's own confirmation ([Tasks to review](docs/project-management.md#tasks-to-review)).
- **A worker can end a task as "nothing to change".** Set `"allowNoChange": true` on a task type or a worker step (off by default). A worker that finds the work already done or no longer needed gives its reason, and the task goes to Done without its PR and merge steps, so it no longer waits in Tasks to review with a Merge button for a PR that does not exist. Reviewers still check the claim. Refused when the branch has commits ([Nothing to change](docs/project-management.md#nothing-to-change), [#1293](https://github.com/afloury/wherdr/issues/1293)).
- **Wake stopped coordinators, then stop them again.** Off by default, in Settings › Projects, with each project's own choice (Default, On, Off) in its Autopilot tab. On, a wake starts a stopped coordinator with its last conversation and stops it again once there is nothing to coordinate; it stays up if you open it or write to it. Each start uses tokens to read the conversation again ([Wake a stopped coordinator](docs/project-management.md#wake-a-stopped-coordinator)). *Stop the coordinator* no longer says that the next message or wake starts it again when it does not.
- **Group agents by project.** Home's agents are now one *AGENTS* section. Its *Group by* sorts them under *Status* (Your turn, Working, Ready) or *Project & status*, each project with its statuses inside. The state square is on each status heading, no longer at the left of every row, and rows lose their colored left bar. Kept on each device ([Home](docs/home.md)).
- **Choose which coordinators show.** *Show* on Home's *COORDINATORS* line lists *All* of them, the *Active* ones (running, even if idle), or only those *Working*: at work now, or with a task working or waiting for you, stopped or not. Workspace members follow the same rule; the count reads *5 of 12*. Every row says how many of its project's tasks need you (*2 need you*, a link to them), stopped coordinators too. A parked task no longer counts as *working* on these rows. *All* by default, kept on each device ([Coordinators](docs/home.md#coordinators), part of [#1174](https://github.com/afloury/wherdr/issues/1174)).
- **Wake stopped coordinators, then stop them again.** Off by default, in Settings › Projects, with each project's own choice (Default, On, Off) in its Autopilot tab, a workspace's member included. On, a wake starts a stopped coordinator with its last conversation and stops it again once there is nothing to coordinate; it stays up if you open it or write to it. Each start uses tokens to read the conversation again ([Wake a stopped coordinator](docs/project-management.md#wake-a-stopped-coordinator)). *Stop the coordinator* no longer says that the next message or wake starts it again when it does not.
- **Group agents by project.** *Group by* on the first heading of Home's agent list: *Status* (as before) or *Project & status*, one section per project with its states inside. Kept on each device ([Home](docs/home.md)).
- **Choose which coordinators show.** *Show* on Home's *COORDINATORS* line lists *All* of them, those *On* (running), or only those *Working*: at work now, or with a task working or waiting for you, stopped or not. Workspace members follow the same rule; the count reads *5 of 12*. Every row says how many of its project's tasks need you (*2 need you*, a link to them), stopped coordinators too. A parked task no longer counts as *working* on these rows. *All* by default, kept on each device ([Coordinators](docs/home.md#coordinators), part of [#1174](https://github.com/afloury/wherdr/issues/1174)).
- **Throttle task starts.** In Settings › Projects › General, set a memory-use and load-per-core threshold for each project (Off by default). If no eligible machine is below it, new starts wait in To do and start by themselves when there is room, even if you asked to start one manually. Running tasks are unaffected.
- **Rename workflow task types without changing their behavior.** Alfred proposes explicit `old=new` mappings. Review the mappings and affected references in the project's Workflow tab; only your acceptance renames stored keys and updates task, child type and automation references.
- **Antigravity project coordinators.** Opt in through **Restart with… › Antigravity**. The model field starts at Neon Medium (`gemini-4-neon-medium`); enter the exact ID from `agy models` on the project's home machine, where the native `agy` CLI must be installed and signed in. Antigravity starts a fresh conversation and keeps the coordinator's folder and memory. The project repository is not added as writable; shell commands use the CLI's sandbox and review controls. Alfred and project setup pickers are unchanged.
- **Antigravity task reviewers.** In the project's *General › Reviewer* or *General › Fallback*, choose Antigravity and type the exact model ID from `agy models` on the task's host, just as for workers. Examples are Neon Medium (`gemini-4-neon-medium`) and Hydrogen Medium (`gemini-4-hydrogen-medium`). The task's host needs the native `agy` CLI installed and signed in. The existing fallback rules still apply, including Codex usage-limit screens; wherdr does not read Antigravity quota or switch reviewers just because a CLI is missing.
- **Antigravity task workers.** In project *General › Worker*, choose Antigravity and type the exact model ID from `agy models` on the selected worker host. Neon Medium (`gemini-4-neon-medium`) is the default; Hydrogen Medium (`gemini-4-hydrogen-medium`) is another example. The selected worker host needs the native `agy` CLI installed and signed in. Antigravity starts a fresh worker session with the normal handover note when replacing a worker, and its conversation uses the existing transcript integration.
- **Session role and model in the header.** On desktop and phone the current harness role and actual model are labelled separately when trustworthy session-specific data is available, and update with the session. Unknown values stay hidden rather than showing configured defaults or a task's worker/reviewer role. On a narrow phone, open the identity sheet for the full values.
  omp's harness role is not currently available, and OpenCode's model is omitted because its session cannot be reliably matched to the pane.
- **Tasks to review: a visible filter, never a stale one.** The project dropdown is now a row of chips: *All 5* first, then one chip per project that has something waiting (key badge, name, count), the selected one filled, wrapping on a phone. It opens on *All*, or on the project's chip when you came from that project (*n waiting for you* of a coordinator, the board with a project picked), with *All* one tap away. The pick used to be kept on the server across openings (and shared with every device), so the sheet reopened on whichever project you had last chosen, however long ago; it is no longer kept. An item handled elsewhere (*moved on to Working*, done…) now shows only its *Handled elsewhere* line, no *Ask the agent to fix it*, *Try again* or old merge error.
- **Coordinators resume by themselves after a restart.** After a reboot or a herdr-core restart, each coordinator, Alfred included, whose terminal the restart ended takes its last conversation up again with the agent that ran it (what *Resume the conversation* does), within 30 seconds and once per restart, as soon as its machine can run it; no tap. The resume is always logged in the project's log (Alfred's in its own) and, when a task's agent ended in the same restart, on its incident (`resumed`); a coordinator's `incidents` also lists the restarts it was resumed after. A coordinator you stopped yourself stays *Stopped*.
- **Project Home and offline fallback.** In *Settings › Projects › General › Machines*, use the house and **Home** control beside a machine's name to make it Home for new work. The selected machine's control is highlighted. **Offline fallback** controls whether new tasks can start on another eligible machine while Home is offline. Running work and the coordinator stay on their existing machines.
- **A direct reply to a task's agent wakes the task's coordinator, and a step button or Mark done is told too.** 3.2.4 logged a reply on the task and told its coordinator and Alfred in their next ordinary wake, never waking either. Now a reply you send to a task's worker or reviewer from the conversation, the raw input or the terminal also wakes the task's coordinator once you pause 15 seconds (*Reply*: `You replied to ACME-12's worker at 14:32 UTC: …`; replies within a minute are one wake, and its later wakes do not repeat it), and again with `… answered: …` when the agent next reports, asks or gives a verdict. A coordinator that is not running is not woken, and Alfred still hears it only in its next wake. A step button you press or *Mark done* is told to the coordinator and Alfred the same way, with no wake; their open *choices*, *questions* and workflow proposal cards about that task then read *Answered elsewhere* (a reply never closes one), as a proposal applied or cancelled through another coordinator does. Nothing about the task itself changes. See [Answering the agent directly](docs/project-management.md#answering-the-agent-directly).
- **To review: the files a task's step and report name, opened by the computer.** A file the step or the worker's last report names (`catalogue.md`, a plan, a screenshot) is a *To review* chip too, a plain link the operating system handles instead of wherdr's own file viewer: from a browser on the task's computer a tap opens it in the default application (`xdg-open`, `open` on macOS) like a double-click, from a phone or another machine it downloads. wherdr looks for it on the task's machine, in the task's worktree then in its own folder (a bare `catalogue.md` also in the folders below, up to five deep), so it opens with the agent stopped and no session open; a name found nowhere is not listed, and one the task's folder holds shows once. While that is asked each file is a grey bar, and a failed look says so, with *Try again*. The demo has one: *Write the component catalogue* ([To review](docs/project-management.md#to-review)).

### Fixed

- **An omp agent started without a usable model no longer looks like work.** With its model role missing or no login, omp shows *No model selected* or *No API key found* and leaves its first message unsent, while the card said *working*. After 3 minutes wherdr now starts it again once, with what it had been told; if that one has no model either, the task goes to *Your turn* with *Agent started but no model answered* and its coordinator is woken ([Agents of a task that waits for you](docs/project-management.md#agents-of-a-task-that-waits-for-you)).
- **One coordinator, whatever the timing.** A report, *Ask the coordinator* or Alfred's message no longer starts a second session in place of a running coordinator when herdr-core is slow to answer, or when two messages reach a stopped one together: the message is refused so that you can send it again, or goes to the one just started.
- **One coordinator, whatever the timing.** A report, *Ask the coordinator* or Alfred's message no longer starts a second session in place of a running coordinator when herdr-core is slow to answer, or when two messages reach a stopped one together: the message is refused so that you can send it again, or goes to the one just started. The same goes for *Send again*. A message whose start fails keeps the conversation for your next try, and what you did with a card reaches a coordinator or Alfred once it answers again, not only at its next start.
- **One coordinator, whatever the timing.** A report, *Ask the coordinator* or Alfred's message no longer starts a second session in place of a running coordinator when herdr-core is slow to answer, or when two messages reach a stopped one together: the message is refused so that you can send it again, or goes to the one just started. The same goes for *Send again*. A tap on a stopped coordinator that a report just started opens that one. A start that fails keeps the conversation for your next try, a first message that may have been typed is never typed again on its own, and what you did with a card reaches a coordinator or Alfred once it answers again, not only at its next start.
- **Android's status bar shows wherdr's mark.** A notification's small icon was a plain white square. The large icon is unchanged, and devices that already get notifications need nothing but the app's update ([Notifications](docs/notifications.md#notifications)).
- **A message from another agent no longer looks like yours.** What an agent sends with `hc send` shows as an *Agent message* notice with its sender (*SHOP-12 worker*, *Shop coordinator*, else the terminal), its time and its photos, and follows *Settings › Conversation › Notices*. Open, it has *Copy* and *Reply*. It was a bubble of yours, in omp with its raw `<hc from=…>` wrapper. A wrapper you quote in your own text stays as you wrote it.
- **Headless Chrome starts in a task's agent again.** An agent's `TMPDIR` was so long that the socket Chrome makes in it passed the system's limit, and Chrome stopped at once. `TMPDIR` is now a short link to the same folder in the task's worktree, removed with it ([A task's temporary files](docs/project-management.md#a-tasks-temporary-files)).
- **A done task's worktree goes when the home folder is reached through a link.** git lists a worktree by its real path, so wherdr took such a worktree for one of another project and kept it. A task's folder that is itself a link is never followed: nothing is removed.
- **A parked task no longer shows "Needs you now".** When a worker reports `blocked:on`, any open `needs-human` request ends and the log says "needs a person: over". This also fixes the case where the worker's `needs-human: clear` was lost because `blocked:on` replaced it immediately. Tasks that are already parked with an open request are cleared within 30 seconds.
- **Antigravity's icon** uses the official product mark in pickers and conversations instead of a generic orbit.
- **Keep the worker while a plan awaits approval.** For the [plan approval workflow convention](docs/project-management.md#agents-of-a-task-that-waits-for-you), neither the idle timer nor memory pressure releases the worker, so *Send back* can return to the same conversation. Explicit stops, crashes or restarts, and normal cleanup after approval are unchanged.
- **Tailnet access retries automatically after a reboot.** While Tailscale starts, wherdr shows "Tailscale is not up yet" instead of the generic network refusal. The page reloads every three seconds so you can reconnect without refreshing manually.
- **Reviewing: the keys no longer act behind a window open over the sheet.** With a task's file from *To review* (or a confirmation) open over *Tasks to review*, `A`, `R` and the arrows no longer approve, reject or move to another task behind it.

### Changed

- **A report or *Ask the coordinator* keeps the conversation.** Sent to a stopped coordinator, they, and what Alfred tells it, take its last conversation up again instead of starting a new one, unless you chose another agent since.
- **Machine tabs show initials.** On Home, a machine's tab shows the first letters of its name (`build-box-east`: **BBE**) instead of a cut-off name, with the full name and state in a tooltip on hover or keyboard focus, and the full name to screen readers; two machines with the same initials get more letters or a number ([Machines as tabs](docs/home.md#machines-as-tabs)).
- **omp notices take one line.** PR monitor reports (now labelled *PR monitor*), agent messages and other omp notices show their icon, label and first line, with the PR's link, title and state, or an agent message's sender and text. Select the line to read the rest, or choose **Expanded** under *Settings › Conversation › Notices* to see them whole as before. Advisor findings stay whole.

## [3.2.4] — 2026-12-15

wherdr 3.2.4 makes sending and recovery dependable: a message is never typed twice, merged or lost, and one a Stop took back can be sent again; agents and coordinators come back after a reboot or a herdr-core restart, and stuck tasks go on. The board opens much faster and paints active work first. *To review* opens a task's own files, links and screenshots, *Mark done* finishes a task where it stands, background jobs can be opened, read and stopped, a direct reply to a task's agent is told, and a questions card takes a comment. Release notes: [docs/release-notes-3.2.4.md](docs/release-notes-3.2.4.md).

### Fixed

- **Sending: never typed twice, never merged, never lost.** The server never types again a message it already delivered, and a re-send of a long message or one with uploads asks first (*Already sent at HH:MM*) (#1126); *Retry* after an uncertain send is refused rather than typed twice, and two tabs no longer take each other's sends (#1145); two messages sent in a row reach the agent as two messages (#1119); messages held while Codex installs survive a reload and show on every device (#1147).
- **A message a Stop took back can be sent again.** Stopped before Claude replied, the message comes back into the field; its bubble no longer stays on *Sending…* beside it, and sending it again is no longer refused as *Already sent at HH:MM*, since Claude never processed it. A message still in Claude's input after every Enter is no longer counted as sent either: it reads *Not sent* (with the box's *Send now* / *Clear*), and a new send of it is not refused as a repeat ([Conversation](docs/conversation.md)) (#1165, #1168).
- ***Not sent* fixes.** A *Not sent* record goes once its message shows in the conversation, a photo message included in a long conversation, so a delivered message never comes back as *Not sent* (#1125, #1149), and a *Not sent* bubble shows its attached image (#1116).
- **A worker herdr-core could not resume no longer stays *Working* with no agent.** When it leaves a plain shell instead, the engine ends that shell and starts the worker again; while herdr-core is still respawning it, nothing starts (#1169).
- **A coordinator kept across a herdr-core restart counts as stopped.** With *Keep after restart* on, herdr-core brings its terminal back as a bare shell, the coordinator gone. wherdr now treats it as stopped: no message is typed into the shell (a relay, a recheck, a card's outcome or a first message would run as a command line), its row offers *Resume*, and a message for it starts the coordinator again with its full start line, ending the shell. [Coordinators](docs/home.md#coordinators) (#1163)
- **Tasks that got stuck now go on.** A task sent back after its PR was merged goes on with a new branch and PR (#1112); pm actions retry when herdr-core is busy, and background reads use at most half of a machine's slots (#1120); a task's declared files are kept while it has changed nothing yet (#1152).
- **The board opens much faster on a big install.** `GET /api/pm/overview` sent every task ever made, archived ones included (megabytes on a large install, read twice per board opening); it now carries only the switch, the projects and the templates. The board's 10-second refresh also skips a tick while its previous read is still on the way, so a slow link never runs two board reads at once (#1157).
- **Sends no longer wait on a phantom draft from an open terminal.** The terminal's own answers to a program's queries (cursor position, colors…) went to herdr-core as typing, so cores 0.1.18 to 0.1.22 saw a draft and later sends waited the full draft wait. They now go as automatic input when core offers it, never take control, and an older core gets them as before ([Core](docs/core.md)) (#1124).
- **Another machine's agent cards show their real *since* time.** Cores up to 0.1.22 left the state time of a remote machine's terminals empty: wherdr now reads it from herdr-core, and shows no time until it has one, never the time it connected ([Core](docs/core.md)) (#1124).
- **A pipeline watch shows when its status command hits the 60-second limit.** The step log and the task card tell the cutoff apart from exit `2` and say that polling goes on ([Project management](docs/project-management.md)). Thanks to [@tianenfield](https://github.com/tianenfield) (#1167).
- **Refresh Codex quotas without a recent conversation that names the account.** A refresh now reads the signed-in account from Codex itself, so a machine whose Codex conversations name no account (Codex Desktop, or no conversation yet) still gets its quota refreshed ([Details](docs/quotas.md#refresh-codex-quotas-on-demand)) Thanks to [@tianenfield](https://github.com/tianenfield) (#1151).
- **A Claude coordinator's first message arrives as a prompt.** On a new conversation, wherdr passed the message after `--add-dir <repo>`, which takes every following word as another folder, so a project coordinator on Claude started without its first instruction (the default workflow's first reply, a workspace's first prompt). The message now follows `--`, which ends Claude's options Thanks to [@tianenfield](https://github.com/tianenfield) (#1133, fixes #1131).
- **A task file missing step fields no longer breaks the board.** A stored task whose step lacked its proofs or rounds made the whole board fail to load; the server now fills them in once at start. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1115).
- **Choices and the image viewer on a phone.** A tap on a choices option answers the option touched, once, and *Cancel* makes the card live again (#1139); closing the image viewer by a tap outside the image no longer clicks what was under it, nor closes the sheet it was opened from (#1144, #1141); the message field works again after iOS resumes the app from the background (#1156).
- **Claude's add-dir trust prompt shows in the conversation.** The *Is this a directory you trust?* box a coordinator gets for its repository is a card you can answer, the agent shows as waiting for you, a reply quoting it is not taken for it, and the first message waits for it at most 30 minutes, then offers *Send again* (#1142, #1148).
- **A sub-task marked done shows as *Closed*** in its feature card, not *Merged* (#1129).

### Added

- **To review: the task's own files, in wherdr's file viewer.** The *To review* chips also list the files of the task's folder (its report, mockups and other documents; not its screenshots), and a tap opens one in wherdr's own file viewer, read-only and limited to that folder, on a computer as on a phone. Nothing opens with the computer's apps or downloads. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) for the original idea ([To review](docs/project-management.md#to-review)) (#1164).
- **To review: a task's links and screenshots, one tap each.** Under the step's line and its TL;DR, the task sheet's *To do* and *Tasks to review* list what a task waiting for you has to open as square chips: the addresses its step, its last report and its links name (a new tab), and *Screenshots (n)* for the step's pictures (the viewer). Each once, never the PR already shown nor a screenshots chip right above the gallery. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) ([To review](docs/project-management.md#to-review)) (#1076).
- **The events read: what the tasks did while a consumer was away.** `GET /api/pm/events?since=<ms>&limit=<n>` lists, oldest first, when a task needed you (with why: a question, a permission, a login, a review, a stop…), failed, went on or ended (landed, marked done, abandoned), read from the marks every task already keeps, which now also record the cause of a wait and how a task ended. It only reads and never waits for a save; `next` is the next `since`, and `gap` says that a task may have dropped older marks: reconcile with the board. With a passkey on, a headless consumer cannot call it. [Details](docs/project-management.md#the-events-read-what-happened-while-you-were-away). Thanks to [@tianenfield](https://github.com/tianenfield) (#1136).
- **Release idle agents after.** Each project sets, in Settings › Projects › General, how long the idle agents of a task waiting for you or in the merge queue are kept before they are ended to free memory (default 10 minutes, or Never). The 30 minutes kept after your last message still apply, and the log says the real number of minutes. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1155).
- **On state change can run again at each new wait (opt-in).** Tick *Run at every new wait, not once per task* next to *Waits for you* in a project's On state change, and the command runs each time a started task begins a new wait for you (the next review round, the next gate), not only the first time. It is off by default and for every existing setting, so each event still runs once per task; the same wait saved again, a restart, an older copy of the task, a stop and a failed action never repeat it. [Project management](docs/project-management.md#general). Thanks to [@tianenfield](https://github.com/tianenfield) (#1150, #1161).
- **The board's summary read: the cards of some projects, without their sheets.** `GET /api/pm/board?view=summary&projects=WEB,API` lists those projects' cards (all projects with no `projects`) in the board's own order, without the description, log, plan, step state or reports of a sheet, each with `waitsOnYou` (the rule of *Tasks to handle*) and `hidden` (what you snoozed or dismissed keeps its `yourTurn` and does not count). The projects are chosen before any card is built; a bad `view`, an unknown parameter or project, or `projects` without `view=summary` is a 400. No query is the full board, unchanged. Measured on invented boards: 592 KB against 25.5 KB for 96 tasks; the *Search and actions* palette now reads it. [Details](docs/project-management.md#the-summary-read-cards-without-their-sheets). Thanks to [@tianenfield](https://github.com/tianenfield) (#1140).
- **Mark done: finish a task where it stands.** The task sheet and the session's task pill menu have *Mark done* (asks once more) on any started task: it moves to Done as it is, with no step's action run (no *Land on master*, no *It works* claim). For tasks with nothing to land or verify, such as configuring a machine. It is done, not merged: no `merged` automation fires, its feature plan lines stay unticked, its PR shows *closed* and its local branch is kept (its worktree is cleaned up only if its work is pushed). It is refused while the task's PR is open: close or merge it first (a PR already merged on GitHub ends it as merged). The confirmation names the tasks waiting on it (`after`, `mergeAfter`) that will then start or merge, without its work. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1074).
- **Waiting for you: the same count everywhere, and not while the task's agent works.** The coordinators' *n waiting for you* counted tasks you had snoozed or dismissed that *Tasks to review* leaves out (3 on the row, 2 on Home). Every count now follows one rule (*Tasks to review*, Home's card, the board's *To review* and the coordinators' rows). A task whose step waits for you while its agent works (you replied to it, or it redoes something) shows as working, not waiting for you, until the agent is idle again, then comes back with fresh content; its step, guards and agent are never touched. A *Needs you now* item, an agent's question and a red CI still count while the agent works, and the task's sheet keeps its actions. Live, without a reload. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1070, fixes #1062).
- **A direct reply to a task's agent is told.** A message you send from a task's worker or reviewer conversation is logged on the task (`you replied to the worker: …`), and its sheet and *Tasks to review* entry show *You replied to the agent at 14:32* until the agent reports again. The task's coordinator and Alfred hear it in their next ordinary wake (`User replied directly to ACME-12's worker at 14:32 UTC: …`); it never wakes them by itself. Messages held while the agent installs, retries and slash commands are not logged. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1078). See [Tasks to review](docs/project-management.md#tasks-to-review).
- **Plugins can read a core document their manifest declares.** `"docs"` names up to 8 documents (herdr-core's name rule), and `wherdr.readDoc(name, { etag })` reads one through the new `GET /api/client-plugins/<id>/docs/<name>` route: this `HC_SOCKET` session only, `no-store` and the CAS version as an ETag with `304`, and one identical `404` for every refused name before any core call. The `backlot-header` example is its first user ([Plugins](docs/plugins.md#core-documents-wherdrreaddoc)). Thanks to [@followcat](https://github.com/followcat) (#1127).
- **Agents resume their own conversation after a reboot.** A task's agent started by wherdr tells herdr-core how to resume it, so after a reboot herdr-core starts it again in the same conversation, and the engine takes that agent back instead of starting a second one. It needs a herdr-core that documents the program resume protocol ([Core](docs/core.md)) (#1122).
- **Background jobs: open them, read their output, stop them.** The *N shells running in the background* line of a Claude Code conversation opens a sheet of its background shells, agents and monitors, each by its description with its latest output, and *Stop* (asked once more) ends one. With one job, the line names it. The sheet loads fast on a long conversation, says *Reading the conversation…* when slow and offers *Try again*. Claude Code's recap shows as a quiet *Recap* line, never a reply ([Conversation](docs/conversation.md)) (#1123, #1128, #1130).
- **A comment with your answers.** A questions card has an *Add a comment* field above *Send*: the words go in the same reply as a last line `Note: …`, and agents are told to follow it (#1121).
- **An offline machine shows on its cards.** A coordinator or a task's agent whose machine is offline keeps its place on Home, in the menu and in Working, with a grey dot and *Offline · machine* instead of its last state (#1138).
- **Refresh Codex quotas on demand.** `POST /api/quotas/refresh` reads a machine's Codex quota when it is missing, over an hour old or past a window, shared with the 15-minute throttle; an unknown machine key is refused before any read ([Details](docs/quotas.md#refresh-codex-quotas-on-demand)) Thanks to [@tianenfield](https://github.com/tianenfield) (#1134, #1143).

### Changed

- **The board paints its last cards at once, then refreshes.** Going back to the board no longer starts from card shapes: it shows the cards of its last read, then reads them again. The last summary is also stored on the device beside the saved home state, under the same offline-lease rule, so a reload paints the cards as soon as the app opens; a locked session or an ended lease shows none. [Board](docs/project-management.md#board) (#1160).
- **The board paints its active work first, and reads much less.** Its columns read the summary (`GET /api/pm/board?view=summary&cards=active`), every column but Done, then Done in a second read once they show; a task's sheet reads its whole card when it opens. Before, the board read every card whole (description, log, plan, reviews, reports) on each load and each 10 s poll: about 475 KB compressed on a real install, mostly done cards, against a few KB now. The sheet opened outside the board and a chat's screenshots block read one card instead of the board too. [Details](docs/project-management.md#the-summary-read-cards-without-their-sheets) (#1158).
- **A malformed delivery ID on a message send is refused, not ignored.** `POST /api/prompt` and text plus Enter in `POST /api/input` now answer 400 `bad_delivery` for a supplied `client_id` that is not `w-` and 1–32 lowercase letters or digits (as `GET /api/delivery` already did), before anything is noted, held or typed. Until now such an ID silently fell back to an unprotected send that two submissions typed twice. Leaving the ID out (or `null`) is unchanged, and so are key-only calls ([Delivery outcomes](docs/core.md#read-a-messages-delivery-outcome)). Thanks to [@tianenfield](https://github.com/tianenfield) (#1135).
- **Choices and questions cards draw longer options.** A card now shows options up to 120 characters and questions up to 250, so a near miss still shows as a card; agents are still told 80 and 200 (#1137).
- **The Done lane shows its 20 latest cards**, then *N more · show*, and a board poll with nothing new redraws nothing (#1159).
- **The ⌘K palette shows coloured project and task badges** on its rows (#1114).
- **`ui show file` and `ui show shots` read the task's machine.** `ui show file` reads a task's file on the machine the task ran on and says `not_found` when it is missing; `ui show shots` on a task with no step screenshots shows the images of its folder's `shots/` as a gallery (#1117, #1118).
- **Phone back gesture and rotation.** On a phone, the back gesture closes the top sheet (or the image viewer) instead of leaving the page, and rotating keeps a sheet's content, a typed note included (#1146, #1141).

## [3.2.3] — 2026-11-28

wherdr 3.2.3 makes sending and answering dependable: messages are never sent twice or lost, an agent's prompt can be answered from the conversation while it is pending, and Tasks to review shows an agent's question or permission only when you are needed. It also brings tickable checklists, copy on select, snooze and dismiss in Tasks to review, named agents and per-program models, a ⌘K palette, Private notifications, plugin header actions and drafts, Command Code conversations, and many terminal and omp fixes. Release notes: [docs/release-notes-3.2.3.md](docs/release-notes-3.2.3.md).

### Fixed

- **Messages are never sent twice or lost.** After a multi-line message, a failed extra Enter no longer offers to type the text again, so it is never sent twice; the first message to a new agent waits through a failed screen read (up to five in a row) instead of being dropped; and a *Not sent* message survives a page reload (kept on this device, per tab and conversation, until it is confirmed), while one that was still sending comes back into the field for you to check (#1100).
- **Answering an agent's prompt from the conversation works while it is pending.** A permission or question card is now identified by the pending tool call (Claude's, Codex's or omp's call id) and shows the call's full command; without one, a screen key that ignores Claude's auto-block countdown, the "N more lines" note and a resize's rewrapping stands in. A tap is sent while the same call is still asked, and two parallel calls with similar commands no longer swap identities (#1107).
- **The interactive terminal window no longer opens and closes by itself.** In the conversation view, every agent now needs two consecutive screen reads before the window opens, a failed read never closes it, a prompt already seen in the terminal view opens nothing when you come back, and the window opens watch-only (the pane keeps its size) until you press a key or tap (#1108).
- **Tasks to review shows an agent's question or permission only when you are needed, and drops it within seconds.** A wait now clears from the state the interface already polls (every 5 s and on herdr-core's events) instead of the engine's minute pass. A permission shows, and pushes, once it has lasted 20 s; a question the coordinator is woken for (autopilot on) once it has gone 3 minutes unanswered. The coordinator's own view is unchanged (#1105).
- **The engine never overwrites a stop, an answer or an archive made meanwhile.** Waits and a run's done signal are written on the fresh task and skipped when its wait, stop, run or step moved since the read, so a task you stopped stays stopped; a local land checks that the task was not halted before it runs and after each retry, like PR merges (#1101).
- **Muted silences every push.** The grouped decisions push leaves out projects whose coordinator is muted, and the unanswered-coordinator push follows that coordinator's exception (#1102).
- **An agent that refuses its model no longer sits unseen.** Codex started with a model its account does not have says so and waits at its prompt without exiting, so the quick-exit retry never fired and the task stayed *working* with nothing said. wherdr now reads a young agent's screen for its program's refusal (Codex, Claude, omp): the task goes to *Your turn* with *The agent refused model X*, its coordinator is woken once with that reason, and it is not started again with the same model ([Agents of a task that waits for you](docs/project-management.md#agents-of-a-task-that-waits-for-you)) (#1099).
- **The model follows the agent.** `task add --agent codex` on a workflow whose model is a Claude one no longer starts Codex with `--model sonnet` and leaves it idle. The workflow's `prefs.models` gives a model per program (`{ "codex": "gpt-5" }`), taken when the agent is another program than the one `model` was set for; a model of another program's family is refused at `task add`, `task edit` and the start, saying what to set. `task add` and `task edit` take `--model` and `--review-model`, and `task edit --agent`/`--model` now also works on a task stopped at its worker's step: its next start runs the new agent in the same worktree, in a new conversation ([Worker and reviewer agents](docs/project-management.md#worker-and-reviewer-agents)) (#1098).
- **Antigravity conversations ship only what changed, and their kept copies stay bounded.** A remote database rewritten by a checkpoint now fetches only the 1 MiB blocks whose bytes changed (a full copy when `dd`/`cksum` is unavailable or the result does not verify), a few viewed panes no longer thrash the kept-copy cache, and the copies across machines stay within a shared 512 MiB budget and are trimmed and removed at shutdown instead of filling the temp dir. Thanks to [@followcat](https://github.com/followcat) (#1086).
- **Unviewed agents no longer read their conversation database.** A card's preview for an Antigravity, Devin or Hermes pane keeps the screen's last line until a client shows that pane: its conversation is no longer queried or copied for every poll, which is what loaded a remote machine's CPU and tailnet. A machine's process table is also read once and reused for 10 s across its panes instead of once per lookup. Thanks to [@followcat](https://github.com/followcat) (#1085).
- **Antigravity 1.5.14's screens.** Its unnumbered `>` pickers (workspace trust, permissions) are read as a question only with their keyboard legend, and the `>` input field, a markdown blockquote or a frame caught mid-repaint no longer open the interactive sheet over Chat; the live braille status line, a running background command and the narrower footers keep the pane at *Working* or at its field. A subagent's open database also no longer hides the conversation whose presence lock the process holds. Thanks to [@followcat](https://github.com/followcat) (#1087).
- **A large Antigravity or Hermes conversation opens on a slow link.** Its first read, and each older page, copies a snapshot that can be tens of megabytes; the 8-second deadline that frees a black-holed poll aborted it and Chat showed "The conversation took too long to load. Retry." Those cold reads now get 30 seconds, while incremental polls and Claude, Codex or omp conversations keep 8. Thanks to [@followcat](https://github.com/followcat) (#1089).
- **Hermes Agent's multimodal messages show again.** `node:sqlite` stopped a TEXT value at its first NUL byte before Node 24.19, so a message carrying an image (`\x00json:…`) read as empty and the conversation lost it; the content column is now read as bytes and decoded, and the session family query uses plain `?` parameters that older `node:sqlite` releases bind too. Thanks to [@followcat](https://github.com/followcat) (#1088).
- **A worker cannot end its step with uncommitted changes.** The `done` label is refused while a tracked file has uncommitted changes in its worktree (`git status --porcelain --untracked-files=no`: a stray untracked file never blocks); the worker is told to commit its work and run the done command again. The engine's read of the end signal now cuts its sections at a separator drawn at random for each read, so no line of a report or verdict file (nor the trimmed status section) can shift them. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1065).
- **Antigravity's resize clear keeps the scrollback.** Antigravity `agy` answers a SIGWINCH with `ESC[2J ESC[3J ESC[H`, which erased the saved lines the terminal had already received. In an agy pane the current screen now moves into the scrollback before the erase and the saved lines stay; every other program, including a shell's `clear` outside agy, keeps xterm's stock behavior. When watching another screen's size, an agy screen erase also brings a scrolled-back viewport back to the cursor's row instead of leaving it over blanked rows or older scrollback. Trade-off: a shell's `clear` inside an agy pane keeps its earlier lines too ([Terminal](docs/terminal.md)). Thanks to [@followcat](https://github.com/followcat) (#1052).
- **An incident says offline, not unknown, when the machine is unreachable.** A "terminal not found" on a remote machine whose connection wherdr's own check had already lost was classed unknown while herdr-core's list still said connected. It is now offline, with the failed check as evidence. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1069).
- **The files watcher counts only the task's own commits.** After a task merged its staging branch (or any branch other than its base), the files that merge brought in were logged as "changed files beyond the declared ones". The watcher now reads the task's own commits from its start (first parent, merges left out) plus uncommitted and new files. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1068).
- **A finding the worker contests reaches the reviewer.** A line `Contested: <finding id>` (several ids separated by commas) in the worker's report is now kept as a dispute: the reviewer of the next round is told which findings the agent contests, and a finding contested and sent back again goes to *Your turn* as an arbitration instead of another send-back. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1059).
- **A step's "Check … over 3h" clears when its agent is working.** The timeout only went when the engine had seen the agent idle first, so an agent you wrote to directly, or one the coordinator moved on, left the item in Tasks to review with only *Ask the agent to fix it*. The engine now takes the timeout out of Your turn, and starts the step's time limit again, as soon as it sees the agent working. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1054).
- **Opening the phone keyboard no longer shakes the terminal.** The keyboard's slide animation reported a new viewport height every frame, and each one resized the pane — a burst of SIGWINCHes and a visible re-scroll of every row. A rows-only change while the keyboard is open no longer resizes the pane at all while shifting the cursor row into view (switching to *Type in terminal* fits immediately), other viewport moves settle to one fit, and an event reporting the geometry already applied (the idle viewport scroll iOS fires while nothing moves) no longer restyles the tree nor stretches that settle window. A shift measured before the terminal has a real height is skipped and settled on the frame, so a covered pane no longer goes blank. Thanks to [@followcat](https://github.com/followcat) (#1001).
- **Composer under the terminal no longer takes terminal control.** Tapping or typing in the message field while the terminal view is shown no longer resizes the pane to this screen; only actions in the terminal itself (*Fit to this screen*, typed text, a key-bar key) or using the message field from the conversation view take control ([Terminal](docs/terminal.md)). Thanks to [@followcat](https://github.com/followcat) (#1053).
- **A grid too large for WebGL keeps its text.** On a high-density phone a 200×120 pane asks for a WebGL canvas the browser cannot give a full drawing buffer (Chrome clamped 5600×7680 to 4918×6745), and the add-on drew nothing: the terminal was blank at open. Such a grid is now drawn by xterm's DOM renderer, and WebGL comes back once **Fit to this screen** shrinks the grid under the safe size. Thanks to [@followcat](https://github.com/followcat) (#1051).
- **Garbled glyphs after a resize or the keyboard.** With the WebGL renderer, a resize (a divider drag included) or the phone keyboard opening or closing could leave noise in the terminal's glyph atlas — garbled or blank glyphs — on some mobile GPUs (seen on an OPPO Find X8 Ultra, Android Chrome). The atlas and the viewport are now rebuilt once after the resizes settle (a drag gives one repaint) and once after the keyboard opens or closes. Thanks to [@followcat](https://github.com/followcat) (#1050).
- **Sideways scroll in a menu sheet.** A label that is one unbreakable string (a tab name, a path) wraps like a description now, instead of pushing its row past the sheet's edge and scrolling the whole list off to the left. Thanks to [@followcat](https://github.com/followcat) (#995).
- **Tabs of this space.** A tab's terminal title shows under its label in the sheet's rows only when it differs from the label: a repeated title made every row look like a duplicated entry, worse on a phone where long labels also wrapped. Thanks to [@followcat](https://github.com/followcat) (#995).
- **Typing keeps the conversation at its end.** Every keystroke in the message field ran the field's resize pass, which collapses the field to one row and reads its height back; the browser chopped the conversation's scroll position while the field was down, and nothing moved it back — one letter of a pinyin candidate and the view sat above the end. A scroll event with no gesture behind it (wheel, touch, key, pointer on the conversation) is now undone at once — scroll events dispatch before paint, so the undo is never seen — while the jumps that leave the end on purpose (a quoted message's original, a search hit, an unanswered question) release the following themselves first. Where the browser sizes the field to its content itself (field-sizing, Chrome 123+), the JS pass is off and the CSS property does the work. Thanks to [@followcat](https://github.com/followcat) (#1006).
- **Credentials in workspace, tab and pane names are masked.** A workspace or terminal launched from a URL carrying `user:password@` (a proxy, an ssh target) showed the secret in the machine list, the tab bar and the pane title — it now masks `user:password@` as `…@` everywhere. Thanks to [@followcat](https://github.com/followcat) (#999).
- **An omp conversation is found from its terminal's tty, and shows a second after omp wrote it.** omp names the session file of a terminal in `~/.omp/agent/terminal-sessions/<tty>`: wherdr reads it first (the tty of the omp process), so the pane shows the conversation of the omp that owns the terminal, whatever else runs in the same folder; without it the newest session of omp's folder for the terminal's folder still answers. omp creates its file with its first reply, so a missing one is looked for again every second (8 s for other agents) instead of leaving "No conversation for this agent yet." for ten seconds. A tty's file stays the previous omp's until the new omp rewrites it: one older than the terminal is ignored, unless omp was started with `-c`/`--continue`, `-r`/`--resume`, `--restore` or `--session`. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1029).
- **omp's new form-style question is a card in the conversation.** From omp 19.1 the `ask` tool takes one HTML `<form>` and draws it as a box without rules (the question, the options of the field it is on, *Other: type your own*, *Submit*), which the question card did not recognise: the question showed in the terminal only. The card now reads that box (radios, checkboxes, a text field, the *Other* row, the *Submit* step with the answers given) in the unicode, Nerd Font and ASCII symbol sets, and the pending `ask` call's form from the conversation. Choosing an option sends the keys to it; *Other* and a text field are typed where the cursor stands, then confirmed. omp's older box (`questions`, with tabs) still works. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1057).
- **A new project started on omp keeps omp.** In New › Project, picking omp as the coordinator still started it on Claude, because saving the project reset the agent choice before the start read it. The coordinator now starts with the agent you picked, and it becomes the project's default, so a restart keeps it too. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1044).
- **A step that lands or checks a branch no longer dead-ends when no working branch is set.** `git.land`, `github.pr` and `git.verify-merged` with no branch in the step and no working branch on the project now use the repository's default branch (origin's, else `main` or `master`). When none can be found, the refusal that points at the project's Settings is a "Try again" for the user or the coordinator, never handed to the worker's fix (which cannot change a setting). Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1060).
- **`npm run typecheck` checks `.vue` route blocks again.** `package.json` pinned `vue-router` `^4.5.0` while Nuxt 4.5 needs `^5.2.0`, so Vue's language plugin failed to load `vue-router/volar/sfc-route-blocks` (`ERR_PACKAGE_PATH_NOT_EXPORTED`) on every run and route blocks in `.vue` files went unchecked. The pin is now `^5.2.0`. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1043).
- **An executable path with arguments is a command.** Inline code such as `~/tools/update.sh 3.2.2` or `./script --flag` opened the path menu ("Not found in the agent's folder…") and could not be run; it now opens the command menu. A bare path stays a path. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1041).
- **A message sent just before leaving shows at once when you come back.** The device's copy of a conversation now keeps the agent's queue, so a message sent while the agent worked no longer went missing on return until the server answered (#1040).
- **Messages with photos or long text reach Claude.** A message Claude collapses into `[Pasted text #N +K lines]`, and one whose photo path Claude draws over two lines, is submitted, with no stray `\` reaching Claude and no *Not sent* (#988, #991).
- **Queued messages show in sending order**, whichever list (wherdr's or Claude's queue) holds them (#989).
- **A card note or a wake queued in Claude shows as its own row** above *Send now*, tagged like its conversation row and marked *sent when it finishes*, never as a lone *Send now* (#993).
- **A conversation never shows another pane's messages.** When a pane's identity changes (another session, agent, machine or a restart in the same pane), the conversation resets and drops the reads still in flight, while a `cd` inside the pane, a `/clear` or a compaction keeps your place and your search. Thanks to [@followcat](https://github.com/followcat) (#1047).
- **Remote reads are bounded and a remote home is checked.** A remote machine's `$HOME` must be a clean absolute path, so a timed-out partial answer can no longer point the Claude and Codex readers at another folder; a remote read has one deadline for all its chunks and a 60 MiB ceiling. Thanks to [@followcat](https://github.com/followcat) (#1046).
- **An idle server stays idle with many tasks.** The board's tasks are kept in memory and re-read only when a file changes: with 700 tasks, an idle server went from about 30 % CPU to a few percent (#985).
- **The step clock pauses while a task waits for your answer** to a question or permission, and runs again from the answer; a login problem keeps its clock running (#980).
- **mergeAfter holds every merge kind.** `git.land`, `bitbucket.merge` and `github.merge` outside the merge queue now wait while a task they merge after is not done (the card says *Merges once LED-4 is done*); a click is held and run as yours once it is, a stopped or abandoned upstream wakes the coordinator once, and *I merged it* before then is accepted with a warning in the task's log (#981).
- **A task whose start failed can be deleted or started again.** A start that failed before its worktree was made left the task with no way out (#1024).
- **A step button press leaves a line in the task's History.** A successful press (*Land*, for instance) logs who did it, the commit and the target, unless the step logged a line of its own such as the merge-order warning (#1022, #1026).
- **A project added without git becomes a repository once its folder is one** (#1037).
- **The sidebar shows a coordinator that never started**, with *Start*, and a refused start shows herdr-core's full reason on its row, with *Start* again (#1036).
- **Workspace features are added from the board and never started.** On a workspace, the board's form offers the feature type alone (no weight, After or Start now), a feature is never started, and one left waiting by a failed start goes back to to do. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1009).
- **The `ui show` and `ui open` cards line up with the conversation**: they take the message field's width instead of the whole pane's (#1095).
- **The example plugin builds after a clean install.** `npm run build:example-plugin` found no esbuild after `npm ci`; esbuild is now a pinned dev dependency (#1106).

### New

- **Private notifications.** A new switch in *Settings › Notifications* (off by default) makes every push one generic line, with nothing of the task or the conversation in it (#1102).
- **One palette for everything (⌘K / Ctrl+K).** The magnifier opens one search over conversations and their messages, tasks, projects, settings (a project's own included, opened highlighted on its sheet) and actions (#1015).
- **Named agents.** A name for a command (a wrapper script and its options) per machine, usable wherever a workflow names an agent; `task add --agent` and `--review-agent` (and `task edit`) choose the agent per task, named on the run's start line in History and in `autopilot show` (#986, #987).
- **Task types may start from another branch** (`start: develop`), for promotion workflows such as develop → uat → master; a branch missing on origin makes the task wait (#983).
- **Pace: a weekly quota chart per account.** *Settings › Agents › Pace* shows each account's usage since its weekly reset, the mode's target line (or the reserve limit) and now; a missing reading stays a gap (#1016).
- **Plugin widgets in the Home and agent headers: `wherdr.mountHeaderAction` and the `header-actions` marker.** Both headers carry an empty, zero-width `[data-wherdr="header-actions"]` slot before the existing buttons; a plugin mounts a small widget into every slot at once with `wherdr.mountHeaderAction(render)` — no DOM queries, no observers — and wherdr calls the renderer's cleanup when a header goes away. The slot's populated width is measured and the header's own buttons fold into their menu first ([Plugins](docs/plugins.md#header-actions-wherdrmountheaderaction)). Thanks to [@followcat](https://github.com/followcat) (#1092).
- **Plugins can prepare a draft: `wherdr.draft.get/set/focus`.** `wherdr.draft.get()` reads the open conversation's draft (`null` when none is open), `wherdr.draft.set(text)` replaces it and `wherdr.draft.focus()` focuses the composer's field — never stealing the focus of an open window, and raising the iOS keyboard only inside a user gesture. Nothing is ever sent: no plugin call submits a draft or answers a prompt, the human stays the sender ([Plugins](docs/plugins.md#drafts-wherdrdraft)). Thanks to [@followcat](https://github.com/followcat) (#1091).
- **The plugin host owns what a plugin registers.** Every registration call (`wherdr.onNavigate`) returns an idempotent disposer, and when a plugin stops — its switch, an update, a removal, Community plugins turned off, or a failure — the host disposes everything it registered, whether `deactivate()` is missing, throws or rejects; a registration made after the stop never reaches the page, and a throw or a rejected promise in a host-invoked callback disables that plugin only ([Plugins](docs/plugins.md#lifecycle-and-failure-isolation)). Thanks to [@followcat](https://github.com/followcat) (#1090).
- **The `hello-header` example plugin.** A second installable example next to `hello-mic`: a button in the Home and agent headers. It is disabled on Home, where no conversation is open; in a conversation it inserts a prompt template into the draft and focuses the composer, never sending. It demonstrates `mountHeaderAction`, `onNavigate`, `draft.insert`/`draft.focus` and cleanup in `deactivate()` — using only the public API ([Plugins](docs/plugins.md#build-and-install-a-plugin-step-by-step)). Thanks to [@followcat](https://github.com/followcat) (#1093).
- **Tickable checklists in an agent's reply.** The `- [ ]` / `- [x]` items of an agent's message are checkboxes in the conversation (nested, inside accordions too; on a phone, a tap on the item's words ticks it). Ticking sends nothing and never wakes the agent; ticks are kept on the server per conversation and message, so they survive a reload and follow you across devices. A chip above the message field (*2 ticked items will be sent*, with a × to drop it) shows what the next message carries: wherdr appends a compact `Checklist from your 10:39 message:` block to it with the items you changed (never one the agent ticked itself), then counts it as sent. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1084).
- **Snooze or dismiss an item of Tasks to review.** Each item has a clock (*1 hour*, *4 hours*, *Until tomorrow*) and an eye (*Dismiss*). A snoozed item comes back when its time ends, if it still waits for you, or sooner when something new happens on the task; a dismissed one stays away until something new happens on the task (a new step, a new question, a new timeout). Both act only on the entry, never on the task, its step or its agent. They are kept on the server, so every device follows, and Home's card and the board's *To review* leave them out of their counts; *N hidden · Show* brings them back. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1056).
- **Copy on select.** Selecting text with the mouse in a conversation (messages, code blocks) or in the terminal copies it to the clipboard at once and shows *Copied*, as terminals do. Never while selecting in the message field or another text field. New switch in *Settings › Conversation › Display › Copy on select*: on by default on a computer (mouse or trackpad), off on a phone; it follows you on every device. With it off, the terminal copies with `⌘C` / `Ctrl+Shift+C` only. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1082).
- **`/` at the start of a message to omp or Claude Code lists the commands and skills that agent has.** Type `/` (or pick `/` in **+**) and a list opens above the field, narrowing as you type: `/ret` finds `skill:retro` by a word of its name or by its description, so a skill is found without knowing what it is called. `↑` `↓` move, `Tab` or `Enter` complete the highlighted one (`Enter` still sends a command typed in full), `Esc` closes it, and a tap picks on a phone. The list is asked of the agent itself, with no model call (omp's `--mode rpc` `get_available_commands`, Claude Code's stream-json `initialize`), on the pane's own machine and in its folder, so it holds that machine's user, project and plugin skills; it is cached for a minute. Claude Code is started without your hooks and MCP servers, omp without its extensions and hooks (it cannot leave MCP servers out), both agents with DISABLE_AUTOUPDATER=1. Other agents keep the plain field. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1038).
- **The `/` list of omp and Claude Code also offers their screen-only commands.** Neither agent reports what it keeps to its own screen, so a short list kept by hand (omp: `/clear`, `/new`, `/resume`, `/restart`, `/settings`, `/help`, `/exit`…; Claude Code: `/clear`, `/resume`, `/permissions`, `/help`, `/config`, `/rewind`, `/exit`…) follows the agent's own list. Where the agent lists the same command itself, its entry (and description) is the one shown. The installed program is not read for these names (#1027). Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1039).
- **A worker that needs a person can say so, and you get a push.** A worker that cannot go on without you (a login, passkey, 2FA, payment, an admin's approval) runs `hc label "$HC_TERMINAL_ID" "wherdr.report=needs-human: <kind> <url>"`. You get a notification straight away with a link to the task, again after 5 and 15 minutes if it is still open, and the task shows in its own **Needs you now** list on Home and first in Tasks to review. The worker clears it with `needs-human: clear`; a done or stopped task clears it too, as does the worker's `done` or its step changing. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1010).
- **A send-back lists the minor findings of the same verdict.** A failing review used to drop everything below major; the worker never heard of it and it came back later as a red check. The send-back now ends with *For later (minor), not blocking:* and those findings, which the worker may fix but need not. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1067).
- **Send back with a note on every step that waits for you.** The task sheet's To do and Tasks to review offered *Send back* only on a merge with screenshots; a step such as *It works* or *Approve design* had its approve button alone, so your feedback could not reach the task. Each step that waits for you now has the note field and *Send back*, through the same path as the coordinator's `wherdr pm step back`: the approval drops, the worker gets your note, the task leaves Tasks to review until its next review. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1033).
- **Restart with… the agent a coordinator or Alfred already runs resumes its conversation.** Picking the same agent no longer starts a new conversation: Claude, Codex and omp take up the last one (Alfred on omp too), with the same model. Another agent starts a new conversation as before. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1032).
- **Qwen3-ASR 0.6B on-device dictation (WebGPU, opt-in).** Browsers with WebGPU and `shader-f16` offer **Qwen3-ASR 0.6B** (889 MB, 16 languages, pane terms as context) under *Settings › Conversation › Dictation › On this device*, never as the default or fallback ([Dictation](docs/dictation.md)). Thanks to [@followcat](https://github.com/followcat) (#1035).
- **omp takes a role alias as its model.** `prefs.model`, `reviewModel` and `reviewFallbackModel` accept an omp role alias of its own config (`@standard`, `@plan:high`) when the agent is omp, so a workflow follows the user's role setup instead of a pinned model id. Other agents still need a model name. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1030).
- **A missing omp browser relay is a machine problem.** A task whose workflow sets `prefs.browser` to `"relay"` now checks, before it starts, that the relay's native host is registered in Chrome, Chromium or Brave. When it is not (an omp update can unregister it), the start is refused with "browser relay: …" like any other machine readiness failure, instead of the agent asking whether the relay is on. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1011).
- **Command Code conversations (Linux).** A `cmd` terminal shows its Command Code icon and name, and on Linux its conversation opens on the transcript the pane's process proves under `~/.commandcode/projects` — messages, tool calls with results that reach the file later, inline images, model and search — locally or on another Linux machine, with bounded reads and generation-checked pages ([herdr-core › Conversations](docs/core.md#conversations)). Command Code conversations are Linux-only for now. Thanks to [@followcat](https://github.com/followcat) (#1005, #1045, #1048).
- **The task id pill in a task's conversation opens the task's actions.** Tap the task id at the top left of a task agent's session: a small menu shows where the task stands (state and step), the button of the step that waits for you (the same request as the task sheet's own button, its refusal said under it) only when the task waits that way, and *Open the task* (its sheet). You can act on a task without leaving the session. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1058).
- **Run a command from a conversation outside the agent.** A command in an agent's reply gains *Run in split right*, *Run in split down* (a new shell pane beside the conversation) and, in a browser on the agent's own computer, *Run in my terminal* (the default terminal app). Each asks you to confirm, runs the command in the agent's folder and stays open when it ends. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1041).
- **Open a folder from a conversation in your terminal.** The menu of a folder path an agent writes (`~/project/`) gains *Open in split right* and *Open in split down* (a shell in that folder beside the conversation, from any device) and, in a browser on the same computer as the agent: it opens the computer's default terminal app (`xdg-terminal-exec` or `$TERMINAL` on Linux, the default terminal on macOS) outside wherdr, with your shell in that folder; *Open in file manager* shows the folder in the desktop's file manager (`xdg-open`, `open` on macOS). A phone, a remote browser and an agent on another machine do not get it. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1041).

### Improved

- **Phone: no Stop under the finger, Enable notifications first.** Right after *Send*, the button stays an inert *Send* for 1.5 s before it can turn into *Stop*, so a second tap never stops the agent; *Terminal keys* is also in the conversation's **⋯** menu; and in *Settings › Notifications*, a device without a subscription shows its card first, with one *Enable notifications* button (#1103).
- **A workflow change to per-program models reads in plain words.** The card lists one line per program (*If the task runs Codex: gpt-5*) instead of raw JSON, marks the worker step as changed, and the step names its default model and each per-program model; a removed task type shows the agents it had (#1104).
- **Workflow proposals are titled by what they do**: *New task type(s)*, *Task type(s) removed*, *First workflow* or *Workflow change* (#984).
- **Attachments as tiles.** In the message field, each photo, file and pasted text is a square tile (preview, extension badge, name, size or line count, remove cross, upload state); a failed upload stays visible with its reason until removed, and *Send* waits for an upload. Sent messages show the same tiles on their own row above the bubble, and a tap on pasted text opens it with *Copy* (#1003, #1012).
- **No typewriter for a reply that was already there** when you open a conversation, and a brief *New* divider above the replies this device never showed (#1002).
- **Open a released agent without a model turn.** *Open the agent* asks in a dialog, then resumes its conversation without sending anything, Codex workers included (#994).
- **The task sheet's header shows what matters first**: the waiting step's button, the PR state on its badge and the total time (step times are in History); *Stop* only while the agent holding the step runs, and the secondary actions in a menu (#992).
- **Task History as a timeline**: when, who and what, with a mark by kind (#1013).
- **Every titled sheet has its close cross**, the task sheet included; a project sheet's options menu sits just before it (#1023, #1034).
- **Sheets drag like drawers on a phone.** A sheet follows the finger from its handle, its header or its content scrolled to the top, then closes or springs back (a sheet with unsaved changes springs back); on a computer it is a dialog that keeps and returns the focus (#1018).
- **Split terminals resize from the keyboard too.** Dragging a divider previews and writes once on release; the arrow keys move a focused divider by 5 %, a double-click sets it back to 50/50, each side keeps at least 15 %, and the live terminals are never remounted (#1019).
- **Short choices in Settings are segmented buttons.** Theme, quotas, content width, Pace mode, notification level, filters and the other two-to-four-option choices (in Settings and a project's sheet) are one row of segments with the chosen option's description under it; a list past four options stays a select (#1014).
- **The folder picker and an agent's Files are a tree.** Folders load when opened, Git marks and type icons show, long lists stay fast, rows are finger-sized on a phone; Files opens on the agent's folder, with the preview beside it on a wide panel (#1020).
- **A shown file reads like a clean document.** In the side panel and the file window: one compact header (name, folder and size, controls), the text full width at a readable line length, no glyph on inline code, and a remote read that herdr-core fails once is tried again before *Machine unreachable* (#1025).
- **The *Shown by the agent* panel is resizable**, `ui show file` reads its project's task folders, and coordinators give full paths (#990).
- **A large HTML file says why it does not run as a page.** Over 256 KB, an `.html` file shown by an agent or opened in Files shows its start as text with that reason next to its download button, and the agents' `ui show file` instructions name the limit (#1096).
- **A project's sheet lists only the projects its coordinator may reach**, each with *Read* or *Act* and a remove button; *Add* opens a picker (#982).
- **Agents know the chat card limits.** Coordinators' and task agents' instructions state the limits of `wherdr` blocks, the same numbers the chat's parser uses (#1042).
- **Nuxt UI 4.13.** The interface moved to `@nuxt/ui` 4.13, and its loading placeholders are built from its skeletons with the same look and timing, announced once to screen readers (#1003, #1017).
- **Alfred's instructions are a quarter of their size.** The `AGENTS.md` wherdr writes in Alfred's home is loaded into every conversation, and at 48 KB it crowded out your own global instructions (being terse, for instance). It is now about 12 KB: the command lists are `wherdr alfred help` and `wherdr pm help` (the advice on a project's machines and workflow moved into their descriptions), the in-app addresses are listed in [Conversation](docs/conversation.md), and which tool to show what with, with an example of each, is [Showing instead of telling](docs/alfred.md#showing-instead-of-telling). What Alfred must have at hand stays in the file: its home, how it starts, what it may and never does (show, then do; `--propose`; wakes; credentials), and how to answer about wherdr. A coordinator's own instructions are unchanged. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1028).
- **A coordinator can defer a started task.** `wherdr pm task edit <task> --after <task>` now works on a task stopped at its worker's step: it is parked behind those tasks, leaves Tasks to review, and goes on in the same conversation once they are done. The coordinator's role text and `task stop`'s help now say that a stop lands in Tasks to review, and that "do X after Y" is an `--after`. Thanks to [@simonsmallchua](https://github.com/simonsmallchua) (#1064).

## [3.2.2] — 2026-11-19

wherdr 3.2.2 brings back *Open in editor* on v3 (Mod+Alt+O) and fixes omp: its conversations open from herdr-core terminals, its status shows with an extension's status line, an omp coordinator keeps coordinating, and a project's default workflow runs on its coordinator's agent. Release notes: [docs/release-notes-3.2.2.md](docs/release-notes-3.2.2.md).

### New

- **Open in editor is back on v3.** Mod+Alt+O, or *Open in editor* in an agent's **…** menu, opens the agent's folder in the default editor of the Mac it runs on (this computer or another machine). Only a folder under that machine's home opens (#976).

### Fixed

- **omp conversations.** The conversation of an omp agent in a herdr-core terminal opens again: wherdr finds its session in omp's session folder for the terminal's folder, and reads sessions that start with omp's title line. Thanks to [@SunnySydeUp](https://github.com/SunnySydeUp) (#973).
- **An omp coordinator keeps coordinating.** omp keeps some writing tools whatever the tool list, so a project coordinator on omp sometimes followed a pasted command and did a task's work itself; its system prompt now gives it the coordinator's role: add and start tasks, never do the work in its own conversation. A coordinator already running gets it once restarted. Thanks to [@SunnySydeUp](https://github.com/SunnySydeUp) (#973).
- **omp status with an extension's status line.** When an omp extension adds a status line under omp's footer, the conversation view still reads the footer: the context gauge, quota meters and model show again. Thanks to [@SunnySydeUp](https://github.com/SunnySydeUp) (#974).
- **Default project workflow.** Until a workflow is accepted, an omp coordinator's tasks run on omp with its model (a reviewer of the same model), and a workspace member without its own workflow takes its workspace coordinator's agent; Claude, Codex and no coordinator keep the Claude default; an accepted workflow keeps its own agents. Thanks to [@SunnySydeUp](https://github.com/SunnySydeUp) (#975).

## [3.2.1] — 2026-11-19

wherdr 3.2.1 brings back the split terminal on v3 and fixes scrolling in an agent's Terminal view, now smooth on a fast scroll of Claude's fullscreen view; it also brings a clearer Autopilot window, questions and choices cards that stay answerable, *N shell running in the background*, Claude's activity verb back in the status line, 12 project colors with dashed members' badges, a workspace coordinator that can finish its members' steps, and three batches of minor fixes from bug hunts. Release notes: [docs/release-notes-3.2.1.md](docs/release-notes-3.2.1.md).

### New

- **The split terminal is back on v3.** A pane's **…** menu offers *Split right*, *Split down* (a shell in the same folder, in the same tab) and *Split with agent…* (the New agent sheet on that machine and folder, the agent to the right). On a computer, Mod+Alt+S splits right and Mod+Alt+Shift+S down, from the terminal too; drag a divider to resize, double-click for 50/50. The layout is wherdr's own, synced to every device; herdr-app keeps its own ([Terminal](docs/terminal.md)).
- **12 project colors.** Cyan, lime, indigo and magenta join the palette. A new workspace member gets the color least used among its workspace's members (ties: palette order); a top-level project keeps its rule and existing colors never change. A member's badge has a dashed border wherever its key or task id shows; workspaces and top-level projects keep the solid one ([Workspaces](docs/workspaces.md)).

### Improved

- **Smooth fast scrolling of Claude's fullscreen view.** Wheel reports to a program that tracks the mouse are paced on its repaints, capped at a page, and matched to Claude's own acceleration, so a fast trackpad flick moves about as far as the gesture instead of jumping thousands of rows to the top. Slow scrolling still moves one row at a time ([Terminal](docs/terminal.md)).
- **Autopilot window.** The autopilot's switch and state sit above the *Settings* and *Activity* tabs, so it can be turned on from either; *Run now* reads *Wake now* and says what it does; *Every* says that empty means no timed wake (only the checked events) and that a timed wake is skipped while nothing is new; the goal is marked optional ([Autopilot](docs/project-management.md#autopilot)).
- **N shell running in the background.** When Claude's turn is over but a shell it started still runs, the status line says *1 shell running in the background* with a still dot, instead of *Claude is working…*, and the composer stays at rest ([Conversation](docs/conversation.md)).
- **Claude's activity verb and omp's step are back.** A working conversation's status line shows Claude's own verb (*Orbiting…*) and omp's running step again, instead of *Claude is working…* ([Conversation](docs/conversation.md)).
- **The workspace coordinator on its members' tasks.** It may end, hold or send back a step, decide after send-backs, merge and propose automations on a member's task, under the same rules as on the workspace's own; a member's own workflow stays yours ([Workspaces](docs/workspaces.md#the-workspaces-coordinator)).
- **Plugins.** An update clears a plugin's earlier failure and reloads its relative imports too; an install refuses a fork's commit served under the parent repository's name, reads files in chunks up to the size cap, and restores or sweeps what a crash left ([Plugins](docs/plugins.md)).
- **Installer and updates.** A re-run of the installer keeps the release tag `update.sh` chose instead of moving back to the tip of `v3`; with auto-deploy, `update.sh <version>` installs the latest prebuilt build instead of failing; [Update with an agent](docs/update-with-an-agent.md) runs `update.sh` in the background.
- **Notes.** A web badge (a PR) opens in a new tab, `notes edit --if-updated <iso>` refuses an edit over a newer version, and a network blip no longer reads as a missing file.

### Fixed

- **Scrolling in the Terminal view.** The wheel and touch scroll Claude Code's fullscreen view (and any program that tracks the mouse) again: they send mouse wheel reports at the pointer, as the legacy server did; other programs keep the local scrollback ([Terminal](docs/terminal.md)).
- **Questions and choices cards stay answerable.** A card stays live until you answer it, even after the agent wrote another message below it (a wake, a report); once answered it shows your reply, locked ([Conversation](docs/conversation.md)).
- **Home tabs and workspace members.** A member's tasks (in Tasks to review too) show only on its workspace's tabs, and a member task's badge takes the member's key and color ([Home](docs/home.md)).
- **Home on the phone** scrolls to the bottom under the floating *+ New*, with no blank band reserved under the list.
- **Message sending.** An unreadable Claude field (a paste in progress, a lost connection) is never typed over; a held message whose herdr-core connection dropped is never typed again; a message ending with `\` is matched; a *Not sent* message still in Claude's field shows once; the server's send, photo fallback included, answers within the app's 120 s deadline.
- **Settings and stores.** Alfred's theme cards and recent folders are written in turn, never over an unreadable file; the pacing log never glues two lines; a notes write leaves no temp file; notification rules keep the last ones read, and notes commands refuse on an unreadable settings file.
- **Engine.** Run reconciliation keeps trying once a minute until herdr-core answers instead of giving up after 5 minutes; a failed resume of one task paused for room no longer stops the others; a wake whose coordinator is gone ends after an hour; a chained task refused by the autopilot's limits says why on its card; a cycle in `after`/`mergeAfter` is refused again on edit.
- **Workspaces, plans and context folders.** Alfred's `tell`, `last`, `coordinator open` and `project memory` resolve a member to its workspace's coordinator; a failed feature split removes the sub-tasks already written; a plan naming an existing member by its path resolves to it; setting a member's agents or worktree back to the workspace's leaves no override; context snapshots run no git hook and are removed only under their lock; plan retries and dead links are bounded.
- **Readers and security.** An Antigravity reader never removes a base still being acquired; `WHERDR_PM_DIR` is quoted; [SECURITY.md](SECURITY.md) notes that without a passkey a local POST to `/api/prompt` counts as your turn, and where Alfred's token lives.

## [3.2.0] — 2026-11-19

wherdr 3.2.0 brings plugins with a Community plugins switch and install from GitHub, omp as a task agent and coordinator, Antigravity CLI and Hermes Agent conversations, workspace context folders, skills and plan files, Tasks to review in place of the Decisions page, updates that roll back a build that does not answer, and security and reliability fixes from three bug hunts; it also ships everything prepared for 3.1.1, which was never released: workspace member settings, a workspace from New › Project, a command run when a task changes state, a commit message template, questions cards, and fixes to photo messages, message states, keep awake on a remote Mac and Devin conversations. Release notes: [docs/release-notes-3.2.0.md](docs/release-notes-3.2.0.md).

### New

- **Community plugins switch.** No wherdr plugin loads until *Settings › Plugins › Community plugins* is on. It is off by default, stored once for the server so every device agrees, and turning it on first warns that plugins run with full access: they can read your conversations, write to your agents and run commands on your machines (there is no sandbox and no permission). Turning it off stops running plugins on every open device; an install that already had plugins keeps them on ([Plugins](docs/plugins.md#community-plugins-switch)).
- **Install a plugin from GitHub.** *Settings › Plugins › Install from GitHub* takes `owner/repo[@ref]`, shows the manifest, the exact commit and the full-access warning, and writes nothing before *Install*. *Check for update* shows the new commit and installs only on *Update*; *Remove* deletes a plugin after a confirmation ([Install from GitHub](docs/plugins.md#install-from-github)).
- **omp as a worker, a reviewer and a project coordinator.** A task's `agent`, `reviewAgent` and `reviewFallbackAgent` may be `omp` (started as `omp --model <model> '<message>'`, not resumable, with no quota reading: only the task-count limits hold). A project's or workspace's coordinator may run on omp too, as an option that is never the default: it starts with a tool list without an edit tool, `ast_edit`, `eval`, `task`, `debug` and `lsp` (its shell can still write, as Claude's can), and its conversation can be resumed. With no explicit choice, the first offered Claude or Codex is the default, even when omp comes first in Settings › Agents; `wherdr alfred coordinator start --program omp` accepts it ([Projects](docs/project-management.md#worker-and-reviewer-agents), [Home](docs/home.md)). Thanks to [@SunnySydeUp](https://github.com/SunnySydeUp) (#917).
- **Antigravity CLI (`agy`) terminals** are recognized: their label, icon and live state. Thanks to [@followcat](https://github.com/followcat) (#830).
- **Antigravity CLI (`agy`) conversations** open on their saved transcript, locally or on another machine (Node 22.13 or later). Thanks to [@followcat](https://github.com/followcat) (#831, #832, #833).
- **Antigravity commands in the + menu.** An `agy` conversation's + menu offers `/compact`, `/clear`, `/context`, `/usage`, `/model` and `/diff`, as for Claude Code, Codex and omp. A command that opens a panel or the model picker shows the interactive terminal over the conversation; Esc there brings the message field back. Thanks to [@followcat](https://github.com/followcat).
- **Hermes Agent conversations.** A `hermes` terminal shows its name and icon, and its conversation opens on the session the pane shows, read-only from its profile's `state.db`, locally or on another machine. Built from Hermes' source and not yet tested with a real Hermes: feedback welcome on [#48](https://github.com/afloury/wherdr/issues/48) ([herdr-core › Conversations](docs/core.md#conversations)).
- **Read-only context folders for a task.** In a workspace, a task's worker and reviewer can read other members' code: set `context` (`all` or member keys) on a task type, or per task with `wherdr pm task add --context PAY,WEB` and `task edit --context`. The task's first start snapshots each member's base branch read-only (shared by the machine's tasks); its later starts and its reviewer keep those commits. Claude and omp get the folders with `--add-dir`, Codex already reads everywhere; the sweep removes unused snapshots ([Context folders](docs/workspaces.md#context-folders)). Thanks to [@SunnySydeUp](https://github.com/SunnySydeUp) (#918).
- **A feature's plan file is ticked as its sub-tasks finish.** A feature split can name a spec's `tasks.md` (`"plan"`) and, on each sub-task, the lines it covers (`"refs": ["T010", "T011"]`, or `task add --feature … --refs`). When a sub-task is done, wherdr ticks those lines itself on the workspace's machine (`- [x] T010 … (done: PA-1, 1a2b3c4, 2026-11-17)`) and, in a git root, commits that file only, with your commit message template and no git hook; it writes nothing over local changes, in a detached HEAD, during a merge or rebase, on another branch than the root's base, or in a file of another repository (a member's clone), and says why in the task's log, in a notification to you and in a wake to the coordinator (a lock or a rebase under way is retried for up to an hour first). `feature split --from <path>` reads the plan from a file under the root (a path or link out of it is refused), and `feature close` lists the lines still unticked and refuses until `--anyway` ([Workspaces](docs/workspaces.md#plan-lines)). Thanks to [@SunnySydeUp](https://github.com/SunnySydeUp) (#919).
- **Workspace skills.** Skills in the workspace root's `.claude/skills` reach the worker and reviewer of every member task (Claude and omp): each one is linked into the task's worktree, ignored by git, and the member's own skill of the same name wins. The workspace's General tab offers *Default* or *None* ([Workspace skills](docs/workspaces.md#workspace-skills)).
- **A command when a task changes state.** *On state change* in a project's General tab runs a shell command on the project's home machine when a task starts, waits for you, is done or fails, for example to sync a tracker; the task's facts come as `WHERDR_TASK_*` environment variables, and a workspace shares it with its members ([Project management](docs/project-management.md#general)).
- **Commit message template.** *Commit message* (`{tag}: {title}`…) sets the title of squash merges and of `git.land`'s merge commit, shared by a workspace like the branch name.
- **Several questions in one card.** An agent's `questions` card asks up to 8 questions at once, and one *Send* answers them all in one message, in the chat and in Tasks to review ([Conversation](docs/conversation.md)).
- **A worker can wait on another task.** A worker that reports *blocked on* a task or a repository parks without stalling and continues in the same conversation once that is done; a cycle goes to you as a decision ([Workspaces](docs/workspaces.md)).
- **A task paused for room.** A coordinator can pause a started task until its machine has room: it stays out of your lists, and the engine resumes it in the same conversation, with *Resume now* and *Stop* on its sheet ([A task paused for room](docs/project-management.md#a-task-paused-for-room)).
- **A workspace from New › Project.** A *Project | Workspace* switch creates either one, with a *Browse* button beside each machine's root folder; a workspace root may itself be a git repository, adopted as a member with `repo adopt .`.
- **Themes from Alfred and as JSON.** Ask Alfred for a theme and it proposes one as a card with a preview and a contrast check (*Apply*, *Edit in editor*, *Cancel*); the theme editor previews a small version of the whole app and gets a *JSON* tab.
- **`wherdr pm docs`** lets coordinators read the running wherdr's docs from any machine.

### Improved

- **Member settings name their source.** Each shared setting of a workspace member says *From <workspace>* or *Own value · Use <workspace>'s*, and is overridden or reset one field at a time; the Workflow tab says whether the member follows the workspace's workflow.
- **Workspace settings reach members.** The workspace's working branch, branch name, placement, archive delay and delete-branch reach its members; a General-tab save never copies the workflow, and a member with its own workflow can follow the workspace's again.
- **Sidebar workspace row.** Each member shows its own counts, and *n waiting for you* opens the waiting task.
- **Settings › Projects.** *Add project*, *Add workspace* and *Open the board* above the list; a tab filter like the sidebar's and a search; Workspaces and Projects sections with members folded under their workspace, in compact rows. *Set up a project* is gone: *Add project* opens New › Project, where *Existing projects* becomes *Restart a coordinator*, folded.
- **No template library in the interface.** Coordinators and Alfred write workflows; *Manage templates*, *Save as template* and *Start from a template* are gone (saved templates stay on disk).
- **Coordinator header menu.** A coordinator's conversation header offers *Open the board*, *Project* (or *Workspace*) *settings* and *Autopilot*, like its sidebar row.
- **Loaders on every send.** Every send button of Tasks to review loads from the click until the server answers, and keep awake spins from the tap.
- **A refused action offers the right button**: *Try again*, with the reason, for herdr-core or network failures; *Ask the agent to fix it* only for code problems.
- **File paths in a chat.** A relative path resolves against the agent's folder, its repository or worktree and the notes, and shows the absolute path; a path found nowhere is no dead link.
- **Quotas.** A stale *Limit reached* shows as unknown (*may have reset*), is refreshed through Codex's read-only limits read, and no longer blocks pacing by itself.
- **Protected files.** The file browser also protects agents' credentials, `~/.config/gh`, a v2 data folder next to v3 and herdr-core's state (but its uploads) ([Security](docs/security.md)).
- **Notes** render `---` separators, and blank lines, separators and headings no longer count toward the 12 lines.
- **Windows host (experimental).** `npm start` runs on every OS, the inherited PATH is kept (reported in [#870](https://github.com/afloury/wherdr/issues/870)), and remote conversations are found from a Windows host ([On Windows](docs/installation.md#on-windows-experimental)).
- **Updates** install the release tag: `update.sh <version>`, never `git pull` in the installer's checkout.
- **Updates roll back on their own.** When the new build does not answer with its version, or its restart fails, `update.sh` puts the previous build back, restarts and says so; Alfred may run `update.sh` during an update. A checkout of your own (and every macOS install) builds with `npm run build:aside`, which swaps the new build in only once built ([Installation](docs/installation.md)).
- **Tasks to review replaces the Decisions page.** The board's *To review* button and `#/decisions` links open Tasks to review; a spec-change pass or a cycle decision is in the task's log, the coordinator's message and the push you get.
- **Removing a project is refused while it has open tasks**, and a workspace while it has members, with why. A task chained after a task whose project is gone waits for you, its card saying so ([Project management](docs/project-management.md)).

### Fixed

- **Security: changes only on your own turn.** Alfred and coordinators apply a change (`--apply`, project guards, merges, user-only steps) only in a turn that comes from your own message; a wake, a card's click, `wherdr alfred tell` or a replayed message never counts as yours ([Alfred](docs/alfred.md)).
- **Plugin updates keep the switch.** *Update* on a plugin installs the new commit without turning *Community plugins* on behind the full-access warning ([Plugins](docs/plugins.md)).
- **An unreadable file is never taken as empty.** When a settings or store file cannot be read, Community plugins stay off, synced settings keep each device's copy, files shown from conversations stay limited to the home folder, and machine memory, account names, pacing policies and push subscriptions are not overwritten.
- **Done tasks' worktrees are removed.** A squash-merged task's worktree and local branch were kept forever; they are now removed (uncommitted changes or commits after the merge still keep them), and each removal logs the size freed. Big worktrees get a long enough timeout, a half-removed one is finished, and a context snapshot with symlinks is reused instead of rebuilt.
- **Engine.** A start herdr-core never confirmed no longer stays *starting*: its terminal is adopted or the agent started again. A parked task takes no autopilot slot, a task paused for room whose worker fails for another reason waits with the real reason after three tries, and one project's failing starts no longer stop the others'.
- **Held Codex messages** survive a restart and are never typed twice; a first message whose send timed out is marked not delivered (*Send again*) instead of being sent again.
- **Workspace members** inherit the workspace's worktree setup, agents and machines wherever the workspace keeps them.
- **Enter in an input method.** Enter that confirms an IME candidate (Japanese, Chinese, Korean…, including on Safari) never sends the message or submits a card, a search or a filter.
- **Messages between terminals.** herdr-core's `<hc from=…>` wrapper is removed whatever its other attributes.
- **Status card RAM.** A machine's status card shows its RAM instead of *0.0 GB*.
- **Service worker cache.** The build-version check is never cached, so the cache stops growing.
- **omp notifications.** A push notification from an omp terminal names it *OMP*, as the rest of the interface does, instead of *Omp*.
- **`feature split < plan.json` reaches the server from a coordinator's folder.** The folder's `wherdr` script did not send its input for `feature split`, so the plan never arrived; it does now (not with `--from`).
- **A new Devin shows its conversation.** Devin 3000.12 runs a launcher as the terminal's program and its engine (`devin acp`) as a child, and the session lock names the engine, so a Devin started without `-r` (a fresh session) showed "No conversation for this agent yet". The lock of the launcher's direct Devin child now counts; a Devin started further down, from the engine's shell, keeps its own session. Thanks to [@followcat](https://github.com/followcat) for the fix (#878, #895).
- **An idle Devin keeps its conversation.** Devin's input field was recognized only when its footer showed the token quota, which real footers rarely do (model only, `· smart`, an edits hint, a footer cut short on a phone), so an idle Devin opened the interactive terminal over the conversation. The field is now recognized by its frame, whatever the footer says. A Devin screen caught mid-redraw also no longer opens the interactive terminal for a single read: it opens once two reads in a row agree (other agents are unchanged). Thanks to [@followcat](https://github.com/followcat) for the fix (#862).
- **Photo messages to Claude.** A photo reaches Claude as an image; a photo Claude keeps as its path is pasted once more, then sent, and never left stuck in its field; a multi-line message with a photo (which Claude collapses to *[Pasted text]*) is submitted within about 20 s, and its bubble keeps your text.
- **Message states.** A message reads *Sending…* with a loader until it is in the transcript, never *Read by the agent* before; *Not sent* shows only once the server gave up.
- **Chat order.** A message you send at the same moment as a wake shows as its own bubble instead of hiding in the folded wake row, and a running '!' command keeps its place in time.
- **Keep awake** works again on a remote Mac, and a failed read says *Could not reach <machine>* with the reason and *Try again*, instead of *Not available*.
- **Tasks.** A review round adds its section to the task's report instead of replacing the first one; a step's busy state in Tasks to review belongs to its own task; a coordinator's first messages survive a restart; a failed migration never stops the board; writes of wherdr's files are atomic.
- **Sheets.** Notes open beside a conversation no longer turn into a sheet when you leave for the board; a menu sheet opens above the sheet it comes from; the project sheet's hints no longer overlap its tab bar; a long custom theme name ends with an ellipsis.

## [3.1.0] — 2026-11-16

wherdr 3.1 adds workspaces (one coordinator for several repositories), lets Alfred pass your requests to the right project's coordinator and give briefs, and brings themes with Dark, Light and System modes, custom themes and keyboard shortcuts you can change. It also fixes several conversation and engine problems, including two that users reported. Release notes: [docs/release-notes-3.1.0.md](docs/release-notes-3.1.0.md).

### New

- **Workspaces.** One coordinator for several repositories: create one from Settings › Projects or with Alfred, see it as a row in the sidebar under its tab group, and follow a feature as one card on the board, with its sub-tasks, their order and what they wait for. The workspace's root `AGENTS.md` / `CLAUDE.md` reach every member task's worker and reviewer; each member inherits, ignores or replaces them. The workspace's coordinator sends code changes in member repositories through tasks instead of editing them ([Workspaces](docs/workspaces.md)).
- **Alfred routes your requests.** Ask Alfred for something in a project and it passes the request to that project's coordinator, then tells you which task it created ([Alfred](docs/alfred.md)).
- **Briefs from Alfred.** Alfred knows your home tab groups and the open tab, and gives a brief for this group, another one or all of them, and a daily brief: what merged, what waits for you, what is stuck.
- **Themes.** Each theme now has a dark and a light palette, and Settings › Appearance picks Dark, Light or System (which follows the device). The wherdr themes (without Neon Purple), the agent themes, Vesper, Gruvbox and Kanagawa stay; the separate light themes (Catppuccin Latte, omp Light) open as Titanium and omp in Light mode.
- **Custom themes.** *Create theme* starts from any theme, with a live preview and a contrast check; export a custom theme as JSON and import one, on every device.
- **Keyboard shortcuts you can change.** Settings › Shortcuts gives any shortcut new keys, refuses keys already in use, and resets one or all.
- **Pages and images shown by agents.** An HTML page an agent shows renders beside the conversation in a sandboxed frame, with *Preview* and *Source*; a shown image opens in the zoomable viewer.
- **A login incident instead of a permission per task.** An expired Claude or Codex login is one notice per machine and account on Home; once you log in again, the stuck agents restart and are told to continue where they stopped.
- **Browser demo and launch film.** A v3 browser demo with Alfred, coordinators, the board, Tasks to review and Notes, all with made-up data; the README animation and launch film are recorded from it.

### Improved

- **Folded routine checks** in a coordinator's conversation get a summary (merged, waits for you, quiet) and one readable line per wake.
- **'!' commands** run from a reply show at once as a live card with a *Running* line, and every '!' block gets *Run*.
- **Project sheet saves by itself.** Every field saves after typing or on leaving it, with a discreet *Saved*; no Save button.
- **Settings.** Section names in the side panel when it has room, an icon rail otherwise; previews fold under *Show me*; *Add machine* opens a sheet with a confirmation.
- **Tasks to review filter** shows how many tasks wait under each group and project.
- **Task agents stay while you talk to them.** An agent you are writing to is kept 30 minutes after your last message, and writing to a released agent brings it back.
- **Visual tasks.** Screenshots of the result are tied to the task's final commit; a send-back asks the worker to retake only the screens its changes affect.
- **Step back.** A coordinator's step back sends a task waiting for you back to its worker with your words.
- **Task base.** With no working branch set, a task starts from, and is compared to, the branch its workflow opens PRs to.
- **Claude quotas.** Claude Ultra accounts no longer show a 5-hour window, which they do not have; Pro and Max keep it.
- **Workflow proposals.** A coordinator's workflow proposal no longer opens Settings by itself: accept it from the card in the conversation, or from the proposal row on the project's Workflow tab.
- **A second v3 install** keeps its own project-management folders, and its uninstall removes them.

### Fixed

- **Blank home list with the old *Compact list* setting** (reported in [#857](https://github.com/afloury/wherdr/issues/857)). The *Compact list* and *Show terminals* settings are gone, and their stored values are cleared, so every home row shows its default look.
- **Codex conversations on the shared daemon** (reported in [#810](https://github.com/afloury/wherdr/issues/810)). A local Codex attached to the shared app-server no longer shows *No conversation* on an older thread: wherdr reads that daemon's history page by page. Thanks to [@Ovalene2333](https://github.com/Ovalene2333) for the fix (#813, ported in #864).
- A remote agent's turn no longer disappears after a very long line, such as a large screenshot.
- A message with several photos sent to Claude, working or idle, is submitted instead of staying in its input (even while Claude still shows *Pasting…*, and after a wherdr restart mid-send), and is not shown twice.
- A '!' command run while Claude works runs once and shows once.
- A run's task badges wrap inside the row, and the conversation never scrolls sideways.
- A refused remote read keeps herdr-core's reason in the logs, and transcript caches of agents that are gone are dropped.
- **Search reaches past large transcript records.** A conversation search no longer stops at the first line larger than its read window, such as a screenshot: older messages are searched too. Thanks to [@followcat](https://github.com/followcat) for the fix (#861).

## [3.0.0] — 2026-11-14

wherdr 3 runs on herdr-core (`hc`) instead of Herdr and adds built-in project management: you talk to a project's coordinator, agents carry its tasks through your workflow on a board, and Alfred helps you set it up. It installs from source beside wherdr v2, imports v2's machines and settings, and leaves v2 untouched. Release notes: [docs/release-notes-3.0.0.md](docs/release-notes-3.0.0.md).

### New

- **Projects, board and tasks.** Each project's tasks go through the steps of its workflow on a board, done by agents ([Project management](docs/project-management.md)).
- **Workflows from examples or templates.** Start from a built-in example or a saved template; the project keeps its own copy.
- **New project in one sheet.** Pick a machine and a repository; the coordinator starts at once and proposes a workflow, which you accept or refuse. The Workflow tab shows each task type as a diagram.
- **Guards.** Protected branches, and whether a merge waits for you or is done by wherdr.
- **A coordinator per project.** You talk to it about the project; it adds and follows tasks and keeps its own memory across restarts and agent changes.
- **Autopilot and pace.** The coordinator keeps the board busy within its limits and hours; Pace decides when automatic work may start against your quotas.
- **Coordinators on other projects.** A project's coordinator can be allowed to read other projects, or to add, start, stop and edit their tasks; guards, merges, approvals and settings stay with each project.
- **Tasks to review.** A home card counts what waits for you; open it to approve, or reject with a note and marked screenshots, one task at a time, and answer agents' questions with buttons.
- **Accept at any time.** *Accept* shows as soon as the review passed, whatever the PR's state; the engine merges it in queue order, bringing the base in and fixing conflicts and red CI first.
- **Notes.** Alfred and the coordinators keep a short read-only whiteboard for you, with reminders, checklists, task badges and links to rendered Markdown plans.
- **Merge queue.** Ready PRs merge one after the other.
- **Routine blocks handled by wherdr.** Conflicts and branches behind their base, red CI from an infrastructure error, refused pushes and stalled agents, before the coordinator is woken.
- **Crash recovery.** Work cut by a restart or a crash resumes by itself.
- **A sturdier engine.** Step actions run apart from the engine's pass with time limits, a sentinel reports tasks left without an owner, and step timeouts pause while a machine is offline.
- **Task sheet.** Time per step, waits for you, review rounds and CI fixes, with the task's description, plan and log.
- **Tasks that touch the same files.** A task whose declared files overlap a started task's waits for it, unless you start it anyway.
- **Alfred.** wherdr's assistant guides the setup and sets up your v2 projects with you; it changes settings only after your yes.
- **Machines.** Placement by memory, cores and load; keep awake; available hours; pause a machine for one project ([Machines](docs/machines.md)).
- **Quotas.** Claude and Codex quotas per account; one Codex account used on several machines shows as one row.
- **Project tabs.** A project's coordinator and tasks show on the home tabs of its machines.
- **Agents show instead of tell.** Choice buttons and live task cards; Alfred and coordinators also highlight a setting and show status cards; Alfred proposes setting changes as cards.
- **On-device dictation and neural read-aloud**, both running on the phone ([Read aloud](docs/read-aloud.md)).
- **Devin conversations** open on their saved transcript, locally or on another machine.
- **SVG diagrams** in conversations show as an isolated preview, never executed.
- **A lighter, faster conversation, also with many agents.** wherdr reads only what a transcript added; a conversation opens on its last read, kept on the device.
- **App start, per device.** Settings › Phone › App start: the current version (default) or the saved copy at once.
- **omp context at a glance.** omp cards and the conversation header show its context usage. Thanks to [@guileen](https://github.com/guileen).
- **Machines with an SSH port.** Add machine takes `user@host:port` when herdr-core accepts it.
- **Agents installed under nvm are found** and offered.
- **Clearer recovery.** A conversation stays on screen while a restarted server answers, and a silent terminal offers Retry.
- **Phone sheets.** The task sheet keeps its action bar at the bottom and the typed text above the keyboard; sheets no longer hide their last lines.
- **Updates.** A home banner offers *What's new* and *Update with Alfred*, which follows the [update guide for agents](docs/update-with-an-agent.md); a release may carry *Upgrade notes*.

### Changed

- herdr-core (`hc`) replaces Herdr; other machines are hc machines reached over SSH.
- wherdr installs from source and runs as a user service.
- Beside v2, it has its own port, data folder, service and address.
- v3 is a GitHub release only: no npm or Homebrew package.
- Update with the banner's *Update with Alfred*, or `git pull` and a rebuild, or let a build machine of your tailnet deploy each new build.

### Removed (v2 only)

- Herdr sessions, the Herdr plugin and its actions, and the relay of Herdr notifications.
- The herdr-projects board, replaced by v3's own projects and board.
- The npm and Homebrew packages, the Herdr plugin install (`herdr plugin install`), the curl installer, Docker and the one-tap update: v3 installs from source beside v2 (see *Install*), and updates with *Update with Alfred*.
- Worktree management and the Changes view.
- The model and effort pickers and the slash-command list.
- Split panes: with hc every terminal of a space is a tab.

### Moving from v2

Install v3 beside v2 and import its machines and settings: [Migrate from v2](docs/migrate-from-v2.md). The install script needs Linux with `systemd --user` (macOS by hand), the build about 1.5 GB of memory, and herdr-core installed first.

Workspaces (one coordinator for several repositories) are not part of 3.0: they come in 3.1.

## 2.x (wherdr on Herdr)

## [2.5.0] — 2026-11-02

### Added and improved

- **Choose the order of the phone keys.** Settings › Terminal › Phone key bar reorders the keys of the phone key bar (drag a handle, or the up and down buttons), with a preview of the row and a reset to the default order. The same order applies in the Conversation and the Terminal; it is saved on the device. The default order is unchanged. Thanks to [@followcat](https://github.com/followcat) for the idea.
- **Per-device push delivery results.** Settings › Notifications lists every registered device with the result of its last push (delivered, expired, rejected, unreachable) and removes expired ones on request, instead of dropping them silently.
- **English-only interface.** The interface is now always in English, including on a browser set to French or after choosing French earlier; Settings › Appearance no longer has a Language choice. Messages you and the agents write are unchanged, in any language.

- **Clearer phone navigation.** The header chevron has a full-size button box, including the pane position when several panes are open. Desktop view switching uses a single action button.
- **Verified links in the agent skill.** The wherdr skill explains how agents can share links to files, pages and services that users can actually open.
- **Focused tests and lighter CI.** Repeated browser cases move to unit or component tests, phone jobs are sharded, and full develop coverage runs nightly. Engine checks run only for relevant changes; develop prereleases require successful CI on their exact commit.

### Fixed

- **Progressive reconnect after a restart (#253, #284).** Machines recover independently instead of waiting for every probe. Existing panes stay visible until their machine has been read or is confirmed offline, including when SSH returns before its first snapshot.
- **Codex quotas belong to their account (#282).** Changing accounts cannot reuse another account's quota readings, and unidentified accounts do not inherit cached weekly quotas.
- **Accurate Home WORKING counts (#263, #283).** Cards and counters follow Board task groups without counting remote tasks twice; independent agents in shared task workspaces remain visible.
- **Reliable navigation and conversation recovery.** Back from a task on a phone returns to the Board, wherdr links reuse its existing window, closed coordinator panes can be found by conversation, and explicitly resumed older Codex conversations can be located.
- **Honest terminal close feedback (#251).** Closing a terminal no longer falsely claims that its process stopped.

- **No keyboard on a terminal tap on iOS.** On iPhone and iPad a tap on the terminal no longer opens the on-screen keyboard; the message field and the key bar's keyboard button still do. That button acts on the touch itself, so it opens the keyboard even when Safari drops the click. Android and computers keep tap or click to type.
- **Images from your other tailnet machines in replies.** A Markdown image an agent links to on another machine or port of your tailnet (`https://<machine>.<tailnet>.ts.net:<port>/…`) now shows in the conversation; wherdr's security policy allows HTTPS images from the tailnet it is reached on, and nothing else. An image that is refused or cannot be loaded shows a note saying why, with a link to open it, instead of a broken icon.
- **No image markers in Codex messages (#265).** A photo sent to Codex shows as its thumbnail only, without a bubble reading `</image>` or `[Image #1]`. Only the placeholders Codex declares as its own are removed: the text sent with photos stays whole, including a `[Image #1]` typed as text.
- **No false Codex “Restart to update”.** The notice no longer appears when Codex already runs the installed version: the version written at the top of its conversation file (by the shared background server, or by the version that started a resumed conversation) is no longer taken as the version the session runs. The notice relies on what Codex itself shows on screen, remembered only for the same Codex process.
- **omp errors in the conversation.** Provider errors that ended an omp turn (API usage limit, credit balance too low, stalled stream, exhausted retries) were missing from the chat although omp's terminal showed them. They now appear in place as an Error note, live and when the history loads; retried attempts follow omp (hidden once superseded, one line once recovered).

## [2.4.0] — 2026-10-31

### Added and improved

- **More room on phones.** The agent header keeps its tabs, title and state on one row. Tapping the agent identity opens the single place to switch, rename, split, move and close panes and tabs; Options keeps the agent's own actions, without duplicates. Closing is explicit: *Close this conversation* (or *terminal*) closes only the pane shown, *Close entire space…* is separate, a tab closes from its overview, and each confirmation names what stops and what stays open, asking again if the close grew meanwhile. Terminal function keys default to closed and open above Send in both conversation and terminal views, with the mobile key layout; the input stays compact at rest.
- **One-shot terminal modifiers.** Ctrl, Alt and Shift can be armed for the next key-bar or phone-keyboard key. Existing shortcuts and digit buttons remain available; pastes and composed text stay text.
- **Optional individual-agent list.** Settings › Appearance can show standalone agents as separate rows, while workspace cards remain the default and Board task helpers stay grouped.
- **Board tasks in global search.** Search (⌘K) also finds herdr-projects tasks by name (`WHR-12`), title or description, shows their machine, project and state, and opens the chosen task on the Board.
- **Claude on API billing.** A machine whose Claude Code runs on an API key or Console credits shows *Claude · API usage, no quota* on the home screen and **API usage (no quota)** in Settings › Agents › Claude quotas, instead of nothing or "not set up". Update the Claude status line on such machines.
- **Release distance in update notices.** The banner shows how many newer stable releases are available and a short version list, preserving the installation-specific update action.
- **Shepherdr 2 protection (#243).** wherdr recognizes Shepherdr 2.x and clearly explains that the Board does not support it, instead of calling it too old. It refuses to install or update herdr-projects over it and provides a manual return to the supported 1.2.21 release; no data is migrated automatically.

- **Board tasks in global search (#248).** Search (⌘K) finds tasks by key, title or description, shows their machine, project and state, and opens them on the Board.

- **One-shot terminal modifiers (#239).** Arm Ctrl, Alt and Shift for the next key-bar or phone-keyboard key; pastes and composed text stay text. Thanks to [@followcat](https://github.com/followcat) for the contribution.

- **Swipe between home tabs (#242).** Switch machine and group tabs with touch or trackpad gestures, with animated tab content and selection.

- **Optional individual-agent list (#240).** Settings › Appearance can show standalone agents as separate rows; workspace cards remain the default and Board helpers stay grouped. Thanks to [@followcat](https://github.com/followcat) for the contribution.

- **Release distance in update notices (#241).** The banner shows how many newer stable releases are available and a short version list, with the installation-specific update action. Thanks to [@followcat](https://github.com/followcat) for the contribution.

- **A single Agent tab for tasks (#224).** The task panel brings its conversation and terminal together under Agent.

- **Send queued Claude messages immediately (#236).** A queued message can be sent without waiting for the current turn to finish.

- **Smooth touch scrolling beta (#234).** A device-local setting enables smoother terminal scrolling; legacy scrolling remains the default, and a tap that stops scrolling does not activate terminal content. Thanks to [@followcat](https://github.com/followcat) for the original contribution (#218).

- **Dismissible transcript note (#221).** The transcript notice can be dismissed. Thanks to [@followcat](https://github.com/followcat) for the contribution.

- **Run chat commands in a managed split terminal (#216).** Chat command actions use an idle wherdr-owned split with a verified shell prompt.

- **Shared keyboard shortcut reference (#225).** A common shortcut reference replaces the Desktop settings section.

- **Reproducible Board tutorial sources (#215).** Narrated tutorial sources can be rebuilt from the repository.

- **Refreshed tutorial video (#226).** The Board tutorial has updated visuals and narration.

- **wherdr in one minute (#235).** A short tutorial episode introduces the app.

- **Shared interface design rules (#256).** Contributors have one design reference for interface changes.

- **Claude on API billing.** Home and Settings show API usage with no quota for API-key or Console-credit sessions, rather than no status or “not set up”. Update the Claude status line on those machines.

### Fixed

- **No false “command did not start” after a split or new tab (#249).** The server polls the new pane's machine for up to two seconds before reporting a missing pane; offline machines are identified as unreachable.

- **Sharp terminal at every pixel ratio (#246).** On 2× and 3× screens, the WebGL terminal, including the demo, no longer draws oversized, clipped text when canvas sizes arrive in CSS pixels.

- **Phone agent headers fit (#244).** Long state lines end in an ellipsis instead of overflowing.

- **Reconnect after waking (#229).** Suspended sockets recover without competing wake probes.

- **Codex update detection on Ubuntu (#227).** Ubuntu shell prompts no longer prevent detection of a completed Codex self-update.

- **Codex status reset remains visible (#228).** A footer warning no longer hides the status reset information.

- **Passive Codex reads leave shell history alone (#230).** Background reads no longer interfere with shell history.

- **Directories are not transcripts (#233).** A transcript path pointing to a folder returns “no conversation” instead of a server error.

- **Wrapped task panel titles keep their height (#223).** Task badges no longer squeeze a title spanning several lines.

- **Autopilot copy button appears on hover (#237).** Automatic messages keep their copy control unobtrusive.

- **Deterministic Settings phone navigation test (#238).** The test waits for history navigation before teardown.

- **Verified tutorial fonts (#231).** Tutorial fonts are pinned to a google/fonts commit and verified with SHA-256.

- **Updated CI runtimes (#232).** Actions use Node 24 majors and runners are pinned to Ubuntu 24.04.

- **omp 18.14 tool approvals show their card again.** The conversation recognizes the new approval prompt, including grants and expanded details, answers with arrows then Enter, and holds messages while it is open. The 18.4 dialog remains supported.

## [2.3.0] — 2026-10-28

### Added and improved

- **Worktrees grouped by machine and project (#208).** Settings › Agents organizes worktrees into collapsible machine and project sections.

- **Project headers without a coordinator (#205).** Projects keep a lightweight header even when they have no coordinator.

- **Updated README animation (#206).** The introductory WebP animation shows the current interface.

- **Notification state in row menus (#210).** Right-click or long-press a row to see Mute notifications or Unmute notifications; rows no longer show a muted bell, and card menus list the notification action only once.

- **Project key on the coordinator header (#209).** The project's key appears on the coordinator header's accent square, with the logo kept when no key is known.

### Fixed

- **npm publishes after the GitHub release (#207).** `release.yml` now starts `npm.yml` once the release and its package are public, instead of both starting on the tag and npm failing with "release not found". A version already on npm is not published again.

- **Deterministic TaskSheet menu test (#211).** The model and effort test waits for a closed menu to return focus before opening the next one, avoiding timing-dependent CI failures.

- **New agents keep the typed name (#212).** The Name field labels the new space or the pane in an existing space as typed, including spaces. Thanks to [@SunnySydeUp](https://github.com/SunnySydeUp) for the contribution.

## [2.2.0] — 2026-10-27

### Added and improved

- **Choose one task type (#200).** Work, research and conversation are exclusive choices when creating a task, making the intended kind of work explicit.

- **Request plan approval when creating a task (#202).** Choose whether you or the reviewer approves the plan before the work starts, or keep the inherited setting.

- **Conversations preload on agent card intent (#201).** Hovering over or showing intent to open an agent card preloads the conversation tail so its latest messages are ready sooner.

### Fixed

- **Dictated text survives pasting into the message field (#198).** Capture clipboard text synchronously to prevent Spokely dictation from being lost during paste, preserving paragraph and line boundaries in the HTML fallback. An optional Paste journal in Settings › Advanced records diagnostic events without recording text content.

## [2.1.0] — 2026-10-26

### Added and improved

- **Edit a task description from its task panel (#186).** Save the updated description without leaving the Board; errors keep your text available to retry.

- **Archive completed repository tasks together (#188).** The repository menu offers bulk archiving with confirmation, keeping active tasks on the Board.

- **Board and task panels fit narrow screens (#187).** Columns and overlay panels adapt to the available width, keeping task controls accessible.

- **Working tasks say what they are doing (#154).** On the Board card, the home list row and the task panel header, a task whose agent has finished and that waits for GitHub checks shows a **CI 1/2** badge with its agent logo dimmed and no progress; a task waiting behind another task or for a free slot shows **QUEUED · DEMO-3** / **QUEUED · Q#2**, dimmed, with no progress. A task with an agent at work looks as before.

- **A task opens at once from the sidebar.** Tapping a task's conversation in the sidebar opens the Board and the task's panel right away; while its details load, the panel shows the shapes of its header, tabs and conversation after 300 ms (none for a quick read). The open task is selected both in the sidebar and on the Board (its card gets the sidebar's accent, on phones too, and scrolls into view), and opening a task moves the sidebar's machine tab and the Board's machine filter to the machine that has it when they do not show it already.

- **Faster Board and conversation opening (#178).** Show the device's cached Board and conversations while refreshing, render the last 30 conversation blocks first, and defer Markdown until needed. Empty loads show static skeletons after 300 ms; a slow Board offers Retry. Cache writes are grouped per conversation (trimmed only when written; two tabs of the app, such as the installed app and a browser tab, keep one index of the conversations kept, so none is left unbounded), focus rings use compositor transforms, and build assets and large API responses are compressed. The first Board read waits for tasks instead of returning an empty list while repository keys load.

- **Task limit gauges and one-tap raises (#155).** The Task tab shows each limit as a thin gauge, **Time · this run 2 min 38 / 2 h** and **Tokens 3.4 M / 30 M**, red from 90 %; a limit not set says **No limit**, and the whole task's tokens stay shown when they differ from what the limit counts. At a limit stop, the hint names what **Continue** grants once more (`2 h a run`), and **Raise limit** (#167) offers presets above the typed value: +1 h / ×2 / none for time, ×2 / +10 M / none for tokens. Each preset runs the same `set` as a typed value; a preset not above what was already used is disabled, since herdr-projects would not resume. Durations and token counts read the same everywhere (`2 h`, `45 min`, `3.4 M`, `500 k`).

### Fixed

- **Autopilot wake messages are recognizable (#189).** Automatic coordinator wakes appear as distinct notes in the conversation instead of looking like messages you typed.

- **Unreachable Board machines explain the failure (#185).** The selected machine heading shows its reachability error instead of leaving an unexplained empty Board.

- **Long queued-task badges stay inside the row on mobile (#154).** On Board cards and home list rows a long reference ends in an ellipsis and the task title keeps room to read; in the task panel the badge moves to its own line under the title. The full reference stays in the badge’s hint.

- **New coordinator works on a Git folder the board does not know yet (WHR-134).** Choosing **Other repository…** and a folder now says at once where it stands: **On the board** with its project name, **New project** with the name it will get (`team-hub`, `team-hub-2` when taken), or a short error when the folder does not exist or is not a Git repository. **Add and open conversation** adds the repository to that machine's board first, remote machines included, so the first message starts its coordinator instead of failing with “No repo … on this machine”. herdr-projects 1.2.26 has no command that only adds a repository, so wherdr adds a trigger-only automation for that folder (`automations add --repo <folder> --when merged`) and removes it at once: no task is made, so no “added” automation fires and the repository's first task keeps number 1. A coordinator is always named by its repository's name on the board, never by its folder.

## [2.0.1] — 2026-10-26

### Added and improved

- **Provider quotas have a distinct name (#180).** Cards, compact rows, project summaries, chat status and Claude quota setup now use “Quota” in English and French. “Limit” / “Limite” remains reserved for task time and token ceilings; computations, actions and settings are unchanged.

- **The Board's machine selector follows the sidebar tab (#181, restoring #171).** Opening the Board, or changing the sidebar tab, sets the selector to that tab's machine, group or All machines. A scope chosen by hand stays through refreshes, page reloads and visits to the Board until another sidebar tab is chosen. With no tab, or no Board machine in it, the current scope is kept. Taken out of 2.0.0 because a page reload dropped the choice made by hand; it is now kept on the device with its tab.

### Documentation

- Documentation: prerequisites for Windows remote machines (#182, documenting #132). [docs/machines.md](https://github.com/afloury/wherdr/blob/v2.0.0/docs/machines.md#windows-remote-machines) says to set Git Bash as the OpenSSH server's default shell, and the error shown when the remote shell is `cmd.exe` now names that section.

## [2.0.0] — 2026-10-25

This major release follows 1.3.4. Read the [migration guide](https://github.com/afloury/wherdr/blob/v2.0.0/docs/herdr-projects-1x.md)
(#152) before upgrading; Docker installs also need the [native migration guide](docs/migrate-from-1.x-docker.md).

### Added and improved

- **Notification defaults and exceptions (#157).** Choose one default notification level and exceptions for coordinators or standalone agents. A separate Sub-agents switch controls task workers, reviewers and attempts. Do not disturb silences every notification; device permission is shown separately.

- **Task settings and provenance (#163).** The task panel’s Settings tab reads effective values and their sources from the task’s machine, including CLI notes and problems, without editing them or rereading on each Board refresh.

- **Start with… a model and an effort (#165).** On the Board, after the program, Start offers the models and effort levels herdr-projects takes for it on that machine (`herdr-projects models <program>`, read once per machine and program), for this start only (`--worker.agent <program>/<model>`, `--worker.effort`). None is picked by default: the program alone, as before. A name the CLI refuses shows its own words; when the models cannot be read, Start uses the program alone and says so.

- **Moving from a 1.x Docker install** has its own guide, [docs/migrate-from-1.x-docker.md](docs/migrate-from-1.x-docker.md), written so an AI agent can run it: back up, stop the container, install the native service, check each step, and go back if needed. The installer, the plugin and the 2.0.0 release notes link to it.

- **Install herdr-projects** now installs 1.2.21, the release wherdr was tested with, instead of 1.2.1 (which had no autopilot, chat-only tasks or settings page). A machine with an older 1.x shows **Update available** in Settings › Plugins, with what the update adds in one line, and **Update to 1.2.21** replaces Herdr's copy of the plugin; tasks and settings stay. wherdr still reads 1.2.1 and later.

- Task logos consistently identify the worker on Home, Board cards and conversation headers. Reviews show a separate reviewer mark and explain whose conversation is open, with access to the reviewer terminal or session. Worker fallbacks show the current agent and who it took over from.

- Switching machine or group tabs restores the last conversation for that selection on the device, with a coordinator fallback, while preserving unsent drafts. All and conversations already in the selection stay open.

- **Coordinators have the names herdr-projects gives them**, the same on the Board, the home list, the conversation header and the menus: **Coordinator**, **`<machine>` coordinator** and **`<repo>` coordinator** (FR **Coordinateur**, **Coordinateur · `<machine>`**, **Coordinateur · `<dépôt>`**). The machine coordinator is no longer called "setup" / "Configuration": it is an agent for the machine as a whole.

- **A failed review can be sent back to the agent** from the task's banner (`herdr-projects review`), its findings listed briefly; **Approve anyway** becomes the second choice. A reply sent while the reviewer waits now says it went to the reviewer.

- **A machine's tab on the home list** no longer repeats its header: its Claude and Codex quotas sit together at the top, an offline machine says so there, and a right click or long press on the tab offers the machine's actions. A group's tab offers **Group settings**.

- **Restart to update (#164)** no longer opens the interactive terminal for a moment while the agent exits: the conversation stays as it is, with only the restart progress above the message field.

- **Task limits** offer explicit controls to continue or raise the reached token or duration limit, and confirm resumption before closing (#167).

- **Remote coordinator links** switch the home machine bar to the coordinator’s machine (#169).

- **Task keys** can be copied with a click or tap (#168).

- **Coordinator Autopilot switch (#174).** The Board and each coordinator's panel (main, machine, project) show whether Autopilot is on, with its next wake. Turning it on asks for the goal (prefilled with the saved one) and optional frequency and limits; turning it off asks for confirmation. The state is always read back from herdr-projects (1.2.15 or later), and a board refusal is shown in its own words.

- **Scheduled section in the coordinator panel (#173).** Each coordinator shows, read-only, its Autopilot wakes, its automations with the tasks they recently started, and its Claude timers.

- **Board settings screen (#175).** A gear on the Board, a right click on a machine tab or a project header opens the settings of herdr-projects on that machine: the board itself, your defaults and each repo, with each value’s source and a reset to the inherited value. Choices come from herdr-projects (agents, models, efforts); refused values show its own message, and settings with an immediate effect ask for confirmation.

- **Hand-overs in task details (#176).** When a stand-in agent takes over a task or its review (provider down, out of allowance, failed rounds), the task details list each hand-over in order, with roles, agents, reasons and times.

- **Scheduled prompts are notes, not stuck messages (#170).** A prompt that Claude Code injects itself (a scheduled task, a background task notification) shows where it ran as a folded “Scheduled task” note, and never as a “Queued · sending…” bubble left under the conversation; messages you typed stay in the queue.

- **New agent and slash menu:** New opens an existing project coordinator or creates one; the slash menu includes plugin skills and MCP prompts (#130, #122).
- **Messages waiting behind other text** explain why they cannot be sent and offer to clear the field (#131).
- **Installation and documentation:** the README links to focused guides in `docs/`. Automatic startup is at login on macOS; on Linux it is at boot with lingering enabled, otherwise at login. The installer checks and reports the actual state (#136, #137).

- **A remote machine no longer stays stuck after an SSH reconnection.** An old SSH master connection exiting late (stopped slowly, or left behind across a wherdr restart) could delete the control socket of the new one: the machine still looked online, but every terminal, file read and conversation refresh failed ("SSH session refused" in a loop in the log) until wherdr was restarted again. Each connection now has its own control socket, masters left by a previous wherdr are stopped at startup, and when sessions are refused wherdr checks the connection and reopens it by itself (at once if the control socket is gone, after three refusals in a row otherwise, waiting longer each time). Meanwhile the machine shows **reconnecting…** instead of a terminal loading in a loop.

- **Normal home list by default (2.0)**: Settings › Appearance › Home screen › Compact list is now off on a new install, so the list shows two lines per task with its current activity and useful labels. A compact list turned on in 1.x goes back to normal once, on the first 2.0 load (whether the value is still in the browser or already on the server); turning it on again is kept and follows you on every device.
- **The “Needs you” banner fits on one line and answers in one tap.** A task waiting for you now shows its kind of wait (■ QUESTION, PERMISSION or SIGN-IN) and its message on one line, unfolded with its chevron; **See ↓** scrolls the conversation to the agent's message that asks and lights it up. Its buttons follow the kind: a question offers the answers the agent wrote (`(keep / drop)`, `1) … 2) …`) as buttons, otherwise **Reply…**, which goes to the message field; a permission offers **Allow** and **Refuse** (and **Always allow** when the agent offers it); only a sign-in keeps **Open terminal**. Links are clickable and short (`PR #484`). On the Board, a task's message also fits on one line after its kind, and its pull request is a link beside the title. English and French.
- **Settings follow you from one device to another.** The theme, the machine bar (shown or not, order, hidden items), machine groups, Compact / Normal, Group by, the machines and projects folded on the home screen, the other home list options, the typewriter and reply style, the default pane view, the Board's grouping, folds and Done, and the file browser's choices are now kept on the server, in one file of its data folder (`settings.json`, written atomically, behind the same protection as the rest of the app). A change made on one device shows on the others at once, without reloading; when two devices change settings at the same time, the last change wins, setting by setting. On the first load after the update, each device merges its values into the server's: the server takes the settings it does not have yet (machine groups built only on the iPad, for example) and keeps the ones it has; from then on the server is the reference. A change made offline, or just before a reload, is sent on the next connection. What depends on the device stays in the browser: content width, sidebar width, terminal font size and rendering, quoted replies mode, language, the last tab, filter or column shown, drafts and message history, notifications, passkey and session. Settings now says which choices follow you and which stay on this device.
- **iPad, second pass:** opening the on-screen keyboard no longer changes the layout. An iPad mini in portrait used to switch to the phone layout, and in landscape the buttons shrank, because a touch tablet was detected by its window, which the keyboard shortens. It is now detected by its screen. With the keyboard open, a side-by-side tab fits the visible area, so the active pane's message field stays above the keyboard; windows such as New agent and the interactive terminal are centred in that area too. Side-by-side panes are easier to use with a finger: 44 px pane buttons, view selector, grip and tab chips, and dividers with a 24 px touch area and a visible notch. The active terminal pane now shows the terminal key bar (Esc, arrows, ^C…) on a touch screen, starting from the left so every key stays reachable in a narrow pane. Phones and computers are unchanged.
- **State grouping keeps every machine in reach.** In State mode, online machines sit in a compact row of chips above the groups; each chip opens that machine's menu (sessions, keep awake, board, plugin actions, Claude quota setup) and shows its keep-awake time and a Claude quota setup marker. Machine-specific quotas follow under the row, and offline or reconnecting machines stay on one line at the bottom with their state and last known agent count.

- **Group the home list by state across online machines.** Settings › Appearance › Home screen › Group by offers Machine (the default) and State. State mode keeps machine and project badges, task details, compact/normal density and machine-bar group filters. Part of #46; offline machines and per-machine controls follow separately.

- **Herdr 0.9.2+ machine diagnostics and terminal mouse:** a remote machine's Options menu checks native reachability and offers the interactive reconnect command plus a wherdr connection retry. Terminal clicks, taps and drags use structured mouse events; Shift + drag selects text. Older Herdr retains legacy input and SSH retries.

- Task sheets offer **Ask the coordinator** before starting work, and in other active states. Questions name the task and go to its project coordinator on its owning machine; the coordinator chat opens after sending. Asking never delegates or changes the task. The separate Chat action still opens the task’s agent. Available in English and French.

- **A message lost during a turn is shown as not sent, with Retry.** A message sent to Claude while it works, then pulled back out of its queue before Claude read it (↑ in its terminal, then erased), stayed “Queued” until the end of the turn, however long. It is now marked **Not sent — it was taken out of the agent’s queue before being read** a minute later, during the turn, with **Retry** (sent when the turn ends) and **Cancel**. A message that never shows in the conversation no longer disappears silently after an hour: it is marked **Not sent — still not in the conversation after an hour**, with the same buttons, unless Claude still has it in its queue. Messages marked not sent are kept for a day, across restarts.
- **A free answer to a Claude question can end with a backslash.** In the “Type something.” field of Claude's question box, Enter right after a backslash starts a new line instead of submitting: an answer like `C:\temp\` was left in the field while wherdr reported it sent. Such an answer is now submitted exactly as typed (the cursor is moved to the line start before Enter), and an answer Claude still holds after Enter is reported as not submitted. A field left on several lines is emptied line by line before typing.
- **Readable GitHub release notes**: stable releases now require a reviewed summary under New / Improved / Fixed / Update and a link to the tagged changelog. The workflow refuses link-only notes before attaching the package and again before publishing; the release checklist includes an example and a local validation command. Rolling v2 prereleases summarize current Unreleased entries and link to the changelog at the packaged commit.

- **A conversation rewritten at the same size or shorter reloads from the bottom.** The incremental re-read of a long conversation could keep showing the old messages when the transcript file was rewritten without growing (same size, or shorter but still past the reading position). The server now tells file states apart by modification time and inode, and sends a fresh bottom that the app starts again from when the file was replaced, shortened, rewritten at the same size, or when the bytes just above the reading position changed. A remote machine's file times now include fractions of a second; where they have whole seconds only, a conversation is only reported unchanged once the second of its last write is over, and a checksum of the file tells whether a list read during that second is still there.
- **A Markdown file is shown formatted in the file explorer.** A `.md` or `.markdown` file opens as a document (headings, lists and task lists, tables that scroll sideways, code blocks with light syntax colours and Copy, links, images written with a relative path, read from the folder), through the conversation's renderer and its sanitising: the file's own HTML cannot restyle the app or run anything. **Rendered / Source** switches to the raw text with line numbers, and the choice follows you across devices. A relative link to another file opens it in the explorer (with its anchor, and its folder in the breadcrumb); a link leading out of the folder is refused. Download, Refresh and the 256 kB limit are unchanged.
- **A menu left open in the agent's terminal is shown in the conversation.** A message sent while Claude's `/status` (or another menu or panel no card shows) covers its input field only said “will be sent when the turn ends”, then “not sent” once the turn was over. The conversation now says the menu is still open, with **Close menu** (a single Escape, only while the field is still hidden, so a turn is never interrupted) and **Send anyway** (closes it and types the waiting messages at once, even during the turn).
- **A task's sheet says Queue, and can start after other tasks.** When every slot of the task's board is taken (`board.agents` tasks at work), **Start** says **Queue**, with the place the task would get (“3rd in the queue · all 2 slots are taken”); it still runs `delegate`, which queues it. **Start after…** picks the tasks to wait for, found by key, id or title on every machine the Board reads (another machine's as `machine:KEY-12`, or typed), and runs `delegate --after`. A task that waits says for which tasks (done ones marked), with **Stop waiting** (`after --clear`); one in the queue says its place. herdr-projects' refusals (a wait in a circle, an unknown task, a machine that does not answer) are shown as it words them, in French too.
- **A task's banner shows where it stands now, and offers Finish.** herdr-projects keeps an old failure on a task after it moves on: a review that failed the day before stayed the banner of a task now stopped at its limit, and a pull request error stayed after the agent had fixed it and asked something new. A failure older than the task's last stage change or agent restart is no longer the banner and gets no buttons (no **Send the error to the agent**); the Task tab keeps it as an *Earlier failure*. **Finish** (`herdr-projects finish`, after a confirmation) takes the work as it is, then runs its checks and review: offered when the agent stopped at a limit (Retry gives it the same limit again) or without a summary, and when its agent is at rest while the row stays on “Finishing”. One line under the banner says what Retry and Finish each do.
- **Claude quota setup moves to Settings › Agents and the setup guide.** Fixes “Claude quotas not set up” shown under machines whose Claude quotas were displayed (a regression of the atomic snapshots above: an older status line was reported as not installed; it is now *Update available*). The home list no longer shows an install banner: a machine's **…** menu offers **Set up Claude quotas** (or **Update**) and **Don’t suggest again**. Settings › Agents › **Claude quotas** lists each machine with Claude, its state, **Install** / **Update** and **Copy command**. The setup guide adds an optional **Quotas** step when a machine needs it; leaving it without installing stops the suggestion on every device (`data/claude-quotas.json`).
- **Send acts on the touch itself on a phone**: on an iPhone with the keyboard open, a tap on Send could do nothing until the keyboard was closed. The likely cause is a tap that drifts slightly while the keyboard makes the page pannable: it becomes a pan and Safari sends no click. The button no longer waits for that click; it sends when the finger lifts on it. The keyboard stays up after sending, and a finger that slides off the button still cancels. Not yet confirmed on a real iPhone.
- **Claude's suggestion on a phone**: the grayed-out reply Claude Code suggests in the empty field gets a **Use** button inside the field, on its right (a 44 px target), since a phone has no Tab key. It fills the field, editable, without sending it, and leaves the keyboard as it was. The former chip above the field was hidden behind the “N questions unanswered” tab. Computers keep Tab.

- **A draft follows its agent when Herdr replaces its pane**: when a pane is closed and a new one opens for the same agent (the same conversation, or the same herdr-projects coordinator or task, as after `coordinator restart`), the open view moves to the new pane and the message being written (text, quotes, pasted texts, attachments) comes along; opening the new pane from the list brings it back too. A pane closed with no successor keeps its draft under the “pane closed” banner, with **Copy draft**.
- **Yes, No and OK to all hand the field the focus on a computer**: after a click, the caret sits right after the answer written in the field, so Enter sends it at once. On a phone the keyboard stays down as before (Enter adds a line there), and a button pressed with the keyboard keeps the focus, to answer the next question.
- **Enter sends in a narrow computer window too**: a window narrow enough for the phone layout no longer turns Enter into a new line when the device has no touch screen (Shift+Enter still adds one).
- **Windows remote machines are reached through a relay (#144, fixes #132).** wherdr no longer passes a Windows socket path (`C:\…`) to `ssh -L`: it uses Herdr's `remote-api-bridge` and `remote-client-bridge` over the same SSH connection (Herdr 0.9.3+). The OpenSSH server must use Git Bash as its default shell; see [docs/machines.md](https://github.com/afloury/wherdr/blob/v2.0.0/docs/machines.md#windows-remote-machines).

- Task panels use one compact header and Conversation / Terminal / Task tabs, with structured Needs you explanations and actions, setup failures kept visible, and the Board’s state vocabulary on home rows. The Task tab holds descriptions, closing notes, review findings, limits and actions in English and French.
- Claude quota snapshots bind the account fingerprint and observation time atomically. Update older status lines to remove the ten-minute identity cache. Failed Claude reads are retried once; after two failures, that machine's Claude gauge is temporarily omitted until reading recovers, instead of reusing an old account reading indefinitely. This supersedes the earlier keep-last-reading behavior for Claude; Codex is unchanged.

- Home machine bar: named groups with editable membership and machine order, combined counts, server storage, and reorder/hide controls (English and French).

- **wherdr.dev shows the herdr-projects 1.x Board**: the herdr-projects story and its live demo now show the Board (a task reviewed, approved and moved to Done; the Coordinator turning a message into a task) instead of herdr-projects 0.2's Project panel, threads and TASKS.md.
- Coordinator failure messages distinguish startup and message delivery errors, and report the actual pending message count in English and French.
- **Useful home list densities**: Compact keeps each Board task on one line (agent, key, truncated title, progress, duration and state, with Your turn when needed). Normal adds one activity line with relevant limit or review labels. Large detailed cards are removed; coordinators and other agents stay dense too, while agents outside the Board keep their one-tap answers. Normal is now the default (see above).
The release includes the merged work in #70, #133, #135, #136, #137 and #139.
PRs #153, #154, #155 and #71 are reserved for 2.0.1 and are not included.

### Breaking changes and migration from 1.3.4

- **Shared display settings** now belong to the server (`DATA_DIR/settings.json`), rather than each browser. Each browser imports only keys missing on the server once; existing server choices win. Back up the data directory before upgrading. Screen and hardware preferences, language, drafts and authentication remain local. Compact list resets to Normal once; enable it again in Settings if wanted.
- **Upgrade checklist:** back up wherdr's data and any herdr-projects 0.2 projects first. Follow the [herdr-projects migration guide](https://github.com/afloury/wherdr/blob/v2.0.0/docs/herdr-projects-1x.md) before running upstream 1.x; the old Project panel is replaced by the Board. Docker users must [move to the native service](https://github.com/afloury/wherdr/blob/v2.0.0/docs/herdr-projects-1x.md#moving-from-docker-to-the-native-service). Native plugin users can update through Herdr, npm users with `npm install -g wherdr@2.0.0 && wherdr restart`, and Homebrew users with `brew upgrade wherdr && brew services restart wherdr`, once 2.0.0 is published. Open each browser once to import its settings, then check Settings and the Board.

### ⚠ Breaking change: native service only (2.0.0)

- Docker support is removed completely: no images, compose files, container modes or read-only Board in 2.0. Run wherdr as your user through the installer or Herdr plugin (`systemd --user` on Linux, LaunchAgent on macOS). Existing plugin settings switch to native on update, with a migration message. Published 1.x images remain on GHCR unchanged for users staying on 1.x; see the [migration guide](https://github.com/afloury/wherdr/blob/v2.0.0/docs/herdr-projects-1x.md#moving-from-docker-to-the-native-service) to keep the same port and data.

### ⚠ Breaking change: herdr-projects 1.2.1 or later (2.0.0)

- **herdr-projects 0.2 is no longer read; wherdr now reads herdr-projects 1.2.1 and later.** Upstream herdr-projects 1.x is a different product (one work board of tasks, each handed to an agent, reviewed and merged on your yes), and wherdr now follows it. wherdr 1.3.4 is the last version for herdr-projects 0.2. See [docs/herdr-projects-1x.md](https://github.com/afloury/wherdr/blob/v2.0.0/docs/herdr-projects-1x.md) for the move, with a backup and the way back.
  - **New Board**: every machine's herdr-projects tasks, in the board's own five groups (needs you, ready to approve, working, to do, done), side by side on a computer and one at a time on a phone. A task shows its key, title, the line its agent reports, the agent, progress, pull request and review; it opens its description, plan, branch and what went wrong, with **Reply** (to its agent, or a plan sent back), **Approve** (merge, or yes to a plan, after a confirmation) and **Open its agent**. wherdr reads the board only through herdr-projects' command line (`list --json`, `details <id> --json`, `tell`, `approve`, `coordinator tell`), one command at a time per machine and only while the Board is open.
  - **herdr-projects missing, 0.2, or older than 1.2.1**: Settings › Plugins and the Board say “Update herdr-projects to 1.2.1 or later, or downgrade wherdr to 1.3.4”, with the commands; nothing else in wherdr changes, and wherdr never runs herdr-projects there (its first run would take over the older install's files). **Install herdr-projects** installs `eliasstravik/herdr-projects` pinned to v1.2.1.
  - **Removed with herdr-projects 0.2**: the Project panel (TASKS.md lists, threads, inbox, routines, settings, memory), the Board of projects, threads and agents, thread limits per machine, **New project** and the other 0.2 actions, `Mod+Alt+P` and `Mod+Alt+Shift+N`, the grouping of coordinators and threads in the agent list, the herdr-projects folder marks in folder pickers, and the “Notify for: project coordinators” setting (every agent now notifies, as without herdr-projects).
  - **Board actions, as herdr-projects 1.x does them**: a task opens with **Start** (a task of the backlog, `delegate`), **Stop** (its agent, after a confirmation), **Retry** (as herdr-projects 1.2.1's `retry` takes it: a failure of the agent or of the finish line, an agent stopped without a summary, a task a limit stopped; a task that failed before its agent got going offers **Start** again) and **Archive** (never in a stage where something runs, whatever the column), beside Reply and Approve, each only where herdr-projects can take it. **+ New task** adds one with a title, a description and its repo (`add --repo`); **Start now** puts an agent on it at once (`--delegate`).
  - **Every machine, by repo**: the Board opens on every machine, grouped by machine then by repo, each repo in the board's five groups (columns on a computer, where an empty one stays narrow; stacked sections that fold on a phone); the whole board in five groups stays one tap away (**By status**), and a machine can be shown alone. The machine shown stays on the device; the grouping and folded headings follow you across devices; nothing about the projects is kept by wherdr.
  - **Talk to agents in a side panel**: no chat box on the Board. A task opens its agent in a panel, in wherdr's own agent view (conversation, terminal, message field), under its title, its description (folded after a few lines), the Watcher's progress, and the agent's closing note or research report once there is one; its sheet and actions (Approve, Stop…) stay one tap away. A machine's heading opens that machine's Coordinator, a repo's heading that repo's project coordinator; one not started yet takes a first message that starts it, then shows its conversation. The panel always says who you talk to (machine, repo, task). Beside the Board on a computer, full screen on a phone with a way back. A task with no agent (to do, or its agent gone) opens its sheet, with **Start**. A message being written to a coordinator stays with it while its machine is away.
  - **Push for the Board**: herdr-projects' `board.notify` can run `herdr notification show`, which wherdr already relays; Settings › Plugins › herdr-projects gives the one command. The push names the task and what happened (needs you, ready to approve, failed), one per task, and opens that machine's task on the Board (never the same id on another machine), once the Board has read it afresh; a machine that does not answer keeps the request until it does.
  - The wherdr agent skill now describes what reaches a herdr-projects 1.x agent from the Board.
  - **Done hidden by default**: the Board shows the work in progress, in four columns (needs you, ready to approve, working, to do), in both views and on every screen. **Done · 9** at the end of the column heads (the last tab on a phone) shows Done and hides it again, kept on the server; shown, it lists the newest first across every machine shown (by when each task was made, read from its file), the latest five then **Show all**, as herdr-projects does. Machine and repo headings still count done tasks, quietly.
  - **Board Coordinator roles and hosts are explicit**: the main Coordinator appears once at the top, naming its host; its picker keeps unavailable machines visible with the reason. When none is reachable, the Board says so. Machine lanes offer “<machine> setup”, repo lanes “<repo> coordinator”; hover or long-press for each role, also shown in the panel header.
  - **Task keys as herdr-projects names them**: a task reads `APP-6`, its repo's short key (`repo.key`) and its number, not its repo's name in capitals. `list --json` gives ids only, so wherdr asks each repo's key once (`show --repo <name> --json`) and again every ten minutes. Until a key is known the task reads `#6`, as on herdr-projects' board.
  - **Coordinators by name in the agent list**: a herdr-projects coordinator lives in the home folder's space (`~`) or its repo's; its row now reads what it coordinates (“Coordinator”, “demo-app coordinator”), from its tab's name.
  - **The agent list groups the board's spaces again, as Herdr's sidebar does**: each machine's Coordinator and machine coordinator on top, then one group per repo, headed by the repo's own space (its name, and the branch and behind count of that machine's checkout, `main ↓38`; its terminal and menu at hand), with its project coordinator and its tasks' spaces under it: task key and title, state, progress and time on it (`42% 17m`), and the line the board reports. Only the board's repos are grouped: other spaces, worktrees included, stay where they were. Most urgent first inside a group; groups fold (kept on the device); the group says its most urgent state. A repo coordinated from another machine keeps its tasks here, with **Coordinated from <machine>**. The link is Herdr's own (a worktree space shares its repo space's `repo_key`), and the board's files (tasks, reviewers, attempts, coordinators: `GET /api/tasks/links`), never its command line. Other spaces stay in Your turn / Working / Ready.
  - **One row per task, its reviewer included**: herdr-projects puts a task's reviewer in a tab of the task's own space (“Agent”, “Reviewer #1”), and the list showed it as one more row (“APP-33 · review”), doubling every task under review. The reviewer is now part of its task's row, which says the stage, “Under review · codex” (“Plan review”, “Planning”, “Comparing attempts” for the plan reviewer, the planner and the Picker, “2 attempts” for attempts at work), shows the reviewer's state, and opens the task's space on the reviewer's tab while the review runs; the Agent tab stays one tap away there. A planner and its plan reviewer, and several attempts (“Agent A”, “Agent B”, “Picker”), stay in their task's row too. The counters (summary, machine heading, repo group) count tasks, not tabs. The link comes from the board’s files (the task’s pane, `link.reviewer`, the planner’s `plan.home`, attempts), never from titles. A space two tasks share gives each task its own row; a task with only its reviewer left open keeps its “Under review” label.
  - **A repo's project coordinator leads its group**: it no longer looks like one more task. It sits in its own row right under the repo's header, before the tasks, with the coordinator's icon (in its agent's color) instead of the agent's logo, the label “Coordinator” (the header already names the repo), its state and its last message. Folding the group folds its tasks only: the coordinator stays in view, and the header's counts then say what is folded. The machine's Coordinator and machine coordinator at the top use the same icon and label style; a coordinator's card no longer shows herdr-projects' internal folder. Tasks keep their key and layout.
  - **Repo groups headed by their coordinator**: in the agent list, a repo's group now starts with its project coordinator, larger than its tasks: the wherdr mark on the theme's accent, the repo's name in the title face, a **Coordinator** label and its state, without its last message (its question and one-tap answers still show when it asks one). Under it, a bar folds the group and sums up its tasks (“4 TASKS · 1 YOUR TURN · 1 LIMIT”), with the branch and the repo space's **…** menu, which holds its terminal (the separate terminal button is gone). The tasks hang under the bar, indented on a rule, and fold with it (kept per project on the device). A repo with no coordinator here keeps the same layout, with its initial and no label.
  - **Closing a space that holds a task's agent says so**: closing a repo's space closes its whole worktree group in Herdr; the confirmation now names the herdr-projects tasks whose agents it stops, and its button says it (“Close and stop 2 tasks”). The same for a task's own space or its agent's pane.
  - **Start names its agent, and takes another one**: a task's sheet shows, beside **Start**, the agent it starts with by default (its `worker.agent`, as `show <id> --json` resolves it, and where that comes from) and the other agents installed on its machine. One click on Start starts it with that default, as before; picking another agent starts it with that one for this start only (`delegate --worker.agent=<agent>`). herdr-projects keeps that pick as the task's own setting while the run lasts; wherdr then puts back what the task had (`unset`, or `set` to its earlier value) once the run is over and before its next Start, so the task's default, the repo's and your own settings are unchanged. A default agent not installed on the task's machine is shown but cannot be picked, and Start waits for an installed one.
  - The app, `/api/health`, npm package and Herdr plugin manifest all report 2.0.0.
  - **Board commands find agents installed in a user folder**, on an SSH machine as on this one: a non-interactive SSH session only has sshd's default PATH, so herdr-projects there could not find an agent in `~/.local/bin`… and refused to start the Coordinator (“"claude" is not installed here”). The remote command now gets the same PATH as the local ones and the login service (see Agent PATH in the README), the one an interactive login shell would have: first the PATH herdr-projects recorded from a login shell there (`env.json`, in its order, its JSON escapes decoded, under `HERDR_PROJECTS_DATA_DIR` or `HERDR_PROJECTS_HOME` as herdr-projects finds it), then the usual user folders that exist, then the session's own PATH and the system folders. Everywhere, the user's folders now come before the system ones, so an older system-wide copy of an agent no longer wins over theirs.
  - **A coordinator that cannot start says why**: when herdr-projects gives up starting a coordinator (its `coordinator status --json` keeps an `error`, such as “"claude" is not installed here, so it cannot be the Coordinator.”), the Board's side panel shows that reason instead of “starting” forever, with **Try again** (`coordinator restart`: started again, the message still waiting goes in). The panel says “starting” only while herdr-projects does, and names each coordinator once: “The Coordinator is starting”, “the devbox coordinator”, “the web coordinator” (no more “The Coordinator coordinator”); the machine coordinator is named after its machine, as herdr-projects names it.
  - **The Board's machine filter lists this machine again**: wherdr's own machine was missing from it (its key is empty, and the select drops an item with an empty value), although its tasks showed. It is now there under its name, and kept when chosen. A machine Herdr does not name reads as its key on the Board, never as this machine's name.
  - A machine is one board, shared by its named sessions (one list, one queue). A machine whose read fails says why on the Board; its last tasks stay, marked with the time they were read.
  - **Archive closes the task's sheet, with Restore at hand**: the sheet used to stay open with **Archive** still shown, and an agent's panel could even reopen it once herdr-projects closed the task's space. Archiving now closes the sheet and the task's panel, takes the task off the Board at once, and a toast offers **Restore** (`restore`) for a few seconds. **Archived**, beside the Board's views, lists each machine's archived tasks (`list --json --archived`); an archived task's sheet, from there or from a link to it, shows an **Archived** tag and only **Restore**, read-only as in herdr-projects. After Start, Stop, Retry, Approve or a reply, the sheet stays open and reads the Board and the task again before its buttons come back, so they match the task's new state; a refusal stays written in the sheet.
  - **A task's sheet opens its chat instead of a message field**: the **Reply to its agent** field and **Open its agent** are replaced by one **Open the chat** button, which closes the sheet and opens the task's agent in the Board's side panel, where you reply. It shows wherever the task has an agent or herdr-projects takes a reply; when the agent has no pane now, the panel shows a message field instead, which replies through herdr-projects (`tell`). **Stop**, **Approve**, **Retry** and the other actions stay as they were.
- **Machine bar on the home screen**: a square band at the top of the list, “All” (with its count) then each machine (its online / offline square and count); a tap shows that machine only, “All” shows them all again, and it scrolls sideways on a phone. The choice is kept on the device. Settings › Appearance › Home screen › Machine bar turns it off, orders its items (drag the ⠿ handle, or arrow keys on it) and takes some off it, a machine taken off still showing under “All”; **Reset: All + every machine** puts it back. Each machine's **…** menu (a single machine's too, on its session row) also has **Open the board**, which opens the Board already filtered on that machine (`#/board?machine=<key>`).
- **Do not disturb no longer adds a button to the home header**: the crossed-out bell next to Settings is gone, so the header keeps its shape when quiet mode starts or ends. While it is on, one discreet line in the agent list says until when (“Notifications silenced until 08:00”) and opens Settings › Notifications (a small crossed-out bell under the counters when the list is collapsed to a rail, below its buttons); the header's “…” menu, when it shows, keeps the entry.
- Agent copies reach this device's clipboard ([#47](https://github.com/afloury/wherdr/issues/47)): the terminal now handles OSC 52 (`ESC ] 52 ; c ; <base64> BEL`), the sequence TUI agents use to copy over SSH or tmux, and writes the decoded text to the browser's clipboard. Write only: a request to read the clipboard (`?`) is ignored, and so is a copy over 100 kB (a short message says so). When the browser refuses the write (iOS Safari outside a tap), a message “The agent copied text — tap to copy” copies it on a tap. On by default; Settings › Terminal › Clipboard › Agent copies turns it off on this device. **Needs Herdr to pass OSC 52 through**: Herdr 0.9.5 keeps it for its own terminal clients and does not send it to wherdr's terminal session yet.
- CI: a pull request that only changes the README launch film (`assets/`) or its tooling (`tools/launch-video/`) no longer runs the browser tests; the required `checks` and `e2e` checks still report.
- Fix Ctrl+V in the terminal on Windows, Linux and ChromeOS ([#45](https://github.com/afloury/wherdr/issues/45)): xterm sent it to the agent as ^V, so the browser never pasted; text needed Ctrl+Shift+V and clipboard images (a Win+Shift+S screenshot) never reached the agent. Ctrl+V is now left to the browser there: text is pasted once and an image goes through the photo upload, as with ⌘V on a Mac. On a Mac and an iPhone, Ctrl+V still reaches the agent. F12 opens the browser's developer tools again while the terminal has focus. Also fix `herdr-plugin.sh update` stopping with “SOURCE: unbound variable” on macOS: its bash read the first byte of the “…” after `$SOURCE` as part of the variable name; a test now checks every shell script for this.
- **Private by default**: wherdr now answers only this computer and your tailnet. Every request and WebSocket is judged on the address its connection comes from, which a client cannot forge: loopback; a tailnet address only when Tailscale, running on this machine, lists it as a peer (read from Tailscale every 10 s, never guessed from an interface in `100.64.0.0/10`). Proxy headers from a local proxy (`tailscale serve`) can only refuse more. While Tailscale Funnel exposes wherdr's port (HTTPS, TCP or TLS-terminated TCP), every connection from this computer is refused, with a page that says how to turn Funnel off. A relay you run yourself on the machine still counts as this computer: the README and Settings › Security say so. A device on another network gets a page saying why (HTTP 403, `network`). wherdr refuses to start on an address other than loopback or this machine's tailnet address as Tailscale reports it (`HOST=0.0.0.0`, a LAN address). `WHERDR_TRUSTED_NETWORKS` names other private networks (ZeroTier, WireGuard: `10.147.17.0/24`); `any` accepts every network, with a warning at startup, a banner in the app that cannot be hidden and a setup guide that recommends the passkey.
- Funnel detection fails closed on the target too: any Funnel route counts unless its target clearly leads to another port (`0.0.0.0:7683`, other spellings of loopback, unparsable targets count; Funnel for another service's port does not). A Funnel exposure, once seen, stays until a valid reading shows it gone: a failed or late reading, or Tailscale briefly not found, does not reopen wherdr. Tailscale is read again before every WebSocket upgrade and at most 2 s before an HTTP request, and open WebSockets are closed (1008) when a new reading no longer allows them.
- When Tailscale's state cannot be read, wherdr cannot check Funnel: it serves connections and says so in its log at startup.
- **The passkey is never required**, on any network: it needs HTTPS, and wherdr recommends it without imposing it. Settings › Phone works from every device wherdr answers, networks added with `WHERDR_TRUSTED_NETWORKS` included. A passkey already set up locks the app as before. Settings › Security, the setup guide and the README (*Network access*) list short good practices: prefer Tailscale; a network added without HTTPS gets no passkey, no installed app and no notifications, and any device on it can control the agents; create a passkey as soon as wherdr is reached over HTTPS.
- The **Update** button of the new-version banner shows on every device that can open wherdr, not only on `localhost` or after a passkey unlock.
- Long conversations are re-read incrementally: when the agent writes, the server now sends only the new messages and the ones that changed (a tool that got its result, the last reply), instead of the whole bottom of the conversation. With 2,000 messages loaded, a new message costs about 350–500 bytes instead of about 420 KB, and messages already shown keep their objects, so the view has less to redo. When the server cannot vouch for the list a device holds (server restarted, list forgotten, another item count), or for `/clear` and another session, the device gets the full list, as before. Fixed on the way: re-reading a long conversation whose bottom starts past the first 2 MB no longer drops its first message.
- Add a 15-second animated README launch film using real captures of the app’s demo build: launch an agent on desktop, follow the same conversation on a phone, approve its test request, then open project tasks and the Board. Includes silent square and 16:9 MP4s, a 720 px animated WebP, and reproducible Playwright/HyperFrames/FFmpeg tooling in `tools/launch-video/`. Animated headlines, camera moves, zooms and a desktop-to-phone handoff surround the unchanged app captures; a subtle button highlight suggests approval, with no hand or simulated controls. Clarify phone home-screen installation without an App Store.
- Play videos in the Files window and from a file named in a conversation, on this computer or a remote machine: MP4, M4V, MOV and WebM open in the browser's own player (inline on iPhone, full screen from its controls) instead of “Binary file”. The video is streamed straight from the agent's machine: whole (200) without a Range header, one byte range (206) with one, as Safari on iPhone and iPad requires, and HEAD gives its headers alone. A video of any size plays and seeks without being held in memory: one process per request opens the file once, takes its size from its metadata and seeks to the range (`dd skip=`), so nothing before the range is read, BusyBox included; it stops as soon as the browser drops the request. Each answer carries an ETag, and `If-Range` with another version gets the whole current file. The first satisfiable range is served, an invalid Range header is ignored. A file is served as a video only when the opened file's container signature matches its extension (`video/*` with `nosniff`). When the browser lacks the codec (a `.mov` outside Safari, for example), the window says so and keeps Open and Download; Refresh tries the player again. Download is unchanged (50 MB max). The file preview no longer reads a whole file to learn its size.
- iPad layout: in portrait (iPad mini 744 × 1133, iPad Air 820 × 1180) the app now uses the computer layout instead of a stretched phone view. The agent list stays a narrow column and slides over the conversation when opened (closed by a tap outside, Escape, or picking an agent); on the home page it opens by itself. Landscape keeps the docked sidebar. On touch tablets buttons are 44 px. Once a hardware keyboard is proven (an arrow, Escape, Tab or a ⌘/Ctrl/Alt chord), Enter sends the message (Shift+Enter adds a line); the proof is forgotten on any touch and when the message field loses focus; otherwise, including with the floating on-screen keyboard, Enter adds a line. Phones are unchanged, including large ones in landscape (932 × 430).
- **A message sent while the agent works is no longer left half-typed or wrongly marked “Not sent”.** Claude Code (2.1.304) puts a message typed during a turn in its own queue and takes it at its next step or at the end of the turn; Codex (0.163) adds it to the running turn at once. wherdr typed it and gave up after 4 seconds when the agent's screen lagged (a long session, a loaded machine): the text could stay in the agent's field until someone pressed Enter, and the bubble said “Not sent” even when the agent took it later. Now a lagging screen gets more time; a send given up takes its own text back out of the field (never anyone else's), and during a turn the message waits as **Queued · will be sent when the turn ends**, then goes once the agent rests, unless its transcript shows the agent took it after all (never twice). Codex's field is checked the same way after Herdr's `agent.prompt`. “Not sent” goes away by itself as soon as the message shows in the saved conversation, and a bubble whose request failed no longer comes back once the server had the message.

## [1.3.4] — 2026-10-18

- Fix **Install herdr-projects** installing a version wherdr cannot read: upstream herdr-projects is now a 1.x that is a different product (a task board, with no projects, `TASKS.md` or threads) and whose first run moves `~/.herdr-projects` to `~/.herdr-projects-legacy`. The button and the copied command now install the 0.2 line from the fork (`herdr plugin install afloury/herdr-projects --ref v0.2.36 --yes`); installing from upstream, even pinned to v0.2.35, is not safe, because the plugin's own `herdr-projects update` would then offer 1.x. Installation is pinned to v0.2.36, which provides prebuilt binaries for macOS and Linux on ARM64 and x86_64; wherdr allows two minutes for the checkout and download. Settings › Plugins › herdr-projects now says when a machine has 1.x (“Not supported”, with the command to go back to 0.2, the warning not to run 1.x over 0.2 projects and a link to upstream's guide), and warns when a 0.2 installed from upstream would update itself to 1.x. Project actions on a machine with 1.x say it is not supported instead of “Projects binary not found”. README, the agent install guide on wherdr.dev and the wherdr skill point to the fork and say 1.x is not supported yet.
- Render plain bullet tasks with the same full-width text and badge footer as other project tasks. Every unfinished task, including custom lists and In progress entries, offers a question draft to the coordinator.
- Render PDF previews with a bundled, lazily loaded PDF.js worker on every device, including iPhone and iPad: all pages fit the window, with Retina canvases rendered near the viewport and released off screen. Open and Download keep their existing URLs.

- Fix missing Codex conversations and messages reported as “Not sent” on remote Linux machines using dash when a recent session day has no folder. Remote folder and file reads now identify missing paths independently of shell error wording, including byte-range reads.
- Say why a conversation is missing when Herdr's integration of the agent is not installed: instead of “No conversation for this agent yet.”, the conversation of an agent already at work (or running before wherdr started) explains that wherdr cannot find it without the integration, shows the exact command (`herdr integration install codex`, `claude` or `omp`) to run on the agent's machine, then restart the agent, with Copy command and View terminal. wherdr reads `herdr integration status` on that machine (cached for a minute) only when a conversation is not found; a brand-new agent that has not been asked anything still shows “No conversation for this agent yet.”
- Fix project skills and commands missing from the “/” menu of a Claude Code conversation when the agent runs in a subfolder: like Claude Code, wherdr now reads the `.claude/skills` and `.claude/commands` of the pane's folder and of each parent folder, up to the Git root and never past the home folder. When macOS refuses to list those folders (a project under Documents, Desktop… on a Mac reached over SSH without full disk access), the menu now says so, with the setting to turn on, instead of silently showing no project commands; typed in full they still work. A skill or command added on the machine shows up in the menu within about 20 seconds, without reloading the app.
- Fix Codex being interrupted by scrolling its terminal: Codex tracks the mouse, so each scroll becomes a wheel report written to its terminal. A trackpad flick sent about 60 of them a second; when Codex read them late, the tty buffer filled up (about 1 KB on macOS) and a read could end right after the Escape that starts a report. Codex took it for the Escape key, interrupted its turn and typed the rest (`[<65;76;23M`) into its field. Scrolls are now merged and sent at most every 75 ms (a two-second flick: 270 bytes instead of 1,200).
- Show a Codex turn stopped by Escape as “Interrupted” in the conversation, as for Claude, and show text left in Codex's input field above the message field (it would otherwise be sent glued before the next message), with a button to clear it.

- Fix “No subfolders” shown for a folder that macOS refuses to list (Documents, Desktop, Downloads… over SSH without full disk access): the folder browser now says “macOS blocks access to this folder” with the setting to turn on (Remote Login › “Allow full disk access for remote users” on a remote Mac, Full Disk Access on this Mac), or “Permission denied” for plain Unix rights. Parent and the path field stay usable. The Files window reports the same refusal instead of an empty folder.

- Preview PDFs in the Files window and from a file named in a conversation, on this computer or a remote machine, with PDF.js (up to 50 MB, like Download). **Open** shows the same PDF in a new tab, where an iPhone uses its native viewer with every page. The PDF is served as `application/pdf` with `nosniff`, framed by the app only, and runs nothing in wherdr's origin; other binary files still show “Binary file”, and Download is unchanged.
- Passkey lock: the duration chosen in Settings → Security is now the only rule. The passkey is asked again at the first opening after the last unlock plus that duration, used or not in between; the 12-hour idle lock is gone. Open sessions move to the new rule without a new unlock, and a changed duration applies to them right away (a session in use is not cut on the spot).
- Release unmounted conversations while keeping per-agent drafts, attachments, pasted text and prompt-history draft restoration persistent.

- Fix a message ending with a backslash never reaching Claude Code: Claude reads “\\” then Enter as a line break, so the message stayed in its input field while wherdr showed it as sending. Such a message is now typed with a trailing space that Claude drops, and submitted with its backslashes intact; a send that leaves part of the message in the field is reported as not sent.

- Fix Claude Config tab clicks using the real focus legend, verify each tab transition, and report failed switches.
- Lighten an open tab: the interactive-terminal window is driven by state changes and one timeout at the end of its debounce instead of a 100 ms poll; the Markdown and question caches are capped in characters, least recently used first, and drop the earlier versions of a reply still being written; the Claude and omp spinners stop while the page is hidden and resume on the right frame and elapsed time.

- Recall previous messages and slash commands with ↑/↓ in the message field, with per-agent history and draft restoration.

- Make native menu arrows responsive, focus Claude settings tabs before switching, show the live Codex usage terminal with its subtitle, and dismiss stale command previews when native controls appear.

- Refresh consecutive agent questions faster and refuse outdated card answers, including keyboard confirmation, typed replies and menu clicks. Identify full questions before display truncation. Re-read viewed cards independently of slow batches with reserved RPC capacity; keep newer captures when an older batch completes. Menu clicks identify the target and its details across scrolling. Publish a viewed pane as soon as its read completes; keep native forms disabled with an explanation during read failures and bound screen-read concurrency.
- Native-answer validation and input are separate Herdr RPCs: Herdr protocol 22 has no conditional send. A question can still change between the checked read and key injection, or recur identically; this race is not closed by wherdr.

- Use “Done” consistently for completed project threads and “Mark done” for their action, sharing the Board’s status labels.
- Fix npm release archive paths and allow manual publication of an existing release from `main`.
### Added

- **Board project filter**: the filter button in the Board header hides chosen projects, or the
  agents outside projects (**Other agents**). The choice is kept on the device; column counts
  follow the filter, and a new project shows until you hide it.

## [1.3.3] — 2026-10-12

### Added

- **Live terminal window for interactive agent screens**: ambiguous menus and panels open
  the real pane in a modal window, with a key bar and an always-visible Close button.
  The scrim of the other windows covers the whole app and keeps clicks and focus in the
  terminal; a click on it closes the window, Escape goes to the agent. In a split, only the
  cell in use opens it.
  A stable return to the message field closes it; manual dismissal lasts for that interaction.
  The window fits the pane to its container and releases its existing size lease when closed.
  Existing native questions, approvals, menus, waiting screens and Claude settings cards
  retain their controls, compact-card previews, one-tap answers and notifications.
  The window is a fallback after their recognizers, with explicit exceptions for
  Codex's two-column `/usage` and Agent Command Center.
  Codex `/usage` is no longer copied into a static result and a guessed two-column choice list.
  The browser demo includes a scripted version of the interactive usage screen.

- **Project panel › Settings and Memory tabs**, both read-only. **Settings** shows what
  PROJECT.md sets (name, goal, coordinator and thread profiles, parallel threads, auto-resolve
  delay, nudge, mute, repositories), with the plugin's default marked for a key the file leaves
  out; safety settings are not shown. **Memory** lists MEMORY.md and the files of `memory/` with
  the title and hook the index gives them, and opens one as Markdown. With six tabs the bar
  scrolls sideways on a phone; a fade on its edge says there are more.
- **Project panel › Inbox and Routines tabs**. **Inbox** lists the project's unhandled inbox
  items (a thread's new report, a routine due, a machine out of reach…), oldest first, with the
  thread's title when the item is about one; **Done** marks one as handled (`herdr-projects
  inbox done`). **Routines** shows each routine's schedule, whether it is enabled, its kind and
  its last and next run, read-only: approving or switching a routine stays in the terminal.
  herdr-projects has no JSON for either yet, so the inbox is read from the project's `inbox/`
  files and routines from the tab-separated output of `routine list`, whose run texts are shown
  as printed.
- **Project panel › Threads tab**: every thread of a herdr-projects project, as `herdr-projects
  thread list` gives it. Open threads sit under their group (Your turn, Ready for review,
  Working…) with machine and profile; resolved ones stay in their own folded section, by pages of
  30. One filter covers both (ID, title, machine, profile). A tap opens the thread's record
  (`thread show`): state, Next list, branch, dates, and its actions, run by herdr-projects on
  the coordinator's machine: **Acknowledge**, **Restart**, **Stop** and **Resolve** (the last two
  ask first), plus Open agent, View report and Pull request. The panel now has tabs (Tasks,
  Threads). Nothing changes without herdr-projects.
- **Diff review on a line or a block of lines**: in Changes, comments start from the gutter and
  the code is plain text that can be selected and copied — a click on a line no longer creates a
  comment. With a mouse, a **+** shows on the hovered line: click it, or press and drag over
  other lines for a block (Shift+click changes the block of the open editor). On a phone, tap a
  line number, tap another line to extend, then **Comment** in the bar pinned at the bottom. On a
  keyboard, arrows move between lines, Shift+arrows choose a block and Enter opens the editor;
  ⌘/Ctrl+Enter saves, Escape cancels without closing the window. A block stays within one hunk.
  Each comment is a thread under the last line of its block, with its lines ("Lines 12–18"),
  Edit and a two-step Delete; drafts, including an editor left open, are kept per agent on the
  device, and a block that leaves the diff or whose code changed is flagged after refresh. Send review appends
  `file:12-18 — remark` and a short excerpt of the block, grouped by file, to the message draft
  without sending it or replacing existing text. Old-line labels for deletions, remote agents
  and demo support.
- Publish checksummed GitHub release packages independently of npm moderation. Native
  plugin installs and one-tap updates verify these packages, including the agent skill;
  Homebrew uses the same GitHub archive. npm publishes that exact archive separately.
  Registry and formula availability gate update notices; the legacy GitHub latest marker
  advances automatically only when existing 1.3.x updaters can safely install the version.
  Plugin installs fall back to the prebuilt npm archive before compiling. Preserve validated
  update notices on transient failures; require a prepared draft with notes before publishing.
  Release readiness reports missing npm/Homebrew conditions and leaves an unchanged latest alone.

- Bundle the wherdr agent skill in npm / Homebrew packages and Docker images. Native
  starts and one-tap updates refresh the shared host copy; the Herdr Docker plugin
  extracts it after pulling the image. Manual Docker installs have a host-side helper.
  Existing unrelated skills are preserved, and missing agents or write failures do not
  prevent startup. Document plain task URL links in the skill.

- **Board**: one view of everything, in four columns (Blocked, Todo, Ongoing, Finished): every
  agent pane, also outside projects, and with herdr-projects every project, thread and
  `TASKS.md` task, read for all projects at once (`GET /api/board`). Opened with `H` or the
  board button above the agent list; each card opens its Project panel, thread, report or
  agent. Moving a task card (drag and drop on a computer, **Move to…** everywhere) sends the
  coordinator the Project panel's message, or the new `↳ Mark blocked`, `↳ Move to To do` and
  `↳ Mark done` (coordinator rules and `skills/wherdr/SKILL.md` updated). Thread and agent cards
  follow their state. English and French, phone and computer, demo included.
- **Inline diff review**: comment on lines in Changes, edit or delete remarks, and keep a
  device-local draft per agent. Missing lines are flagged after refresh. Send review appends
  grouped file/line remarks to the message draft without sending it or replacing existing text.
  Includes old-line labels for deletions, keyboard/touch controls, remote agents and demo support.
- **Yes / No in one tap**: a closed question of an agent's reply now has **Yes** and **No** next
  to its `↳ Reply`, in the three reply styles. A tap quotes the question and writes the answer
  under it, as Reply and typing would; nothing is sent, so several questions are answered in a row
  and the keyboard stays down on a phone. The other answer replaces the first, typed words are
  never replaced. Offered only when yes or no answers the question in full: a single sentence
  with a yes/no opening, no alternative, no interrogative word and no negation; otherwise Reply
  alone.
- **Decision tables answered row by row**: under a Markdown table of numbered questions (a
  number column, and a question column known by its header, by its question marks or by an advice
  column next to it), **OK to all** accepts the whole table, and each row has **Yes**, **No** and
  `↳`. Every answer names the message and the row it refers to
  (`↳ Quote decision 11:37 #3 : … —`, then `Yes`), so an answer to an earlier table is never read
  as an answer to the agent's last message. Composed in the field, sent by you; a table of another
  shape gets nothing.
- **N questions unanswered** above the field: the questions of the agent's last message, and the
  rows of its decision tables, that the draft does not answer yet. A tap scrolls to the first
  one. It goes once everything is quoted or answered and when the message is sent, never shows
  for earlier messages or while the agent works, and takes no room: nothing moves when it comes
  or goes. When the message asks one thing only, any typed words count as its answer.
- The demo's Claude agent now ends its reply with a closed question, to try the one-tap answers.
- **Restart after Codex updates itself**: when Codex's own installer exits to its shell,
  a Your turn card offers a one-tap restart and sends the usual attention notification.
  A new conversation reuses its launch command; an existing one can resume its exact session
  or start fresh. If the session is uncertain, Resume opens Codex's conversation picker.
  Restart checks the foreground process and the unchanged empty prompt before typing.
  Dismiss puts the card away and gives the pane back as a plain shell; the messages that waited
  for the restart go back into the message field.
- **Browse files** in an agent's ⋯ menu: a read-only browser of its project (the Git root, or the
  agent's folder outside Git), opened on the agent's folder. Folders and files with their sizes, a
  breadcrumb to go back up, text files with line numbers (first 256 kB), images up to 2 MB.
  Hidden files (name starting with a dot) are shown; **Show hidden files** hides them, remembered
  on the device. Local and remote machines alike; nothing above that root is shown, symlinks
  included, and nothing is written.
- **Preview** and **Download** on a file path in an agent's reply (and on a sent attachment),
  whatever machine the agent runs on: Preview shows the file in a window like Browse files, and
  Download saves it on the device you are using, where Copy path alone did not help when the
  agent runs on another machine. Browse files' preview gets a **Download** button too. Files in
  the home folder only, symlinks included, up to 50 MB.
- **Discuss a point**: a list item or a paragraph of an agent's reply that asks nothing can now be
  quoted in the field like a question, to answer it in the same message. Not offered on code,
  tables, quotes, titles, an introduction ending with a colon or a point of one or two words.
- **Settings › Conversation › Reply style**: three ways for a reply to offer its questions and
  points, saved on the device. **Icon** (default): a small `↳` after each question and a grey one
  after each point (on hover on a computer, always there and pale on a phone). **Tap the text**:
  no button, the underlined question is tapped; a point is clicked on a computer, and on a phone
  tapped once to show **↳ Discuss**, so that a tap while reading never quotes. **List under the
  message**: a number after each question, the questions listed under the message, and
  **+ Quote a point** to pick a point, offered only when there is a choice (a list item, or two
  points or more), not under a reply of plain prose. All of them work with the keyboard.

### Changed

- **One syntax for every reference: `↳ <type> <reference> : <excerpt> —`.** Replying to a
  message, quoting a question, a point or a passage, answering a row of a decision table and the
  Answer / Clarify / Comment actions of the Project panel all write the same kind of line, the
  answer on the lines below: `↳ Quote message 11:37 : I can merge the PR —`,
  `↳ Quote point 11:37 : … —`, `↳ Quote decision 11:37 #3 : … —`,
  `↳ Quote decisions 11:37 #1-4 : … —`, `↳ Decision: <task> —`. The reference ends with ` —` at the
  end of its line only (an excerpt may hold dashes), a long excerpt is cut with `…`, and several
  references fit in one message. A short code after the time or the row (`11:37 #3 ~k3f`) tells
  apart two messages of the same minute and two tables of one message, so an answer never
  replaces the answer to another table; the field draws it dimmed, the sent quote leaves it out.
  **OK to all** names the rows the table really has (`#1,4`, not `#1-4`, when rows 2 and 3 do
  not exist). The field draws each one as a token and the sent bubble as a
  quote that leads to the message it names. **Reply** under a message no longer opens a box above
  the field: it adds its line like the others. A `>` typed at the start of a line is plain text
  again; messages already sent with `> ` lines still show as quotes. Pasted text never becomes a
  reference: a pasted line that reads like one gets a `\` before its `↳`, and a **Pasted text**
  card is sent exactly as pasted. The Project panel drafts that started with `↳` now put the
  answer on the next line instead of after the dash, and **Problem** and **Question** write the
  same kind of line (`↳ Problem: <task> —`, `↳ Question: <task> —`) instead of `✗ Problem: … — `
  and `? Question: … — `; the `wherdr` skill and the coordinator rules explain the new lines.
- **Quoted replies: two choices.** Settings › Conversation › Quoted replies keeps "Tokens, native
  field" (default) and "Plain text", the same `↳ … —` lines shown as text, as a fallback. The
  experimental "Tokens, rich field" is removed; a device set to it moves to the native field.

- **↳ Reply looks the same wherever the question is**: the button of a question that ends a
  message was only shown on hover on a computer, while one in the middle of a paragraph stayed
  visible. Both now show the same way, and the labelled tag gives way to the icon (or to the
  style chosen in Settings).
- **Compact list by default**: the agent list (home screen on a phone, sidebar on a computer)
  now shows one line per agent or space unless you chose otherwise. A device where Settings ›
  Appearance › Home screen › Compact list was never touched switches to the compact list; a
  device where it was turned off keeps the detailed cards. Turn it off there to get the preview,
  folder and model back on the cards.
- **One-tap answers in the compact list**: the one-line card of an agent waiting for an answer
  opens on its question, the requested action and the same answer buttons as the detailed card,
  then folds back to one line once answered. The other cards stay one line.
- **Quoted replies: tokens in the native field by default.** Settings › Conversation › Quoted
  replies is one list for the device in use, instead of one for a computer and one for a phone.
  "Tokens, native field" is the default and no longer marked experimental. Every device moves to it once, whatever it had saved (a choice could not be told
  from the former default); a choice made afterwards is kept. The preview plays once instead of
  looping, and has a **Replay** button like the typewriter preview.

### Fixed

- Show Claude usage-limit waits above the conversation field with automatic resume, cancel,
  usage credits and reset actions when offered, without opening the interactive terminal.
- Disabled routines and resolved threads (their record in the Project panel, their card on the
  Board) use neutral gray badges; enabled routines stay green.
- A pane whose agent changed while its session stayed the same could show an empty
  conversation ("No messages yet.") until a new message arrived: its transcript was read as the
  other agent's. A transcript is now always read as the kind its file says.
- Preserve unchanged skill files and repair only recorded managed broken links. Respect
  `WHERDR_SKILL=off` and persistent uninstall across starts and updates. Docker extracts
  only skill data with the local helper and the one-command installer refreshes it too.
  Bound updater refreshes, preserve service paths, and report manual helper failures.
- **Back pressed while the app loads**: an address change that arrived during startup (Back
  right after a reload, a hash set as the page loads) was undone, and the app stayed on the view
  it started on. The last address asked for now wins.
- The manual Homebrew formula update uses the authenticated GitHub user's noreply
  identity in its temporary clone, including on machines without a Git email configured.

- **Project panel messages never answer the coordinator's screen**: a button pressed while a
  Claude or Codex coordinator waited on a question or a permission dialog typed its message there
  and pressed Enter, which could answer it. Panel and Board messages now always go through the
  message queue, held until the coordinator's input field is back, and are refused when the pane
  no longer runs an agent. One task message is sent at a time, app-wide.
- **TASKS.md lines are cleaned before use**: control characters, terminal escape sequences and
  invisible direction marks in a task line are removed, so a button never types them into the
  coordinator's terminal. Very long lines (over 2,000 characters) are ignored, and headings are
  read without a regular expression that could stall the server on long runs of spaces.
- **Tab threads open from the Project panel**: a thread opened as a tab of its coordinator has no
  pane name; it is now found by its herdr-projects token.
- **One diff line per row in Changes**: since inline review, every line of a diff was 44 px high
  (a blank line after each one) with the comment marker under its line number. A row is one line
  of code again, on a computer and on a phone; the marker shows beside the number on hover or
  keyboard focus.
- **Long folders scroll in Files**: a folder taller than the window (1500 files, for example) did
  not scroll with the wheel, the trackpad or a finger, so its last files were out of reach. Changes
  had the same defect, and its review bar now stays pinned while the diff scrolls.
- A confirmation asked from an open window (a sheet on the phone) showed behind it; it now
  sits above every window.
- **Pasted text cards on every device**: a message with typed words and a text pasted into the
  field showed its card only on the device that sent it; elsewhere it was one long folded message.
  The server now remembers which parts were pasted (`pastes.json` in its data folder, the last 100
  texts, each for 30 days), so every device shows the same card, for Claude, Codex and omp, queued messages
  included. Not covered: a paste typed into a Codex or omp terminal, and messages sent before
  this version.
- **Codex restart after an update**: Project panel messages wait instead of being typed
  into the stopped shell. Unfinished quotes and heredocs refuse a restart; uncertain
  transcripts offer both choices without reusing a contradicted session ID. A rapidly
  replaced Codex keeps its own launch arguments.
- **Terminals in split panes**: every visible terminal fills its cell and stays connected
  when focus changes. Moving focus routes keyboard input without replacing terminal instances.
  Divider resizing updates all terminals while dragging. Leaving the tab restores original
  sizes, respecting later resizing by a Herdr client. The browser demo follows the same sizing
  behaviour and places short Claude exchanges at the top without inserting blank rows.
- **Panes side by side on a computer**: with the default background (Settings › Appearance ›
  Desktop › Background "wherdr grid"), a conversation shown next to another pane had the dotted
  grid and the two lines of the reading column running through its messages and around its
  field. A pane in a split is back on a plain background, full width; the grid stays in the
  margins of a pane opened alone. Seen in the online demo, the same in the app.
- **Blocking prompt on the "wherdr grid" background**: the grid no longer shows behind the
  question and its choices; the reading column stays plain and framed there too.

## [1.3.2] — 2026-10-10

### Added

- **The tailnet address enables itself**: wherdr reads what `tailscale serve` publishes on its
  machine (at startup, every 30 seconds, and when an address it does not know is opened) and
  adopts the HTTPS address that points to its own port: allowed host and `APP_URL`, with no
  visit to Settings › Phone, so a server without a screen works too. An address removed from
  `tailscale serve` is refused again. In Docker, wherdr reads Tailscale's socket, mounted by the
  new `docker-compose.yml` (`/var/run/tailscale`; it gives the container Tailscale's local API
  with the host user's rights, see the README, and can be removed); the address it suggests now
  carries the machine's name, not the container's. Nothing a request sends can enable an
  address, and one that `tailscale funnel` opens to the Internet is never adopted.
- **The installer sets the phone up in Docker**: it offers to run `tailscale serve` (asked
  first), hands the address to wherdr and waits for it to answer. Run again later, it checks the
  phone address of the wherdr already installed.
- **Project panel › Add info**: each working thread (its card under In progress, or the In
  progress task of a thread) has an **Add info** button. It opens a multi-line text field (a
  full-screen sheet on the phone); what you type is sent to the coordinator as
  `↳ Info for t-NNNN: …` (`↳ Info pour t-NNNN : …` in French), and the coordinator passes it on
  to that thread as is. The `wherdr` skill and "Copy rules for the coordinator" describe the new
  message.
- **wherdr.dev for search engines**: `sitemap.xml` generated at build time with the date of each
  page's last change, a `robots.txt` that names it, a canonical link, complete Open Graph and
  Twitter Card tags with a new 1200×630 share image, and `SoftwareApplication` structured data.
  The demo and the installer script stay out of search results.
- **Update in one tap**: with the Herdr plugin (Node.js mode), a global npm install or Homebrew, the
  "wherdr X.Y.Z is available" banner (home screen, Settings › About) has an **Update** button, for
  a session on this computer or unlocked with a passkey. wherdr installs the new version in a
  detached process, restarts, and waits for `/api/health` to report it; the app shows an
  Updating screen and reloads on the new version. A version that does not answer within 60 s is
  rolled back by itself (previous plugin copy, previous npm version, previous Homebrew keg), and
  the app says "Rolled back to X.Y.Z". Log: `~/wherdr/update.log`. Docker and npx keep showing
  the command.
- **Browser demo at [wherdr.dev/demo](https://wherdr.dev/demo/)**: the real app, built with
  `npm run build:demo` (static, no server), on scripted agents that run in the page — two
  projects, Claude Code, Codex and omp in different states, a split with a dev server, the Project
  panel, diffs, terminals. Sending a message gets a scripted answer, sometimes after an
  Approve / Deny card. Nothing runs: `fetch` and `WebSocket` are answered in the browser and every
  other request is refused. Linked from the top of the site and of this README.
- **Long pasted text as a card**, like Claude Desktop: a pasted log or long text (more than 12
  lines or 1,500 characters) shows as a "Pasted text · N lines" card under the message, with its
  first lines. A tap opens the whole text in a scrolling window (a sheet on the phone), in a
  monospace font for a log, with **Copy**. Pasting such a text into the message field adds the
  card instead of filling the field; it can be removed, and is sent to the agent as it is.
  Claude's `<pasted_content>` blocks are recognized; for Codex and omp, the texts pasted from
  this device are.
- **Long typed messages fold** after about 12 lines, with a fade and **Show more / Show less**.
- **Continue on the tailnet address**: a passkey only works on the address it was created on.
  When wherdr's tailnet address is published and answers, the setup guide opened on `localhost`
  shows a **Continue on <machine>.<tailnet>.ts.net** button that reopens it at the same step
  there (`#/setup?step=…`), and the passkey card (guide and Settings › Security) sends the lock
  to that address. No automatic redirect. The Herdr plugin (first install, **Open**),
  `wherdr open` and the installer's summary use that address too when it is already published,
  and `wherdr phone` makes wherdr adopt an address published by hand (`APP_URL`).
- **Why wherdr**: a section at the top of the README and on wherdr.dev that says in six points
  what wherdr adds to Herdr.

### Changed

- **Setup guide for agents** (`https://wherdr.dev/agent.md`): a third of its size, so fetch
  tools return it whole (it also says how to read the raw file). The agent detects what is
  installed before asking (wherdr, herdr-projects, Tailscale), sets the phone address through
  wherdr instead of editing `plugin.env`, offers no login service to a plugin or Homebrew
  install, and finishes on the tailnet address: passkey with the bootstrap token, then the phone.
- **Settings › Appearance › Theme**: the theme list is split into three titled sections —
  wherdr (Titanium first), Agents (Claude Code, Codex, omp, omp Light) and Herdr (Follow Herdr,
  herdr.dev and Herdr's built-in themes). Each theme carries its section in `app/utils/themes.ts`.
- **Website install section**: three tabs side by side — curl (the one command, selected by
  default), Package managers (Homebrew, npx, bunx, pnpm dlx) and Herdr plugin — above the
  "Ask your AI agent" card, instead of a folded "Other ways" block. The Docker-by-hand tab is
  gone from the site; Docker stays documented in the README and through `WHERDR_MODE=docker`.

### Fixed

- **↳ Reply on a question in the middle of a paragraph**: a question followed by other
  sentences ("Shall I start step 1 now? A slot is free.") now gets its **↳ Reply** button, placed
  right after the question; the quote added to the field is the question alone, not the
  paragraph. A paragraph or list item with several questions gets one button per question, in
  order (questions that follow each other stay one quote). Still no button for a "?" in code, in
  a URL, in quoted words (`You asked "can it be faster?"`), in a title or a table, nor for a
  question the agent answers itself ("Is it done? Yes.", "Why? Because…"). On a computer, a
  button in the middle of a paragraph stays faintly visible instead of appearing on hover.
- **A pane gets its size back when wherdr's terminal closes.** Opening the terminal on a phone
  resizes the real pane to about 40 columns, and with no Herdr client attached to lay it out
  again (a machine driven from afar) it stayed that narrow: the agents' screens were cut (omp's
  model selector, its status line without the model…). wherdr now remembers the pane's size when
  its first terminal opens and gives it back when the last one closes — after 2 seconds, or
  30 seconds after a connection that dropped (locked phone, lost network), so a terminal that
  comes back keeps its size. A size set meanwhile by an attached Herdr client is left alone, and
  the sizes to give back survive a restart of wherdr. The width is read from the pane's PTY;
  in Docker, where it is out of reach, the pane gets the width of Herdr's layout.
- **Docker: the machine is no longer called "wherdr"** when `HOST_LABEL` is missing from `.env`
  (the container's host name was shown, so Settings › Plugins read "wherdr · Not installed").
  wherdr then shows the name Tailscale gives the machine, and the installer writes the host's
  short name (without its domain) in `.env`. A `HOST_LABEL` you set, or a name chosen in the
  app, still wins.
- **Settings › Plugins**: the button says **Install herdr-projects** instead of **Install**.
- **"This address isn't enabled yet" (403) on a server without a screen**: the page no longer
  only says to open wherdr on the computer. It gives the command to run on the machine
  (`wherdr phone`, or the installer again for Docker and the Herdr plugin), and the address is
  now enabled without it in the usual case (see above).
- **Phone address checks** (`wherdr phone`, the installer, the plugin) ask `/api/health`, which
  goes through the host check, instead of the static manifest, which answers for any host name:
  an address wherdr refuses is now reported as refused, not as answering.
- **Setup guide and Settings › Phone opened on the tailnet address**: they show that address and
  its QR code instead of asking to open `http://localhost:7683`.
- **Project panel**: opening it with the board already loaded (reopening a coordinator) no longer
  breaks it with "Cannot access … before initialization".

## [1.3.1] — 2026-10-08

### Added

- **One install command for macOS and Linux**: `curl -fsSL https://wherdr.dev/install | sh` now
  checks Herdr (and links https://herdr.dev when it is missing), then installs the wherdr Herdr
  plugin: wherdr in `~/wherdr`, started now and with Herdr, its setup guide opened in the browser
  and **prefix+i** for its panel. On a Mac without Node.js 22 it offers `brew install node`; on
  Linux, Docker works too. A wherdr that already runs is never replaced: the script says so and
  offers its update; a `wherdr` container managed from another folder is never touched. On a
  server without a screen (or over SSH) it opens nothing and prints the address, an `ssh -L`
  tunnel and the phone steps. `WHERDR_MODE=docker` keeps the previous Docker Compose setup.
- **Herdr plugin**: `WHERDR_NO_BROWSER=1` in the environment of the install opens no browser.

- **Homebrew**: `brew install afloury/tap/wherdr`, then `brew services start wherdr` runs it now
  and at every login, and `wherdr open` opens the setup guide. The first install also brings
  Homebrew's Node.js. A Homebrew install shows `brew upgrade wherdr` in the update notice. Each
  version tag updates the formula in `afloury/homebrew-tap` when the `HOMEBREW_TAP_TOKEN` secret
  is set.
- **Animated packets** switch under Settings › Appearance › Desktop › Background › wherdr grid
  (on by default): off, the dotted grid stays still. Saved on the device.
- **Install it as an app**: README section and website block on installing the PWA from Safari
  (iPhone, Mac), Chrome, Edge, Brave and Android; Arc cannot install web apps.

### Changed

- The agent list header shows the wherdr server version next to Herdr's
  (`WHERDR 1.3.1 · HERDR 0.9.3`); a tap opens Settings › About.
- The plugin button left the agent list header: with a single machine, plugin actions are in the
  **…** menu of the machine's session row. wherdr's own plugin actions are no longer listed, and
  actions that open a pane or popup in Herdr say **Opens in Herdr**.

### Fixed

- **Claude Code settings card (`/usage`, `/status`, `/config`, `/stats`)**: recent Claude Code
  versions draw the settings panel with a key legend, so wherdr took it for an interactive menu
  and showed its text squashed on one line. The card is back: tabs read from the screen (Stats
  included, robust to a tab more or less), active tab highlighted, usage gauges with their reset
  time (an empty 0 % gauge too), the rest as readable lines without the keyboard help.
- **Stop on a Claude Code `!` command**: Claude puts the cancelled command back into its input
  field (shell mode), which kept every following message "Queued · will be sent when the agent's
  input is free". From the conversation, Stop now empties Claude's field when it holds exactly
  the command wherdr sent, and the command comes back into wherdr's field, like an interrupted
  prompt.

- **Stop on an omp `!` / `$` command**: the cancelled command no longer comes back as
  "Queued · sending…" (then "Not sent"). omp writes nothing for it before the first prompt of a
  session; seeing the run on omp's screen is now enough to take the message off the queue.

- **`wherdr` command on a Homebrew install**: `status` and `doctor` show the Homebrew service
  (`brew services`) instead of "started another way" / "not installed"; `logs` reads its log
  (`$(brew --prefix)/var/log/wherdr.log`); `start`, `stop`, `restart` and `service install` point
  to `brew services start|stop|restart wherdr`.

- **Interface language**: without a saved choice, wherdr follows the browser's first preferred
  language it speaks (English when English comes first), instead of switching to French whenever
  French is anywhere in the list.

- **No "New version available" banner right after an install or update**: a service worker left
  by a previous install on the same address, or a new version deployed while the app was closed,
  is now activated silently when the page opens (the page already runs the new build). The banner
  only appears for an update that arrives while the app is in use, so nothing being typed is lost.

## [1.3.0] — 2026-10-08

### Added

- **Herdr key for the wherdr panel**: the plugin install appends one marked `[[keys.command]]`
  block to Herdr's `config.toml` on the first free key of `prefix+i`, `prefix+u`, `prefix+y`,
  `prefix+m`, `prefix+alt+w` (never one Herdr or your config already binds), reloads Herdr's
  config and prints `Press prefix+i in Herdr to open the wherdr panel.` The panel shows the key;
  `sh scripts/herdr-plugin.sh key uninstall` removes the block.

- **Other private networks** (README): wherdr works with any private network that gives it an
  HTTPS address with a valid certificate. Headscale, NetBird, ZeroTier and WireGuard use a
  reverse proxy on the private address (Caddy, certificate from the DNS challenge) and `APP_URL`;
  Cloudflare Tunnel only behind Cloudflare Access, with an explicit warning. Settings › Phone
  links to it ("Using something else?"), and so do wherdr.dev, `llms.txt` and `agent.md`.
- **Setup guide** at first launch, a centered modal over the blurred app on a computer, full screen on a phone: what wherdr is, the
  Herdr version and the agents found on this machine (or how to start one), the phone
  (Settings › Phone's Tailscale setup), then the passkey lock and notifications. Skip is always
  there; finishing or skipping is saved on the server (`data/onboarding.json`, tied to the
  machine), so other devices do not show it again. Reopen it from Settings › About. A phone
  already on the tailnet address gets Add to Home Screen (iOS and Android) instead.
- Settings › Phone: Check, Check again and publishing now show their result next to the button,
  with the time of the check: "Reachable", or the precise cause (address not found, connection
  refused, timeout, invalid certificate, no HTTPS on the port, not https://, something else
  answering with its HTTP status). The state rows flash when refreshed. In Docker, the
  `tailscale serve` command keeps the HTTPS port of an address already published on another port.
- The Herdr plugin opens the setup guide in the browser at the end of the first
  `herdr plugin install` (`open` on macOS, `xdg-open` on Linux with a display); updates and
  headless servers open nothing, the address is printed.
- wherdr.dev: the Install section recommends a method for the visitor's system (macOS: the Herdr
  plugin; Linux: the install script) and lists the prerequisites (Herdr, Tailscale for the phone).
- **Settings › Phone** ("Use it on your phone"): live state of the phone address, checked by the
  server. Native mode: **Make wherdr reachable from my phone** runs `tailscale serve` (asked
  first; private to your tailnet), **Remove from my tailnet** undoes it. Docker: the exact
  command with Copy, then the address it printed, checked through Tailscale's DNS. Once the
  address answers, wherdr sets `APP_URL` to it (`data/app-url.json`, no restart; an HTTPS
  `APP_URL` in the environment wins) and only then shows the QR code. Known Tailscale errors
  (HTTPS certificates off, Linux operator rights, not connected, port used by another service)
  are explained with a link. Only for this computer (localhost, not through a proxy) or an
  unlocked session.
- The Herdr panel is reduced to the state, **O** Open wherdr and **P** Set up my phone (opens
  Settings › Phone); the other keys stay as a quieter fallback. `wherdr phone` prints the real
  state and that page's link. The QR code is never shown for an address that does not answer.
- `wherdr` agent skill (`skills/wherdr/SKILL.md`) for herdr-projects coordinators: the
  `TASKS.md` lists and badges the Project panel reads, `(agent → t-NNNN)`, and what to do with
  each message its buttons send. The Herdr plugin links it into `~/.claude/skills` and
  `~/.agents/skills` (Codex, omp) when those agents are installed, never over a foreign skill;
  `herdr-plugin.sh skill uninstall` removes the links.
- npm package `wherdr`, prebuilt: `npx wherdr`, `bunx wherdr` or `pnpm dlx wherdr` runs it
  without cloning or building. Installed globally (`npm install -g wherdr`), the `wherdr` command
  also has `start` / `stop` / `restart` / `status` (background server, pid and log in `~/wherdr`;
  *started* only once the port answers, otherwise the end of the log), `logs [-f]`, `open`,
  `phone` (tailnet address, `tailscale serve` command, QR code), `service install|uninstall`
  (macOS LaunchAgent or `systemd --user` unit with the absolute runtime path) and `doctor`.
  Published by `.github/workflows/npm.yml` on each version tag (npm Trusted Publishing). The
  website's install section adds npx, bunx and pnpm dlx tabs.
- Herdr plugin: `herdr plugin install` (exact command in the README) now starts wherdr at the end of the install
  (`✓ wherdr is running → http://localhost:7683`), or says why it could not without failing the
  install. One **wherdr** action opens a panel: state, local and tailnet addresses, version, mode,
  auto-start, the phone QR code, and keys S start, X stop, R restart, O open, L log, U update,
  A login service on/off, P phone setup, Q quit (also `wherdr panel`). In native mode wherdr runs
  from `~/wherdr/app`, which outlives Herdr's temporary build folder and plugin updates. The other
  actions are gone, except **wherdr: open in the browser**. The README and the website give the
  three-step path and how to uninstall (Herdr has no uninstall hook).
- `WHERDR_SERVICE_NAME` names the login service (LaunchAgent `dev.<name>`, unit `<name>.service`)
  for a second wherdr next to the usual one.
- Herdr plugin: wherdr installs with `herdr plugin install` (`herdr-plugin.toml` at the root; exact
  command in the README). It runs the published Docker image on Linux when Docker Compose works, Node.js
  22 otherwise (always on macOS), from `~/wherdr`; starts wherdr detached with Herdr unless
  something already answers on its port; and adds Start, Stop, Restart, Status, Open, Update and
  Phone setup actions. Stop only stops what the plugin started. The website's install section
  lists it as its second method, after the one-line installer.
- Settings › Conversation › Quoted replies is now a choice of how the field shows the quotes, per
  device (computer and phone): "“>” lines" (plain text, default), "Tokens, native field" (the
  plain field, its quote lines drawn as tokens: typing, dictation and autocorrect unchanged) or
  "Tokens, rich field"; both token options are marked experimental. The preview shows the chosen
  option; a former switch turned on keeps the rich field.
- Chat: images an agent's tool returned (omp `read` of a PNG, a screenshot, Claude `Read`,
  Codex `view_image`) show as thumbnails under the action, even when the action block is
  folded, and open in the image viewer. An image already shown higher up (a photo you sent that
  the agent reads back, even re-encoded, or the same bytes read twice) shows as a small
  "↑ Same image as above" link instead, which opens it in the viewer.
- Settings › Appearance › Desktop (computer only): Background "wherdr grid" (default) shows the
  website's dotted grid with light packets in the margins of the conversation; "herdr grid" keeps
  the flat line grid. Content width moved here from Settings › Desktop. Phones show no grid.
- Component tests (Vue components mounted in a Nuxt environment) and end-to-end tests in
  Chromium and WebKit, at iPhone and desktop sizes, against a fake Herdr server.
- GitHub Actions CI on pushes and pull requests to `main`: unit, component and end-to-end tests,
  type check and leak check.
- herdr-projects New project: choose the agent profile of the coordinator and of the threads
  (Claude, omp, your own profiles…) among those the plugin allows on the project's machine,
  with the plugin's defaults for new projects selected, names shown as written. Written to the
  project's `PROJECT.md`.
- herdr-projects shortcuts and menu entries, where the plugin is on the agent's machine:
  `Mod+Alt+P` shows or collapses the Project panel of the current agent's project (opens the
  coordinator from a thread), `Mod+Alt+Shift+N` opens New project. Agent menus, agent cards and
  the project's header in the list get a Projects section: the Project panel, New project…,
  Continue as a project…, Pause this project… and Check herdr-projects setup.

### Changed

- **Plugin action renamed** `wherdr` → `panel` (`afloury.wherdr.panel`). Herdr has no action
  aliases: change a key bound to `afloury.wherdr.wherdr`; the install warns about one.

- Quoted replies as tokens in the field are marked experimental and are now off by default on a
  computer too (Settings › Conversation › Quoted replies).
- The crossed-out bell of the agent list (do not disturb on) now opens Settings › Notifications
  instead of turning notifications back on at once.

### Fixed

- omp: changing the model from the field no longer fails with "omp's model selector did not show
  up" when the pane is narrow (left at the phone terminal's width, typical of an SSH machine
  with no Herdr client attached). omp then cuts the model ids and the footer; wherdr now widens
  the pane for the time of the choice and gives it its width back, or says the terminal is too
  narrow (wherdr's terminal still open). omp's `ascii` symbol preset is read too.

- Settings › Phone right after publishing: while Tailscale gets the HTTPS certificate (timeout,
  TLS error or refused connection during the first 90 seconds), the address shows a loader,
  "Getting the HTTPS certificate from Tailscale…", and is checked again every 4 seconds, instead
  of a red error under green rows. The result next to the button now follows the same state as
  the rows, and the QR code only appears once the address really answers. A published address is
  allowed as a host at once, so the first scan never lands on "Host not allowed".
- A browser opening an address wherdr does not allow yet now gets a short page in English and
  French saying what to do, instead of raw JSON; API requests keep the JSON error. The page
  reveals neither the allowed hosts nor APP_URL.
- Agent list header: with plugin actions and do not disturb on, the last buttons were cut off in
  a narrow sidebar. The title now shrinks first, then the plugin, settings and bell buttons move
  into a “…” menu as needed.
- Herdr plugin, native mode (macOS): Start failed when Herdr's server `PATH` did not contain
  node (n, nvm, fnm, Volta…) yet said “started”. The install now saves the absolute path of node
  (or Bun) in `~/wherdr/plugin.env` (`WHERDR_RUNTIME`), Start looks in the usual folders when it is
  gone, and reports success only once the port answers, with the end of the log otherwise. The
  install downloads the prebuilt npm package of its version when it exists instead of building.
- Claude Code's `/config`, `/status` and `/usage` results highlight the active settings tab again:
  the tab Claude Code now draws in reverse video (seen under Herdr 0.9.3) is recognized.
- Remote (SSH) machines: busy machines no longer show "Connection closed by UNKNOWN port 65535",
  "Conversation not up to date" or "Threads unavailable". wherdr keeps its reads under sshd's
  session limit per connection (`MaxSessions`, 10 by default), leaving room for terminals,
  shares identical reads already running and retries a refused session. A quota read that fails
  no longer shows "not set up / Install": the last reading stays, as do the project's threads.
- omp with nerd-font or ascii symbols (`symbolPreset`): a running `!` command shows the Stop
  button again, and Stop or Escape cancels it; the working step, the tool approval dialog and the
  model selector are read with every symbol preset.
- An action waiting for its approval no longer shows the finished-turn line ("✓ 2 s · 1 action"):
  it stays in progress until it is approved.
- Phone: bottom sheets (the "…" menu, confirmations, command and plugin results) close with a
  tap on their handle or a swipe down from the handle, the title or the list scrolled to its top;
  they stop at 85 % of the screen height, leaving room above to tap outside.

- A long "!" command sent to Claude Code no longer also stays below as a "Queued" bubble while it
  runs: the screen wraps it (mid-path), and the wrap no longer hides that it is the same command.
  Codex "!" commands now show as command blocks with their output, and their bubble goes away.
- "/" menu of the input field: on an SSH machine, the skills and commands (user and project)
  are read in one SSH session instead of one per folder and file, a refused session is retried
  once, and if they still cannot be read the built-in commands show (asked again on the next
  "/") instead of no menu at all.

- omp: a new conversation (no message yet) now shows its model and effort in the field, read
  from omp's status line, and both can be changed from there. After a turn, "auto" shows the
  level omp picked ("auto · low", and "This turn: low" in the menu) instead of a bare "auto".
  The model selector also works with omp's nerd-font symbols and its 18.6 Task-model toggle.

- Messages sent to omp while it shows a tool approval dialog ("Allow tool: eval", bash, MCP…)
  are no longer typed into the dialog and lost (their Enter could even approve the tool): typed
  replies and Project panel buttons (Reviewed, Tested, Launch, Unblock…) are held and delivered
  once the dialog is answered and omp's input field is back.
- omp's tool approval now shows in Conversation as a "Your turn" card: the tool, its full input
  (folded when long) and the dialog's buttons (Approve, Deny…), instead of "details in the
  Terminal tab".
- The model and effort under the input field no longer turn into a bare "Model" when reading the
  transcript briefly fails (SSH machine connection dropped, timeout): the last known value stays.
- An omp `!` or `$` command sent while omp is working no longer stays "Queued · sending…" (then
  "Not sent", inviting a second run): omp runs it at once but records it only when the next prompt
  starts, so its bubble now goes when that turn ends; the "You ran" block shows once omp records it.
- Pasting an image (`⌘V` on a Mac) into a terminal, full view or side by side, now reaches the
  agent: it is uploaded to the agent's machine and its path pasted through Herdr, which omp and
  Claude Code attach as an image. Before, the terminal only pasted text and the image was lost.
- The installed app no longer opens on a blank screen when its server accepts the connection but
  never answers (a phone on a tailnet whose wherdr host is gone): it shows the app from its cache
  after 3 s, then the last known state, and goes live once the server answers again.

## [1.2.0] — 2026-10-05

### Added

- Full omp conversations: transcripts, reasoning, tool actions and results, status line,
  questions, slash commands, shell commands, model and thinking controls, restart, and branding.
- wherdr Titanium, Graphite and Neon Purple themes, plus omp themes and a configurable animated
  composer focus border.
- Compact home list with one line per agent or space; more desktop shortcuts and a collapsible
  agent sidebar.
- Replies to several agent questions or selected passages in one message, with optional quote
  tokens in the composer.
- Run or copy shell commands from an agent's reply, with confirmation before running them.
- File attachments for supported document and code formats, alongside photos.
- Zoom and pan in the conversation image viewer; clickable links and Nerd Font icons in terminals.
- Codex update and weekly-limit notices, including an update path through the agent's terminal.
- Published multi-architecture Docker images and an in-app notice when a new wherdr release is
  available.
- Passkey maximum unlock age and **Lock all devices**; per-machine thread limits for
  herdr-projects.

### Changed

- Sent messages appear in the conversation immediately, with clear queued, sending and failed
  states; queued messages retain their attachments and send in order.
- Project cards and task lists better reflect coordinator tabs, thread queues and review status.
- Context menus open as bottom sheets on touch screens; phone sheets and desktop pane controls
  are easier to use.
- Terminal selection uses on-screen xterm selection again; wrapped lines copy without added
  line breaks.
- The passkey session's 12-hour timeout now measures inactivity instead of time since unlock.

### Fixed

- Claude Code sends no longer merge with text from another writer, and messages wait while an
  interactive menu occupies the agent's input.
- omp startup messages, shell command bubbles and Stop behavior; queued first messages and
  photos can be recovered when cancelled.
- Direct links to tabs, remote conversation reads, and pane state during server reconnection.
- Permission and question cards in short panes, plus keyboard handling for interactive cards.
- iPhone sheet placement, terminal and console overflow, and image and file display edge cases.

### Security

- Reject API calls initiated from another site and reject unknown or SVG conversation images.
- Leak checks can scan every commit in a range; test fixtures no longer use captured machine names.

## [1.1.0] — 2026-09-28

### Added

- Reorder machines, identify the local machine and keep a remote machine awake.
- Silence notifications per device; show a **Blocked** list in the project board.
- Create herdr-projects projects from wherdr with a clearer setup flow.

### Changed

- Show Herdr space names on cards and the full installed version in the header.
- Improve project action input, backlog handoff and worktree close confirmation.

### Fixed

- Correct Claude Code effort changes and their displayed value.
- Keep desktop composer controls clear of terminals and hide internal project markers.
- Make leak checks work from a Git worktree.

## [1.0.0] — 2026-09-27

First public release.

### Added

- Live agent list with answer previews and one-tap replies to permissions and questions.
- Claude Code and Codex conversations with Markdown, tool calls, images and search; live terminal
  view with mobile keys; composer with queued messages, photos and slash commands.
- Per-session model and effort controls; new agents, folder browser, Git worktrees, changes view
  and global search.
- Multiple machines and Herdr sessions, herdr-projects grouping, and Claude and Codex quotas.
- Web Push notifications, offline reading, passkey lock, themes, and English and French layouts
  for desktop and phone.
