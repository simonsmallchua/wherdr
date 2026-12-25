// A project's environment recipes (shared/pm/envRecipe.ts), read from its base
// branch's commit on origin, fetched now: never its working files, a local branch
// or a task's, which an agent can change. Reads and checks only: nothing runs.
import { ENV_DIR, ENV_FILE, MAX_ENV_FILE, checkEnvRecipe, isLink, parseEnvTree, type EnvRecipe } from '../../shared/pm/envRecipe'
import { taskBase, workflowBase } from '../../shared/pm/run'
import type { Template } from '../../shared/pm/workflow'
import type { Project } from '../../shared/pm/project'
import { machineOn, type CoreAdminDeps } from './coreCreate'
import { HerdrError } from './herdr'
import { exec } from './pmLaunch'

const MAX_LINES = 1000
// The base (else origin's default branch), its commit, then the recipes' files.
export const ENV_TREE_SCRIPT = `export GIT_TERMINAL_PROMPT=0 LC_ALL=C
base=$2
git -C "$1" rev-parse --git-dir >/dev/null 2>&1 || exit 3
git -C "$1" remote get-url origin >/dev/null 2>&1 || exit 4
[ -n "$base" ] || base=$(git -C "$1" ls-remote --symref origin HEAD 2>/dev/null | awk '$1 == "ref:" && $3 == "HEAD" { sub("^refs/heads/", "", $2); print $2; exit }')
[ -n "$base" ] || exit 5
ref=refs/remotes/origin/$base
if ! git -C "$1" fetch -q --no-tags origin "+refs/heads/$base:$ref" 2>/dev/null; then
  r=0; git -C "$1" ls-remote -q --exit-code origin "refs/heads/$base" >/dev/null 2>&1 || r=$?
  [ "$r" = 2 ] && { echo "$base"; exit 6; }
  exit 5
fi
c=$(git -C "$1" rev-parse -q --verify "$ref^{commit}") || exit 5
printf '%s\\n%s\\n' "$base" "$c"
git -C "$1" -c core.quotePath=true ls-tree -r -l --full-tree "$c" -- ${ENV_DIR}/ | head -n ${MAX_LINES + 1}`
// Each blob in base64, one per line.
const BLOBS_SCRIPT = `r=$1; shift
for s in "$@"; do git -C "$r" cat-file blob "$s" | base64 | tr -d '\\n'; echo .; done`

const WHY: Record<number, string> = {
  3: 'The project\'s folder is not a git repository',
  4: 'The repository has no origin: recipes are read from the base branch on origin',
  5: 'Could not fetch the base branch from origin',
}

export async function envRecipes(deps: Pick<CoreAdminDeps, 'call' | 'machines'>, p: Pick<Project, 'machine' | 'path' | 'base' | 'git'>, t: Template | null): Promise<{ base: string, commit: string, recipes: EnvRecipe[] }> {
  if (p.git === false) throw new HerdrError('refused', WHY[3]!)
  // The branch new tasks start from (startBase), whatever their type.
  const base = taskBase({}, p) ?? Object.keys(t?.taskTypes ?? {}).map(k => workflowBase(t, k)).find(Boolean) ?? ''
  const { on } = machineOn(deps, p.machine)
  const r = await exec(deps, on, ENV_TREE_SCRIPT, [p.path, base], undefined, 60)
  if (r.code === 6) throw new HerdrError('refused', `The base branch ${r.out} is not on origin`)
  if (r.code !== 0) throw new HerdrError('refused', WHY[r.code ?? 5] ?? WHY[5]!)
  const [from = '', commit = '', ...lines] = r.out.split('\n')
  if (lines.length > MAX_LINES) throw new HerdrError('refused', `More than ${MAX_LINES} files in ${ENV_DIR}`)
  const tree = parseEnvTree(lines.join('\n'))
  const wanted = [...new Set([...tree.values()].flat().filter(e => (isLink(e) || e.path === ENV_FILE) && e.size <= MAX_ENV_FILE).map(e => e.sha))]
  const contents = new Map<string, string>()
  if (wanted.length) {
    const b = await exec(deps, on, BLOBS_SCRIPT, [p.path, ...wanted])
    const blobs = b.out.split('\n')
    if (b.code !== 0 || blobs.length !== wanted.length) throw new HerdrError('core', 'Could not read the recipes')
    wanted.forEach((sha, i) => contents.set(sha, Buffer.from(blobs[i]!.slice(0, -1), 'base64').toString('utf8')))
  }
  return { base: from, commit, recipes: [...tree].map(([name, entries]) => checkEnvRecipe(name, entries, contents)) }
}
