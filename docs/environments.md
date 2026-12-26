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
`list`, `create` and `list`, tries the environment as a machine, then runs `destroy` and `list` again,
and says what failed. The try, each step shown on the card:

1. herdr-core links it as a [temporary machine](machines.md#temporary-machines), `env-<id>`, through
   the recipe's `via` (over SSH when the environment is on another computer, which must log in with a key).
2. wherdr sends it your files (below), then it clones the project's origin into `~/repo`.
3. The project's usual [readiness check](project-management.md#general) runs in it: fetch, push rights,
   the agents' logins, free disk.

All of this goes by a way kept for this check, not by the machine's name, which can be renamed or taken.
Once `list` no longer shows the environment, herdr-core forgets the machine; if it cannot yet, the card says
so and only that is tried again, without the computer. A computer that cannot run
the recipe fails at the first `list`, with its reason, before anything is made.

- Only your click runs it, signed in: the [passkey lock](security.md) must be on. An agent's token is
  refused, and no wake, automation or task runs one. It runs on the computer you see, or not at all.
- A record is saved before anything runs, with the approved files. It stays open until `list` ran well
  on the computer that made the environment and no longer shows it. A new computer with the same name
  is not taken for it: wherdr keeps a folder there, `~/.local/state/wherdr-env/<id>`, until then.
- `destroy` gets the id of a record, never another one. What `list` shows without a record is named,
  left alone, and counted below; if a check leaves a new one, it fails. It counts until the same recipe's
  `list` ran again on that computer without it: remove it by hand, then check that recipe again. If the
  recipe changed since or the computer is gone, delete `projects/env-strays.json` in wherdr's data folder.
- wherdr restarted, the link lost, or `destroy` failed: the environment is removed as soon as it can
  be, tried again after 30 seconds, then less often, up to every 10 minutes, and the card says why it
  is still there, with the command that removes it by hand. A script still running there is waited for.
- A computer that never comes back keeps its record open. Once you know the environment is gone, delete
  `projects/envs/<id>.json` in wherdr's data folder.
- Two environments at most exist at once, over all projects, until each is proven gone.

## Your files for it

An environment has none of your logins, so cloning a private repository, push rights and the agents'
logins fail until you give it some. Put files for it in `projects/env-files/<KEY>-<number>/` of wherdr's
data folder, on the computer wherdr runs on. The card names the folder: its number is the project's own, so
a later project under the same key never gets them. A file's path there is its path in the environment's
home (`env-files/WEB-1795301740881/.config/gh/hosts.yml` becomes `~/.config/gh/hosts.yml`).

- Putting a file there is your yes: every environment of that project gets it, and its agents can read
  it. Use tokens made only for this, limited to the repository; never copy your own login files.
  An SSH key needs `openssh-client` in the recipe's image, and the host in `.ssh/known_hosts`.
- They go through a command's input, never in an argument, the record or a log, and are written with
  owner-only rights, by the way kept for this check and not by a machine's name. The card gives their names.
- The address the environment clones has no login in it; one with a query or a fragment is refused. What git or
  a program answers there is said in wherdr's words, never copied, as it could hold a login.
- Plain files and folders only (a link is refused, the project's folder itself too), 50 and 1 MB at most. They are removed with the project.

## What the scripts get and answer

They run in a copy of the approved folder, with a clean environment: `HOME`, `PATH`, `LANG`,
`XDG_RUNTIME_DIR` and these, no other variable of the computer. No login is passed on, but they run as
your user, so they can read your files.

| Variable | |
| --- | --- |
| `WHERDR_INSTALL_ID` | This wherdr |
| `WHERDR_ENV_ID`, `WHERDR_ENV_NAME` | The environment, and its machine name |
| `WHERDR_TASK_ID` | Its task; empty for a check |
| `WHERDR_ENV_MEMORY_MB`, `WHERDR_ENV_CPUS`, `WHERDR_ENV_DISK_GB` | Its limits: 6144, 2 and 20 |

- `create` has 10 minutes and prints one JSON object: `via`, the command that runs a shell line, given as
  its last argument, in the environment from that computer (`docker exec -i <name> sh -c`; bytes pass both ways untouched, no
  question asked), and `limits`, those it really applies (`memory`, `cpus`, `disk`); the card names
  the others. Never a secret in `via`: herdr-core saves it in plain text.
  The environment needs herdr-core's program, but not its state (every copy would be the same machine), git and curl.
- `destroy` has 2 minutes, gets only `WHERDR_INSTALL_ID` and `WHERDR_ENV_ID`, and succeeds when the
  environment is already gone.
- `list` has 2 minutes, gets only `WHERDR_INSTALL_ID`, and prints the ids of this wherdr's
  environments, one per line, and nothing else (letters, digits, `_`, `.`, `-`).
- Past its time, a script and all it started are ended. More than 64 KB printed is a failure; of its
  errors, the end is kept.

## Example: a container

[examples/environments/container](examples/environments/container/recipe.json) makes one container per
task, with Docker or Podman (rootless too): the file `engine` names the command. Copy the folder to
`.wherdr/environments/container/`. `destroy` keeps the image, for the next one.
