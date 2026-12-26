// Makes an environment a temporary machine of herdr-core, tries it (the user's files, a clone of
// the project, the readiness check) and forgets it (pmEnvironment.ts; docs/environments.md). The
// link holds no secret: herdr-core saves and shows it. Files go through a command's input only.
import fs from 'node:fs/promises'
import path from 'node:path'
import type { EnvState } from '../../shared/pm/environment'
import type { Project } from '../../shared/pm/project'
import { CoreError } from './core'
import { PATH_SETUP, machineOn, type CoreAdminDeps } from './coreCreate'
import { shq } from './fsx'
import { exec } from './pmLaunch'
import { envReady } from './pmReady'
import type { PmStore } from './pmStore'

type Deps = Pick<CoreAdminDeps, 'call' | 'machines'> & { store: PmStore }
interface Listed { name: string, target?: string, via?: boolean }
// run: the script kept on the computer that made it, with the environment's id and the check's mark.
export interface EnvLink { id: string, machine: string, run: string }

const MAX_SENT = 1024 * 1024, MAX_SENT_FILES = 50
const CLONE_S = 600
const base64 = (s: string | Buffer) => Buffer.from(s).toString('base64')
const list = async (deps: Deps) => (await deps.call<{ machines: Listed[] }>('machine.list', {}, 8000)).machines
export const envName = (id: string) => `env-${id}` // 12 characters: a machine's key takes 16 at most (MACHINE_KEY_RE)
// A login in an address stays out of the arguments, the record and the log.
const noLogin = (url: string) => url.replace(/^(https?:\/\/)[^/]*@/i, '$1').replace(/^([a-z+]+:\/\/[^/:@]*):[^/]*@/i, '$1@')
const masked = (s: string) => s.replace(/:\/\/[^\s/]*@/g, '://…@').slice(-400)

// The command herdr-core runs here, a shell line as its last argument: it goes to the computer that
// made the environment, where the kept script gives it to the recipe's own command. In base64, no shell on the way reads it.
async function linkCommand(deps: Deps, l: EnvLink, via: string) {
  const { on } = machineOn(deps, l.machine), m = on === undefined ? undefined : (await list(deps)).find(x => x.name === on)
  if (on !== undefined && !m?.target) throw new Error(`${on} is not in herdr-core's list`)
  const reach = !m ? 'sh -c' : m.via ? m.target : `ssh -T -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 ${shq(m.target!)}`
  return `l() { ${reach} "sh ${l.run} link hand ${base64(via)} $(printf %s "$1" | base64 | tr -d '\\n')"; }; l`
}

async function link(deps: Deps, l: EnvLink, via: string) {
  const command = await linkCommand(deps, l, via), name = envName(l.id)
  try { await deps.call('machine.add', { via: command, name, temporary: true }, 60_000) }
  catch (e) {
    const why = String((e as Error).message).replaceAll(command, name)
    throw new Error(`could not link it as a machine: ${e instanceof CoreError && e.kind === 'already_added' ? `${why} (its image must not hold herdr-core's state)` : why}`)
  }
}

// By its command, never by its name: another machine of that name stays. Nothing to forget: well.
export async function forgetEnv(deps: Deps, l: EnvLink) {
  for (const m of (await list(deps)).filter(m => m.via && m.target?.includes(`"sh ${l.run} link `))) await deps.call('machine.rm', { machine: m.name }, 15_000)
}

// What the user put in the project's folder for its environments: a file's path there is its path in the home.
async function userFiles(dir: string) {
  const found = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch((e) => { if (e.code === 'ENOENT') return []; throw e })
  const files = found.filter(f => !f.isDirectory()).map(f => ({ plain: f.isFile(), at: path.join(f.parentPath, f.name) })).map(f => ({ ...f, name: path.relative(dir, f.at) })).sort((a, b) => (a.name < b.name ? -1 : 1))
  const bad = files.find(f => !f.plain || /\p{C}/u.test(f.name))
  if (bad) throw new Error(`your file ${bad.name} is not a plain file: nothing was sent`)
  const sizes = await Promise.all(files.map(async f => (await fs.stat(f.at)).size))
  if (files.length > MAX_SENT_FILES || sizes.reduce((a, b) => a + b, 0) > MAX_SENT) throw new Error(`your files are more than ${MAX_SENT_FILES}, or larger than ${MAX_SENT / 1024 / 1024} MB: nothing was sent`)
  return Promise.all(files.map(async f => ({ name: f.name, data: await fs.readFile(f.at) })))
}
const SEND_SCRIPT = `umask 077
x=-d; printf '' | base64 -d >/dev/null 2>&1 || x=-D
while read -r p c; do
  f="$HOME/$(printf %s "$p" | base64 $x)"
  mkdir -p "$(dirname "$f")" && rm -f "$f" && printf %s "$c" | base64 $x >"$f" || exit 1
done`
const CLONE_SCRIPT = `${PATH_SETUP}
export GIT_TERMINAL_PROMPT=0 GIT_ALLOW_PROTOCOL=file:git:http:https:ssh LC_ALL=C
git clone -q -- "$1" "$HOME/repo" && printf %s "$HOME/repo"`

// Throws what failed. save: the record's, so that the card shows each step.
export async function tryEnv(deps: Deps, l: EnvLink, via: string, p: Project, save: (change: { state: EnvState, sent?: string[] }) => Promise<void>) {
  const on = envName(l.id)
  await save({ state: 'linking' })
  await link(deps, l, via)
  const files = await userFiles(path.join(deps.store.files.envFiles, p.key))
  await save({ state: 'cloning', sent: files.map(f => f.name) })
  if (files.length && (await exec(deps, on, SEND_SCRIPT, [], files.map(f => `${base64(f.name)} ${base64(f.data)}\n`).join(''))).code !== 0) throw new Error('could not write your files in it')
  const origin = noLogin((await exec(deps, machineOn(deps, p.machine).on, 'git -C "$1" -c core.fsmonitor=false config --get remote.origin.url', [p.path])).out)
  const clone = await exec(deps, on, CLONE_SCRIPT, [origin], undefined, CLONE_S)
  if (clone.code !== 0) throw new Error(`made and linked, only the clone is missing: ${origin}: ${clone.timedOut ? `more than ${CLONE_S / 60} minutes` : masked(clone.err).trim() || 'no answer'}. A private repository needs a login in projects/env-files/${p.key}`)
  await save({ state: 'testing' })
  const { refused } = await envReady(deps, p, await deps.store.workflow(p.key), on, clone.out, origin)
  if (refused) throw new Error(`not ready for this project: ${masked(refused)}`)
}
