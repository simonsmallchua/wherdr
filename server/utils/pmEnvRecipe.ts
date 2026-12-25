// A project's environment recipes (shared/pm/envRecipe.ts), read from its base
// branch's commit on origin, fetched now: never its clone's working files, a local
// branch or a task's, which an agent can change. Reads and checks only: nothing runs.
import { ENV_DIR, MAX_ENV_FILE, MAX_ENV_READ, checkEnvRecipe, parseEnvTree, type EnvRecipe } from '../../shared/pm/envRecipe'
import { taskBase, workflowBase } from '../../shared/pm/run'
import type { Template } from '../../shared/pm/workflow'
import type { Project } from '../../shared/pm/project'
import { machineOn, type CoreAdminDeps } from './coreCreate'
import { HerdrError } from './herdr'
import { exec } from './pmLaunch'

const MAX_LINES = 1000
// Only origin's address comes from the clone. The rest runs in an empty repository made
// for this read, so nothing an agent can put in the clone counts: its config (which can
// name programs, or include a file of the working files), hooks, replaced or changed
// objects. The user's own git config still applies: its ssh command and credential
// helpers are how they log in to origin. ext:: and other helper addresses are refused.
// It gets one commit without its files, then the recipes' files: the base (else origin's
// default branch), its commit, the recipes' files as ls-tree lists them, then "=<sha>
// <base64>" for each file and link not too large.
const ENV_READ_SCRIPT = `export GIT_TERMINAL_PROMPT=0 GIT_NO_REPLACE_OBJECTS=1 GIT_ALLOW_PROTOCOL=file:git:http:https:ssh LC_ALL=C
base=$2
git -C "$1" -c core.fsmonitor=false rev-parse --git-dir >/dev/null 2>&1 || exit 3
url=$(git -C "$1" -c core.fsmonitor=false config --get remote.origin.url) || exit 4
case $url in -*) exit 9;; esac # git would read it as an option
t=$(mktemp -d) || exit 1
trap 'rm -rf "$t"' EXIT
trap 'exit 1' HUP INT TERM
git init -q --bare --template= "$t/r" >/dev/null 2>&1 || exit 1
cd "$1" || exit 3 # a relative address starts here
g() { git --git-dir="$t/r" -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }
g config remote.o.url "$url" && g config remote.o.promisor true && g config remote.o.partialclonefilter blob:none || exit 1
[ -n "$base" ] || base=$(g ls-remote --symref o HEAD 2>/dev/null | awk '$1 == "ref:" && $3 == "HEAD" { sub("^refs/heads/", "", $2); print $2; exit }')
[ -n "$base" ] || exit 5
if ! g fetch -q --depth=1 --filter=blob:none --no-tags --no-recurse-submodules o "+refs/heads/$base:refs/heads/base" 2>/dev/null; then
  x=0; g ls-remote -q --exit-code o "refs/heads/$base" >/dev/null 2>&1 || x=$?
  [ "$x" = 2 ] && { echo "$base"; exit 6; }
  exit 5
fi
c=$(g rev-parse -q --verify 'refs/heads/base^{commit}') || exit 5
g ls-tree -r --full-tree "$c" -- ${ENV_DIR}/ >"$t/tree" || exit 7
[ "$(wc -l <"$t/tree")" -le ${MAX_LINES} ] || exit 8
printf '%s\\n%s\\n' "$base" "$c"
[ -s "$t/tree" ] || exit 0
awk '$2 == "blob" { print $3 }' "$t/tree" | sort -u >"$t/want"
g -c fetch.negotiationAlgorithm=noop fetch -q --filter=blob:none --no-tags --no-write-fetch-head --no-recurse-submodules --stdin o <"$t/want" 2>/dev/null || exit 7
g -c core.quotePath=true ls-tree -r -l --full-tree "$c" -- ${ENV_DIR}/ >"$t/tree" || exit 7
cat "$t/tree"
awk '$2 == "blob" && $4 <= ($1 == "120000" ? 4096 : ${MAX_ENV_FILE}) { print $3, $4 }' "$t/tree" >"$t/want" # a line per path: each is shown
awk '{ n += $2 } END { exit (n > ${MAX_ENV_READ}) }' "$t/want" || exit 10
for s in $(cut -d' ' -f1 "$t/want" | sort -u); do
  g cat-file blob "$s" >"$t/blob" || exit 7
  printf '=%s %s\\n' "$s" "$(base64 <"$t/blob" | tr -d '\\n')"
done`

const WHY: Record<number, string> = {
  3: 'The project\'s folder is not a git repository',
  4: 'The repository has no origin: recipes are read from the base branch on origin',
  5: 'Could not fetch the base branch from origin',
  7: 'Could not read the recipes from origin',
  8: `More than ${MAX_LINES} files in ${ENV_DIR}`,
  9: 'Origin\'s address starts with a dash: git would read it as an option',
  10: `The files in ${ENV_DIR} are larger than ${MAX_ENV_READ / 1024 / 1024} MB together`,
}

export async function envRecipes(deps: Pick<CoreAdminDeps, 'call' | 'machines'>, p: Pick<Project, 'machine' | 'path' | 'base' | 'git'>, t: Template | null): Promise<{ base: string, commit: string, recipes: EnvRecipe[] }> {
  if (p.git === false) throw new HerdrError('refused', WHY[3]!)
  // The branch new tasks start from (startBase), whatever their type.
  const base = taskBase({}, p) ?? Object.keys(t?.taskTypes ?? {}).map(k => workflowBase(t, k)).find(Boolean) ?? ''
  const r = await exec(deps, machineOn(deps, p.machine).on, ENV_READ_SCRIPT, [p.path, base], undefined, 60)
  if (r.code === 6) throw new HerdrError('no_base', `The base branch ${r.out} is not on origin`)
  if (r.code !== 0) throw new HerdrError('refused', WHY[r.code ?? 5] ?? WHY[7]!)
  const [from = '', commit = '', ...lines] = r.out.split('\n')
  const contents = new Map(lines.filter(l => l.startsWith('=')).flatMap((l) => {
    const [sha = '', b64 = ''] = l.slice(1).split(' ')
    const bytes = Buffer.from(b64, 'base64'), text = bytes.toString('utf8')
    return bytes.includes(0) || !Buffer.from(text).equals(bytes) ? [] : [[sha, text] as const]
  }))
  return { base: from, commit, recipes: [...parseEnvTree(lines.join('\n'))].map(([name, entries]) => checkEnvRecipe(name, entries, contents)) }
}
