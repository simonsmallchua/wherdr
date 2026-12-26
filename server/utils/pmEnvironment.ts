// Runs an approved environment recipe, and never loses track of what it made. Only Check
// recipe does, on the user's click: list, create, list, destroy, list. The record is on disk
// before anything runs and holds the approved files, the computer and this install's id. It
// says gone only once list ran well on that very computer without its id:
//   checking    the first list; cut there, nothing was made: closed, nothing is removed
//   creating    create may have run: cut there, it is removed
//   destroying  destroy, then list; whatever goes wrong is `stuck`, tried again by envTick
//   gone        the end
import { randomBytes } from 'node:crypto'
import { checkEnvRecipe, type EnvFile } from '../../shared/pm/envRecipe'
import { ENV_LIMITS, MAX_ENVS, readEnvMachine, type EnvCheck } from '../../shared/pm/environment'
import { USER_PATH_SETUP } from './agentAvailability'
import { machineOn, type CoreAdminDeps } from './coreCreate'
import { HerdrError } from './herdr'
import { approvedFiles, envHash, envRecipesView } from './pmEnvTrust'
import { exec } from './pmLaunch'
import type { PmStore } from './pmStore'
import { loadSettings } from './settings'

// install: as it was then. files: the approved copy, dropped once it is gone.
export interface EnvRecord extends EnvCheck { v: 1, project: string, addedAt: number, install: string, files?: EnvFile[], tries?: number }
type Deps = Pick<CoreAdminDeps, 'call' | 'machines'> & { store: PmStore }
type Script = 'create' | 'destroy' | 'list'

const LIMIT_S: Record<Script, number> = { create: 600, destroy: 120, list: 120 } // herdr-core ends it and all it started; 600 is its most
const MAX_OUT = 64 * 1024
const HOME_DIR = '.local/state/wherdr-env'
// $1 the environment's id, $2 the script, $3 '1' on the first run, then NAME=value; stdin: a
// line per file, its mode, path and base64. It answers "ran <exit code>", the script's output
// and "end", its last errors on stderr. The first run makes the folder $d, with the computer's
// own id: any later one answers "other" without it, on another computer of the same name.
// One script at a time runs for an environment, whoever asked ("busy"): the lock names its
// process, and is stale once that ended or past every time limit. destroy leaves `stop`, so
// that a create still on its way never starts.
const RUN_SCRIPT = `umask 077
${USER_PATH_SETUP}
b="$HOME/${HOME_DIR}"; d="$b/$1"; s=$2; new=$3; shift 3
h="id $(cat /etc/machine-id 2>/dev/null || ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | grep IOPlatformUUID)"
if [ "$new" = 1 ]; then mkdir -p "$b" && mkdir "$d" && printf '%s\\n' "$h" >"$d/host" || exit 1
elif [ "$(cat "$d/host" 2>/dev/null)" != "$h" ]; then echo other; exit 0; fi
l="$d/lock"; echo $$ >"$l.$$" || exit 1
trap 'rm -f "$l.$$"' EXIT
trap 'exit 1' HUP INT TERM
if ! ln "$l.$$" "$l" 2>/dev/null; then
  p=$(cat "$l" 2>/dev/null)
  if [ -z "$p" ] || { kill -0 "$p" 2>/dev/null && [ -z "$(find "$l" -mmin +${LIMIT_S.create / 60 + 1})" ]; }; then echo busy; exit 0; fi
  mv "$l" "$l.old.$$" 2>/dev/null || { echo busy; exit 0; }
  if [ "$(cat "$l.old.$$")" != "$p" ]; then ln "$l.old.$$" "$l"; echo busy; exit 0; fi
  rm -f "$l.old.$$"; ln "$l.$$" "$l" 2>/dev/null || { echo busy; exit 0; }
fi
trap 'rm -f "$l" "$l.$$"' EXIT
case $s in create) [ ! -e "$d/stop" ] || exit 1;; destroy) : >"$d/stop" || exit 1;; esac
r="$d/recipe"; rm -rf "$r" "$d/code" && mkdir "$r" || exit 1
x=-d; printf '' | base64 -d >/dev/null 2>&1 || x=-D
while read -r m p c; do
  case $p in */*) mkdir -p "$r/\${p%/*}" || exit 1;; esac
  if [ "$m" = 120000 ]; then ln -s "$(printf %s "$c" | base64 $x)" "$r/$p"
  else printf %s "$c" | base64 $x >"$r/$p"; fi || exit 1
  [ "$m" != 100755 ] || chmod 700 "$r/$p" || exit 1
done
cd "$r" || exit 1
{ { { env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 \${XDG_RUNTIME_DIR:+"XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR"} "$@" "./$s" </dev/null; echo $? >"$d/code"; } 2>&1 >&3 3>&- | tail -c 2000 >"$d/err"; } 3>&1 | head -c ${MAX_OUT + 1} >"$d/out"; } || exit 1
if [ "$(wc -c <"$d/out")" -gt ${MAX_OUT} ]; then echo big; else echo "ran $(cat "$d/code")"; cat "$d/out"; printf '\\nend\\n'; fi
cat "$d/err" >&2`

const said = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 600)
async function runScript(deps: Deps, r: EnvRecord, s: Script, first = false): Promise<string> {
  const read = r.files && recipeOf(r.recipe, r.files)
  if (!read || read.errors.length || envHash(r.addedAt, r.recipe, r.files!) !== r.hash || !/^[0-9a-f]{8}$/.test(r.id)) throw new Error('its record is damaged: nothing was run')
  const vars = { INSTALL_ID: r.install, ...(s === 'list' ? {} : { ENV_ID: r.id }),
    ...(s === 'create' ? { ENV_NAME: `env-${r.id}`, TASK_ID: '', ENV_MEMORY_MB: ENV_LIMITS.memory, ENV_CPUS: ENV_LIMITS.cpus, ENV_DISK_GB: ENV_LIMITS.disk } : {}) }
  const input = r.files!.map(f => `${f.mode} ${f.path} ${Buffer.from(f.text!).toString('base64')}\n`).join('')
  const out = await exec(deps, machineOn(deps, r.machine).on, RUN_SCRIPT, [r.id, s, first ? '1' : '', ...Object.entries(vars).map(([k, v]) => `WHERDR_${k}=${v}`)], input, LIMIT_S[s])
  if (out.timedOut) throw new Error(`${s} took more than ${LIMIT_S[s] / 60} minutes and was ended`)
  if (out.out === 'busy') throw new Error('one of its scripts is still running there')
  if (out.out === 'other') throw new Error(`this is not the computer that made it, or ~/${HOME_DIR} was removed there`)
  if (out.out === 'big') throw new Error(`${s} printed more than ${MAX_OUT / 1024} KB`)
  const [, code, text = ''] = /^ran (\d+)\n([^]*)\nend$/.exec(out.out) ?? []
  if (code === undefined) throw new Error(`${s} could not be run: ${out.err.slice(-400) || 'no full answer'}`)
  if (code !== '0') throw new Error(`${s} failed (exit ${code})${out.err ? `: ${out.err.slice(-400)}` : ''}`)
  return text
}
const recipeOf = (name: string, files: EnvFile[]) => checkEnvRecipe(name, files.map(f => ({ ...f, sha: f.path })), new Map(files.map(f => [f.path, f.text!])))
const openIds = async (deps: Deps) => (await deps.store.envs()).filter(x => x.state !== 'gone').map(x => x.id)
// there: its id is listed. strays: the ids no open record names, before or after list ran.
async function look(deps: Deps, r: EnvRecord, first = false) {
  const before = await openIds(deps)
  const ids = (await runScript(deps, r, 'list', first)).split('\n').map(l => l.trim()).filter(Boolean)
  if (!ids.every(id => /^[\w.-]{1,80}$/.test(id))) throw new Error('list printed something else than ids, one per line')
  const open = [...before, ...await openIds(deps)]
  return { there: ids.includes(r.id), strays: ids.filter(id => !open.includes(id)) }
}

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
  const close = async (change: Partial<EnvRecord>) => {
    await save({ ...change, state: 'gone', endedAt: Date.now(), files: undefined, stuck: undefined, next: undefined })
    try { await exec(deps, machineOn(deps, r.machine).on, `rm -rf "$HOME/${HOME_DIR}/$1"`, [r.id]) } catch { /* a few files stay there */ }
  }
  if (r.state === 'checking') {
    if (r.error) return close({})
    let strays: string[] = []
    try {
      const was = await look(deps, r, true)
      strays = [...(was.there ? [r.id] : []), ...was.strays].slice(0, 20)
      if (was.there) throw new Error(`list shows ${r.id} before create: nothing was made or removed`)
      if (was.strays.length + (await openIds(deps)).length > MAX_ENVS) throw new Error(`${was.strays.length} environments there are unknown to this wherdr, and ${MAX_ENVS} may exist at once: remove them by hand first`)
    } catch (e) { return close({ error: said(e), strays }) } // nothing was made
    await save({ state: 'creating', strays })
    try {
      const unlimited = unlimitedOf(await runScript(deps, r, 'create'))
      if (!(await look(deps, r)).there) throw new Error('create ended well, but list does not show the environment')
      await save({ state: 'destroying', unlimited })
    } catch (e) { await save({ state: 'destroying', error: said(e) }) }
  }
  try {
    await runScript(deps, r, 'destroy')
    const { there, strays } = await look(deps, r)
    if (there) throw new Error(`destroy ended well, but list still shows ${r.id}`)
    const more = strays.filter(id => !r.strays?.includes(id))
    await close({ strays: strays.slice(0, 20), error: r.error ?? (more.length ? `it is gone, but list shows others that were not there before: ${more.slice(0, 20).join(', ')}` : undefined) })
  } catch (e) {
    const tries = (r.tries ?? 0) + 1
    await save({ state: 'destroying', stuck: said(e), tries, next: Date.now() + Math.min(30_000 * 2 ** (tries - 1), 600_000) })
  }
}
// The caller took the id (`active`). now: envTick's. Its record is read once the id is taken: the action before it has ended, and saved.
async function run(deps: Deps, id: string, now?: number) {
  try {
    const r = (await deps.store.envs()).find(x => x.id === id)
    if (!r || r.state === 'gone' || (now && r.next && r.next > now)) return
    const cut = now && r.state !== 'destroying'
    await work(deps, cut ? { ...r, state: r.state === 'creating' ? 'destroying' : r.state, error: 'wherdr restarted during the check' } : r)
  } catch (e) { console.warn(`[pm] environment ${id}: ${said(e)}`) } // its record stays open: envTick goes on
  finally { active.delete(id) }
}

// The open environments no action is on: cut by a restart, or not removed yet.
export const envTick = async (deps: Deps, now = Date.now()) => { await Promise.all((await openIds(deps)).filter(id => !active.has(id) && active.add(id)).map(id => run(deps, id, now))) }

// The last check of each recipe of a project.
export async function envChecks(store: PmStore, key: unknown): Promise<EnvCheck[]> {
  const p = await store.project(key)
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  return (await store.envs()).filter(r => r.project === p.key && r.addedAt === p.addedAt)
    .map(({ files: _f, addedAt: _a, project: _p, v: _v, tries: _t, install, ...check }) => ({ ...check,
      ...(check.stuck ? { byHand: `cd ~/${HOME_DIR}/${check.id}/recipe && WHERDR_INSTALL_ID=${install} WHERDR_ENV_ID=${check.id} ./destroy` } : {}) }))
}

// { key, name, hash, machine }: Check recipe, by a signed-in user only (signedIn in auth.ts), for the approved files
// and the computer on their screen. The base branch is read again only to refuse a recipe that changed: the approved
// copy runs. It goes on in the background.
export async function checkRecipe(deps: Deps, body: Record<string, unknown>, user: boolean, settings = loadSettings): Promise<EnvCheck[]> {
  if (!user) throw new HerdrError('forbidden', 'Only a signed-in user runs an environment recipe: turn on the passkey lock first, in Settings › Security')
  const machine = readEnvMachine((await settings()).envMachine)
  if (machine === undefined) throw new HerdrError('refused', 'Choose the computer environments run on first, in Settings › Projects')
  if (body.machine !== machine) throw new HerdrError('refused', 'The computer you see is not the saved one: nothing was run. Look at Settings › Projects, then try again')
  machineOn(deps, machine) // offline or unknown: said at once
  const p = await deps.store.project(body.key), name = String(body.name)
  const now = (await envRecipesView(deps, deps.store, body.key)).recipes.find(r => r.name === name)
  const files = p && now?.approved && now.hash === body.hash ? await approvedFiles(deps.store, p, name, body.hash) : undefined
  if (!p || !files) throw new HerdrError('changed', 'This recipe is not approved as it is on the base branch now: nothing was run')
  const id = randomBytes(4).toString('hex'), install = await deps.store.install()
  active.add(id) // before envTick can see it
  try {
    await deps.store.openEnv({ v: 1, id, recipe: name, machine, at: Date.now(), state: 'checking', project: p.key, addedAt: p.addedAt, hash: String(body.hash), install, files })
  } catch (e) { active.delete(id); throw e }
  void run(deps, id)
  return envChecks(deps.store, p.key)
}
