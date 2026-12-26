// Runs an approved environment recipe, and never loses track of what it made. Only Check
// recipe does, on the user's click: list, create, list, a try as a machine (pmEnvLink.ts),
// destroy, list, and herdr-core forgets the machine. The record is on disk
// before anything runs and holds the approved files, the computer and this install's id. It
// says gone only once list ran well on that very computer without its id:
//   checking    the first list; cut there, nothing was made: closed, nothing is removed
//   creating    create may have run: cut there, it is removed
//   linking, cloning, testing   the try: cut or failed there, it is removed
//   destroying  destroy, then list, then the machine is forgotten; whatever goes wrong is `stuck`, tried again by envTick
//   gone        the end
import { randomBytes } from 'node:crypto'
import { checkEnvRecipe, type EnvFile } from '../../shared/pm/envRecipe'
import { ENV_LIMITS, MAX_ENVS, readEnvMachine, type EnvCheck } from '../../shared/pm/environment'
import { USER_PATH_SETUP } from './agentAvailability'
import { machineOn, type CoreAdminDeps } from './coreCreate'
import { HerdrError } from './herdr'
import { forgetEnv, tryEnv, type EnvLink } from './pmEnvLink'
import { approvedFiles, envHash, envRecipesView } from './pmEnvTrust'
import { exec } from './pmLaunch'
import type { PmStore } from './pmStore'
import { loadSettings } from './settings'

// install: as it was then. computer: its own id, from the first list. files: the approved copy, dropped once it is gone.
export interface EnvRecord extends EnvCheck { v: 1, project: string, addedAt: number, install: string, computer?: string, files?: EnvFile[], tries?: number }
export interface EnvStrays { computer: string, install: string, machine: string, ids: string[] }
type Deps = Pick<CoreAdminDeps, 'call' | 'machines'> & { store: PmStore }
type Script = 'create' | 'destroy' | 'list'

const LIMIT_S: Record<Script, number> = { create: 600, destroy: 120, list: 120 } // herdr-core ends it and all it started; 600 is its most
const MAX_OUT = 64 * 1024
const HOME_DIR = '.local/state/wherdr-env'
// $1 the environment's id, $2 the check's mark, $3 the script, $4 '1' on the first run and
// 'hand' for the user's own, then NAME=value ("link": the recipe's command and the shell line
// for it, both in base64: herdr-core's way in, which takes no lock); stdin: this script, then a line per file, its
// mode, path and base64. It answers "ran <exit code> <computer>", the script's output and
// "end", its last errors on stderr. The first run makes the folder $d, with the mark and the
// computer's own id: any later one answers "other" without them, on another computer of the
// same name. It keeps this script there too, so that what the user runs by hand goes the same way.
// One script at a time runs for an environment, whoever asked ("busy"): the lock names its
// process, and is stale once that ended, its number now another's, or empty (power cut). destroy leaves `stop`, so
// that a create still on its way never starts.
const RUN_SCRIPT = `umask 077
${USER_PATH_SETUP}
b="$HOME/${HOME_DIR}"; d="$b/$1"; mark=$2; s=$3; how=$4; shift 4
c="$b/computer"
if [ "$how" = 1 ]; then
  mkdir -p "$b" && mkdir "$d" || exit 1
  if [ ! -s "$c" ]; then od -An -N16 -tx1 /dev/urandom | tr -cd 0-9a-f >"$d/new"; ln "$d/new" "$c" 2>/dev/null; rm -f "$d/new"; [ -s "$c" ] || exit 1; fi
fi
h="$(cat "$c" 2>/dev/null)-$({ cat /etc/machine-id 2>/dev/null || ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | grep IOPlatformUUID; } | tr -cd 'A-Za-z0-9-')"
if [ "$how" = 1 ]; then printf '%s\\n' "$mark $h" >"$d/host" || exit 1
elif [ "$(cat "$d/host" 2>/dev/null)" != "$mark $h" ]; then echo other; exit 0; fi
x=-d; printf '' | base64 -d >/dev/null 2>&1 || x=-D
clean() { env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 \${XDG_RUNTIME_DIR:+"XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR"} "$@"; }
if [ "$s" = link ]; then clean sh -c "$(printf %s "$1" | base64 $x) \\"\\$1\\"" sh "$(printf %s "$2" | base64 $x)"; exit; fi
l="$d/lock"; echo $$ >"$l.$$" || exit 1
trap 'rm -f "$l.$$"' EXIT
trap 'exit 1' HUP INT TERM
if ! ln "$l.$$" "$l" 2>/dev/null; then
  p=$(cat "$l" 2>/dev/null)
  if [ -z "$p" ]; then [ -e "$l" ] || { echo busy; exit 0; }
  elif kill -0 "$p" 2>/dev/null; then case $(ps -ww -p "$p" -o args= 2>/dev/null) in ''|*"$mark"*) echo busy; exit 0;; esac; fi
  mv "$l" "$l.old.$$" 2>/dev/null || { echo busy; exit 0; }
  if [ "$(cat "$l.old.$$")" != "$p" ]; then ln "$l.old.$$" "$l"; echo busy; exit 0; fi
  rm -f "$l.old.$$"; ln "$l.$$" "$l" 2>/dev/null || { echo busy; exit 0; }
fi
trap 'rm -f "$l" "$l.$$"' EXIT
case $s in create) [ ! -e "$d/stop" ] || exit 1;; destroy) : >"$d/stop" || exit 1;; esac
r="$d/recipe"; rm -f "$d/code"
if [ "$how" != hand ]; then
rm -rf "$r" && mkdir "$r" || exit 1
read -r c && { [ "$how" != 1 ] || printf %s "$c" | base64 $x >"$d/run"; } || exit 1
while read -r m p c; do
  case $p in */*) mkdir -p "$r/\${p%/*}" || exit 1;; esac
  if [ "$m" = 120000 ]; then ln -s "$(printf %s "$c" | base64 $x)" "$r/$p"
  else printf %s "$c" | base64 $x >"$r/$p"; fi || exit 1
  [ "$m" != 100755 ] || chmod 700 "$r/$p" || exit 1
done
fi
cd "$r" || exit 1
{ { { clean "$@" "./$s" </dev/null; echo $? >"$d/code"; } 2>&1 >&3 3>&- | tail -c 2000 >"$d/err"; } 3>&1 | head -c ${MAX_OUT + 1} >"$d/out"; } || exit 1
if [ "$(wc -c <"$d/out")" -gt ${MAX_OUT} ]; then echo big; else echo "ran $(cat "$d/code") $h"; cat "$d/out"; printf '\\nend\\n'; fi
cat "$d/err" >&2`

const said = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 600)
const markOf = (r: EnvRecord) => `${r.install}-${r.at}` // tells this check's folder there from another's
async function runScript(deps: Deps, r: EnvRecord, s: Script, first = false): Promise<{ text: string, computer: string }> {
  const read = r.files && recipeOf(r.recipe, r.files)
  if (!read || read.errors.length || envHash(r.addedAt, r.recipe, r.files!) !== r.hash || !/^[0-9a-f]{8}$/.test(r.id)) throw new Error('its record is damaged: nothing was run')
  const vars = { INSTALL_ID: r.install, ...(s === 'list' ? {} : { ENV_ID: r.id }),
    ...(s === 'create' ? { ENV_NAME: `env-${r.id}`, TASK_ID: '', ENV_MEMORY_MB: ENV_LIMITS.memory, ENV_CPUS: ENV_LIMITS.cpus, ENV_DISK_GB: ENV_LIMITS.disk } : {}) }
  const input = `${Buffer.from(RUN_SCRIPT).toString('base64')}\n${r.files!.map(f => `${f.mode} ${f.path} ${Buffer.from(f.text!).toString('base64')}\n`).join('')}`
  const out = await exec(deps, machineOn(deps, r.machine).on, RUN_SCRIPT, [r.id, markOf(r), s, first ? '1' : '', ...Object.entries(vars).map(([k, v]) => `WHERDR_${k}=${v}`)], input, LIMIT_S[s])
  if (out.timedOut) throw new Error(`${s} took more than ${LIMIT_S[s] / 60} minutes and was ended`)
  if (out.out === 'busy') throw new Error('one of its scripts is still running there')
  if (out.out === 'other') throw new Error(`this is not the computer that made it, or ~/${HOME_DIR} was removed there`)
  if (out.out === 'big') throw new Error(`${s} printed more than ${MAX_OUT / 1024} KB`)
  const [, code, computer = '', text = ''] = /^ran (\d+) ([\w-]+)\n([^]*)\nend$/.exec(out.out) ?? []
  if (code === undefined) throw new Error(`${s} could not be run: ${out.err.slice(-400) || 'no full answer'}`)
  if (code !== '0') throw new Error(`${s} failed (exit ${code})${out.err ? `: ${out.err.slice(-400)}` : ''}`)
  return { text, computer }
}
const linkOf = (r: EnvRecord): EnvLink => ({ id: r.id, machine: r.machine, run: `~/${HOME_DIR}/${r.id}/run ${r.id} ${markOf(r)}` })
const recipeOf = (name: string, files: EnvFile[]) => checkEnvRecipe(name, files.map(f => ({ ...f, sha: f.path })), new Map(files.map(f => [f.path, f.text!])))
const openEnvs = async (deps: Deps) => (await deps.store.envs()).filter(x => x.state !== 'gone')
// there: its id is listed. strays: the ids no open record of that computer and install names, before or after
// list ran. Its own is one too on the first list: its record has no computer yet. They are kept, over all projects, until a list of the same files, install and computer lacks them.
async function look(deps: Deps, r: EnvRecord, first = false) {
  const before = await openEnvs(deps)
  const { text, computer } = await runScript(deps, r, 'list', first)
  const ids = [...new Set(text.split('\n').map(l => l.trim()).filter(Boolean))]
  if (!ids.every(id => /^[\w.-]{1,80}$/.test(id))) throw new Error('list printed something else than ids, one per line')
  const own = [...before, ...await openEnvs(deps)].filter(x => x.computer === computer && x.install === r.install).map(x => x.id), strays = ids.filter(id => !own.includes(id))
  await deps.store.saveEnvStrays(`${computer} ${r.install} ${r.hash}`, { computer, install: r.install, machine: r.machine, ids: strays })
  return { there: ids.includes(r.id), strays, computer }
}

// What create printed: the way in, and the limits it does not apply.
function madeOf(text: string): { via: string, unlimited: string[] } {
  let o: { via?: unknown, limits?: unknown } | null = null
  try { o = JSON.parse(text) } catch { /* said below */ }
  if (typeof o?.via !== 'string' || !/^[^\p{C}]{1,500}$/u.test(o.via) || !Array.isArray(o.limits)) throw new Error('create did not print one JSON object with via and limits')
  const applied = o.limits
  return { via: o.via, unlimited: Object.keys(ENV_LIMITS).filter(l => !applied.includes(l)) }
}

const active = new Set<string>() // the environments this process is on: one action at a time on each

async function work(deps: Deps, r: EnvRecord) {
  const save = async (change: Partial<EnvRecord>) => { r = { ...r, ...change }; await deps.store.saveEnv(r) }
  // What list shows is on the record at once, whatever comes next; an id that was not there before fails the check.
  const find = async (first = false) => {
    const { there, strays, computer } = await look(deps, r, first), more = first ? [] : strays.filter(id => !r.strays?.includes(id))
    await save({ computer, strays, error: r.error ?? (more.length ? `list shows others that were not there before: ${more.slice(0, 20).join(', ')}` : undefined) })
    return there
  }
  const close = async (change: Partial<EnvRecord> = {}) => {
    await save({ ...change, state: 'gone', endedAt: Date.now(), files: undefined, stuck: undefined, next: undefined })
    try { await exec(deps, machineOn(deps, r.machine).on, `d="$HOME/${HOME_DIR}/$1"; case $(cat "$d/host") in "$2 "*) rm -rf "$d";; esac`, [r.id, markOf(r)]) } catch { /* a few files stay there */ }
  }
  if (r.state === 'checking') {
    if (r.error) return close()
    try {
      if (await find(true)) throw new Error(`list shows ${r.id} before create: nothing was made or removed`)
      const known = new Map((await deps.store.envStrays()).flatMap(s => s.ids.map(id => [`${s.computer} ${s.install} ${id}`, `${id} on ${deps.machines().find(m => m.key === s.machine)?.label ?? 'a removed computer'}`])))
      if (known.size + (await openEnvs(deps)).length > MAX_ENVS) throw new Error(`${MAX_ENVS} environments may exist at once, and these are unknown to this wherdr: ${[...known.values()].slice(0, 20).join(', ')}. Remove them by hand, then check their recipe again`)
    } catch (e) { return close({ error: said(e) }) } // nothing was made
    await save({ state: 'creating' })
    try {
      const { via, unlimited } = madeOf((await runScript(deps, r, 'create')).text)
      if (!await find()) throw new Error('create ended well, but list does not show the environment')
      await save({ unlimited })
      const project = async () => {
        const p = await deps.store.project(r.project)
        if (p?.addedAt !== r.addedAt) throw new Error('its project was removed')
        return p
      }
      await project()
      if (!r.error) await tryEnv(deps, linkOf(r), via, project, save)
      await save({ state: 'destroying' })
    } catch (e) { await save({ state: 'destroying', error: said(e) }) }
  }
  try {
    if (r.state !== 'forgetting') {
      await runScript(deps, r, 'destroy')
      if (await find()) throw new Error(`destroy ended well, but list still shows ${r.id}`)
      await save({ state: 'forgetting', stuck: undefined, next: undefined, tries: undefined }) // proven: its computer is not asked again
    }
    await forgetEnv(deps, linkOf(r)) // once nothing answers there, so that no late link can come
    await close()
  } catch (e) {
    const tries = (r.tries ?? 0) + 1
    await save({ state: r.state === 'forgetting' ? r.state : 'destroying', stuck: said(e), tries, next: Date.now() + Math.min(30_000 * 2 ** (tries - 1), 600_000) })
  }
}
// The caller took the id (`active`). now: envTick's. Its record is read once the id is taken: the action before it has ended, and saved.
async function run(deps: Deps, id: string, now?: number) {
  try {
    const r = (await deps.store.envs()).find(x => x.id === id)
    if (!r || r.state === 'gone' || (now && r.next && r.next > now)) return
    const cut = now && r.state !== 'destroying' && r.state !== 'forgetting'
    await work(deps, cut ? { ...r, state: r.state === 'checking' ? r.state : 'destroying', error: 'wherdr restarted during the check' } : r)
  } catch (e) { console.warn(`[pm] environment ${id}: ${said(e)}`) } // its record stays open: envTick goes on
  finally { active.delete(id) }
}

// The open environments no action is on: cut by a restart, or not removed yet.
export const envTick = async (deps: Deps, now = Date.now()) => { await Promise.all((await openEnvs(deps)).map(x => x.id).filter(id => !active.has(id) && active.add(id)).map(id => run(deps, id, now))) }

// The last check of each recipe of a project.
export async function envChecks(store: PmStore, key: unknown): Promise<EnvCheck[]> {
  const p = await store.project(key)
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  return (await store.envs()).filter(r => r.project === p.key && r.addedAt === p.addedAt)
    .map((r) => {
      const { files: _f, addedAt: _a, project: _p, v: _v, tries: _t, computer: _c, install, ...check } = r
      return { ...check, ...(r.stuck && r.state !== 'forgetting' ? { byHand: `sh ~/${HOME_DIR}/${r.id}/run ${r.id} ${markOf(r)} destroy hand WHERDR_INSTALL_ID=${install} WHERDR_ENV_ID=${r.id}` } : {}) }
    })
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
