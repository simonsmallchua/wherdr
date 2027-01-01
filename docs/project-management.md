# Project management

[Documentation](README.md) · [Project](../README.md)

wherdr v3 can run your work as tasks on a board: each task goes through the
steps of its project's workflow, and agents do the steps. Nothing happens until
you turn it on.

## Getting started

A setup window walks you through three steps for one project, one per screen.
Each step does the thing in place; Next waits until it is done, and Back shows
only when there is a step to go back to (never on the first). While no project
went through every step, the **Board** header shows *Finish setup (2/3)*,
which opens it at the first step left; once one project's coordinator runs,
the button is gone. Home's *Open the setup window* opens it too.
**Settings › Projects › Add project** adds a project with the New sheet's
*Project* form instead (see below).

There is no workflow to pick here: the project's coordinator sets it up with
you, and you change it any time by talking to it or to Alfred. To start from
another project's workflow, ask Alfred: it reads that one and proposes it.

1. **Turn on project management.** Off, wherdr changes nothing. *Turn on* is
   the main button; under it, a quieter *Let Alfred guide me*: it opens Alfred's conversation
   (see [Home](home.md#alfred)) and asks it to walk you through the setup.
2. **Your project.** Pick the machine, then a git repository found there or
   any folder (a new or empty one offers `git init`); name, key and color
   follow the folder and can be changed. Once added, wherdr checks whether the
   repository is public; correct it if the check is wrong (until it is
   checked, it says *not checked* and nothing more). Then name its coordinator
   (prefilled with the project's name), pick its
   coordinator's agent and, for Claude, Codex or omp, its model (empty: the agent's
   default; you can also change it later in its conversation). Both are kept as
   the project's coordinator default, so a restart uses them again. With several projects, pick the one to set up,
   or add another.
   **What a project needs:** a git repository (each task works in its own
   worktree), and a remote named `origin` for a workflow that pushes, opens or
   merges a PR, checks a merge or watches a pipeline. A repository without
   `origin`, such as a folder you just ran `git init` in, works with a workflow
   that lands locally, like `vibe`.
3. **Meet your coordinator.** The coordinator is the agent you talk to about
   the project: it adds tasks and follows them on the board. *Start with…*
   starts it and opens its conversation. Its first message looks at the
   project and proposes how you work on it (the checks before a merge, the
   reviews, who merges) as the project's first workflow, saying why; your yes
   saves it, guards included
   ([Guards](#guards)); see [its first
   conversation](#the-coordinators-first-conversation). Until then its tasks
   follow a minimal default: one task type, `task`, *to do → work → done*.
   Its folder is new at its
   first start: wherdr answers the agent's "trust this folder?" question for
   it (that folder only, never yours), as for Alfred's. Its question about
   your repository (Claude's "Adding a new directory… Is this a directory
   you created or one you trust?") is yours: it shows in the coordinator's
   conversation with its options as buttons, the coordinator is under
   *Your turn* with a notification, and its first message waits until you
   answer, up to 30 minutes (a task's agent asking the same puts its task in Tasks to review).
   While the agent is
   still starting, the step says so; if it asks something (a login, say),
   *Answer its question* opens its conversation. Next (*Finish*) waits until
   it runs.
   It keeps a memory of its own, `memory.md` in its folder: your decisions
   and preferences, read at each start. wherdr never rewrites it, so the
   coordinator remembers them after a restart or a change of agent (Claude,
   Codex…).

Projects imported from v2 ([Migrate from v2](migrate-from-v2.md)) have no
workflow either: ask their coordinator to propose one (*Workflow › Ask the
coordinator*). To reuse another project's workflow, ask Alfred: it reads that
one and proposes it for this project.

**New › Project** opens straight on adding a project (its *Project |
Workspace* switch at the top: *Workspace* shows the
[workspace form](workspaces.md#creating-a-workspace) instead): the machine tabs (with
several machines), that machine's git repositories with a search, then *Or
any folder* with **Browse**: a new or empty folder (created at start, `git
init` offered), or any folder without git (a folder of several projects, for
instance). Picking one fills the name and key, which you can change; a folder
under the machine's home shows as `~/…`. There is no template to pick: the
project gets the minimal default workflow, its coordinator starts at once
with the agent you chose (*Start with Claude*, *Codex*…), and its first
message proposes a workflow ([its first
conversation](#the-coordinators-first-conversation)). A folder without git
needs no workflow: it has no tasks (a task needs git for its own worktree),
and its coordinator does the work in it directly. Once that folder becomes a
git repository, wherdr treats the project as one at its next task or
coordinator start, or at *Check again* in the project sheet. Below, *Restart a
coordinator* (with their number, collapsed until you open it) lists the
projects whose coordinator does not run, to start it again; those running are
in the sidebar, and with none stopped the section is hidden. The agent
picker comes after it, for a new folder as for a project to restart. On a
computer the sheet is wider, with a taller repository list.

Then ask the coordinator for tasks, and answer what shows under *Your turn* and
[Tasks to review](#tasks-to-review).

### The coordinator's first conversation

On a project with no accepted workflow, the coordinator's first start sends it
a first message, and its instructions say its first reply proposes one:

1. It looks at the repository: README, docs, stack, tests, CI files,
   branches, recent commits, and where its PRs go (GitHub, Bitbucket, none).
2. It introduces itself as the project's coordinator and says in a few lines
   what it understood of the project; on an empty or nearly empty repository,
   it says so and asks what you want to build.
3. In that same reply, it proposes a workflow (`wherdr pm template edit`),
   often from the closest built-in example, its diff against
   the minimal default, with the [guards](#guards) that fit, and says in a few
   lines why (what it saw). Starting the coordinator counts as your request,
   so it needs no message from you first. You accept or refuse it in the
   [Workflow](#workflow) tab, as any proposal. This first proposal may set
   guards; later ones never do.
4. It then asks, as choices, what you would change: stricter (PRs, reviews,
   CI checks, you merge) or lighter (fewer checks, wherdr merges), and
   proposes again.

Until you accept one, tasks follow the minimal default. Once accepted, the
section leaves the coordinator's instructions.

The first message waits until the coordinator's session is ready, however long
it takes to start (up to 10 minutes), and the project's log says whether it was
sent, queued or not delivered and why. Coordinators started together (the v2
import card) start one after another, each once the one before is up. If the
message still does not get through, the coordinator's row says *First message
not delivered* (a stopped one too), its menu offers *Send again* (a new
conversation when its session ended), and Alfred tells you
(`wherdr alfred coordinator resend <KEY>`). Its next start, whichever, gives
it the message again. If the reply to a send was lost, wherdr checks the
conversation first. *First message not confirmed* means delivery is still
uncertain. *Check delivery* only reads the conversation. It never starts a session
or sends a message, even if the menu is out of date. Each message needs its own
matching user entry dated no earlier than the send. If the match is unclear,
read the conversation before writing it again. A later start also leaves that message alone.

Along the way, the coordinator (and Alfred) may suggest a setting you may like,
or one that solves a problem you mention: once, highlighted with
`ui open --target`, and not again if you let it pass. When you need something
wherdr cannot do, they may suggest an issue (or a pull request when the fit is
clear) on wherdr's repository: they show you the draft first, with no private
data, and post it only on your yes.

### Restarting with Antigravity

In a [project coordinator's menu](home.md#coordinators), choose **Restart with… › Antigravity**.
The model field starts at Neon Medium (`gemini-4-neon-medium`). Enter the exact
model ID listed by `agy models` on the project's home machine, where the native
`agy` CLI must already be installed and signed in. A successful start saves the
choice as that project's coordinator default. Antigravity is opt-in through this
dialog, not an option for Alfred or in the project setup pickers.

Antigravity starts a fresh conversation, even when restarting with Antigravity
again. The coordinator keeps its folder and memory. wherdr does not add the
project repository as a writable location; shell commands use the CLI's sandbox
and review controls.

## Projects

**Settings › Projects** holds the *Project management* switch, then two
sections: **Workspaces**, each [workspace](workspaces.md)'s row with its member
projects indented under it, and **Projects**, those outside any workspace.
A workspace folds or
opens with the chevron on its left (open by default; the choice stays on the
device). Each row is compact: the key as its colored badge, the name (with a
**Public** badge for a public repository) and the machine on one line, the
folder small under it; a long name or folder ends with an ellipsis. *Add
workspace* sits in the Workspaces header, *Add project* and *Open the board* in
the Projects header. *Add project* opens the **New** sheet on its *Project* form, as the sidebar's
New › Project does; *Open the
board* goes to the board. Until the list is read, the switch and the rows show
as grey blocks and both buttons wait; a failed read says why, with *Try again*. A row opens the
project's sheet, with five tabs: General, Workflow, Guards, Automations and
Autopilot; on a computer it is a wide window, and its General fields pair up
side by side (name and key, worker and reviewer). Its header has a close cross, and beside it a ⋯ menu that removes the project from wherdr, after a confirmation:
its folder, branches and task worktrees stay on the machine. Removing is refused,
with why, while the project has open tasks (finish, abandon or close them first)
and, for a workspace, while it still has member projects (remove them first). A
task chained after a task whose project is gone anyway waits for you, its card
saying so, instead of staying to do forever. A project whose workflow cannot be
read starts none of its tasks; its log says why once, and every other project's
tasks start as usual.

Above the list, a tab filter picks which projects it shows, with the sidebar's
home tabs: *Follow tab* (the default: the projects of the home tab open now, the
same rule as the board's *Follow machine tab*), *All*, then each machine tab
and tab group. The choice stays on the device. Past 8 projects under the filter,
a search field finds a project by name, key (a former one too) or folder, any
case. A member the filter or search keeps shows under its workspace, the
workspace's row shown with it (a folded workspace opens while you search). When nothing shows, the list says so with *Show all tabs*. A link that
names a project (`?project=KEY`) opens it even when the filter hides it.

A project can also be a [workspace](workspaces.md): a folder without git whose
coordinator runs several linked repositories, each one a member project that
takes the workspace's settings unless it sets its own.

### General

There is no *Save* button: every field saves by itself. A switch, a pick or a
color saves at once; typed text (name, models, branch name, the worktree
setup's fields) once you pause typing for a moment or leave the field. The key
saves only when you leave its field or press Enter, never on a pause: a
half-typed key would become a real rename. A
discreet *Saved ✓* shows next to the field's label, then fades; a small spinner
while it saves. An invalid value (a time limit over 10m) says why under the
field and nothing is saved until it is fixed; a save the server refuses shows
its message under the field and keeps what you typed.

- **Name**, **Key** and **Color**. Task ids start with the key. Change it and every task,
  old ones too, shows the new key: on the board, and in what wherdr writes for you
  and its agents (wakes, notifications, task logs, PR titles, `wherdr pm` outputs,
  branches of tasks started from then on); texts written before the change read the new key too. Links and commands with a former key still work.
  The color, picked from a small palette, is the project's key badge everywhere:
  its coordinator row and conversation header, board cards, the task sheet, its
  task agents' headers and *Tasks to review*.

  <img src="screenshots/home-phone.png" width="260" alt="Home on a phone: the acme-api coordinator with its blue API badge and the acme-web coordinator with its violet WEB badge; task badges WEB-7, WEB-8 and API-13 take their project's color. Fictional demo data.">

- **Coordinator name**: what the project's coordinator is called after its key badge,
  in its sidebar row, its conversation header and what names it (notifications,
  decisions, proposals). Empty: the project's name, which follows a rename.
- **Other projects this coordinator may act on**: only the projects it may reach,
  each with Read or Act and a remove button (back to Off, the default). **Add**
  opens a picker of the other projects (a search field past 8); a pick starts at
  Read. None: *This coordinator acts on its own project only.* See [Coordinators on other projects](#coordinators-on-other-projects).
- **Base branch**: the project's working branch. New tasks start their worktree
  from it, and a step that names no branch opens its PR to it or merges into it.
  Pick one of the repository's branches or type a name. Unset: the branch the
  workflow opens its PRs to or merges into (a `github.pr` base, a `git.land` or
  `git.verify-merged` target), which the tab names (*No working branch set: using
  v3 from the workflow*, also written once in the project's log); with none, the
  repository's default branch. A running task keeps the branch it started with.
  A `{base}` left in the workflow (a PR base, a merge target) is never taken as
  a branch: with no working branch set, tasks start from the repository's
  current branch. A [workspace](workspaces.md#shared-settings)'s member takes
  its workspace's unless it sets its own.
- **Branch name**: the template each new task's branch is named from, for
  repositories that require names such as `feature/PROJ-12-fix-login`. Fields:
  `{id}` (the task id), `{tag}` (the card's ticket key, such as `PROJ-12`, else
  its first tag, else the task id), `{type}` (`bugfix` for a task type whose name
  has *bug* or *fix*, else `feature`) and `{slug}` (the title in lower case, cut
  to 40 characters). Example: `{type}/{tag}-{slug}`. It needs `{id}` or `{tag}`;
  characters git refuses are dropped. Empty: `task/{id}`. The name is set at the
  task's first start: a later title, tag or template change leaves it alone.
  When the worker pushes to another branch (it checks one out, or its note has a
  `Branch: <name>` line or a link with `?source=<branch>`, as a Bitbucket pull
  request link), wherdr follows that branch: its pushes, PR and merge checks
  use it, never the old one.
- **Commit message**: the template of the commit title of a squash merge
  (`github.merge` or `bitbucket.merge` with `method: "squash"`) and of the merge
  commit `git.land` makes when the target moved on, for teams that require a
  ticket key prefix. Fields: those of the branch name (`{tag}` without the task
  id fallback) and `{title}` (the task's title). Example: `{tag}: {title}`, so a
  task tagged `ABC-123` lands as `ABC-123: Fix the login`. A field left empty
  drops with the separator next to it: without a tag, the same task lands as
  `Fix the login`. Empty: the usual message (GitHub's or Bitbucket's, git's
  *Merge branch…*). A merge commit or rebase on GitHub or Bitbucket keeps its
  own message.
- **On state change**: a shell command run on the project's original machine, in
  its clone, when one of its tasks **starts**, **waits for you**, is **done**,
  or **fails or is stopped** (tick the events you want), to keep an external
  tracker in sync. Each event runs at most once per task, **waits for you**
  included, unless you tick *Run at every new wait, not once per task* (shown
  with **waits for you**; off by default, so for a setting saved without it,
  and a workspace shares it with the command). With it ticked, **waits for
  you** runs each time a started task begins a wait for you: after a working
  state, or at another step (the next gate, a replaced gate). The same wait
  saved again, a restart, a workflow edit that only renumbers the steps, an
  older copy of the task saved over your decision, a stop (told as **stopped**)
  and a failed action (told as **failed**) never run it, and a task that never
  started (held for memory or a machine) is told its first wait only, ticked or
  not. Turning it on changes no task already waiting: the next new wait is the
  first one told. Limits: a wait is told apart by the step it is in, from the
  saved state alone, so a wait whose cause changes while the task stays at the
  same step is one wait, and two gates entered in the same millisecond count as
  one; an older copy of the task is recognised by its time marks, so one that
  saves over your decision is not told, but it still takes the task back to that
  gate (as any older copy does), and the next write from a current copy then
  tells that wait again. The facts come as
  environment variables, never written into the command line:
  `WHERDR_TASK_ID` (as shown on the card), `WHERDR_TASK_TAG` (the card's ticket
  key, else its first tag), `WHERDR_TASK_TITLE`, `WHERDR_TASK_STATE` (`started`,
  `waits`, `done`, `failed` or `stopped`), `WHERDR_TASK_PR` (its PR's address,
  else empty) and `WHERDR_PROJECT`. It runs in the background, 30 s at most,
  and never holds the task: its exit code and first lines of output go to the
  task's log (*on state change (done): exit 0*), a failure or timeout is logged
  and never tried again. It runs with your rights on that machine, so only you
  set it here: a coordinator's or Alfred's request to change it is refused.
  Example, a Jira transition (placeholders):

  ```sh
  [ -n "$WHERDR_TASK_TAG" ] && [ "$WHERDR_TASK_STATE" = done ] && curl -s -u "user@example.com:$JIRA_TOKEN" -H 'Content-Type: application/json' -d '{"transition":{"id":"31"}}' "https://example.atlassian.net/rest/api/3/issue/$WHERDR_TASK_TAG/transitions"
  ```

  A longer one goes in a script of the repository, such as
  `./scripts/tracker-sync.sh`.
- **Archive done tasks after**: 1, 3, 7 (the default), 14 or 30 days, or
  *Never*. A done task stays in the Done column that long, then the engine
  archives it (see [Archived tasks](#archived-tasks)). A shorter delay archives
  at once the done tasks it now covers.
- **Remove rebuildable folders after**: *Off* by default, or 1, 3, 7, 14 or 30
  days. For a finished task whose worktree is kept, remove only ignored folders
  from *Folders to share* (`node_modules` by default), not the worktree or
  its changes. Only tasks that finish after you turn this on or shorten the
  delay are eligible. Only you can change it, separately for each repository
  project, including workspace members (see [A done task's worktree](#a-done-tasks-worktree)).
- **Release idle agents after**: 10 minutes by default, or a time from 1 minute
  to 7 days (the list offers 5 minutes to 24 hours), or *Never*. A task waiting for you or in the merge queue ends its
  idle agents after this time to free memory, never less than 30 minutes after
  your last message to one; they start again when it needs them. A workspace
  member's value is its own (see [Agents of a task that waits for you](#agents-of-a-task-that-waits-for-you)).
- **Throttle task starts**: *Off* by default. Select a whole percentage (50–99 %;
  the list marks 90 % as the default). wherdr skips a machine when its
  memory use or load per core is at or above that threshold, even if you press
  *Start*. It tries the other eligible machines by the project's placement
  strategy. If the throttle holds the start, the task stays in *To do*, shows
  *Waits for room (throttle)*, and starts by itself in board order once a machine
  is below the threshold and can take it. Adding tasks and work already running
  are unaffected. Only you change the setting; `wherdr pm autopilot show` lists
  it as `throttle`, and `task start` reports a held task as queued behind it.

  The throttle uses the figures in the machine report: memory used is total
  minus the reported free (available) memory, divided by total; load per core
  is the one-minute load divided by the number of cores. An unknown reading
  does not hold a start. The throttle is an extra hard gate per project: the
  room rule still applies, and the autopilot's limits still determine whether
  an automatic start is attempted. Task weight affects the room estimate only,
  not the throttle.
- **Delete the task's branch after its merge**: on by default. Once a task's
  PR is merged, by its merge step or by you on the Git host (*I merged it*,
  *Check on GitHub*), wherdr deletes the task's remote branch and says so in
  the task's log (*deleted the remote branch task/WHR-12*). Off: branches stay,
  for teams that keep them. See [Workflow](#workflow) for when a branch stays.
- **Agents**: the worker and the reviewer its tasks start with, each with an
  optional model (empty: the agent's default), and the reviewer's optional
  **Fallback** (see [Reviewer fallback](#reviewer-fallback)).
  Under **General › Worker**, **Reviewer**, or **Fallback**, choose
  **Antigravity** and type the exact model ID listed by `agy models` on the
  host that will run the agent. **Neon Medium** (`gemini-4-neon-medium`) is
  the worker default; **Hydrogen Medium** (`gemini-4-hydrogen-medium`) is
  another example. See
  [Worker and reviewer agents](#worker-and-reviewer-agents) for host requirements.
- **Worktree setup**: what wherdr prepares in a new task's worktree before its
  worker first starts, so the worker does not rebuild it. Short help lines sit
  above its fields, laid out in two columns on a computer and one on the phone.
  Saved by itself, like every General field, in the workflow's `worktree` block
  (shown in Workflow › JSON):
  - *Files to copy*: ignored files taken from the project's clone, such as `.env`
    or a local config, one path per line. Literal paths only; a file git tracks
    (it is already there) or the clone does not have is skipped, and the log says so.
  - *Folders to share*: big folders that can be rebuilt, such as
    `node_modules` or a cache, copied (copy-on-write where the disk allows it;
    the task's own changes never reach the source) from wherdr's own copy, else
    from the clone, only when the *Lockfile* (default `package-lock.json`) is
    the same in the worktree and there, and the clone's install is up to date
    with it. wherdr makes its copy, one per project and machine under
    `~/.wherdr/pm/installs/`, from the base branch's lockfile: the first task
    started on a new lockfile runs the *Setup command*, and what it made is kept
    before its agent starts; tasks started meanwhile wait for it. So your
    clone may be on any branch, behind or have changes: it is never touched. No
    setup command or no origin: no copy. The copy takes the folders' size (next
    to nothing with copy-on-write), is made only if 5 GB stay free with it,
    replaces the one before, and goes when you remove the project. Folders that
    hold an environment or login file (`.env`, `.npmrc`…, or a copied file under
    any name), another git repository, or links to their worktree, out of it or to a copied
    file are not kept;
    a login that the command writes inside another file is not seen. A change
    that leaves the lockfile, the command, Node's version and origin's address
    alone (a patch the install applies) does not renew it. Empty:
    `node_modules`. *Share no folder* shares none (`"share": []`): the setup
    command then runs for every new task.
  - *Setup command*: run in the worktree, such as `npm ci --prefer-offline`,
    when a folder could not be shared (the task's branch changed the lockfile,
    or the clone has no install) or when no folder is listed. Every folder
    listed under *Folders to share* must be there after it, made by it or taken
    from the clone, else the task does not start. Once it succeeds
    it does not run again for that task. *Time limit*: 10m by default and at most,
    for everything: copying the folders, waiting for another task's install of the
    same lockfile, installing.

  The task's log gets one line with what was copied, shared or skipped and the
  command with its time; the worker's instructions say what is ready. A
  command that fails or runs past its limit puts the task under *Your turn*
  with its last output lines; *Try again* runs it again.
  ```json
  "worktree": { "copy": [".env"], "share": ["node_modules"], "command": "npm ci --prefer-offline", "timeout": "5m" }
  ```
- **Repository**: public or private, as wherdr found it (*Check again*) or as
  you set it. A public repository gets the coordinator's public-repository rules.
- **Based on**: the template the workflow was copied from and its version, for
  information only: a later change to the template, or its deletion, does not
  reach the project.
- **Machines**: the machines its tasks may run on. The first is the project's
  original machine and folder. Click the **Home** button with the house beside
  a machine's name to make it the preferred Home for new work; the current
  Home is highlighted. Use
  [Offline fallback](machines.md#choose-a-projects-home-machine) to choose what
  happens when that machine is offline. *Add a machine* picks one of the connected
  machines and takes the path of the repository's clone there (`~/project`); once
  saved, wherdr runs that machine's readiness check (see *Start on…* under
  [Board](#board)) and shows *Ready* or what is missing. Each machine shows its
  last check (*Not checked yet* before the first); ↻ runs it again. Each machine also
  shows its memory as placement reads it: *5.2 GB free of 16.0 GB*, on macOS
  *pressure normal, ≈8.3 GB available of 18.0 GB*. ✕ removes a machine:
  new tasks no longer start there, tasks already there stay. Its switch off pauses it
  for the project instead, its clone kept ([Pause a machine for a project](machines.md#pause-a-machine-for-a-project)). Alfred does the
  same with `wherdr alfred project machine add|remove` ([Alfred](alfred.md)).
  Each machine's card shows, live (read again every 10 s), what the
  coordinator's `autopilot show` sees: *Online*, *Offline* or *Paused*, its
  available hours, its **memory** as a bar (its agents' estimates, the rest of
  what is used, free, the reserve hatched at the end), cores and load (on macOS
  the memory pressure), its agents at work with their task and weight, and
  **what it takes now**: the heaviest weight that fits (*Takes standard now ·
  heavy: …* says why not heavier), or *Takes nothing now* and why (*full: 4
  agents (cap 4)*, *3.1 GB free, needs 3.4 GB with its reserve*, *paused for
  this project*, *offline*). Under the placement picker, a small picture and one
  line explain the strategy, and *Next* names the next to-do task and the
  machine it would go to, by the pace of that task's own account on each machine,
  or why it waits (no room anywhere, Keep the board busy off, a limit, the task it
  is chained after, held for room, another task's files). What a machine takes is
  weighed with the project's learned estimates, as placement weighs it. The board's header opens this block (its server icon: the
  picked project's sheet, or Settings › Projects with several projects).
  **Placement** chooses how new tasks spread over these machines: *Heavy to the
  strongest* (the default: light and standard work at home when it fits, heavy
  work on the machine with most room), *Balance the load* (each task on the
  machine with the largest share of memory and cores left after it) or *Home
  first* (other machines only once home is full). A machine fits a task when
  its free memory covers the task's estimate plus the machine's reserve
  (Settings › Machines; on macOS the memory macOS reports available, its free
  percentage of the RAM, which counts what it can reclaim or compress). An
  idle machine (no wherdr agent at work there) can take one task its RAM can
  hold even with less free memory than that: the reserve only holds its
  second task and beyond. The start throttle and macOS *critical* memory
  pressure still apply. A task that waits for room names it, and so does the
  coordinator's `autopilot show`. A task too big for every machine it may use
  (their RAM less the reserve is under its estimate) runs on the best one
  instead of waiting forever, subject to the start throttle, and its log says so
  once. A worker started again in its worktree (a catch-up, red CI, a send-back,
  the step it is woken for) is weighed by what it does, not by its type: heavy only while its step
  still lacks its screenshots, standard otherwise.
- **Shown in**: the home tab that shows the project's coordinator and its tasks
  to handle, saved at once. *Automatic* (the default, with the groups it means
  in brackets): every tab holding one of its machines, so a project whose
  machines are in several groups shows on each of them. A machine paused for
  the project is left out, unless one of its tasks still runs there. Or one machine group,
  or *All tabs*. Without a machine group the sheet points to Settings ›
  Appearance › Machine tabs; deleting a group puts the projects shown in it
  back to Automatic ([Machines as tabs](home.md#machines-as-tabs)).

### Workflow

The **Workflow** is *how each task runs, step by step*; the
[Autopilot](#autopilot) is *when the project works without you*. The tab
starts with that line and a link to the Autopilot tab (who starts tasks and
when).

The project's own workflow, read only: pick a task type and its diagram shows
how a task of that type runs. A line on top gives its route in a few words
(for example *Worker, with screenshots → Open a GitHub PR to v3 → Reviewer, up
to 3 rounds → You press “Merge”*), so two types compare at a glance. The steps
are cards laid out in rows that snake across the width (three per row on a
computer, one column on a phone). Each step is a card with its id, its board
column, who holds it (worker, reviewer or coordinator, with the agent and model
from the project's agents; the engine; or you), how it ends (a report, a
verdict, your button, or an action such as *Open a GitHub PR to v3* or *Merge
the GitHub PR · squash · once smoke green*), its timeout, the proofs it needs
(screenshots, a report, a link) and a sentence saying what happens there. A
merge step shows its guard: the branch is protected and you merge, or the
engine merges. Coloured arrows mark the path: an agent works (purple), the
engine acts (blue), the task waits for you (orange), and a dashed red loop
sends the work back from a review, up to its number of rounds, then you
decide. A square travels the path (still when the system asks for reduced
motion). *JSON* shows the whole workflow, read only, with *Copy*.

Nothing in the tab edits the workflow. To create or change one, *Ask the
coordinator* opens the project's coordinator with a first message to complete;
it writes the new workflow (`wherdr pm template edit`) and you accept or refuse
it (below). A project without an accepted workflow says its tasks follow a
minimal one (*to do → work → done*) and shows only *Ask the coordinator*: its
coordinator proposes the first workflow (it already does in its first reply).
To give a project another project's workflow, ask Alfred (or a coordinator
that may read that project): it reads it (`wherdr pm template show --project
<KEY>`) and proposes it.

What a workflow holds: its task types, and the steps of each. Each step
has an id, a column on the board, who holds it (worker, reviewer, coordinator
or none), how it ends (a report, a verdict, you, or an action) and, for an
action, what it does: land on a branch, push, open a PR, merge a GitHub or
Bitbucket PR, check that a branch was merged, or watch a pipeline, with its
branch, merge method and required checks.

A plan-only workflow can keep its worker running for feedback. The pending manual
step must have `id: read`, `ends: user` and `userLabel: Approve plan`, immediately
after a step with `holder: worker` and `ends: report` and immediately before the
terminal `done` step. See [what stays running while you wait](#agents-of-a-task-that-waits-for-you).

Landing merges the target into the task first (a conflict goes back to the
agent), then pushes it to the target on `origin`. In a repository without
`origin` it moves the local target branch instead (made when missing), unless
that branch is checked out in a folder: switch that folder to another branch.

**GitHub PR checks.** If the task type has an *Open a GitHub PR* step
(`github.pr`), the worker reports its work so wherdr can open the PR and
track its checks. If the worker opens the PR and gives its link as proof
before a `github.merge` step, wherdr starts following the PR at that merge
step, waits for its checks and sends CI failures back to the worker.
Outside those two cases, wherdr does not monitor PR checks.
If the worker opens a PR itself, it uses an existing monitor, starts OMP PR
Monitor only when OMP requires it, or leaves updates to the workflow or you.
Workers act on CI failures and review feedback and can check a result or read
a failed run’s log once, without starting a second watcher or polling.
Required checks, reviews and merge guards still apply.

A **pipeline watch** (`pipeline.watch`) has the engine follow CI or a deploy
by itself, so no agent is woken only to read *still running*. It checks every
`every` (default `1m`) until `timeout` (default `30m`). Its `source`:

- `github` (default): the GitHub Actions runs of the task's commit, or of
  `branch`'s commit on origin now (no run yet: still running, so an earlier
  commit's green run never counts); `workflow` keeps one workflow only.
- `command`: `command`, run in the task's worktree on the project's machine,
  exits `0` when done, `1` on failure, or `2` when still running. Use a short,
  repeatable check that finishes within 60 seconds, such as a CI status query
  or a health check. The output on success is the step's proof. If an invocation
  hits its 60-second limit, the step log and task card say so and whether polling
  will continue. The overall watch timeout still governs polling.

Green: the step ends, and the coordinator is not woken. Failed (which run and
job, and the tail of the output) or past its timeout: the task's log and the
coordinator get it once, and the step comes to you, or goes back to the worker
with `"onFail": "worker"` (a timeout always comes to you). A step that had the
coordinator watch the deploy with a recheck becomes, in the JSON:

```json
{ "id": "deploy", "column": "Deploy", "ends": "action",
  "action": { "kind": "pipeline.watch", "branch": "develop", "every": "2m", "timeout": "90m" } }
```

or, outside GitHub, `"source": "command", "command": "./scripts/ci-status.sh develop"`.

A merge waits, up to 15 minutes, for its checks to finish and, after it
pushes the task's last commits, for GitHub to show them on the PR. The engine
looks again every half minute or so, without holding up its other tasks: a
merge never delays another task's start, in its project or another. Past the
15 minutes, the step comes to you with what it still waited for.

After a merge (`github.merge`, `bitbucket.merge`, or `git.verify-merged` once
you merged on the Git host), wherdr deletes the task's remote branch, unless
the project's General tab says to keep branches. It deletes it only when the
branch's head is the merged PR's head (no commit pushed since), no other open
PR uses or targets it, and it is neither a protected branch, a base (the
project's, the step's, the task type's `start`) nor the repository's default branch. Otherwise it stays,
and the task's log says why (*kept the remote branch task/WHR-12: commit
1a2b3c4 was pushed after its merge*). A PR closed without a merge, or an
archived task, keeps its branch.
A task sent back after its PR was merged (from a later step, say) goes on with
a new branch: at its PR step, the commits after the merged PR go on
`task/WHR-12-2` (then `-3`…), rebased onto the base, with a new PR. The task
follows that branch and PR from then on. When the PR's head already holds
the task's commit, that merged PR is the step's PR, as before.
In JSON, a task type may set `weight` (`light`, `standard` or `heavy`, see
*Add task* under [Board](#board)).
In a workspace's member project, a task type may also set `context` (`"all"` or
a list of member keys): the task's agents get read-only snapshots of those other
members ([Context folders](workspaces.md#context-folders)).

<a id="nothing-to-change"></a>**Nothing to change.** A worker sometimes finds
that its task is already done or no longer needed, for example an issue an
automation picked up. Set `"allowNoChange": true` on a task type, or on one
worker step that ends with a report (a step's own `true` or `false` wins over
its type's), and the worker may end the task there with its reason instead of
*done*:
`hc label "$HC_TERMINAL_ID" "wherdr.report=no-change: <one sentence: why nothing needs to change>"`
(its instructions say how, only when it is allowed). It is off by default.

```json
"issue": { "allowNoChange": true, "steps": [
  { "id": "todo", "column": "To do" },
  { "id": "work", "column": "Working", "holder": "worker", "ends": "report" },
  { "id": "review", "column": "Review", "holder": "reviewer", "ends": "verdict", "sendBack": "work" },
  { "id": "pr", "column": "Review", "ends": "action", "action": { "kind": "github.pr" } },
  { "id": "merge", "column": "Review", "ends": "user", "action": { "kind": "github.merge" } },
  { "id": "done", "column": "Done" } ] }
```

- **What follows is skipped**, except reviews: every action (a PR, a merge, a
  landing, a pipeline watch), every step of yours and every later worker or
  coordinator step. The task never reaches Tasks to review for them.
- **A reviewer still checks the claim**: it is told the reason and that there is
  no diff. A send-back returns the task to the worker, which then ends its step
  as usual, or says again that nothing needs to change.
- **The proofs its step asks for** (a link, screenshots) are not needed.
- **The task goes to Done.** Its card and its log say *nothing to change: <the
  reason>*, and the log names the steps skipped. It does not count as merged:
  a feature shows it as *Closed*, and its plan lines are not ticked. Tasks that
  wait for it start.
- **Refused**, and the worker told why, when the step does not allow it, when it
  gives no reason, when tracked files have uncommitted changes, or when its
  branch has commits ahead of its base, here or on origin (or cannot be
  compared with it, for example when origin does not answer). The base is
  origin's working branch, or its default branch when none is set.

<a id="promotion-branches"></a>**Promotion branches.** A task type may set
`start` to a branch (`"start": "develop"`): its tasks start from that branch's
tip on origin (the local branch when there is no origin) instead of the working
branch. The commit is taken at the task's first start and kept: later restarts
and new commits on develop do not change it. The task's own branch is made from
it as usual; `{base}` in instructions stays the working branch, `{start}` names
this one. If the branch is not on the remote at that first start, the task
waits for you with the reason; it never starts from the working branch instead.
wherdr never deletes or rewrites a `start` branch: the cleanup after a merge
keeps it like a base, and only a step that names it as its target lands into
it. The Workflow tab's route line says *Starts from develop*; an empty or
invalid branch name is refused when the workflow is saved. The built-in
*company* example has one, `promote-uat`: develop's tip lands into uat once you
press Promote, then the engine watches the uat pipeline.

```json
"promote-uat": { "start": "develop", "steps": [
  { "id": "todo", "column": "To do" },
  { "id": "check", "column": "Working", "holder": "worker", "ends": "report",
    "instructions": "This task promotes {start} to uat. Change nothing: check that the {start} pipeline is green." },
  { "id": "land", "column": "Deploy", "holder": "none", "ends": "user", "userLabel": "Promote",
    "action": { "kind": "git.land", "target": "uat" } },
  { "id": "deploy", "column": "Deploy", "ends": "action",
    "action": { "kind": "pipeline.watch", "branch": "uat", "every": "2m", "timeout": "90m" } },
  { "id": "done", "column": "Done" } ] }
```

A `promote-master` type is the same with `"start": "uat"` and `master` as the
land's target.

**Bitbucket Cloud.** A worker step can open the PR with the agent's own
Bitbucket tool (`evidence: ["link"]`). Then either a step that ends with you and
checks the merge (`action: { kind: "git.verify-merged" }`: you merge on
Bitbucket, then press its button), or a step that lets wherdr merge
(`action: { kind: "bitbucket.merge" }`): it finds the task's open PR on
Bitbucket, waits for its builds (and the step's required checks, by name or
key), then merges with a **merge commit** unless the step names another method
(a squash makes a new commit that a later `git.verify-merged` cannot find). A
PR into a protected branch waits for you, as on GitHub, and a merge Bitbucket
refuses (approvals, branch restrictions) says why. The credentials come from
the machine that runs the task: `BITBUCKET_TOKEN` (an access token), or
`BITBUCKET_USERNAME` with `BITBUCKET_APP_PASSWORD`, in the environment
herdr-core runs with; wherdr never stores them. A squash takes the project's
[commit message](#general) template when it has one.

The ⋯ menu adds *Change log*.

An accepted workflow change reaches the tasks already under way: each stays on its step,
found by its id. A task whose step is gone goes on to the first step of the new
plan it has not passed yet, as if it had just reached it (an action step runs
its action), and its Log says so.

When the project's coordinator proposes a change to the workflow (only after
your request), a square marks the project's row (*1 to review*) and the
**Workflow** tab, whose first row, *Change proposed by the coordinator*, has
*Refuse* and *Accept*, as its card in the chat, and *See all changes*, which opens
the review. A proposal never opens Settings by itself: you accept or refuse it
from the card in the coordinator's reply, and the coordinator opens the Workflow
tab only when you ask to see the current workflow. The review shows the change in one line, who proposed it (the project's coordinator,
with the project's colored key, or Alfred), your request that led to it, in
full (*Show all* unfolds a long one) with its time, then the change, *Refuse*
or *Accept*. The review opens on *Diagram*: the proposed workflow drawn as in
the Workflow tab, one changed task type at a time, with the steps added (green),
removed (red, dashed, back where they stood) and changed (cyan: each changed
field before → after, such as holder, agent or model, how it ends, action, rounds
or timeout) framed and named, a legend, and one line on what changes for that
type's tasks (*For feature tasks: review changes its model; a new step shots*),
left out when it would only repeat the one-line change above. A per-program
model (`prefs.models`) reads in plain words (*If the task runs Codex: gpt-6.1-sol
(was: the workflow's model)*), marks the worker's step, which shows it under its
default agent and model (*Claude · opus (default)*, then *If the task runs Codex:
gpt-6.1-sol*, one line per program). A removed task type's steps show the
agents it had (its own prefs, then the workflow's as they were), and a proposal
that removes or adds types and changes a workflow-wide setting names each in its
one-line change (*Type study-codex removed · If the task runs Codex: gpt-6.1-sol*).
*List* shows the same change as a list (merge rule, guards; instructions as a
text diff), *JSON* the raw diff. A proposal made before the workflow changed again is refused, and the
review says so: ask the coordinator to propose again. The proposal's card in the coordinator's chat links to this review. [Alfred](alfred.md) can propose
a change too, on your request in its chat: you answer it in the same review.

For a name-only change, ask Alfred to [rename task types](alfred.md#rename-task-types) with
explicit old and new keys. In the same review, open *List* to see the mapping and the
references it would update. *Accept* changes the stored names without moving tasks or running
workflow steps.

In the coordinator's conversation, a *Workflow change* card sits under the last
reply of the turn that made the proposal (never a later one). Its title, and the
review's, says what the proposal does: *New task type* (or *New task types*) when
it only adds task types, *Task type removed* (or *Task types removed*) when it only
removes some, *First workflow* for a project with no accepted workflow yet, else
*Workflow change*. The card shows what that
proposal changes in one line (from the workflow it was made against, so a change
made before it never shows; an added task type with its steps, PR target and
who merges), the same diagram, compact, for the first changed task type (cards
only, with its marks, legend and what changes for its tasks; a tap opens the
review), who proposed it, your request with its
time and *Go to message* (back to it in the conversation), *Accept*, *Refuse*
and *See all changes* (the review). Once answered, the card shows the outcome, by whom and
when; each proposal keeps its own card, one the coordinator replaced before you
answered says *Replaced*.

#### Worker and reviewer agents

Workers, reviewers and reviewer fallbacks can use `claude`, `codex`, `omp`
or `agy` (Antigravity). The engine starts the program with a pinned model and a first message
(`exec omp --model <model> '<message>'`; an omp model may be a fuzzy name or
`provider/model`). wherdr records an omp worker's session file once omp has
written it (with its first reply), and takes the same conversation up again
(`omp --resume=<file>`, with the same model and named agent) wherever it does a
Claude worker's: after a pause for room, a park, a release or
[an incident](#the-engine-resumes-the-work). It also does when its agent ended
in the middle of a step, when a released one gets a step or a message, and when
you or the coordinator continue a stopped omp task. Only an agent restarted
because it [stalled](#a-stalled-task) starts anew.
The file is the one omp names for its own terminal, never a guess between two
sessions of the folder. With none recorded, the file gone, or the task's agent or
model changed since, a new agent starts
with a handover note and the task's Log says why. omp has
no quota reading, so its account is never *out* and the [pace](quotas.md#pace)
never holds it: only the autopilot's task-count limits apply, and a reviewer
fallback is never started because of an omp reviewer's quota. An omp agent on a
login prompt opens no login incident (wherdr knows no credentials file for omp):
its task waits for you like for any prompt.

They may also name a [named agent](home.md#named-agents) of Settings › Agents
(`"agent": "omp-sub"`): the engine starts its command and options, then the
program's usual arguments (`exec omp-sub '--thinking' 'medium' '--model' …`),
and the rules above are its program's (the model, `"same"`, resuming). A task
whose worker or reviewer uses one starts only on a machine that has it; on the
others it waits (*no named agent omp-sub (Settings › Agents)*). A name that is
neither a program nor a named agent is refused when the workflow is saved.

A model belongs to its program: `prefs.models` (template or task type) gives
the worker's model per program, taken when the task's agent is another program
than the one `model` was set for. With the workflow below, a task whose agent
is `codex` runs `gpt-5`, the others `sonnet`:

```json
{ "agent": "claude", "model": "sonnet", "models": { "codex": "gpt-5" } }
```

A model of another program's family is refused, at `task add`, at `task edit`
and at the start (*model sonnet is a Claude model; codex needs a Codex model:
set --model or prefs.models.codex*): Claude's are `claude-*`, `sonnet`, `opus`,
`haiku`, Codex's `gpt-*` and `o3`-style names. omp takes any provider's model,
and a name of no known family is allowed. The reviewer follows the same rule:
a Codex reviewer needs a Codex `reviewModel`.

One task may use another agent than its workflow says: its coordinator adds it
with `wherdr pm task add "<title>" --type <type> --agent omp-api
[--model <model>] [--review-agent codex] [--review-model <model>]`, or changes
it with `wherdr pm task edit <task> --agent codex --model gpt-5 --reason
"<why>"` (`--agent ""` puts back the workflow's). The task's own agent and
model win over its task type's and the project's. A name that is neither a
program nor a named agent is refused.

`task edit --agent`/`--model` works before the task's first start, and on a
task stopped at its worker's step (out of quota, the wrong model); it is
refused while the task works. Its next start (Continue, or `task start`) runs
the new agent in the same worktree, in a new conversation (a Claude session
cannot be taken up by Codex), with a handover note naming the earlier agent and
saying that its work is in the worktree. The sheet's History names the agent of each run on
the line where it starts (*started the task · Worker omp-api*, *review: started
the reviewer · Reviewer codex*). `autopilot show` gives each machine's agents at
work by name (*agents omp-api, 2 claude*).

In the workflow's `prefs`, set `agent`, `reviewAgent`, or `reviewFallbackAgent`
to `"agy"` and the corresponding `model`, `reviewModel`, or
`reviewFallbackModel` to the exact CLI ID listed by `agy models` on that host.
The task's host must already have the native `agy` CLI installed and
signed in. wherdr does not install it, manage its account, or silently switch
to a different agent or model when the selected one cannot start.

An Antigravity worker starts a fresh session rather than resuming its old
conversation. When replacing a worker, the engine passes its normal handover
note to the new session. The worker's conversation uses wherdr's existing
Antigravity transcript integration.

#### Reviewer fallback

The workflow's `prefs` (template, task type or task, the nearest wins) say
which agents a task uses: `agent` and `model` for the worker, `reviewAgent`
and `reviewModel` for the reviewer (another model than the worker's, or
`"same"`: a fresh session of the worker's model, with the worker's agent).
`reviewFallbackAgent` and `reviewFallbackModel`, always set together, name the
reviewer to start instead on the limits below. Nothing is picked for you:

```json
{ "agent": "claude", "model": "claude-opus-5-5",
  "reviewAgent": "codex", "reviewModel": "gpt-6.1-sol",
  "reviewFallbackAgent": "claude", "reviewFallbackModel": "same" }
```

or a Codex reviewer with an Antigravity fallback:
`"reviewFallbackAgent": "agy", "reviewFallbackModel": "gemini-4-neon-medium"`.
The fallback follows the reviewer's model rules, including `"same"`, which
requires the worker's agent. Saving refuses an invalid combination or one of
the two fallback prefs without the other.

A task that drives the omp browser relay (the user's own Chrome) sets
`"browser": "relay"` the same way. Before it starts, the machine check also
verifies that the relay's native host is registered in Chrome (any channel), Chromium or Brave; when it is not
(an omp update can unregister it), the start is refused as a machine problem,
"browser relay: …", not asked as a question to the agent.

Before starting a review or a new round, wherdr checks why the primary reviewer
cannot take it, in this order: a detected Codex usage-limit screen whose reset
has not passed, an account limit in the quota reading that has not yet reset,
the current 5-hour window at 90% or more, then a [pace](quotas.md#pace) hold.
The configured fallback reviews instead.

During a review, an *account limit* [incident](#why-agents-are-gone) or a
Codex reviewer idle on its *You've hit your usage limit* screen triggers a
handover at once. The fallback reviews from the start. The Codex screen
counts even when the quota reading has no numbers: the account is out until
the reset time on the screen (or for one hour if no time is shown).

These switches are not a general response to an unavailable reviewer or a
missing CLI. wherdr does not observe Antigravity account quota, so a primary
Antigravity reviewer does not trigger quota-based fallback.

Each switch is in the task's log
(*review: Codex out of quota until 14:52, reviewed by claude claude-opus-5-5*)
and on the review step of the task sheet's Plan. The next review uses the
primary reviewer again once it can take reviews. Leave both prefs out
(as in the example templates) for no fallback.

#### Review queue and re-reviews

One reviewer account runs a few reviews at once: 3 while its 5-hour window is
under half used, else 2. The other reviews wait their turn, oldest first, and
their card says so (*Review waits: 2 ahead on Codex*); started reviews finish
before new ones start. A hand-over to the fallback after a mid-review limit
does not wait. `autopilot show` lists each reviewer account with reviews
running or waiting: its 5-hour and weekly use, and its queue.

A review round after a send-back reviews only the commits since the last round
(with that round's findings), not the whole change again. Before a merge, new
commits since the review go back to a short re-review of those commits only;
commits that only merge the base, the task's own change unchanged, and
changes to comments only are not reviewed again (the same rule
as for your approval; a comment-only change is said in the log).

The worker's report (`report.md` in the task's folder) grows by one section
per round: each step handed back to the worker keeps the earlier report and
adds the round's section at its end, under its own heading. Only that section
gives the step's proofs (an earlier link proves nothing); a worker that
rewrote the file gets the earlier report back on top.

#### Managed PR events and OMP handoff

**Contract only (v1).** Nothing turns this on. The helpers in
`shared/pm/managedPrProtocol.ts` and `shared/pm/managedPrDelivery.ts` do no
I/O. They add no transport, storage or watcher and do not change
`/api/pm/events`, workflow guards or OMP's `pr_monitor`.

**Which PR and run.** wherdr supplies the authoritative full snapshot, not
raw webhook events. A `PrIdentity` names the host, repository, PR number and
authorization scope (an identifier, not a credential). The scheduler binds
that identity to a task, run and role (worker or reviewer) in a `PrRoute`.
Each binding gets a fresh, globally unique, opaque subscription ID, never
reused. `samePrRoute` compares the whole binding, including that ID.
Event and ACK decoding and mode negotiation require the same canonical
route. Even two identical invalid bindings (for example, `Acme/Shop`
instead of `acme/shop`) fail decoding and leave OMP in standalone mode,
regardless of lease or capabilities.

A `PrSnapshot` gives the head SHA and revision, PR state, checks,
mergeability, feedback revision and observed ready label (`null` if unknown).
It carries no feedback bodies. wherdr advances the head revision on every
head change, even A → B → A between deliveries. The same head revision must
always name the same SHA.

Every snapshot, including a reset, also requires
`readinessInvalidationRevision`, a nonnegative safe integer. Decoding rejects
a missing or invalid value. wherdr increments it for every transition that
withdraws readiness under OMP's rules below, even if the state recovers
before delivery. For example, passing → failing → passing CI advances it
even when both delivered snapshots show passing. No revision may go backwards.

**Delivery and recovery.** Use `decodePrEvent` on untrusted input; reject
`null` without acknowledging it. Pass `applyPrDelivery` the scheduler's
expected route, the last durably accepted event (initially `null`) and the
decoded event. `prEventId` gives each event a stable `subscriptionId:sequence`
ID, unchanged on replay.

- Start with a full `reset`, even at sequence 1. After that, a `snapshot`
  must be next in sequence; a new `reset` can jump forward over a gap.
- Save the accepted event and cursor together atomically **before** sending
  the returned `PrAck`. It acknowledges everything through that position on
  that route, not completion of any PR action. `decodePrAck` checks only
  the shape and ID. The sender must authenticate the consumer, match the
  route and reject ACKs beyond the highest sequence issued. Replay
  unacknowledged events after reconnect. An older event or an exact repeat
  leaves state alone, returns the current ACK and starts no new effect.
- Discard a `stale-route` delivery without an ACK. A gap, a different kind or
  snapshot at the current position, inconsistent revisions or a saved event
  for another route means `recover`: do not ACK it. Pause writes until
  reconciled. Restore the right route's cursor and request replay from
  there, or an authoritative reset if replay is unavailable. If wherdr
  cannot reconstruct the invalidation history, retire the route and bind a
  fresh subscription without carrying over any readiness acceptance.

**Who watches and writes.** `resolvePrMode` defaults to `standalone`: OMP
keeps its watcher. Explicit `shadow` only observes; it neither replaces the
watcher nor writes. Only explicit `managed` lets OMP yield the watch for
that exact route, with the exact `PR_MANAGED_CAPABILITIES` set and a matching
lease (named holder, positive epoch, current time strictly before expiry in
milliseconds). The v1 envelope requires `snapshot-readiness-v1` in that set;
older peers offering `snapshot-v1` cannot negotiate managed mode. Missing
or unknown capabilities, an unknown mode or a lost or expired lease mean
standalone. Fallback alone never grants a second
writer permission: if exclusive ownership is uncertain, neither side writes.

`canWriteManagedPr` is a preflight, not authorization. It requires managed
mode, an open PR on the same route and a `PrWriteFence` matching the current
event ID, head SHA and revision, lease holder and epoch. A trusted coordinator
must serialize ownership changes and writes, reject stale leases and stale
snapshots against the latest authoritative state at write time, and durably
deduplicate each intended effect. Record pending effects in a durable outbox
with a stable key for the operation, independent of the lease epoch, so a
new holder can safely resume after a crash. An external adapter must
reconcile an unknown result before retrying: a local check cannot guarantee
exactly-once writes or make a remote API enforce a fence it does not support.

**Readiness stays with OMP.** A snapshot is evidence, not a ready verdict.
`pr_monitor` owns the ready label. Automatic readiness requires passing or
no applicable CI, definite mergeability and a prefixed agent reply after
the latest feedback in each thread and flat channel. Pending reviewers,
draft state, old change requests and unresolved counts do not decide it.
A new head, relevant feedback, CI regression or definite conflict withdraws
readiness; resolving a thread alone does not. Inspect full feedback, including
follow-ups on resolved threads. For verified non-actionable feedback, use
`mark_ready` rather than replying in a loop, once expected checks and reviews
have settled. With auto-merge enabled that judgment approves one head-fenced
squash-merge attempt, not proof of a merge.

Durably bind manual readiness acceptance to the exact route, head SHA and
head revision, and `readinessInvalidationRevision`. If the counter advances
or the prior binding or history cannot be proven, stop relying on that
acceptance and have OMP reconcile readiness again. A trustworthy reset with
the same binding and unchanged counter does not itself invalidate acceptance.

#### Correction model for repeated send-backs

By default, automatic send-backs keep using the worker's configured model.
To opt into a stronger model for repeated corrections, ask the coordinator to
add `correctionModel` to an independent reviewer verdict step in the workflow
JSON, then accept the proposal. Set `rounds` to at least 3, and set `sendBack`
to the id of an earlier worker report step in every task type that uses the
review step. For example:

```json
{
  "id": "review",
  "holder": "reviewer",
  "ends": "verdict",
  "sendBack": "work",
  "rounds": 6,
  "correctionModel": "correction-model-id"
}
```

Replace `correction-model-id` with a model available to your worker's Claude,
Codex or OMP command. It must differ from the baseline worker model and both
reviewer models (primary and fallback); `"same"` is not a correction model.
An Antigravity worker cannot use one: its conversation cannot be taken up again.
The worker still uses its configured command, and no agent settings change.

| Automatic send-back | Worker conversation |
| --- | --- |
| 1–2 | Usual worker and model. |
| 3–4 | Correction model in the existing worker conversation. The engine relaunches against the exact session to change models, then reuses it on round 4. |
| 5 and later | A fresh conversation with the correction model for each send-back, in the same worktree with that round's findings. |

The configured `rounds` still caps automatic send-backs. After the cap, the
task goes to **Your turn** as before; explicit decisions do not use the
correction routing. If a correction cannot start safely (for example, the exact
session is missing, the account is out of quota, or the command refuses the
model), the task waits with a reason. It does not silently use another model
or start a fresh conversation in place of the required session. An OMP
conversation whose session file wherdr has not recorded, or a Codex one whose
exact session cannot be identified, cannot be safely switched. The task cannot
move to another machine during a correction round. Fix the cause
before using the task's usual recovery.

Each correction reads the task's spec, the workspace's instructions and its
skills as they are now, changes made during the review included. When the
machine has no room for the correction worker, the card says so until it
starts. A correction worker that wherdr starts again by itself also waits for
its account's pace. If a message to a worker or a reviewer may not have
arrived, the task waits with the reason and is not sent the message twice; its
report, if it did get it, sets the task going again. A review under way while
the worker fixes red CI is asked again once the fix is in, whichever of the
two ends first.

The correction model is for its own review only. A send-back from another
review, or one after you remove `correctionModel` in a workflow change, ends
the correction worker and starts the configured worker in the same worktree
with a handover note. Removing it does not stop a round already under way, nor
discard work or findings.

### Guards

Needs: [Workflow](#workflow).

Guards are the rules on branches: the **protected** branches, who may merge into
them (by default only you), and who may merge into the others (by default wherdr
itself, when a step says so). They come from your settings, the
[workspace](workspaces.md#shared-workflow) (for a member project), the project, a
task type and a task; the strictest wins, so a member, a task type or a task can
only make them stricter. A project can also let its coordinator merge an outside contributor's
PR after your yes: never, into the branches not reserved for you, or into any.

In the **Guards** tab:

- **Protected branches**: one chip per branch; type a name and press *Add*, or
  press × on a chip to unprotect it. wherdr never pushes to a protected branch.
- **Who merges into protected branches** and **who merges other branches**:
  *You* (the step waits for you) or *wherdr* (it merges by itself, a
  protected branch too). A task already waiting for you at a merge that a
  change gives to wherdr goes on at once: the engine runs the step again,
  and the task's log says why. A merge left to you that you do on GitHub
  ends the step as merged within a minute: the task goes to *Done*. A merge
  cut by a restart of wherdr (an update, a new build) goes on by itself:
  wherdr asks GitHub where the PR stands.
  Merged, the task goes on (its log says *merged before the restart*); closed
  without a merge, it waits for you with that reason; still open, the merge
  runs again, at most twice, then waits for you. A restart waits up to 20 s
  for a merge that runs.
- **Effect**: what each task type adds and, for each step that merges, whether
  it is left to you.

Each change saves at once (no *Save* button), with a discreet *Saved ✓* next to
its heading; a refused save shows the server's message under it.

Only you, or Alfred (with [`wherdr alfred project guards`](alfred.md) after
your yes), can change guards: a project coordinator never can.

A message that sends you to a tab of the project sheet names it as
*Settings › Projects › KEY › Guards*; an agent also gives its in-app address,
`#/settings?section=projects&project=KEY&tab=guards` (tabs: `general`,
`workflow`, `guards`, `automations`, `autopilot`).

### Automations

Each automation adds a task and starts it at once, on a **schedule** (`every 2h`,
`daily 09:00`, `mon,thu 09:00` or a cron, in this machine's time) or on an
**event**, with an optional filter on the task's title. Each has its prompt (the
task's description) and its task type.

You don't write automations in a form: ask the project's coordinator (or Alfred).
The tab says so, with a button that opens that conversation. The coordinator
proposes a new automation, a change or a removal with
`wherdr pm automation propose`, only in a turn that comes from you. A card shows
what the automation does, when it fires and its prompt, with *Accept* and
*Refuse*. You see it in the conversation and at the top of the tab. A new
automation you accept starts switched on, and a change keeps the switch and the
past firings. The coordinator reads your answer with `wherdr pm automation list`.

The tab lists each automation with its switch (only you turn it on or off), what
triggers it in words (*every weekday at 9:00*, *when a task is merged · docs\**),
its next firing and *Run now*. Its last five results form a short timeline,
newest first: *Fired* with the task it added, *Waits for room*, *Skipped* (the
[pace](quotas.md#pace) held it) or *Failed* with the reason. *What it does*
opens the prompt.

### Autopilot tab

The project coordinator's [autopilot](#autopilot), as in its window, under its
line (*when the project works without you*) and a link to the Workflow tab
(the tasks it starts follow it), and a link to the [pace](quotas.md#pace) of
every account.

## Autopilot

Each project has its own autopilot, run by its coordinator; Alfred has none and
acts only when you ask it (in Alfred's conversation, the header's **Agent**
button only picks its agent). On the board with a project picked, and in a
project coordinator's conversation, the **Autopilot** button in the header (a
clock) shows the autopilot's state (green square: on; hollow: asleep) and a
count when the kept conversation ran with another agent. It is only about the
autopilot: a workflow change the coordinator proposed is a *Workflow change*
card in its conversation (see [Workflow](#workflow)). A tap opens its window
(880 px wide on a computer, up to 90 % of the screen's height; a full sheet on
the phone). Under its title, above two tabs, **Settings** and **Activity**, the
autopilot's switch and its state (*Active*, *Asleep* and why, or *Off*), so it
can be turned on from either tab. The
window opens on the tab you picked last (on this device; Settings the first
time); a link to the autopilot setting (`project.autopilot`) opens Settings.
**Activity**, under the autopilot's line and a link to the project's Workflow tab:

- on the board, a warning when its conversation
  ran with another one: *New conversation* with the default, or *Resume* the one kept (for
  Alfred, the agent resumed becomes its default); no *Open* button: a running
  conversation opens from its row in the sidebar and its header; only when no
  row can start it (never started: *Start with* its agent; stopped while its
  project is off the bar: *Resume the conversation* with the agent that ran it,
  or *New conversation*) are the start buttons here;
- today's counts and *Wake now*, which wakes the coordinator at once with its
  goal, without waiting for a timed wake (its log names it *Run now*);
- **the day's timeline**: a 24 h bar with the autopilot's hours shaded, a mark
  for each wake sent (filled), each wake skipped (hollow; each skipped slot, even for the same reason) and each task it started,
  *now* and the next wake (dashed; outside the hours, their next start); the worker's account
  [pace](quotas.md#pace) as a gauge (the week used against its line or limit,
  then *go* or what it waits for); then the same events listed, newest first:
  *Next wake*, *Now*, each wake sent (*Scheduled*, *Step check*,
  *Engine*, *Incident*, *Run now*: its first reason and *handled* or how it
  ended, a wake not handled highlighted), each wake skipped and why (nothing to
  do, the account ahead of its pace, nothing changed since the last wake…), each
  task the autopilot started (Keep the board busy, a wake; never yours);
  yesterday's below, in the same scroll.

**Settings**: the agent that answers the coordinator (applied at once; Alfred's
window has only this and *Open*, no tabs), then the autopilot's settings in four
groups the form saves together. A bar pinned at the bottom of the tab, visible
while you scroll, says *Unsaved changes* and holds *Cancel* (back to the saved
values) and *Save* (enabled once something changed). Leaving the tab or closing
the window with unsaved changes asks once whether to discard them. The groups:
**Goal (optional)**: empty, its wakes say no goal is set and the coordinator
works from the board; **When it wakes**: *Every* (empty or `off`: no timed
  wake, only the events below; stalls then show only through engine wakes),
  each wake bringing the goal and the health summary (see [Who sends a
  wake](#who-sends-a-wake)), and skipped while nothing is new (one every 12 h
  at most is kept) unless *Look for new work* is on, as the hint under *Every*
  says; then
  **Routines**, a list with *Add routine* under it. A routine is a row: when
  (days of the week as chips, *Every day* or *Weekdays*, and a time; *Advanced*
  takes a cron or a list such as `mon,thu 09:00`), its own goal (*Summarise
  the night's work for me*), a switch and *Delete*; tap a row or its pencil to
  edit it in place. At its time the coordinator gets a wake `Routine: <its
  goal>` with the health summary, whatever is left to do, within the hours and
  the pace; a slot that comes with the autopilot or the routine off, or
  outside the hours, is skipped. A routine wakes the coordinator with a goal;
  an [automation](#automations) adds a task. An *At* time set in an earlier
  version became one routine with the autopilot's goal. Then the routine events it also wakes on,
  a list with a switch per event and one line on what the coordinator does
  with it: *Task done* (start what follows, tell you, update the notes),
  *Task stuck* (unblock it before the engine's two failed fixes), *Ready for
  you* (usually not needed: you already get the notification and the *Tasks
  to review* card), *Task added* (by someone else than this coordinator, such
  as you, another coordinator or an automation). A new project starts with
  *Task done* and *Task stuck* on and the other two off; an existing project
  keeps its choice (one saved before an earlier version with only these two,
  then the default, had them turned off once). A question, a choice after
  review rounds and a block the engine gave up on always wake it. Then
  *Look for new work* (scheduled wakes even with nothing to do,
  with its own *New tasks / day*); **Limits**: *Tasks / day* (up to 1000,
  empty for no daily limit), *At once* (empty is *Auto*, as many as the
  project's machines have room for; both empty for a new project, while a
  project that kept the older defaults, 10 a day and 2 at once, keeps them,
  with the hint *Older defaults: clear the fields for unlimited and Auto*; a
  task whose step holds no agent, such as a PR or merge waiting for checks or
  the queue, or a step of yours, takes no slot) and **Keep the board busy**
  (see below); **Hours**: *From* and *To*, local hours for automatic work
  (*To* excluded; *22* to *6* spans midnight; empty: all day).

Automatic work (the autopilot, automations) waits while an account is ahead of
its [pace](quotas.md#pace) (a machine whose account waits is skipped) or no
machine the project allows has room for the task
([Machines](machines.md#manage-machines)), whatever the task counts; your own
starts never wait. The autopilot's limits and hours (*Tasks / day*, *At once*,
the hours) hold automatic work only too: a start you ask Alfred or a coordinator
for goes at once, with a word when it goes past one (*started; past the
autopilot's limit of 3 at once*), and still counts in them.

**Keep the board busy** (on by default while the autopilot is on): the engine
itself starts the next task to do, in [board order](#board-order), whenever a machine the project
allows has room, within the autopilot's limits, hours and pace. It never starts
a task that waits for its *after* tasks (those start once they are done), nor
one already under way, and each start goes in the task's log (*started by the
autopilot: room on* a machine) without waking the coordinator. Turn it off to
leave every start to the coordinator's wakes and to you.

The coordinator sees the same with `wherdr pm autopilot show`: whether Keep the
board busy is on and the task it starts next (or why none), the project's
placement strategy and start throttle, one line per machine the project allows (memory, cores and load, its agents at work by
weight and by name, and the heaviest weight it takes now, or why none: full, not ready,
paced, offline), and what each weight counts (*light* ≈ 0.7 GB, *standard* ≈
1.8 GB, *heavy* ≈ 3.9 GB at first) with the weight of each task type. While a
task runs, the engine measures the memory its worktree's processes take (the
agent, builds, tests, the dev server and its browser). Once 3 runs of a weight
have a measured peak in the project, that weight counts the largest of its
last 5 peaks plus 15 %, for example `heavy ≈ 2.7 GB, 2 cores (from 5 runs)`. `show <task>`
gives the machine a started task runs on. Its instructions say the engine
places tasks, `task start --on` picks a machine and `task add --weight` sets a
weight that differs from the task type's.

### Wake a stopped coordinator

A wake never starts a coordinator you stopped: it waits, and is dropped after
an hour. *Wake stopped coordinators* (Settings › Projects, off by default)
changes that for every project: any wake (scheduled, a routine, a step check,
an event, a reply, an incident, *Wake now*) that comes while it is stopped
starts the coordinator with
its last conversation, whether its autopilot is on or not, then stops it again
once there is nothing to coordinate. A wake that was already waiting when you
stopped it does not start it again. One never started is started too, with its
own agent, once you have chosen that agent or turned its autopilot on. Each
start uses tokens to read the
conversation again. *When it is stopped, wake it*, in the project's Autopilot
settings, is that project's own choice: *Default*, *On* or *Off*. A workspace's
choice covers its members; a member's own choice, in its Autopilot tab, decides
for the wakes about its tasks.

It stops, as with *Stop the coordinator*, after about 2 minutes at rest: its
wakes acked, no turn, background job or wait of its own (a pull request it
watches with omp's `pr_monitor` counts), no question, card or
proposal waiting for you. A question anywhere in its messages since the wake
counts, as those the conversation gives a Reply button. The project's log says *started the stopped
coordinator for wake* and *stopped again after wake … : nothing to coordinate*.
It stays up once you open its conversation or write to it (through Alfred
too), and one you started is never stopped, by your report or
*Ask the coordinator* included, unless [*Stop after … hours idle*](#stop-an-idle-coordinator)
is set. With those hours set, one that another agent writes to after the wake
follows them, counted from that message. One a restart ended
in between resumes first. A start that fails is logged and not tried again
until something new wakes it. Not covered: Alfred, and Antigravity,
which cannot resume its conversation.

### Stop an idle coordinator

A coordinator keeps its memory while it does nothing. *Stop after … hours idle*,
in the project's Autopilot settings under *When it wakes*, stops it after 1, 2,
4, 8 or 24 hours idle (2 suggested) and keeps its conversation. It is off by
default, each project has its own, and only you can change it. A link with the
target `project.stop-idle` opens it.

The hours count from the last message to it, from you or another agent, or from
the last time its conversation or terminal was open in wherdr; at the earliest,
from when you set them. A restart of wherdr keeps the count. Wakes do not count:
one stopped for being idle starts again for any later wake, whatever *When it is
stopped, wake it* says, and stops again about 2 minutes after it handled it.

It never stops while a turn runs, a message is being typed or waits, a wake is
open, a background job or a pull request watch of its own runs (or cannot be
read), a question, card or proposal waits for you, its last message has no
answer, text waits in its field, or its conversation or terminal is open. When
something in its conversation keeps it up, wherdr looks again every 10 minutes.
The project's log says *stopped after 2 h idle*, and its row *Stopped while idle*.

A wake, a report on a task, *Ask the coordinator*, a message through Alfred or a
tap on its row takes the same conversation up again. That takes about half a
minute and uses tokens to read the conversation again. One you stopped yourself
stays stopped.

Before the stop, wherdr's own messages wait their turn, and one sent after it goes to
the conversation taken up again. A message another agent sends to the coordinator's
terminal while it is stopped is refused there, and does not start it: leave the
setting off for a coordinator that agents write to directly. One that arrives
from outside wherdr at the very moment of the stop starts it again; only what the
program had taken in but not yet written to its conversation is lost. An attach
from outside wherdr does not count as open. Not covered: Alfred, agents you
started by hand, and Antigravity, which cannot resume its conversation.

### Who sends a wake

A wake is a message wherdr sends the coordinator; its first line names who
sends it. The conversation shows it apart from your messages, as a compact
muted row across the column: the kind as a small coloured tag, its first
reason (*Scheduled wake*, *WHR-9: stuck: …*) and its time; a tap opens the
full text and the coordinator's whole turn. That turn ends at its own end,
at your next message or `!`/`/` command, or where the coordinator speaks on
its own (a background task it ran finished), which all show as usual below it.
Once that turn is over, a routine one-line answer (*Nothing new, …*) sits under the row, smaller and muted.
Any other answer is a message to you and shows in full, under the row, like any
message: one with a `wherdr` block (choices, task, status, action), a link,
more than one line, or a question is never folded. Consecutive routine wakes (no incident, nothing changed: no file edit
nor `wherdr pm` command beyond `ack`, `read`, `list`, `show`, `incidents`,
`help`; a one-line answer that asks nothing) fold into one row, *3 routine checks ·
last: "WHR-12 merged"*, 08:00–11:00, with the first line of the last answer in
it, that opens on tap. The fold holds only the wakes and their own turns. A message of yours that Claude took in the same turn as a wake (sent at the same moment) stays your own bubble, with its photos, beside the wake's row, in the order Claude got them; that turn's answer is yours too and shows in full. wherdr does not send a wake while your message is still being typed into the coordinator. An incident, or a wake whose answer asks you
something, keeps its row (in its stronger colour); an answer that asks you
stays a full reply, with its answer buttons:

- **Autopilot**: what needs judgment (an agent's question that is not a
  permission request, the choice after N review rounds), the routine events you
  turned on, *Run now*, and the **scheduled wake** (`Autopilot: scheduled
  wake`), on the autopilot's *Every* interval (and its routines, each with its
  own goal: `Routine: <goal>`): the goal, then a short
  summary of the project: tasks done since the last one, tasks waiting for you,
  tasks stalled for over an hour, and machines idle while to-do tasks wait.
  When nothing in it needs the coordinator, it acks at once with no further
  work. With the autopilot off, no scheduled wake comes (step checks and
  incidents still do). A *Health check* field set in an earlier version joined *Every*
  once: the shorter of the two was kept (3h when it was empty), `off` left
  *Every* as it was;
- **Step check** (`Step check: CO-1 (deploy)`): a step the coordinator holds,
  such as *watch the deploy*, at its start, each `recheck` and its timeout. It
  comes even with the autopilot off. Each recheck with no news on the task
  doubles the next interval (5m, 10m, 20m, 40m, then every hour); any news (a
  commit, its CI, a `tell`, your message to the coordinator, the step ending)
  starts it over from the step's own `recheck`. When a recheck finds nothing
  new, the coordinator postpones the next one with `wherdr pm step wait <task>
  --for 2h` or `--until-user` (no recheck until you write to it or act on the
  task), with a reason written to the task's log. The task sheet shows when the
  next recheck is due. Past the step's time limit, or while it waits until you
  write, the sheet's To do tab says what waits (*Waiting for the coordinator to
  check the deploy*, how long the task has been at that step, and the
  coordinator's last `step wait` reason) with **Ask the coordinator**: it sends
  the coordinator your message *Check where CO-1 (Fix) stands at its deploy step
  and end the step or tell me what blocks it* (starting it first if it does not
  run), as if you typed it, so the rechecks start over. The button then says
  *Asked*. A pipeline that can be polled is better watched by the
  engine (`pipeline.watch`, above), which costs no model turn;
- **Engine**: wherdr gave up on a block after failed fixes
  ([What wherdr fixes on its own](#what-wherdr-fixes-on-its-own));
- **Incident**: [the incident wake](#the-incident-wake);
- **Reply** (`Reply: CO-1 (reply)`): you answered a task's worker or reviewer in its
  own session ([Answering the agent directly](#answering-the-agent-directly)). It wakes
  that task's coordinator, not Alfred, once you have paused 15 seconds (a minute after
  the first reply at the latest), and once more with the agent's answer when it next
  reports, asks or gives a verdict. It comes even with the autopilot off, and only to a
  coordinator that is running.

Waking the coordinator costs a turn with its whole context, so with the
autopilot on and its events left off, it wakes only for these: an agent's
question, a choice after review rounds, a block the engine gave up on, a step
it holds, your reply to a task's agent (and the agent's answer to it), and its
scheduled wake. A task done, ready or started, or
a block the engine fixed itself, wakes nobody. A permission request is yours,
in *Tasks to review*.

Each kind is its own wake, sent one after the other. Every wake ends with
`wherdr pm ack <id>`, whatever its kind.

**Wakes that would change nothing are not sent:**

- a **scheduled wake** while nothing the coordinator could act on changed since
  its last wake: every task where it stood then, no task it could start now
  (each to-do one waits for its *after* tasks, its files, room or a machine),
  no new block, no answer, no message of yours, and its health summary says
  nothing new (empty, or all its lines in the last one sent within 12 hours).
  It counts in the day's skipped wakes, as one with nothing to do;
- an **Engine** wake for a block whose only cause is an offline or paused
  machine: the incident already said so, and the engine goes on once the machine
  is back. It wakes the coordinator only if that resume fails;
- a second wake for an agent's **question** the coordinator already answered
  with `tell`, while the agent's question is still showing.

Each one skipped is listed by `wherdr pm autopilot show` (*skippedWakes*: when,
what and why), never in the conversation.

### What a task's agent said

A coordinator reads a task's agent with `wherdr pm read <task>`, on whichever
machine it runs: the last message of its conversation, or the bottom of its
screen when the conversation can't be read. It reads the agent `tell` reaches
(the one that holds the current step, else the worker); `--to worker` or `--to
reviewer` picks one, and `--lines N` (1 to 200, default 40) sets how much. A project's coordinator reads its own project's tasks only.
When an agent asks a question, its task's waiting line and the coordinator's
wake (*question*) carry the question itself, and `wherdr pm tell` answers it.

### What agents show in the chat

Every agent's instructions include a short *Showing instead of telling*
section: a table of situations, each with the tool to use and an example, so
agents show you things rather than describe them.

- Every agent: a `wherdr` block with `choices "A" | "B"` when it needs one
  choice from you (`choices "OK"` alone for a one-click confirm), a
  `questions` card when it has several questions at once (never a numbered
  list of them: you answer all of them in one message, a line each: `1A Postgres`, `2B No`),
  and `task <ID>` for a task's live card when its state matters.
- Alfred and coordinators also: a setting highlighted (`ui open --target`), a
  live `status` card, and buttons you click (`ui action step|resume|open`),
  screenshots beside the chat (`ui show shots`), a task's report or page
  beside it (`ui show file ABC-24/report.md`). Coordinators quote each file
  by its own full path, never a bare name after its folder. Alfred proposes a setting
  change as a card you apply (`setting set … --propose`); it never applies it
  itself.
- Task agents only write blocks: they have no `ui` command.

The same rules hold for everyone: one card or button group per message, after
the sentence that explains it; in a wake, blocks only (a `ui` command is
refused there); after a refusal, the in-app link in text, never a retry; and
never "I merged it" before the card shows the outcome, since only your click
acts.

### Coordinators' notes

A coordinator writes [notes](alfred.md#notes) with `wherdr pm notes list|show|add|edit|remove|file put|file remove`,
the same commands as Alfred's. It lists, edits, moves (`edit --scope`) and removes any note, whatever its scope. Left out,
`--scope` of `notes add` is the home tab its project shows in (`all` when it shows in every tab; when it shows in several
but not all, it names one). Its help asks it to rewrite a note to keep it short rather than add another, and to change or
remove another project's note only when it is outdated or you ask. Each change is logged with the coordinator's name.

### Coordinators on other projects

A project's coordinator works on its own project only, unless you let it work on
others in its project's General tab (*Other projects this coordinator may act on*):

- **Read**: `list`, `show`, `read`, `plan` and `incidents` on that project;
- **Act**: also `task add|start|stop|edit|note|order|tag|link|check|remove`,
  `tell` and `report back|close`, with the same rules as on its own project
  (in a wake, the other project's autopilot and limits hold its starts and adds).

A task's id names its project (`wherdr pm show DSH-4`); `list`, `plan`,
`incidents` and `task add` take `--project <KEY>`. Guards, merges, approvals,
settings, autopilot, workflow and automations of the other project always stay
with its own coordinator and you. Without the setting, the refusal names it and
links to the sheet. Each action goes to the task's or the project's log with the
acting coordinator's name (`coordinator WHR`), and the other project's
coordinator is told at its next wake. The coordinator's instructions list these
projects and their level from its next start.

## Board

The header has **To review** (with the count of what waits for you, the same
as [Tasks to review](#tasks-to-review); it opens that sheet), **Add task**, the
project picker, a tag filter when tasks have tags, and,
with one project picked, its [Autopilot](#autopilot) button. The picker offers
*Follow machine tab* (the projects the [home tab](home.md#machines-as-tabs) picked
shows; **All** shows every one, and changing the tab updates the board in place),
*All projects*, or one project, shown as its key badge in its color then its name
(as in every project picker). A [workspace](workspaces.md) picked shows its
features and the tasks of all its members, in *To do*, *Working* and *Done*
(see [Features on the board](workspaces.md#features-on-the-board)). Your pick is kept and follows you across devices;
until you pick, it is *Follow machine tab* once machine groups exist, else *All
projects*. The first column is **Your turn**, then the
project's columns, or *To do*, *Working* and *Done* for all projects. A done
or archived task is never under Your turn.
Until the board is first read, its columns show the shapes of cards, never
empty columns counting 0. Going back to the board paints its last cards at once,
then reads them again; after a reload, the last cards stored on this device show as
soon as the app opens, only while it may show its saved state offline (its sign-in
lease has not ended).

A card shows the task's title, its id (a badge in the project's color: a tap
copies it, *Copied*, without opening the task), the machine it runs on when its
project allows several (*machine-b*), its step, how long it has been in that
step (*12 min in review*) or, once done, how long it took from start to done
(*42 min*), a dot with its agent's state (worker or reviewer), where its PR stands (*PR open · waiting for checks*,
*checks failed*, *merging*, *The PR conflicts with v3*, *merged …*; *review pending*, never
*ready to merge*, while a review is still ahead or under way), its branch line when it
goes elsewhere than the project's working branch (*task/WHR-12 → develop*), what you have to do under
Your turn, the tasks it waits for, its first tags and its PR link. A refused
step is said in plain words, never as a command: the commands go to the agent.
When the engine has already asked the agent to bring a conflicting PR up to
date, the card says *The PR conflicts with v3: the agent is updating it* and
leaves Your turn while the PR is still in conflict; once it is not, it is back
under Your turn: *The agent brought the PR up to date with v3*, press again. Its menu (right
click, long press, or ••• when it has more than *Open*) offers:

- **Start**, on a task to do that waits for no other task;
- **Start on…**, on the same tasks of a project that allows other machines than
  its own: pick the machine (offline ones are greyed). Before a task's first
  start on another machine, wherdr checks that machine is ready for the
  project, and refuses the start with what fails there: the clone and its
  origin, `git fetch`, push rights (a dry run), `gh auth status` when the
  workflow uses GitHub, node and npm (against `.nvmrc` or `engines`), the
  clone's dependencies (a warning only: tasks cannot share them, see *Worktree setup* under [General](#general)), the
  worker's and reviewer's agent CLI and login, the `~/.wherdr/pm` folders, 5 GB
  free disk, and for a task with screenshots, reaching wherdr (set `APP_URL`
  behind a proxy) and Playwright's Chromium. A machine found ready is not
  checked again for 10 minutes; the menu shows the last check's result. The
  coordinator does the same with `task start <task> --on <machine>`. A started
  task stays on its machine unless you [move it](#move-a-task-to-another-machine);
- **Stop…**, on a running task: its agent ends, the worktree, branch and work
  stay, and nothing is merged;
- **Continue**, **Take it as it is** or **Archive**, on a stopped task;
- **Check on GitHub**, on a task at its merge step or archived with a PR: its
  sheet opens with what wherdr found (see [Task sheet](#task-sheet));
- **Delete…**, on a task never started (no agent, worktree or branch), also one
  whose start failed before its worktree was made (its error stays on the card
  until you delete it or start it again). A task other tasks wait for cannot be
  deleted; its number is never given again.

**Add task** opens a sheet: the project, a title, the task type (with its steps
in one line), its weight, a Markdown description, the tasks it waits for, and
*Start now*. The weight says what the task needs of a machine: *Light* (docs, a
study), *Standard* (tests and typecheck) or *Heavy* (a build, e2e,
screenshots). *Auto* shows what it would be (*Auto: heavy (screenshots)*): the
task type's `weight` when the workflow sets one, else heavy when a worker step
asks for screenshots, light when the type lands no code (no commit, link or git
action), standard otherwise. The coordinator does the same with `task add
--weight`, and `show <task>` gives it.
In a workspace's member project, the coordinator can also give a task read-only
context folders: `task add … --context PAY,WEB` (or `all`, or `none`), changed
with `task edit <task> --context … --reason …` ([Context
folders](workspaces.md#context-folders)).

### Archived tasks

A done task leaves the board some time after it is done: 7 days by default, set
per project in [General](#general). The engine checks at start and every 6 hours
and writes *archived after 7 days done* in the task's log. A sub-task of a
[feature](workspaces.md#features-on-the-board) stays until its feature is closed, so the
feature's card keeps counting it. An archived task keeps
everything: its description, history, log, PR link, number and `wherdr pm show`;
its branch and PR are left alone. The Done column shows only done tasks not
archived, newest done first: the 20 newest, then a muted line, **35 more · show**,
that shows the rest; at its bottom, a muted line, **142 archived · show**, opens the list
of the shown projects' archived tasks, newest first, with a search on title, id
or tag and *Show more* for the next page. A tap opens the task's sheet, which says
*Archived* with the date and has **Unarchive**: the task is back in Done, and its
delay starts again. `wherdr pm list` leaves archived tasks out; `wherdr pm list
--archived` lists only them. Check on GitHub still works on an archived task
with a PR.

### The summary read: cards without their sheets

A consumer that only needs to know where each task stands (an integration, a
dashboard, the *Search and actions* palette) can read a lighter board on the
same route, under the same guard:
`GET /api/pm/board?view=summary&projects=WEB,API` (all projects when
`projects` is left out). It lists the same cards as the full board, in board
order, without what only a task's sheet shows (description, log, plan, step
state, reports), with what the board's card shows worked out from them;
read one card whole with `GET /api/pm/archived?id=<task>`. Add `cards=active`
for the active cards only (every column but Done) or `cards=done` for the done
ones still on the board; archived tasks are only counted. The board itself
reads it this way: its active columns first, so they show at once, then Done
in a second read, and a task's sheet reads its card whole when it opens.
A bad `view` or `cards`, an unknown parameter or project, or `projects` without
`view=summary` is a 400 `bad_input`. With no query, the route answers with the
full board, as before. Every answer carries an `ETag`: send it back in
`If-None-Match` and an unchanged board is a `304` with no body (the board polls
this way every 10 s and redraws nothing when nothing changed).

### The events read: what happened while you were away

A consumer that was not connected (a notifier, a dashboard) can read what the
tasks did since a time: `GET /api/pm/events?since=<ms>&limit=<n>`. It reads
the marks every task already keeps (the times of its steps and waits), so
nothing else is stored, and it only reads: it never waits for a save. Events
come oldest first, each `{ at, task, project, event, step, cause?, end? }`,
with no title, question or log line:

| `event` | When | `cause` or `end` |
| --- | --- | --- |
| `needs-you` | the task waits for you | `stopped`, `question`, `permission`, `auth` (its agent waits), `review` (a step ends with you), `timeout`, `rounds`, `action`, `waiting` |
| `failed` | it waits because an action failed, or for no reason it knows (also sent as a `needs-you`) | `action`, `waiting` |
| `resumed` | it goes on after a wait | none |
| `done` | it ended | `end`: `landed` (what it was for), `marked` (done where it stood), `no-change` (its worker found [nothing to change](#nothing-to-change)), `abandoned` |

Waits are classified by the code of the automations' events (*needs-you*,
*failed*), with one difference: a stop is a `needs-you` here, where automations
leave out what you chose yourself. A change of cause is a new wait, so a
question followed by a permission is two `needs-you`.

The answer is `{ events, next, more, now, gap? }`. `since` is required: a time in
milliseconds (0 for all that is kept), and only events saved after it come back. Ask again
with `since=<next>`; `more` says that events after `next` are kept. `limit`
is 50 by default, and one above 200 is read as 200; a page can be longer by the events saved in the
same millisecond as its last, so `next` never skips one. With nothing new,
`next` is the `since` you sent. To start from now, use `now`. `gap` means a
task may have dropped marks after `since` (it keeps its last 200): reconcile
with the board. A missing or bad `since`, or a `limit` that is not a whole number or is 0, is a 400 `bad_input`.

Limits to know:

- Times are the server's clock when the change was saved. A save that
  lands while a read is under way can share the millisecond of the last event
  read, or a slightly earlier one. To catch it, overlap the start of each poll
  only: begin from a few seconds before the last `next`, then follow each
  `next` exactly within that poll (an overlap on every page would return the
  same page again). Drop what you have already seen: an event is told apart
  by `task`, `at`, `event`, `step`, `cause` and `end`. Two events equal in all
  of these (the same wait begun twice in one millisecond) cannot be told apart.
- A clock set back gives later marks earlier times: each mark is judged by its
  own time, so none after `since` is hidden, but events can come with times
  lower than ones already read, which the overlap covers only for a few seconds.
- A removed task's events go with it, and nothing says so; the board is the
  state to reconcile with. A task that started before this read has no `cause`
  or `end` on its older marks.
- With a passkey on, only the browser session passes the lock (`/api/pm/cli`
  alone takes a token, for the coordinators' own commands): a headless consumer
  cannot call this route. Without one, it is open to this computer and the
  tailnet like the other reads.

### Board order

Each column lists its cards in board order: the tasks the coordinator put
first, in the order it gave, then the others, oldest first. Ask the
coordinator (or Alfred) to order them, for example the tasks waiting for a
merge in the order they should merge: it runs `wherdr pm task order <task>
[<task>…]`, which puts these tasks first in their column, in this order, and
leaves the others in their order after them. A done task is refused. The order
is the same for everyone and survives a restart; the project's log says who
ordered what. In a wake, the coordinator orders the board only with the
autopilot on.

Keep the board busy starts to-do tasks in this order, the merge queue takes
approved merges in it when several are ready at once, and `wherdr pm list`
returns tasks in it.

### Spec changes

When you change your mind about a task while it runs, the coordinator records
the change in the task's spec, so the reviewer reviews against what you want
now, not the first description:

- `wherdr pm task edit <task> [--title "<text>"] [--description "<text>"]
  --reason "<one sentence>"` rewrites the title or the description. The
  task's log keeps the reason and a short diff of the old and new text.
- `wherdr pm task note <task> "<text>"` adds a dated spec change under the
  description.
- `wherdr pm tell <task> "<text>" --spec` tells the agent and records the same
  text as a spec change.

The worker's and the reviewer's instructions give the description, then every
spec change, newest last, with the rule *the latest note overrides the
description where they disagree*. A running agent of the task is told at once;
the next ones read it from their step or review round. The task sheet's
Description tab shows the spec changes under the description. The coordinator
makes these changes only in a turn that comes from you, never in a wake.

When a review still fails after several send-backs on findings that
contradict a spec change, the coordinator may pass it, even in a wake and even
when the engine does not offer *pass*: `wherdr pm task decide <task> pass
--reason "<one sentence>"`, the reason citing the spec change (its date,
`YYYY-MM-DD`, or its words). wherdr refuses it when the task has no spec
change or the reason cites none, and then the choice stays yours. It only ends
the review loop: a merge only you may do still waits for you, and a critical
finding with proof stays yours. The pass is
written to the task's log, the coordinator tells you in its next message.

### Tasks that touch the same files

Tasks that change the same files do not run at the same time. At the start of
its work, the worker writes the files or folders it plans to change to
`files.txt` beside its instructions file (a folder covers what is in it); the
coordinator can name them ahead with `task add … --files app,docs/board.md`.
Every 5 minutes wherdr reads, for each started task not done yet, those
declared paths and the files its branch changed since its fork from its base
(the base as on the remote now, so merging the base in never counts; new files
included). Only a task whose work or review is still ahead
or under way (stopped too) holds its files: once it only waits for its merge,
the tasks behind it start. `docs/llms.txt`, whose conflicts wherdr solves
itself, never makes a task wait.

When a task starts for the first time (by you, the coordinator or an *after*
chain), and its declared paths overlap what such a task declared or changed, it
stays to do and its card says *Waits for WHR-12, same files*. It starts by
itself once that task is done or no longer touches them. **Start anyway**, on
its card's menu or in its sheet, starts it at once. A task with no declared
paths never waits. A worker that changes files beyond its declared ones adds
them to `files.txt` and says which in its closing note; the task's log notes
them too.

## Task sheet

A card opens the task's sheet. Tasks to review and a task
link in the chat (`#/board?task=ID`) open it over the page you are on (a bottom
sheet on a phone), with `?task=ID` added to that page's address, so it survives a
reload and can be shared; closing it (the close cross at the header's top right, Escape, a tap outside or, on a phone, a swipe down) leaves the page as it was. The sheet's header holds only what matters first. Its id badge sits by the title (a tap copies it; a long title takes two lines at most, cut with an ellipsis, a tap shows it whole, the Description keeping it in full; on a phone one line once the sheet is scrolled or you type). Then which branch merges into
which once it has one (*task/WHR-12 → develop · 3 commits*, or *task/WHR-12 will
open a PR to v3* before its PR, with a button to copy the branch name), the
task's PR as a badge on that line with its state (*PR #646 · open ↗*: *open*, *merged*, *closed*, *conflict* or *red CI*; opens it in a new tab; on a phone
it wraps under the branches; once that line scrolls away, the badge shows in the
sheet's header by the id, so the PR stays one tap away; nothing before a PR; before it, a short line says where the task stands), the task's total time at the end of that line, small and muted, and only the buttons that make sense now: the step's own first (*Merge*, *Approve screenshots*…, its state said under it in To do), *Start*,
*Open the agent*, *Stop* only while the agent holding the step runs (not at a merge step, even with the worker's conversation open), *Delete…*, and a **⋯** menu for the secondary actions, *Check on GitHub* and *Report a problem*. The time it spent in each step, with the time it waited for you apart, its review rounds and CI fixes (*work 25 min · review 9 min · merge 8 min ·
waited for you 1 h · 2 review rounds · 1 CI fix*) open the **History** tab. *Open the agent* is there whatever the
step: it opens the conversation of the agent holding the step if it runs, else the worker's (*Open
the reviewer* when only the reviewer runs), so you can ask it something; with both the worker and
the reviewer running, a small menu offers *Worker* and *Reviewer*. Once its agent ended, the button
stays disabled with *Agent is terminated* (a tooltip on a computer, a short line under it on a tap). Step times start
with this version: an older task shows only its total. Below, tabs: **Description** (the text rendered as Markdown, as in the chat but with no raw HTML; tags and the other links, the PR apart),
**Plan** (each step with its column, holder, send-backs, instructions, proofs
and screenshots: a report in Markdown, folded with *Show more*, shown once when
another proof repeats it; a commit as a short sha linked to the commit on the
Git host when the task has a PR; a link labelled, *PR #12*), **Comments** and **History**, all in the sheet's one scroll. A refused merge says why under its button.

**Comments** reads the agents' reports like a PR's conversation, oldest first:
the worker's *Done* (its report, each one as it arrived), the reviewer's *Sent
back* (the findings, with their weight) or *Passed* (what it left as minor),
the worker's *Fixed* (and the findings it contested). Each says who, when and
its program and model; its text is Markdown, folded past a few lines with
*Show more*. A task from before this version kept only its worker's last
report, so its earlier *Done* says just that.

**History** is the task's whole log as a timeline, oldest first, under the
time per step: the same hand-offs, wherdr's catch-ups and CI fixes, the
coordinator's and your actions, and wherdr's routine lines, lighter. Each
event says when, who (*You*, *wherdr*, the coordinator, the worker or the
reviewer with its program and model) and what; its square mark on the
timeline's rule shows its kind: a run started (play, purple), a report or a
passing verdict (check, green), a send-back (undo, orange), a merge (filled
green), a failure (filled red), your own action (accent), a routine line (a
small grey square). **Comments** uses the same timeline.

<a id="tldr"></a>**TL;DR.** On a task waiting for you, **To do** starts with at
most five lines in plain words, with no code names: **What changes for you**
(what you will see or what now behaves differently), **What to look at** on
the screenshots when there are some, and **Anything wrong** only when there is
a reason to hesitate (a finding left open, a check that failed, something the
worker could not do); then [To review](#to-review), the screenshots, and *Full reports in Comments*. How it was checked
and what *Merge* does are left out: the step's badge says it.
Claude Haiku writes it through the `claude` CLI on the wherdr machine
(`claude -p`, safe mode, no tools), from the task's title, description,
reports and verdicts, the files it changed with their line counts (never
their contents) and its step; home paths, e-mail
addresses and tokens masked. It is written again only on a significant
change: a report or verdict that comes with new commits of the task's own or
new findings, or the first verdict on new commits. A merge or catch-up with
the base, a rebase, a CI re-run, a report that changes no code (the PR
opened) or a kept approval leaves it as it is. One task a minute; while the pace of this
machine's Claude account holds automatic work it waits, and **To do** shows
the worker's and the reviewer's notes with *TL;DR waits for the pace*. A task
whose last report is more than a day old keeps its TL;DR as it is, unless it
was written with an older prompt and the task is still open: it is written
again once in the new style.

An agent's question gets its own summary in [Tasks to review](#tasks-to-review):
two or three plain lines on what the agent asks, why it cannot go on and what
each option means for you, from the agent's last message (masked the same way).
The same model and pace rule; a question goes before the task TL;DRs, and it is
written once per question, again only when the question changes. While the pace
holds it, the full question shows alone.

**Check on GitHub**, in the sheet's **⋯** menu, shows on a task with a PR at its merge step, or archived:
wherdr reads the PR now, for a merge stuck after a guard refusal, a PR merged
by hand on GitHub, or GitHub slow to see a push. Merged: the merge step ends as
merged and the task goes on (next step or Done), out of Your turn; an archived
task ends as merged. Still open: why it waits (its checks, a review, a branch
only you may merge into), with a link to the PR; a merge wherdr may do is tried
again within a minute. Closed without a merge: said, with **Archive…**. The
coordinator and Alfred run the same check with `wherdr pm task check <task>`
when you ask them to unblock a task.

### Move a task to another machine

A started task stays on its machine unless you move it with **Move to…** in its
sheet, or a coordinator moves it (below): resume, retry and reviewers go back to
it. The engine itself never moves a task, even when its machine is full.

**Move to…** is on a started task, not done, of a project that allows two
machines or more; it lists the others, noting one that is offline or not ready
as **Start on…** does. A task moves only at its worker's step, with its agent
working or the task stopped; else the sheet says why not (it waits for you, for
another task or for room, or wherdr does not know its omp session yet). A
project without a remote (`origin`) cannot move tasks.

1. wherdr checks the target is ready (the check of **Start on…**), and that the
   task's worktree is on its branch, with no rebase or merge under way and no
   change inside a submodule, that the branch may be pushed, that no earlier
   start of its agent is still unconfirmed, and that the
   conversation can be copied (looked at again right before the agent is stopped:
   one that changed meanwhile and cannot go leaves the agent as it is). Else the move is refused, up to about 90 seconds
   later, and nothing is touched: the agent goes on. When the sheet said that the
   conversation goes across and it cannot, wherdr says why; **Move** again
   accepts a new agent.
2. The rest goes on in the background, the card held on *Moving to
   machine-b*. The agent is stopped; uncommitted changes, untracked files
   included, become one WIP commit on the task's branch (the repository's hooks
   run), and the branch is pushed. A push is never forced, and never goes to a
   protected branch or the remote's default branch. For a public repository, the
   messages and changes of every commit the push would publish are first checked
   for tokens, home paths and e-mail addresses (what is published already is asked
   of the remote itself, at that moment); a finding, or more than 60 MB to
   check, fails the move.
3. The task's worktree is made on the target from the pushed branch, and the
   agent's conversation is copied there (Claude and omp workers). Only the
   folders it records as its own are changed to the ones there; what was said
   and done stays as it was.
4. The agent goes on there in that conversation, told of the move and of its new
   folder; when it cannot take it up there, the move fails. Another program, a
   conversation that is gone or not known for certain (Claude itself says which
   one it is in, `/clear` and `/resume` included), or an agent you changed since:
   a new agent starts with a handover note, and the log says why. A conversation larger than 400 MB
   is not moved: the move is refused. A task that was stopped starts there too.
5. The task is now on that machine: later restarts go there, and its log says
   who asked. The old worktree and the old copy of the conversation stay, the
   worktree until the task is done.

What does not travel:

- the files git ignores (`.env`…): their paths are listed in the task's log;
- credentials and settings: the agent uses the target's own logins and
  configuration;
- files an agent put itself beside its conversation: only what Claude and omp
  write there goes across (sub-agents, long tool results, images) and omp's notes
  (`local/*.md`);
- any of those files named after a key, a login, an account or settings, of a
  key file's type, or with a private key, a token or a password in it. The log
  names every file that stayed. The conversation itself is carried as it is,
  with whatever was said in it;
- programs the agent left running, and Claude's file history (its `/rewind`).

If a step fails, the task goes on at the source, in its own conversation (a
stopped task stays stopped), and its log and sheet say which step failed and
why. A WIP commit not yet pushed is undone, the changes back as they were; once
pushed, the branch keeps it. The copy of the conversation on the target is
removed.

Never two agents: nothing starts on one machine before wherdr knows that the
agent on the other has ended, and a move or a way back is over only once its
agent is seen at work. While it cannot tell (a machine went offline, an
answer was lost, herdr-core restarted there), the task stays *Moving to…* or *Going back to…*, its card
and log say what it waits for, and wherdr looks again every 30 seconds.

A coordinator makes the same move, with the same checks and refusals, with
`wherdr pm task move <task> --to <machine> --reason "<one sentence>"`: in your
turn, any task that **Move to…** could move; in a wake only with its autopilot
on, only a task at work that waits for nobody (never one that waits for your
answer, a permission or an approval, nor a stopped one), only with its
conversation, and at most twice per task and step.
The task's log names the coordinator and gives its reason.

### A task waiting for you

Open a task under *Your turn* and its sheet starts on **To do**: what the task
needs from you and the buttons for it, before its Description, Plan, Comments and History.

<a id="to-review"></a>**To review.** Under the step's line, below the
[TL;DR](#tldr) and above the screenshots, a step that waits for you lists what the
task has to open as square chips, one tap each: the addresses its badge, its
instructions, the worker's last report and the task's links name (a new tab; the
page's host in grey), the files its step and its report name (`catalogue.md`, a plan,
a screenshot; *Step* or *Report* in grey), then **Screenshots (3)**, which opens the
sheet's viewer on the step's set. The step's own addresses and files come first, then
the screenshots, then the report's and the task's links, each once, and last the files
of the task's folder (its report, mockups and other documents, with their subfolder in
grey; never its screenshots, nor the engine's own files such as its instructions). A
file of the task's folder opens in wherdr's own file viewer, over the sheet (Markdown
formatted, a page in its sandbox, an image, a PDF), read from the machine the task ran
on, so it works the same from a phone or a remote computer; only that folder can be
read there. A file the step or the report names is a plain link the operating system
handles instead, with no viewer of wherdr's: from a browser on the task's computer a
tap opens it in that computer's default application, like a double-click; from a phone
or another machine it downloads it ([Files](files.md#task-files-to-review)). wherdr
looks for each on the task's machine, in the task's worktree and then in its own
folder, and lists the ones it finds, so neither the agent nor its session has to be
open: a bare name (`catalogue.md`) the top of a folder does not have is looked for
below it (up to five folders deep, never in `.git` or `node_modules`), and a name
found nowhere is not listed. A named file that is in the task's folder shows once, as
the named one. While a file is being looked for it shows as a grey bar; a look that
fails says so, with **Try again**. Nothing the page already shows: never
the task's PR (in the sheet's header, and in Tasks to review's PR line or *Open the
PR* on a task to approve or merge, another step of yours or a refused action), and no *Screenshots* chip where the gallery is right below (a visual merge, a
task to approve). More than six chips show five, the rest behind *Show more*; with
nothing to list there is no block. Not on a stop or a decision.

A tap on a card under *Your turn* goes where you act: when the task's agent
(worker or reviewer, on any machine) asks a question or a permission, it opens
that agent's conversation, its question last; anything else opens the sheet on
**To do**. The sheet stays one tap away: *Open the task* in the card's menu. An
agent that is not on screen here opens the sheet instead.

<a id="tasks-to-review"></a>**Tasks to review.** To clear a morning's work in a
few minutes, tap Home's **Tasks to review** card or the board's **To review**
(a link: `#/review`; the former `#/decisions` and older grouped notices open it
too, over the page you are on): it shows what waits for you
one at a time, under a **filter row**: *All* with its count, then one chip per project that has something waiting
(its key badge, name and count; the selected chip is filled, and the row wraps on a phone). It opens on *All*, or on
that project's chip when you came from it (a coordinator's *n need you*, the board with a project picked); *All* is one tap
away. The pick is never kept: the next opening starts on *All* again. A task to approve shows its key (a tap copies it, as on the task
sheet), title and project, its
[TL;DR](#tldr), its [To review](#to-review) chips, its newest screenshots (the sheet's viewer, before and after
side by side), its PR and the review's verdict in one line, then:

- **Approve**: the *Accept* of To do; it leaves the list, the next one shows,
  and the engine merges it in its own order.
- **Reject**: say what to change, tap the screenshots that are wrong, and add
  your own (pick a file, or paste one); *Send back* returns it to its worker
  with your note, and each picked screenshot as a download with the task's key.
  It leaves the list too. The screenshots stay: the worker redoes the ones you
  picked (and any screen its new commits change) in place, so the next look
  shows the same screens, each in its latest version. Above them, **Since your
  last look** quotes your note and shows each screenshot taken since, beside
  the version it redoes (*Before* / *Redone*; a screen added since is *New
  screen*); a tap opens the pair full size. The To do tab shows the same.

Every task also has a **⋯** menu after these buttons, with the other actions of its
[sheet](#task-sheet), when that sheet shows them: *Mark done* (for a merge done
elsewhere, or nothing left to do), *Resume now* and *Stop*, plus *Open the task*.
*Mark done* and *Stop* ask first, as on the sheet, and the list goes on from there.

An agent's question shows its [summary](#tldr), the options of the agent's
`choices` line as buttons and *Another answer* with *Send*: either goes to the
agent as if you had typed it in its conversation, and the next task slides in.
Under them, *Full question*, folded: the agent's whole last message, drawn as in
its conversation (Markdown, its `wherdr` blocks; its `choices`, already the
buttons above, are not drawn again), scrolling inside the window
when it is long (open when there is no summary). *Open the task* stays. A question answered anywhere (here, in the agent's conversation, a
coordinator's `tell`) leaves *Tasks to review* and *Tasks to handle* at once,
without waiting for the engine's next pass; so does a question or permission
prompt that goes from the agent's terminal by itself, within seconds.

An agent's wait shows here (and in its notification) only once it needs you. A
permission prompt shows after about 20 seconds, so one that goes by itself never
alerts. A question its coordinator is woken for (its autopilot on) shows only if
the coordinator has not answered it after about 3 minutes; with no coordinator,
or its autopilot off, it shows at once. The coordinator sees every wait at once.

Each item has a clock (**Snooze**: 1 hour, 4 hours, until tomorrow at 8:00) and an eye
(**Dismiss**). Both act on the entry only, never on the task, its step or its agent. A
snoozed item comes back when its time ends, if it still waits for you, or sooner when
something new happens on the task. A dismissed one stays away until something new
happens on the task: a new step, a new block or question, a new timeout. A pause that
only moves the step's deadline is nothing new. They are kept on the server, so every device and every count
(Home's card, the board's *To review*, the coordinators' *n need you*) follows. *N hidden* under the filter
has **Show**, which brings them all back.

A task you see handled elsewhere (done, stopped, moved on, answered) keeps only its *Handled elsewhere* line, with no action
and no earlier error, until you move on.

One rule counts what waits for you, everywhere: *Tasks to review*, Home's card, the board's *To review*
and the coordinators' *n need you* list the same tasks. A task whose step waits
for you while its agent is seen working (you replied to it, or it redoes something) shows as *working*
with its agent, not *waiting for you*, and leaves those counts and *Tasks to review* until the agent is
idle again; then it comes back as waiting, read again with the agent's new words. Only the reading
changes: its step, its guards and its agent are not touched, and you still press the step's button.
What needs a person stays waiting even while its agent works: a *Needs you now* item, an agent's
question and a red CI. The task's sheet always shows the whole card, with its actions and *Report a
problem*. Live, from the same events as the board, without a reload.

<a id="answering-the-agent-directly"></a>**Answering the agent directly.** You often answer a task's worker or
reviewer in its own session: the conversation, its raw input or its terminal. The task's step, guards, state
and the agent's labels stay as they are, but it is told: the task log gets `you replied to the worker: <first
words>` (by you), and the task's sheet and its *Tasks to review* entry show a muted *You replied to the agent
at 14:32: <first words>* until the agent reports again (a new report, verdict or question). The task's
coordinator is woken at once, in a wake of its own (kind *Reply*, about the task): `You replied to ACME-12's
worker at 14:32 UTC: <first ~120 characters>`, so it shows in its chat. Replies to the same task are one wake:
it goes once you have paused 15 seconds, a minute after the first at the latest. When the agent next reports,
asks or gives a verdict, the coordinator gets a second *Reply* wake, once: `ACME-12's worker answered: <first
lines>` (not for a reply older than six hours). A coordinator that is not running is not woken, unless
[*Wake stopped coordinators*](#wake-a-stopped-coordinator) is on, and your
message to the agent through the coordinator (`wherdr pm tell`) never makes one. Alfred is never woken by a
reply: it hears it once, in its next ordinary wake (`User replied directly to ACME-12's worker at 14:32 UTC:
<first words>`). It hears at most the last 50 entries from the last 7 days; older ones stay in the task's log.
Only a message actually typed counts, from the conversation, the raw input or a line submitted in the
terminal: one held while the agent installs, a retry of one already sent and a slash command (`/compact`) are
not logged. A reply never closes the open `choices` or `questions` cards of the coordinator or Alfred: only
your own pick or message in that chat answers them. A step button you press (the task's sheet, its session's
task pill, or a card in a conversation) and *Mark done* are told to the coordinator and Alfred in their next
ordinary wake, with no wake of their own (`User acted on ACME-12's step themselves at 14:32 UTC`, `User marked
ACME-12 done at 14:32 UTC`), and their open card about that task then reads *Answered elsewhere*, its buttons
greyed, no answer pressed. A coordinator's or Alfred's pending workflow proposal that was applied or cancelled
through another coordinator, or whose change is already applied, shows as *Answered elsewhere* too.

While the window is open, its list keeps its order and the task on screen never
changes by itself: a task that becomes ready goes at the end (*2 of 6*), one
handled elsewhere (approved, merged, answered) drops out, and if it is the one
on screen it stays, under a muted *Handled elsewhere: done* line (or what
happened), until you move on with the arrows. Closed and opened again, the list
takes the board's order.

Anything else that waits (a failure, a decision, another
step of yours such as *Create these tasks*) shows the answers of its To do tab
(its choices, *Try again* for a failed action), and *Open the task*. A block its
worker could fix has **Ask the agent to fix it** first (*Try again* then
secondary; a failure outside the code, such as herdr-core or the network, has
only *Try again*): *The agent is fixing it* for a moment, then it leaves the list, back
at its end only with the agent's question or the fix's new failure; *Open the
agent* works again once its worker runs. Every
task, whatever its step, also has *Open the agent*, as on the [task
sheet](#task-sheet): its agent's conversation, *Worker* or *Reviewer* when both
run, disabled with *Agent is terminated* once it ended. *3 of 12* with previous and next: a task you pass over stays in the list.
On a computer, → next, ← previous, A approve, R reject. Every button that sends
something (Approve, Send back, an answer's choice or *Send*, *Ask the
coordinator*, *Try again*…) shows a loader from the tap until the server
answered, on that button and that task only, the others disabled meanwhile, so
a second tap sends nothing; the task sheet's To do tab does the same, a check on
the button once it went through. Approve and Send back
say so on their button (*Approved*, *Sent back*) for a moment, then the next
task slides in (the arrows slide too, without it; a fade if your system reduces
motion); a failed action keeps the task with its error. After the last one:
*All done*: its check, the tasks passed over and *Back to the first*, grouped in
the middle (on a computer the window shrinks to them). On a computer it is a large window (960 px wide, up to 90 % of the
screen's height, screenshots two per row): only the task's content scrolls, the
filter row, its title and the buttons stay. The filter row is *All* then one chip per project with tasks waiting, each with its key badge and count; it is never kept between openings.

- <a id="notes-on-a-task-waiting-for-you"></a>**A visual change to merge**: its [TL;DR](#tldr); then its screenshots large (swipe between them on
  the phone, a grid on a computer; tap one to zoom; each is labelled phone or desktop),
  *Full reports in Comments*, then *Merge* and *Open the PR*, or *Send back* with a note: the agent gets your note as what to fix.
  Telling the coordinator what to change does the same: it runs
  `wherdr pm step back <task> "<what to change>" --user-said "<your words>"`
  (only in a turn that comes from you, never in a wake, and only on a step
  that waits for you). The step goes back to the worker, the approval drops,
  the screenshots follow the same rules as *Send back*, and the task leaves
  Tasks to review at once, back when its next review is done; the log keeps
  your words.
  Every other step that waits for you (*It works*, *Approve design*…) has the same note field and *Send back* under its button, in the sheet's To do and in Tasks to review, with the same effect.
  With no TL;DR yet, the **Worker's note** (its closing report: what
  was done, why it is done, what was tested) and the **Reviewer's note** (the
  verdict, what it sent back and was fixed during the rounds, what it left as
  minor) show in its place, each in Markdown, folded to a few lines with *Show more*, full
  width, one above the other (on a phone, *Worker* / *Reviewer* tabs above one note).
  A step you end (*Deployed*, …) shows the same under its badge.
  Screenshots of the result are taken last, on the finished, committed code;
  each records the commit it shows. One taken before the step's last commit
  stays shown, marked *Earlier commit*: the worker retakes only the screens its
  new commits change. A redone screenshot takes the place of the one it redoes
  (the upload's `&replaces=<file>`), the old version going to the Plan tab under
  *Earlier screenshots*; a send-back keeps the set and lists for the worker the
  ones you picked to redo. A round never ends with fewer screenshots of the
  result than the last one unless the worker's note says why (*Fewer
  screenshots because: …*, in the log). When the agent reworks the task after
  its review (new commits since the review), its new screenshots are marked
  *after rework*, and the merge step sends the task back to review.
- **A review to settle** after several send-backs: each choice the engine offers,
  with what it does.
- **A stopped task**: who stopped it and why, then *Continue*, *Take it as it is*
  or *Archive*, each with what it does. *Continue* on a step that ends with an
  action runs that action again.
- **A step that ends with you** (*Done*, or the step's own button): what to do,
  and its button, with *Open the PR* when the task has one.
- **The PR** is any link a step gave as its proof (`evidence: ["link"]`, such as
  a PR the worker opened with its own Bitbucket or GitLab tool) or the one the
  engine's `github.pr` opened. At a `github.merge` step the engine follows it
  either way: merged on GitHub, whoever merged it (you, a merge queue), the step
  ends as merged. A pull request address from GitHub, Bitbucket,
  GitLab or Azure DevOps is added to the card's links as *PR #12*, and opens
  from *Open the PR* at the merge step, or after a refused merge.
- **A PR to merge on your Git host** (a step you end that checks the merge,
  `git.verify-merged`): wherdr does not merge it, you do. Its badge says
  *Merge the PR on GitHub* (or Bitbucket, GitLab, Azure DevOps, *your Git
  host*, from the PR link), and its button *I merged it* checks that the branch
  is in its target; the step's own badge and button text win. Not merged yet:
  *The PR is not merged into develop yet: merge it on Bitbucket (PR link), then
  press “I merged it” again*. It counts as merged when:
  - a merged PR from the branch into the target holds the task's commit, on
    GitHub or on Bitbucket Cloud (with its credentials), squash and rebase
    included;
  - or the task's commit is in the target and the branch has work of its own,
    even once its remote branch is deleted. For a task that continues an
    existing branch (`--from-branch`), the commits that branch already had
    ahead of the target count, whoever made them (a bot's PR branch). A branch
    with no commit ahead of the target at any time is *nothing was merged*.

  When you tell the coordinator it is merged, your word ends the step
  (`wherdr pm step done <task> --user-said "<your words>"`) even if the check
  disagrees: the task's log keeps *verify-merged disagreed: <why>* as a
  warning. This holds only for a step that waits for you, never for wherdr's
  own merge.
- **An agent's question or permission**: its text, and a button to open that agent.
- **A stalled review** (past its time limit, or its reviewer stopped without
  recording a verdict): one sentence says so, and **Restart the review** ends
  the reviewer if it is still there and starts a new one on the PR's latest
  commit, from the start. The step's time limit starts again.
- **A refused merge or a blocked task**: the reason in plain words, and what you
  can do (start it, open its agent). A failed action step (a merge GitHub
  refused) has *Try again* at the top of the sheet, which runs it again and
  writes its result in the task's History each time, even when it fails the
  same way. PR details that come back unreadable are read again (1, 2, 4 and
  8 minutes later), then the error ends with the last lines of the output,
  private parts masked. An action herdr-core refuses because 16 commands
  already run on the machine (*16 execs are running already*) is tried again
  in the same way, and a pipeline watch polls again later. wherdr's own
  background reads run at most 8 at a time on each machine; a read that waits
  longer than its own time limit for its turn is skipped.
- **Ask the agent to fix it**: on a block the task's worker could fix (a
  failed step action such as a conflict, red checks, a refused push or new
  commits to review, a stalled or ended worker, a step past its time limit),
  this is the first button; *Try again* stays, secondary. An action that failed
  outside the code (herdr-core or a machine refused the call, the network, a
  timeout, the Git host's server error or rate limit, a machine offline) has
  only *Try again*, first; its reason keeps herdr-core's error kind and hint,
  as in *herdr-core rejected the request (unavailable: …)*. An action that
  failed for a reason the engine does not know has *Try again* first and *Ask
  the agent to fix it* second. The worker gets the block's exact
  reason (started again in its worktree if it ended, as a coordinator's
  `tell --fix` does): fix it if it can (merge the base and solve the conflict,
  fix the CI, push), then say it is done; if it needs a decision or access only
  you have, ask you one clear question with choices. The task leaves *Your turn*
  at once (*the agent is fixing it*) and comes back only with its question, or
  with the new reason if the fix fails. It is your own action, not limited like
  a coordinator's wake, written to History as *asked the agent to fix: <reason>*.

On a phone, the To do buttons (*Open the PR*, *Ask the agent to fix it*,
*Start*; the step's own button sits in the sheet's header) stay pinned at the bottom of the sheet while its
content scrolls, so they are always in reach: flush with the sheet's bottom
edge, the home bar's room inside the bar, with nothing scrolling under them;
the tab's last content still scrolls up above them. While you type in a field
of the sheet (*Send back*'s note, *Report a problem*, *Stop*'s reason), the
pinned buttons hide and come back when the keyboard closes: nothing covers the
field, whose own button (*Send back*) stays in view under it, and a long text
scrolls inside the field, the line you type always above the keyboard. A row of buttons that
wraps on a phone shares the width, so no button sits alone on its line.

### Report a problem

Something is wrong with a task waiting for you (the screenshots miss the asked
feature, a part is missing, a bug)? Tap *Report a problem* in its sheet's **⋯** menu, or in
its card's menu. Say what is wrong, tap the screenshots it is about, and keep
*Block the merge until fixed* on if the merge must wait. It goes to the
project's coordinator (started if it does not run), not to the task's agent,
with the task, its step, your text, the screenshots, the PR and the review: the
coordinator decides whether to tell the agent what to fix, send the step back to
the worker, or add a follow-up task. You never relay it yourself.

The report goes to the task's log, the card says *Problem reported 20:15*, and
the task stays under *Your turn* until the coordinator acts (`wherdr pm report
back` or `report close`), you send the step back, or you *Withdraw* it.

While a merge waits for you, wherdr watches its PR. When the PR starts to
conflict with its base, or falls behind it under a branch rule that wants it up
to date, wherdr merges the base into the branch at once (or asks the task's
agent to resolve the conflicts, starting it again if it was ended, however it
ended; if it could not start, the update is tried again a few times). While
it runs, the task leaves *Your turn* and Tasks to review, approved or not, and
stays in its column with a neutral line instead of the red conflict: *updating
with v3*, *the worker is solving a conflict with v3* (or *fixing the PR* for red
checks), then *updated with v3, GitHub is checking it* until GitHub reads the
new commit without a conflict (3 minutes at most). It comes back to *Your turn*
once the PR is clean, or when the update needs you (its worker waits, the
conflict is not solved in time). An agent's conflict resolution gets a short
re-review first. One update runs at a time per task. The update never takes
**Accept** away: the task sheet's To do tab keeps it, with the neutral line
under it, so you can accept the work while the update runs.

When an approved merge waits on something wherdr cannot do by itself (a
conflict or red checks no agent is on, its worker ended, its machine offline or
paused), *Merging* stops loading: the task is back in *Your turn*, the card says *Merge waits for its worker*, and
the sheet says in one sentence what it waits for, with **Start the worker**,
which starts the worker again in its worktree (or sends to it, if it runs) with
what to do. The merge goes on once its work is in.

**Accept** (the merge step's button when the workflow keeps the default label
*Merge*) is there as soon as the review passed, whatever the PR's state: in
conflict, behind its base, checks running or red, its worker ended. Accepting
and merging are two steps: you accept the work, and wherdr merges it in the
merge queue's order. The click merges nothing by itself and never fails on the
PR's state. It is an approval of the task's screenshots that stays: the log
records who approved, when and at which commit. The task leaves *Your turn* and
Tasks to review at once and shows in its column (*Merging*) with its place in
the merge queue or what wherdr is doing (updating with the base, the worker
solving a conflict, checks running). Later updates keep it: the base
merged in, a conflict resolved, red CI fixed. The card shows *Approved, merges
by itself*, and the task sheet *Approved on* its date. Once the PR is clean and
its checks are green, wherdr merges by itself, even on a branch only you may
merge into, and the log says so. The task comes back to *Your turn* (*Look
again, then merge*) only when its agent uploads new screenshots, or when the
task's own changes to interface files (`components`, `assets`, `pages` and
`layouts` folders) differ from those you approved. These keep the approval,
each said in one line of the task's log at the merge (*approval kept:
comment-only change*, *approval kept: base merge, same interface*, *approval
kept: no interface file changed*):

- changes to comments only, in CSS, SCSS, Less, JavaScript, TypeScript, Vue,
  HTML and Markdown files (compared with comments left out; text in strings,
  Markdown code and every space still count);
- what a merge of the base brought, a conflict solved included, as long as the
  task's own interface change is the same as the one you approved;
- a fix outside the interface files.

When the approval is dropped, the log says why: which interface files changed,
between which commits, or new screenshots. wherdr then asks the task's agent
why (started again if it was released): it uploads new screenshots of the
change with one line, *Back to review because: …*, what changed on screen and
why. Tasks to review and the task sheet's To do show it in a banner on top,
the other task it names as a link, above the new screenshots; until the agent
answers, the banner says what wherdr saw (the files and commits).

It also comes back when wherdr truly cannot go on: a conflict its worker could
not solve, a merge refused by a guard or by GitHub.

Until the merge ends, *Merging* stays loading, on the card and in
the task sheet, with what it waits for under it: its place in the merge queue,
its checks running, an update with its base, or its machine coming back
online. This comes from the approval wherdr keeps, so it is the same after a
reload and on every device. While its checks are red, the merge cannot go on:
*Merging* stops loading, and the card and the sheet say why instead of *merges
by itself*: *Checks failed (smoke): fixing: the worker is on it*, or what the
fix waits for, such as *Checks failed (smoke): waits for its worker, no room on
machine-a (needs ≈3.4 GB: …)* or *…, its machine is offline*. If the
merge is refused, *Try again* comes back in *Your turn* with the reason in plain
words.

#### The merge queue

Each project has a **merge queue**: every task whose merge may go on without
you (a merge the guards give to wherdr, or one you accepted, whatever its PR's
state when you did) enters it. Only
PRs ready to merge now stand in line: no conflict, no update required, the
task's last commit on the PR and its checks green. The first in line merges,
then the next one, a minute apart; the tasks the coordinator put first on the
board come first, in [board order](#board-order), then PRs that touch no file
another queued PR touches, then smaller changes.

A PR that needs work steps out of line until it is ready again, so it never
holds up the others: a conflict with its base, checks still running or red,
work handed to its agent, a merge GitHub blocks (a required review) or
refused (that one is yours, under *Your turn*, until a new commit). A ready PR merges as it is, without first being
updated with its base, unless GitHub requires it: wherdr updates a branch only
when GitHub reports a conflict, or reports it behind because the branch rules
want branches up to date. When the base moves, every queued PR that needs an
update gets it in the same pass, and their checks run side by side. An update
that merges cleanly is pushed by wherdr alone; a conflict goes to the task's
agent (started again if it was ended). What the agent commits for it (a
conflict solved, red CI fixed) is pushed by wherdr whatever the PR's place. An update that fails (a network error)
is tried again twice, a few minutes apart. Checks that fail go back to the
agent as red CI, not to you.

A task waiting in the queue with no work handed to its agent lets its agents
go once they are idle for the project's [release delay](#agents-of-a-task-that-waits-for-you) (10 minutes unless set), as for [a task that waits for
you](#agents-of-a-task-that-waits-for-you); wherdr starts the worker again
only if the queue hands it work.

The card shows the place (*2nd in merge queue*) or why the PR stepped out
(*in merge queue, out of line: conflict with its base*); a refused merge in the
queue stays off *Your turn*, and the log says when a task enters the queue and
when it comes first.

### What wherdr fixes on its own

Waking the coordinator costs a turn with its whole context, so wherdr fixes
the mechanical blocks itself and wakes it only when that fails:

- **a PR in conflict with or behind its base**: wherdr merges the base into the
  branch; a conflict goes to the worker (started again if it was let go);
- **red CI**: when the failed job's log shows an infrastructure error (an HTTP
  5xx, a download that timed out, a lost runner), wherdr runs the failed jobs
  again, once; otherwise, or red again after that, the failure goes to the
  worker;
- **a push refused because the branch is behind its remote**: wherdr brings the
  remote's commits into the task's worktree (a fast-forward, else a merge; a
  conflict goes to the worker), then pushes again;
- **a merge a file's own merge driver did not handle** (GitHub's *Update
  branch* runs none): when the clone's git config sets `wherdr.afterMerge`, a
  command, wherdr runs it at the worktree's root after each merge it makes or
  brings in (a catch-up, a sync, a landing) and commits what it changed before
  pushing. wherdr's own repository sets it with `npm install`, so
  `docs/llms.txt` keeps one line per entry. A PR updated on GitHub is taken
  into the worktree, fixed and pushed at once, also while its merge waits for
  you or for its turn in the queue; as after a catch-up, a merge the engine
  makes has the new head reviewed again;
- **an action interrupted** by a restart of wherdr: run again (a merge done
  meanwhile is recorded as merged);
- **a stalled agent** (below): nudged, then restarted once.
- **a task nobody moves**: one task's error never stops the engine's pass
  for the others; it is written once to that task's **History**. A working task
  wherdr cannot follow (no worker run, its PR unreadable) says why on its card
  (*The engine cannot follow it: could not read the PR: …*). And a working
  task with no stated reason (Your turn, a wait, a hold, its place in the merge
  queue, running checks, an agent holding its step or working on what it was
  handed) that has had no History line, no engine move and no step change for
  20 minutes is re-entered: its step's action, marked running but not running
  or never started, is run again (refused, the mark goes); a merge already
  tried at that commit is tried again once. wherdr looks again after 40 minutes, then 80…, and wakes the
  coordinator once per task and step, saying what it saw and tried. A step
  action that hangs holds its task 30 minutes at most; should it end after
  that, its late result is only noted in History (*its result is dropped*),
  never undoing what a later run did;

With the autopilot's *Task stuck* event on (a new project's default), the
coordinator is woken once as such a block begins, so it can act before the
engine's fixes run out; with it off, these blocks do not wake it. After 2 failed tries on the same
step (or 15 minutes with nothing left to try), wherdr wakes it once (an
*Engine* wake, whatever the autopilot's events) and says what it tried. Every try, and giving
up, is written to the task's **History**. Any other failure (a refused merge, a
check that waits for you) goes to *Tasks to review*, and wakes the coordinator
only when its *Task stuck* event is on.

### A stalled task

A working task is **stalled** when nothing moves: its CI is still red 10 minutes
after wherdr sent the failure to the agent and nothing was pushed, or the agent
holding its step has been idle for 5 minutes without saying it is done. Its card
shows the reason, and wherdr:

- nudges the agent once: the red CI again, with the failing tests read from
  `gh run view --log-failed`, or a reminder to finish its step. Never twice for
  the same cause (the same commit, the same step);
- 10 minutes after the nudge, if it is still stalled: ends the agent and starts
  it again (the worker with the red CI to fix, or the step's holder with its
  step), once;
- 10 minutes after the restart, if it is still stalled: wakes the coordinator
  (*Task stuck*, with the reason and what was tried);
- 30 minutes after the stall began, if it is still there: puts the task under
  *Your turn* and in the **Tasks to review**, with the reason, and
  sends a notification (its type is *Stuck tasks and unresponsive coordinators*).

The task's **History** lists each of these: the stall, the nudge, the restart, the
hand-over to you and the notification.

A step that runs past its time limit (*Check work: over 3h*, *Check review:
over 45m*) or a stall leaves *Your turn* and **Tasks to review** once the task
is back to work: the coordinator tells its agent something (`wherdr pm tell`),
you or the coordinator start it again, or the step's agent, idle, is seen
working again. The step's time limit and the stall's 30 minutes start again
from then, so the task comes back if its agent stops again. The Log says
*back to work* and who sent it back. On a step the coordinator holds (*Check
deploy: over 90m*), the To do tab says *Waiting for the coordinator to check the
deploy*, with how long and the coordinator's last `step wait` reason, and
**Ask the coordinator** sends it your message (see *Step check* above): the
task is back to work at once, *Asked* on the button, and comes back at its next
time limit. *Report a problem* and *Stop* stay as they are. What only you can do (a merge, an answer,
a permission, a decision) stays until you do it.

A step's time limit counts only the time its agent could work. While the
machine it runs on is offline or unreachable, while the engine waits to resume
it after an incident, while the task waits for room, a machine or the pace, or
while its agent waits for your answer to a question or a permission request,
its clock stops: such a task never shows *over 3h*, it shows what it waits
for, and the limit goes on from where it stopped once the agent can work
again. The time in step shown on the card stays the real time.

### A task that needs a person

A worker that cannot go on without you (a login, a passkey, 2FA, a payment, an
admin's approval) says so: `hc label "$HC_TERMINAL_ID" "wherdr.report=needs-human: login https://example.com/sign-in"`
(`needs-human: <kind> <url>`; its instructions say how). Unlike `blocked:on`,
the task is not parked: its worker stays where it is.

- You get a push straight away, whatever conversation is on screen, with a link
  to the task (its type is *Agent requests*), and again 5 and 15
  minutes later if it is still open;
- the task shows in **Needs you now**, its own card on Home above *Tasks to
  review*, and first in Tasks to review, with the kind and the link;
- the worker ends it with `wherdr.report=needs-human: clear` once you are through
  and it works again; the task being done or stopped ends it too.

### A task waiting for another task

A worker that finds halfway that it needs something from another task or
repository says so: `hc label "$HC_TERMINAL_ID" "wherdr.report=blocked:on WHR-12: the new /api/items endpoint"`
(its instructions say how). The task is then **parked**:

- a task named becomes one of its `after` tasks;
- its agents end, so its machine slot is free; it is never nudged, restarted
  or counted as stalled, and its step's clock stops;
- its card says *Waits for WHR-12: the new /api/items endpoint*;
- its coordinator is woken once with the need. Named a repository that no
  task covers, the coordinator adds a task there and links it with
  `wherdr pm task edit <task> --after <new task>` (allowed on a parked task).

Once every task it waits for is done, the worker's conversation is taken up
again (the same Claude or omp session, not a fresh start), told what changed: each
task's title, PR and report. A task that would close a cycle (WHR-12 already
waits for this one, directly or not) is refused: this task is not parked, its
worker is told, and the coordinator gets one wake with a decision: pull the
shared contract (proto, API, schema) into its own task both wait for, or merge
the two tasks into one. If it cannot decide, it tells you both options and leaves the wake unanswered:
you also get a notification that the coordinator is not answering (its type is
*Stuck tasks and unresponsive coordinators*).

A coordinator can park a started task **stopped at its worker's step** the same
way: `wherdr pm task edit <task> --after <task> --reason "…"`. Use it to defer
work ("do X after Y") instead of `task stop`, which lands the task in your Tasks
to review. Refused for a working task, one waiting on an agent's question or a
permission (that stays yours), one stopped at another step (the review), and,
in a wake, one you stopped yourself.

### A task paused for room

A coordinator that only needs to free a crowded machine pauses a started task
instead of stopping it: `wherdr pm task stop <task> --for-room --reason "machine over its cap"`,
in your turn or in a wake, for a task at its worker's step that does not wait
for you, and whose worker's conversation can be taken up again (a Claude worker,
or an omp worker that has replied once; another is refused: stop it instead).
The task is **parked** the same way:

- its agents end, so its machine slot is free; it is never nudged, restarted
  or counted as stalled;
- its card says *Paused: waiting for room on <machine>*; it asks you nothing:
  it is not in **Tasks to review** or **Your turn**.

The engine continues it by itself (same worktree, the same conversation, told
why it paused) once its machine has room, keeping the machine's cap, in board
order, and before any new task starts on that machine. A paused or parked task
takes no slot of the autopilot's **At once** limit. If its worker cannot start
then, the task stays paused and the engine tries again 10 minutes later; at the
third failure the pause ends: the task waits with the real reason (a program
missing, a setup that failed…), the machine takes new tasks again, and the
coordinator is woken. From its sheet you can
still **Resume now** (past the cap) or **Stop** it.

### Why agents are gone

When a task's agents are gone (after a restart, or while wherdr runs), the
engine decides the cause from facts it reads, never a guess:

- **machine offline or unreachable**: its herdr-core does not answer;
- **herdr-core or wherdr restarted** (or the machine rebooted): every agent's
  terminal of a machine gone at once (none still running there), herdr-core
  started after the agents, or
  herdr-core ended them itself (a stop, a restart, the host shutting down);
- **agent killed or crashed**: its terminal ended with an exit code or a
  signal; **out of memory** when its last output says so;
- **account limit reached**: only when the account's reading at that time
  says it was at its limit ([Quotas](quotas.md));
- **login expired**: a running agent shows its program's login prompt
  (Claude's *Login reached its time limit · Please run /login*, Codex's *log
  out and sign in again*): not a permission, and its task leaves Tasks to
  review. Every agent of that account and machine stopped on it joins **one**
  incident, and Home shows one notice for them all (*Claude login expired on
  host-b*), with *Open a terminal there* (a stuck agent's, to run `/login`
  once) and *I logged in*;
- **unknown**, said as such, when the facts do not decide (an agent that
  exited with 0, a terminal missing on a core older than it).

Each one is recorded as an **incident**, per machine: when, the cause, the
facts used, the tasks and agents hit. The task waits with the cause (*The
agent's terminal is gone: …*), after a restart as while wherdr runs, and its
Log names the incident; wherdr then resumes it by itself
([The engine resumes the work](#the-engine-resumes-the-work)). An incident is open until its tasks run again (started
again, a new agent): what they wait for later is not this incident.

The coordinator lists them with `wherdr pm incidents [--since 2h|3d|<date>]`
(the last 7 days by default), and `wherdr pm autopilot show` gives the last
open one, so it tells you the cause the engine found.

### The engine resumes the work

A task an incident stopped waits for wherdr, not for you: it is not in Your
turn, the coordinator sees it as working (never stuck, nor waiting for you in
its health summary), its card says why it waits (*… wherdr resumes it once host-b is back*).
Once the cause is gone, the engine resumes it by itself, every minute:

- **when**: a restart, a crash or an unknown cause at once; a machine offline
  once it is back (still offline, its tasks keep waiting); an account limit
  once the account's reading says it reset; a login once it is renewed (the
  account's credentials file on that machine changed, or you tapped *I logged
  in*): each stuck agent ends and starts again, one per machine and minute,
  its card meanwhile *Waiting for login*;
- **how**: its worker starts again in its worktree. A Claude worker takes its
  conversation up again (`--resume`, its session id kept from its start), and an
  omp worker its recorded session, with
  *You were interrupted (…): check git status and continue*; Codex, or a
  conversation that cannot be resumed, gets a new agent that reads its
  instructions with a handover note saying the same. A task stopped at the
  review gets its reviewer again. After a login incident, the restarted agent
  is told once, in its Log too: *Your login was renewed and you were
  restarted. Continue where you stopped: finish the step you were on, then
  report as usual* (a reviewer: *finish your review and write your verdict*);
- **in order**: the tasks before it (`after`) first. A task that starts after
  one being resumed stays to do and *Waits for WEB-1 to resume*, never
  *stopped*; it starts once that one is done;
- **herdr-core first**: a worker herdr-core resumed itself ([herdr-core](core.md#agent-actions))
  is live again in its terminal: the engine finds it by its labels, takes it back (*herdr-core
  resumed its worker after incident …: not started again*) and starts none. While wherdr runs or
  at its start, a kept terminal herdr-core is bringing back counts as running: no incident;
- **within the rules**: on its own machine when that machine has room and its
  account's pace lets it ([Machines](machines.md#manage-machines)), one start per machine and
  minute, never a second worker on the task;
- **once in a row**: stopped again for the same cause within an hour of the
  engine's resume, it is not resumed again: the incident's wake says so, and
  the task waits in Your turn until it is started again.

Its Log says *resumed after incident …*, and a stall or a step past its time
limit from the outage leaves Tasks to review once the task works again.

### The incident wake

Once the engine's resumes after an incident are done (none still under way),
the coordinators get **one wake per incident**, never one per task, headed
*Incident: <incident>, wake <id>*, even with the autopilot off. It gives the
engine's facts:

- the cause and the evidence it read (machine, times, exit codes, the
  account's reading);
- **Resumed**: the tasks working again;
- **Still waits**: those the engine resumes by itself, and why (*host-b still
  offline*, *the account's limit until <time>*, *waits for WEB-1 to resume
  first*, no room on the machine);
- **Needs you**: a task stopped again right after its resume, for the
  coordinator to start once the cause is fixed;
- **Needs the user**: a permission, a question, a sign-in, a merge or another
  Your turn.

Each project's coordinator gets its own tasks; the main coordinator (Alfred)
gets every project's, so he can say what happened for all of them. Both
follow one rule: **never state a cause they did not read**. Before explaining
a stop they run `wherdr pm incidents`, `wherdr pm autopilot show` and
`wherdr pm read <task>`; when those facts do not decide, they say the cause is
unknown and what they checked.

### A task's temporary files

A task's worker and reviewer keep their temporary files in the task's
worktree, in `.wherdr-tmp` (`~/.wherdr/pm/worktrees/<task>/.wherdr-tmp`), not
in the machine's `/tmp`, which is often small and shared by every agent:
wherdr sets `TMPDIR`, `CLAUDE_CODE_TMPDIR` and `NODE_COMPILE_CACHE` to it for
every agent program. `TMPDIR` names it by a short link, `~/.wherdr/t/<id>` (in
`/tmp/wherdr-<id>/` when the home folder's path is long): programs make sockets
under it, and a socket's path is limited to about 100 bytes (Chrome stops at
its start beyond that). The link goes with the worktree.
Claude is given the link as an allowed folder, so writing there asks nothing
more than in the worktree. git ignores the folder (through the repository's
`.git/info/exclude`), so it is never committed and never keeps a worktree from
being removed. It goes with the worktree when the task ends (done, archived);
it stays when wherdr ends idle agents, for the ones started again later.

Before it starts an agent, wherdr checks the machine's `/tmp`: with less than
500 MB free, the agent is not started and the task waits with the reason
(free some space, then start it again).

### A done task's worktree

Once a done task's agents have ended, wherdr removes its worktree on the
machine its worker ran on (`git worktree remove`, then `git worktree prune`),
after killing what still works in it, and writes in the task's log what it
did and the size freed (*removed its worktree (612 MB freed)*). Its local
branch goes with it when *Delete the task's branch after its merge* is on; an
archived task keeps its branch. A squash merge leaves the branch's commits on
no other branch once its remote branch is deleted: the commit a merge step
recorded as merged (*I merged it*, *Check on GitHub*, the engine's merge) and
its history count as merged; a commit added after it still keeps the worktree. The worktree stays, with the reason in the task's log, while
the task is not done (stopped, failed, waiting for you, its PR not merged),
while an agent runs on it, with uncommitted changes, with commits neither
pushed nor merged, or outside `~/.wherdr/pm/worktrees`. At start and every few
hours, a sweep does the same for every done or archived task whose worktree is
still there, on every machine that ran one. A removal has 10 minutes (a
worktree of several GB with its `node_modules` takes a while) and locks the
worktree first, so no `git worktree prune` forgets it: one a removal left
halfway, its tracked files only deleted, is finished by the next sweep; one
with a file changed or added stays, as one locked by you does.

A worktree you removed yourself is done too: with commits left on its branch,
the log says *its worktree was already gone; its branch task/WHR-9 stays*. A
branch another worktree uses stays as well (*removed its worktree (612 MB
freed); its branch task/WHR-9 stays, in use in* that folder).

When **Remove rebuildable folders after** is on, a kept worktree can free
space without losing its work. After the delay, the sweep can remove the
folders named in *Folders to share* only if git ignores all of them and nothing
is using the worktree or its branch. It leaves folders with tracked files,
another git repository, links in their path or overlapping mounts alone. A process the system does not let wherdr
inspect does not hold the folders back. The task's log records what was kept
and why, or what was removed with an estimate of its size when available. The
worktree, branch, and other files stay. A later start runs the usual worktree
setup to restore the missing folders. When a removal was cut short, that start
deletes what is left of the folder, under the same conditions, and restores it
whole. When the conditions keep the rest, the setup command does not run over it
and the worker is told why the folder is not ready. A task finished before
wherdr recorded when tasks end is never cleaned this way.

### Processes an agent leaves behind

When wherdr ends an agent (the task is done, stopped, released or restarted),
it ends every process the agent started, not only its terminal: the
terminal's process tree and each process group in it (a test runner's shells
keep their group even once re-parented), with TERM, then KILL after 3 seconds,
on Linux and macOS alike.

At start and every 5 minutes, wherdr also looks on each machine for the
processes an agent started that are still there while their task has no live
agent, or no longer exists. It knows them by the temporary folder they
inherited from the agent (`CLAUDE_CODE_TMPDIR`, set to the task's
`.wherdr-tmp`), wherever they run, never by their folder alone. macOS hides
that from its own programs (`sh`, `zsh`, `sleep`): those go with the marked
process they run under or share a process group with, or, once re-parented to
`launchd` with their folder in that task's worktree (or in a worktree removed
since), on their own. It kills them and says so in the task's log (*killed 2
leftover processes, 4 h old, 90 % CPU*). Your own shell, editor, apps and
daemons are left alone by this sweep, even when they run in a worktree, and so
are the processes of a task whose agent runs.

Before removing a task's worktree, wherdr kills every process still working in
it, yours included, so nothing runs on in a deleted folder; the task's log
says how many.

A CPU guard watches the processes of a task (marked, or working in its
worktree): one above 80 % CPU for more than 20 minutes after the task's agent
ended is killed and logged on the task; while the agent runs, its coordinator
is told once instead.

The machine's line in Settings › Machines says *n leftover processes killed*
(since wherdr started), all three counted.

The wherdr template tells its workers to run a test command that could hang
with a timeout (`timeout 600 …`) and to leave no background job running when
they report done.

### Agents of a task that waits for you

Needs: [A task waiting for you](#a-task-waiting-for-you).

A task under *Your turn* (a step you end, a merge only you may do, a failure)
keeps its agents only for a while: once they have been idle for 10 minutes
(or the time set in the project's *Release idle agents after*, General tab:
from 1 minute to 7 days, or *Never*), wherdr ends them to free the machine's memory. The worktree, the branch and
the files stay, and the card shows the task as before. When the task needs an
agent again (you send it back, a merge finds a conflict, CI goes red, new
commits need a review), wherdr starts the worker or the reviewer again in the
same worktree, with a note on where the work stands. The task's log says when
its agents were ended and started again.

The exception is the [plan approval workflow](#workflow): while its *Approve
plan* step is pending, wherdr keeps the existing worker through both idle and
memory-pressure release, so *Send back* can use the same conversation. This
does not protect the worker from an explicit stop, a crash or a restart, and
normal cleanup after approval still applies.

An agent you talk to stays: your last message to one of the task's agents
(from its chat or its terminal) keeps them for 30 minutes after it (or for the release delay, if that is longer: the agents
are ended only once both have passed), and while you have that conversation open in wherdr they are not ended at
all. Only a machine short of memory for a task waiting to start cuts that
grace (the project's release delay then applies), and the log says so. With *Never*
nothing is released for idleness, so a task waiting for room does not get memory from
this project's agents: it waits until room frees up otherwise. `wherdr pm autopilot show`
lists the setting as `releaseIdle`; only you change it, in the project's settings. Once the worker
is released, *Open the agent* stays on the task (and in Tasks to review): it
first asks, in a small dialog, saying the agent was closed at 12:43 to free
memory on its machine and that its conversation comes back as it was.
*Reopen* starts the worker again in its worktree with its conversation taken
up again and no message sent to it, so it costs no model turn until you write
to it as before; *Cancel* leaves it closed. Claude, omp and Codex workers get
their conversation back (omp's from its recorded session, Codex's found in its
machine's Codex sessions); when it is not found, a new one starts and reads the
handover.

The same goes when you answer and the task moves on: a review decision (*pass*,
say), *Send back*, *Try again* or a merge you confirm hands the next step to
its worker or reviewer, which wherdr starts again at once, also a worker that
had ended (on its own, or by a stop the task went on from). As a safety net,
wherdr also watches every task under way: when the agent that holds its
current step has not been running for 3 minutes (released, ended on its own,
gone in a wherdr restart, or a start herdr-core never confirmed: found by its
labels after a minute, else counted gone), wherdr starts it again in its worktree, with a
note on where the work stands (an omp worker in its same conversation), and the log says so. When it cannot, the card's
status says why (*Waits for its machine (offline)*, *Waits for its machine
(paused)*, no room on the machine), wherdr tries again every 3 minutes, and at
the second failure the project's coordinator is woken once (its autopilot on).
A start wherdr refuses (the agent's program missing, say) puts the task in
*Your turn* with the reason. An agent stopped on its login prompt is not
waiting for you: it waits for the login, as an
[incident](#why-agents-are-gone), and wherdr starts it again once the login is renewed.
An agent that refuses its model in its first minutes and stays at its prompt
(Codex's *The 'sonnet' model is not supported*, Claude's *There's an issue
with the selected model*, omp's *Model "…" not found*) puts the task in *Your
turn* with *The agent refused model sonnet (codex)*, and its coordinator is
woken once with that reason (its autopilot on). wherdr does not start it again
with the same model: give the task another one.
An omp agent that has no usable model at all (its model role missing from omp's
settings, or no login) shows *No model selected* or *No API key found* and
never reads its first message. Three minutes after its start, wherdr ends it and starts it again once,
with what it had been told. When that one has no model either, or cannot start,
the task goes to *Your turn* with *Agent started but no model answered*, and its
coordinator is woken once (its autopilot on). A model that is only slow to
answer, a task still queued and a permission request are not concerned.
While wherdr cannot confirm that such an agent ended (its terminal could not be
closed, or its machine does not answer), no other agent starts in its place: the
task's log says so, and **Continue** is refused with *Could not confirm that this
task's worker ended* until its terminal is closed or its machine answers.

When wherdr hands the worker work of its own (a catch-up with the base branch,
a CI fix), the task leaves *Your turn* and its card says *the agent is
updating the PR*: its agents are never ended while wherdr waits for that work.
The task is yours again once the worker pushes or says it is done. If the
worker has ended when wherdr hands it that work, or ends before it pushes,
wherdr starts it again in its worktree with the same message, once. When it
cannot (its machine is offline, paused for the project or has no room, or the
worker ended again), the card says why it waits instead, for example *Waits
for its machine (offline)*, *Waits for its machine (paused)* or *Waits for its agent: it ended. The coordinator, or Stop then Resume,
continues it*, and the project's coordinator is woken once with that reason
(its autopilot on); with no coordinator to wake, the task goes to *Your turn*.
No room on its machine is tried again on every pass, and the coordinator is
woken once only when that has lasted 30 minutes.
Once the machine is back (online, or switched on again), wherdr starts the worker again by itself. Before it
ends a task's agents, wherdr pushes the commits the branch has not pushed yet;
if the push fails, the agents stay and the log says why.

A task has one worker and one reviewer at most. Two starts at the same time
(yours, the coordinator's, the engine's when the task before it is done, a
start held for room) start one agent: the other is refused as *already
starting*, and a start held for room is dropped once the task started another
way. A task whose worker still runs (waiting for your answer, say) is not
started again: stop it first. Should two agents of one role ever run on a
task, wherdr keeps the one it tracks, ends the other and says so in the log.

A message from the coordinator (`wherdr pm tell <task>`) goes to the agent
that holds the task's current step; at a step held by nobody (the PR, the
merge, a step you end) it goes to the worker, started again if it was ended.
The coordinator can pick one with `--to worker` or `--to reviewer`, and its
answer says which agent got the message.

In a wake, the coordinator may tell an agent something only to answer its
question, or, with the autopilot on, to unblock a mechanical block of a task of
its project: `wherdr pm tell <task> "<what to do>" --fix <kind> --reason "<one
sentence>"`, where the kind is `base` (merge the base and solve a conflict),
`ci` (fix a red CI), `machine` (retry after a disk or memory problem) or
`stall` (restart a stalled agent). At any step, a worker that was let go or
ended (on its own or by a stop) starts again with the message, as long as the
task still has its worktree; at the review step, a reviewer that is not
running starts the review again (the message goes to the task's log, the new
reviewer reads its review file); a stopped or finished task is never fixed. Each fix is written to the task's log with its reason, at most
twice per task and step; after that the block is yours, and the coordinator
tells you. Each wake's text lists these fixes. A permission request, a merge,
an approval, guards, settings and limits stay yours.

A step whose action failed (a push refused, a PR not opened) and that the
coordinator, or you, hand to the worker with `--fix` leaves *Your turn* and
**Tasks to review** while the worker fixes it: the card says *the agent is
fixing it*, with no **Try again** in the middle of the fix, and the
message asks the worker to say when it is done. A failed action
wherdr hands the worker on its own (a catch-up, a CI fix) works the same way.
Once the worker says it is done (or pushes, for wherdr's own hand-off), wherdr
tries the action again itself. If that fails again, or the worker stops for 3
minutes, or ends, without saying it is done, the task is back in **Tasks to
handle** with the new reason. The Log says each of these.

A machine's cap of agents (Settings › Machines) counts only the agents working
on a step: not those of a task that waits for you, and not the coordinators.
Its free-memory threshold still holds automatic starts.
