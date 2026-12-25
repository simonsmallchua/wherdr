# Environment recipes

A recipe says how to make and remove a disposable environment, such as a container, for one task.
**wherdr only reads and checks recipes for now: it runs none, and no task can use one.** The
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

A file is 64 KB at most, and a recipe has 50 files at most. A link must point directly to a file
of the same folder.

`recipe.json` takes these fields and no other:

- `version`: `1`.
- `description`: optional, 200 characters at most.
- `env`: optional, the names of the variables the scripts need from the wherdr host. Names only,
  never a value; none starts with `WHERDR_`.

## Check a project's recipes

Open `/api/pm/env-recipes?key=<KEY>` on your wherdr while signed in. It answers the base branch,
the commit it read and each recipe with its files and `errors`; an empty `errors` is a valid recipe.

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
