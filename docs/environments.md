# Environment recipes

A recipe says how to make and remove a disposable environment, such as a container, for one task.
**wherdr runs one only when you click *Check recipe*, and no task can use one yet.** The scripts'
contract below may still change until one can.

## Where a recipe lives

A recipe is a folder of the project's repository, `.wherdr/environments/<name>/` (a-z, 0-9 and
`-`, 32 characters at most):

| File | |
| --- | --- |
| `recipe.json` | Its settings |
| `create`, `destroy`, `list` | Required scripts, executable in git |
| `suspend`, `resume` | Optional, both or neither |
| Anything else | What the scripts need, such as a `Dockerfile` |

wherdr reads the project's base branch as it is on origin, fetched at each read. The clone's
working files, its local branches and the tasks' branches are never read, so an agent's change
counts only once it is merged.

Only origin's address comes from the project's clone (`remote.origin.url`: `https`, `ssh`, `git` or
a folder). The read uses a temporary repository of its own, so the clone's git config, hooks and
objects play no part. Your own git config on that machine (`~/.gitconfig`: ssh command, credential
helpers) still applies, to log in to origin: a login set only in the clone's config is not used.

A file is text (UTF-8), 64 KB at most; a recipe has 50 files at most, and a project's recipes 2 MB
together, a file that is there twice counted twice. A link must point directly to a file of the same folder.

`recipe.json` takes these fields and no other:

- `version`: `1`.
- `description`: optional, 200 characters at most.
- `env`: optional, the names of the variables the scripts need from the computer they run on. Names
  only, never a value; none starts with `WHERDR_`, and one that may hold a login (`…TOKEN`, `AWS_…`,
  `…_URL`) is refused.

## Check and approve a project's recipes

Settings › Projects › the project › General › **Environment recipes**. *Read recipes* fetches the base
branch and shows each recipe's errors, or its files and **Approve**. It is read by itself only once
you approved a recipe of the project.

- The approval covers the content, name and mode of every file, not what a script downloads. wherdr
  keeps the approved copy in its data folder; only that copy ever runs. When a file changes on
  the base branch, before or after your yes, the recipe shows what changed and asks again.
- A character that does not show (a control or direction mark, a space at the end of a line) is
  written out, as `⟨U+202E⟩` or `⟨U+0020 ×3⟩`, and so are tabs in a changed line. A `⟨` of the file
  itself shows as `⟨U+27E8⟩`.
- A saved copy that was damaged or edited is no approval, and neither is one of a removed project.
- Only you approve: an agent's token is refused, Alfred's too.
- If the base branch is not on origin (a workspace's member takes its workspace's), nothing can be
  read: the card leads to the **Base branch** setting.

## Check recipe

First choose the computer: Settings › Projects › **Environments run on** (none by default; one that
cannot be reached says so). Then **Check recipe**, on an approved recipe, runs on that computer
`list`, `create`, `list`, `destroy` and `list` again, and says what failed. A computer that cannot run
the recipe fails at the first `list`, with its reason, before anything is made.

- Only your click runs it: an agent's token is refused, and no wake, automation or task runs one.
- A record is saved before `create`, with the approved files. It stays open until `list` no longer
  shows the environment. `destroy` gets the id of a record, never another one: what `list` shows
  without a record is named, and left alone.
- wherdr restarted, the link lost, or `destroy` failed: the environment is removed as soon as it can
  be, tried again after 30 seconds, then less often, up to every 10 minutes, and the card says why it
  is still there. A `create` still running there is waited for, never raced.
- Two environments at most exist at once, over all projects, until each is proven gone.

## What the scripts get and answer

They run in a copy of the approved folder, with a clean environment: `HOME`, `PATH`, `LANG`,
`XDG_RUNTIME_DIR`, the variables `recipe.json` names, and these. No login is passed on, but they run as
your user, so they can read your files.

| Variable | |
| --- | --- |
| `WHERDR_INSTALL_ID` | This wherdr |
| `WHERDR_ENV_ID`, `WHERDR_ENV_NAME` | The environment, and its machine name |
| `WHERDR_TASK_ID` | Its task; empty for a check |
| `WHERDR_ENV_MEMORY_MB`, `WHERDR_ENV_CPUS`, `WHERDR_ENV_DISK_GB` | Its limits: 6144, 2 and 20 |

- `create` has 10 minutes and prints one JSON object: `via`, the command that reaches the environment
  from that computer, and `limits`, those it really applies (`memory`, `cpus`, `disk`); the card names
  the others. Never a secret in `via`: it will be saved in plain text.
- `destroy` has 2 minutes, gets only `WHERDR_INSTALL_ID` and `WHERDR_ENV_ID`, and succeeds when the
  environment is already gone.
- `list` has 2 minutes, gets only `WHERDR_INSTALL_ID`, and prints the ids of this wherdr's
  environments, one per line.
- Past its time, a script and all it started are ended. More than 64 KB printed is a failure; of its
  errors, the end is kept.

## Example: a container

[examples/environments/container](examples/environments/container/recipe.json) makes one container per
task, with Docker or Podman (rootless too): the file `engine` names the command. Copy the folder to
`.wherdr/environments/container/`. `destroy` keeps the image, for the next one.
