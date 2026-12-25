# Environment recipes

A recipe says how to make and remove a disposable environment, such as a container, for one task.
**wherdr only reads, checks and has you approve recipes: it runs none, and no task can use one.** The
scripts' contract below may still change until it does.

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
- `env`: optional, the names of the variables the scripts need from the wherdr host. Names only,
  never a value; none starts with `WHERDR_`.

## Check and approve a project's recipes

Settings › Projects › the project › General › **Environment recipes**. *Read recipes* fetches the base
branch and shows each recipe's errors, or its files and **Approve**. It is read by itself only once
you approved a recipe of the project.

- The approval covers the content, name and mode of every file, not what a script downloads. wherdr
  keeps the approved copy in its data folder; only that copy will ever run. When a file changes on
  the base branch, before or after your yes, the recipe shows what changed and asks again.
- A character that does not show (a control or direction mark, a space at the end of a line) is
  written out, as `⟨U+202E⟩` or `⟨U+0020 ×3⟩`, and so are tabs in a changed line. A `⟨` of the file
  itself shows as `⟨U+27E8⟩`.
- A saved copy that was damaged or edited is no approval, and neither is one of a removed project.
- Only you approve: an agent's token is refused, Alfred's too.
- If the base branch is not on origin (a workspace's member takes its workspace's), nothing can be
  read: the card leads to the **Base branch** setting.

## What the scripts will get and answer

They get no secret, and these variables:

| Variable | |
| --- | --- |
| `WHERDR_INSTALL_ID` | This wherdr |
| `WHERDR_ENV_ID`, `WHERDR_ENV_NAME` | The environment, and its machine name |
| `WHERDR_TASK_ID` | Its task |
| `WHERDR_ENV_MEMORY_MB`, `WHERDR_ENV_CPUS`, `WHERDR_ENV_DISK_GB` | Its limits |

- `create` prints one JSON object: `via`, the command that reaches the environment, and `limits`,
  those it really applies (`memory`, `cpus`, `disk`). `via` is saved in plain text: never a secret in it.
- `destroy` gets only `WHERDR_INSTALL_ID` and `WHERDR_ENV_ID`, and succeeds when the environment is
  already gone.
- `list` prints the ids of this wherdr's environments, one per line.

## Example: Docker

[examples/environments/docker](examples/environments/docker/recipe.json) makes one container per
task. Copy the folder to `.wherdr/environments/docker/`. It passes the check, but has not been run
with a real Docker yet.
