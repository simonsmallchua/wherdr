// Runs an approved environment recipe, and never loses track of what it made. Only Check
// recipe does, on the user's click: list, create, list, destroy, list. The record is on disk
// before create runs, holds the approved files, and stays open until list no longer shows
// the environment. After a restart, envTick takes the open ones up again, by their id only.
import { randomBytes } from 'node:crypto'
import { checkEnvRecipe, type EnvFile } from '../../shared/pm/envRecipe'
import { ENV_LIMITS, readEnvMachine, type EnvCheck } from '../../shared/pm/environment'
import { USER_PATH_SETUP } from './agentAvailability'
import { machineOn, type CoreAdminDeps } from './coreCreate'
import { HerdrError } from './herdr'
import { approvedFiles, envHash, envRecipesView } from './pmEnvTrust'
import { exec } from './pmLaunch'
import type { PmStore } from './pmStore'
import { loadSettings } from './settings'

// made: when create was about to run. files: the approved copy, dropped once it is gone.
export interface EnvRecord extends EnvCheck { v: 1, project: string, addedAt: number, hash: string, files?: EnvFile[], made?: number, tries?: number }
type Deps = Pick<CoreAdminDeps, 'call' | 'machines'> & { store: PmStore }
type Script = 'create' | 'destroy' | 'list'

const LIMIT_S: Record<Script, number> = { create: 600, destroy: 120, list: 120 } // herdr-core ends it and all it started; 600 is its most
const MAX_OUT = 64 * 1024
// $1 the environment's id, $2 the script, $3 '1' when a create of it can no longer be running,
// $4 the approved variable names, then NAME=value; stdin: a line per file, its mode, path and
// base64. It answers "ran <exit code>" and the script's output, its last errors on stderr.
// $d says whether create runs there: destroy waits for it ("busy"), or comes first and keeps
// it from ever starting. That covers a create this wherdr lost sight of (a restart, a link cut).
const RUN_SCRIPT = `umask 077
${USER_PATH_SETUP}
b="$HOME/.cache/wherdr-env"; d="$b/$1"; s=$2; force=$3; names=$4; shift 4
r="$d.$s.$$"
mkdir -p "$b" && mkdir "$r" || exit 1
trap 'rm -rf "$r" "$r".*' EXIT
trap 'exit 1' HUP INT TERM
if [ "$s" = create ]; then
  mkdir "$d" || exit 1
  trap ': >"$d/done"; rm -rf "$r" "$r".*' EXIT
  echo $$ >"$d/pid"
elif [ "$s" = destroy ]; then
  if mkdir "$d" 2>/dev/null; then : >"$d/stop"
  elif [ ! -e "$d/stop" ] && [ ! -e "$d/done" ] && [ "$force" != 1 ]; then
    p=$(cat "$d/pid" 2>/dev/null)
    if [ -z "$p" ] || kill -0 "$p" 2>/dev/null; then echo busy; exit 0; fi
  fi
fi
x=-d; printf '' | base64 -d >/dev/null 2>&1 || x=-D
while read -r m p c; do
  case $p in */*) mkdir -p "$r/\${p%/*}" || exit 1;; esac
  if [ "$m" = 120000 ]; then ln -s "$(printf %s "$c" | base64 $x)" "$r/$p"
  else printf %s "$c" | base64 $x >"$r/$p"; fi || exit 1
  [ "$m" != 100755 ] || chmod 700 "$r/$p" || exit 1
done
for n in $names; do eval "[ -z \\"\\\${$n+x}\\" ] || set -- \\"$n=\\\${$n}\\" \\"\\$@\\""; done
cd "$r" || exit 1
{ { { env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 \${XDG_RUNTIME_DIR:+"XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR"} "$@" "./$s" </dev/null; echo $? >"$r.code"; } 2>&1 >&3 3>&- | tail -c 2000 >"$r.err"; } 3>&1 | head -c ${MAX_OUT + 1} >"$r.out"; }
echo "ran $(cat "$r.code")"; cat "$r.out"; cat "$r.err" >&2
[ "$s" != destroy ] || [ "$(cat "$r.code")" != 0 ] || [ -e "$d/stop" ] || rm -rf "$d" "$d".*`

const said = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 600)
async function runScript({ store, ...deps }: Deps, r: EnvRecord, s: Script): Promise<string> {
  const read = r.files && recipeOf(r.recipe, r.files)
  if (!read || read.errors.length || envHash(r.addedAt, r.recipe, r.files!) !== r.hash || !/^[0-9a-f]{8}$/.test(r.id)) throw new Error('its record is damaged: nothing was run')
  const vars = { INSTALL_ID: await store.install(), ...(s === 'list' ? {} : { ENV_ID: r.id }),
    ...(s === 'create' ? { ENV_NAME: `env-${r.id}`, TASK_ID: '', ENV_MEMORY_MB: ENV_LIMITS.memory, ENV_CPUS: ENV_LIMITS.cpus, ENV_DISK_GB: ENV_LIMITS.disk } : {}) }
  const over = !!r.made && Date.now() > r.made + (LIMIT_S.create + 60) * 1000
  const input = r.files!.map(f => `${f.mode} ${f.path} ${Buffer.from(f.text!).toString('base64')}\n`).join('')
  const out = await exec(deps, machineOn(deps, r.machine).on, RUN_SCRIPT, [r.id, s, over ? '1' : '', (read.env ?? []).join(' '), ...Object.entries(vars).map(([k, v]) => `WHERDR_${k}=${v}`)], input, LIMIT_S[s])
  if (out.timedOut) throw new Error(`${s} took more than ${LIMIT_S[s] / 60} minutes and was ended`)
  if (out.out === 'busy') throw new Error('its create is still running there')
  const [, code, text = ''] = /^ran (\d+)\n?([^]*)$/.exec(out.out) ?? []
  if (code === undefined) throw new Error(`${s} could not be started: ${out.err.slice(-400) || 'no answer'}`)
  if (Buffer.byteLength(text) > MAX_OUT) throw new Error(`${s} printed more than ${MAX_OUT / 1024} KB`)
  if (code !== '0') throw new Error(`${s} failed (exit ${code})${out.err ? `: ${out.err.slice(-400)}` : ''}`)
  return text
}
const recipeOf = (name: string, files: EnvFile[]) => checkEnvRecipe(name, files.map(f => ({ ...f, sha: f.path })), new Map(files.map(f => [f.path, f.text!])))
const listed = async (deps: Deps, r: EnvRecord) => (await runScript(deps, r, 'list')).split('\n').map(l => l.trim()).filter(Boolean)

// What create printed: the limits it does not apply.
function unlimitedOf(text: string): string[] {
  let o: { via?: unknown, limits?: unknown } | null = null
  try { o = JSON.parse(text) } catch { /* said below */ }
  if (typeof o?.via !== 'string' || !/^[^\p{C}]{1,500}$/u.test(o.via) || !Array.isArray(o.limits)) throw new Error('create did not print one JSON object with via and limits')
  const applied = o.limits
  return Object.keys(ENV_LIMITS).filter(l => !applied.includes(l))
}

const active = new Set<string>() // the environments this process is on: one action at a time on each

async function work(deps: Deps, r: EnvRecord) {
  const save = async (change: Partial<EnvRecord>) => { r = { ...r, ...change }; await deps.store.saveEnv(r) }
  const close = (change: Partial<EnvRecord>) => save({ ...change, state: 'gone', endedAt: Date.now(), files: undefined, stuck: undefined, next: undefined })
  if (r.state === 'checking') {
    let ids: string[]
    try { ids = await listed(deps, r) } catch (e) { return close({ error: said(e) }) } // nothing was made
    const open = new Set((await deps.store.envs()).filter(x => x.state !== 'gone').map(x => x.id))
    const strays = ids.filter(id => !open.has(id)).slice(0, 20).map(id => id.slice(0, 80))
    await save({ state: 'creating', made: Date.now(), ...(strays.length ? { strays } : {}) })
    try {
      const unlimited = unlimitedOf(await runScript(deps, r, 'create'))
      if (!(await listed(deps, r)).includes(r.id)) throw new Error('create ended well, but list does not show the environment')
      await save({ state: 'destroying', unlimited })
    } catch (e) { await save({ state: 'destroying', error: said(e) }) }
  }
  try {
    await runScript(deps, r, 'destroy')
    if ((await listed(deps, r)).includes(r.id)) throw new Error(`destroy ended well, but list still shows ${r.id}: remove it by hand`)
  } catch (e) {
    const tries = (r.tries ?? 0) + 1
    return save({ stuck: said(e), tries, next: Date.now() + Math.min(30_000 * 2 ** (tries - 1), 600_000) })
  }
  await close({})
}
const run = (deps: Deps, r: EnvRecord) => work(deps, r)
  .catch(e => console.warn(`[pm] environment ${r.id}: ${said(e)}`)) // its record stays open: envTick goes on
  .finally(() => active.delete(r.id))

// The open environments no action is on: cut by a restart, or not removed yet.
export async function envTick(deps: Deps, now = Date.now()) {
  const due = (await deps.store.envs()).filter(r => r.state !== 'gone' && !active.has(r.id) && !(r.next && r.next > now))
  await Promise.all(due.map(async (r) => {
    if (active.has(r.id)) return
    active.add(r.id)
    const cut = r.state === 'checking' || r.state === 'creating'
    await run(deps, { ...r, ...(cut ? { state: 'destroying', error: 'wherdr restarted during the check' } : {}) })
  }))
}

// The last check of each recipe of a project.
export async function envChecks(store: PmStore, key: unknown): Promise<EnvCheck[]> {
  const p = await store.project(key)
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  return (await store.envs()).filter(r => r.project === p.key && r.addedAt === p.addedAt)
    .map(({ files: _f, hash: _h, addedAt: _a, project: _p, v: _v, made: _m, tries: _t, ...check }) => check)
}

// { key, name, hash }: Check recipe, the user's session only, for the approved files on their screen. The base
// branch is read again only to refuse one that changed: the approved copy runs. It goes on in the background.
export async function checkRecipe(deps: Deps, body: Record<string, unknown>, authorization: unknown, settings = loadSettings): Promise<EnvCheck[]> {
  if (authorization) throw new HerdrError('forbidden', 'Only the user runs an environment recipe, in the project\'s settings')
  const machine = readEnvMachine((await settings()).envMachine)
  if (machine === undefined) throw new HerdrError('refused', 'Choose the computer environments run on first, in Settings › Projects')
  machineOn(deps, machine) // offline or unknown: said at once
  const p = await deps.store.project(body.key), name = String(body.name)
  const now = (await envRecipesView(deps, deps.store, body.key)).recipes.find(r => r.name === name)
  const files = p && now?.approved && now.hash === body.hash ? await approvedFiles(deps.store, p, name, body.hash) : undefined
  if (!p || !files) throw new HerdrError('changed', 'This recipe is not approved as it is on the base branch now: nothing was run')
  const id = randomBytes(4).toString('hex')
  active.add(id)
  const r: EnvRecord = { v: 1, id, recipe: name, machine, at: Date.now(), state: 'checking', project: p.key, addedAt: p.addedAt, hash: String(body.hash), files }
  try { await deps.store.openEnv(r) }
  catch (e) { active.delete(id); throw e }
  void run(deps, r)
  return envChecks(deps.store, p.key)
}
