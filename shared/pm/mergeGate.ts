// What a worker may not push: git runs its hooks from a folder of the task's own
// (core.hooksPath, set in the worker's env only: the repository's config is untouched),
// whose pre-push refuses; every other hook, and pre-push after the check, runs the
// repository's own. A guard against the plain ways, not a wall.

// git's client-side hooks: each one in the folder, so the repository's own still run.
const HOOKS = ['applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-rebase', 'post-checkout', 'post-merge', 'post-rewrite', 'pre-auto-gc', 'reference-transaction', 'sendemail-validate', 'post-index-change']

// The repository's own hook of this name ($h), if any: its core.hooksPath (from its
// config file only, not the worker's env) or its hooks folder.
const ORIGINAL = `c=$(git rev-parse --git-common-dir) || exit 1
d=$(git config --file "$c/config" --get core.hooksPath) || d="$c/hooks"
h="$d/$(basename "$0")"`
const DELEGATE = `#!/bin/sh\n# wherdr: the repository's own hook.\n${ORIGINAL}\n[ -x "$h" ] && exec "$h" "$@"\nexit 0\n`

// An attempt (attempts.ts) pushes nothing until it is the one picked: a `picked` file beside
// this hook then lets its pushes through, to an agent already running too.
export const ATTEMPT_PUSH = `#!/bin/sh
# wherdr: an attempt pushes nothing before the user picks it.
if [ ! -e "$(dirname "$0")/picked" ]; then
  echo "wherdr: this is one of several attempts at its task: nothing is pushed before the user picks one. Commit here and report; the push comes after the pick." >&2
  exit 1
fi
${ORIGINAL}
[ -x "$h" ] || exit 0
exec "$h" "$@"
`

// Writes the folder ($1): pre-push from the input, the others delegating.
export const GATE_SCRIPT = `d=$1; mkdir -p "$d" && cat > "$d/pre-push" || exit 1
for n in ${HOOKS.join(' ')}; do printf '%s' "$2" > "$d/$n" || exit 1; done
chmod 700 "$d"/*`
export const gateArgs = (dir: string) => [dir, DELEGATE]

// The worker's env: git reads core.hooksPath from it (git 2.31+), for this agent only.
export const gateEnv = (dir: string) => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: dir })
