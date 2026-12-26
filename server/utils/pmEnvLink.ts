// Makes an environment a temporary machine of herdr-core, tries it (the user's files, a clone of
// the project, the readiness check) and forgets it (pmEnvironment.ts; docs/environments.md). The
// link holds no secret: herdr-core saves and shows it. Files go through a command's input only, and
// never to a machine by its name, which can be renamed or taken: by the command of the link, its ssh
// address in it, once that command reached the script kept with the check's mark.
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { envFolder, type EnvState } from '../../shared/pm/environment'
import type { Project } from '../../shared/pm/project'
import { NotAFolder, inDir } from './anchoredDir'
import { CoreError } from './core'
import { PATH_SETUP, machineOn, type CoreAdminDeps } from './coreCreate'
import { shq } from './fsx'
import { exec } from './pmLaunch'
import { envRefusal, plainly } from './pmReady'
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
// The address an environment clones, without its login: what else could hold one is refused, not shown.
export function cleanOrigin(url: string) {
  const bare = url.replace(/^(https?:\/\/)[^/?#]*@/i, '$1').replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#:@]*):[^/?#]*@/i, '$1@')
  if (!/^([a-z][a-z0-9+.-]*:\/\/([^\s/@:?#]+@)?[^\s/@?#]*(\/[^\s@?#]*)?|([^\s:@/]+@)?[^\s:@/?#]+:(?!\/\/)[^\s@?#]+|\/[^\p{C}?#]*)$/iu.test(bare)) throw new Error('the project\'s origin is missing, or its address holds more than a host and a path (a query, for example): it was not sent')
  return bare
}
// ssh's arguments for a machine's target, `user@host:port` or `ssh://…` as herdr-core saves it: its port apart,
// as ssh takes no IPv6 address in a URL. An IPv6 address has a port in brackets only.
export function sshArgs(target: string) {
  const [, url, user, v6, host, port] = /^(ssh:\/\/)?(?:(.*)@)?(?:\[([^\]@]+)\]|([^:@[\]/]+))(?::(\d+))?\/?$/i.exec(target) ?? []
  if (!(v6 ?? host) || (url && user?.includes('%'))) return [target]
  return [...(port ? ['-p', port] : []), `${user === undefined ? '' : `${user}@`}${v6 ?? host}`]
}

// The command herdr-core runs here, a shell line as its last argument: it goes to the computer that
// made the environment, where the kept script gives it to the recipe's own command. In base64, no shell on the way reads it.
const handed = (l: EnvLink, via: string) => `sh ${l.run} link hand ${base64(via)}`
async function linkCommand(deps: Deps, l: EnvLink, via: string) {
  const { on } = machineOn(deps, l.machine), m = on === undefined ? undefined : (await list(deps)).find(x => x.name === on)
  if (on !== undefined && !m?.target) throw new Error(`${on} is not in herdr-core's list`)
  const reach = !m ? 'sh -c' : m.via ? m.target : `ssh -T -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 ${sshArgs(m.target!).map(shq).join(' ')}`
  return `l() { ${reach} "${handed(l, via)} $(printf %s "$1" | base64 | tr -d '\\n')"; }; l`
}

async function link(deps: Deps, l: EnvLink, via: string) {
  const command = await linkCommand(deps, l, via), name = envName(l.id)
  try { await deps.call('machine.add', { via: command, name, temporary: true }, 60_000); return command }
  catch (e) {
    const why = String((e as Error).message).replaceAll(command, name)
    throw new Error(`could not link it as a machine: ${e instanceof CoreError && e.kind === 'already_added' ? `${why} (its image must not hold herdr-core's state)` : why}`)
  }
}

// A script in the environment, by its link's own command, run here as herdr-core does. That command reached the computer
// that made it, or there would be no link: no name is read again.
async function inside(deps: Deps, command: string, script: string, args: string[] = [], input?: string, timeout?: number) {
  const r = await exec(deps, undefined, `${command} "$1"`, [['sh', '-c', script, 'sh', ...args].map(shq).join(' ')], input, timeout)
  if (r.out === 'other') throw new Error('the computer that made it no longer answers there')
  return r
}

// By its command, never by its name: another machine of that name stays. Nothing to forget: well.
export async function forgetEnv(deps: Deps, l: EnvLink) {
  for (const m of (await list(deps)).filter(m => m.via && m.target?.includes(`"sh ${l.run} link `))) await deps.call('machine.rm', { machine: m.name }, 15_000)
}

// What the user put in the project's folder for its environments: a file's path there is its path in the home.
// No link is followed, from env-files down, also when a folder is replaced meanwhile (inDir).
export async function userFiles(root: string, folder: string) {
  const files: { name: string, data: Buffer }[] = []
  let size = 0
  const read = async (at: string, under: string) => {
    for (const f of await fs.readdir(at, { withFileTypes: true })) {
      const name = under + f.name, bad = () => new Error(`your file ${name} is not a plain file: nothing was sent`)
      if (/\p{C}/u.test(f.name)) throw bad()
      if (f.isDirectory()) { await inDir(`${at}/${f.name}`, d => read(d, `${name}/`)); continue }
      if (!f.isFile()) throw bad()
      const file = await fs.open(`${at}/${f.name}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((e) => { throw e.code === 'ELOOP' ? bad() : e })
      try {
        const s = await file.stat()
        if (!s.isFile()) throw bad()
        size += s.size
        if (files.length >= MAX_SENT_FILES || size > MAX_SENT) throw new Error(`your files are more than ${MAX_SENT_FILES}, or larger than ${MAX_SENT / 1024 / 1024} MB: nothing was sent`)
        files.push({ name, data: await file.readFile() })
      } finally { await file.close() }
    }
  }
  try { await inDir(root, at => inDir(`${at}/${folder}`, d => read(d, ''))) }
  catch (e) { throw e instanceof NotAFolder ? new Error(`${path.basename(e.message)} is not a plain folder: nothing was sent`) : e }
  return files.sort((a, b) => (a.name < b.name ? -1 : 1))
}
const SEND_SCRIPT = `umask 077
x=-d; printf '' | base64 -d >/dev/null 2>&1 || x=-D
while read -r p c; do
  f="$HOME/$(printf %s "$p" | base64 $x)"
  mkdir -p "$(dirname "$f")" && rm -f "$f" && printf %s "$c" | base64 $x >"$f" || exit 1
done`
const CLONE_SCRIPT = `${PATH_SETUP}
export GIT_TERMINAL_PROMPT=0 GIT_ALLOW_PROTOCOL=file:git:http:https:ssh LC_ALL=C
git clone -q -- "$1" "$HOME/repo" && git -C "$HOME/repo" config wherdr.environment "$2" && printf %s "$HOME/repo"`

// Throws what failed. project: read again at each step, throws once it was removed (its key may be another's
// since). save: the record's, so that the card shows each step.
export async function tryEnv(deps: Deps, l: EnvLink, via: string, project: () => Promise<Project>, save: (change: { state: EnvState, sent?: string[] }) => Promise<void>) {
  await save({ state: 'linking' })
  const command = await link(deps, l, via)
  const folder = envFolder(await project()), files = await userFiles(deps.store.files.envFiles, folder)
  await project()
  await save({ state: 'cloning', sent: files.map(f => f.name) })
  if (files.length && (await inside(deps, command, SEND_SCRIPT, [], files.map(f => `${base64(f.name)} ${base64(f.data)}\n`).join(''))).code !== 0) throw new Error('could not write your files in it')
  const p = await project()
  const origin = cleanOrigin((await exec(deps, machineOn(deps, p.machine).on, 'git -C "$1" -c core.fsmonitor=false config --get remote.origin.url', [p.path])).out)
  await project()
  const clone = await inside(deps, command, CLONE_SCRIPT, [origin, l.id], undefined, CLONE_S)
  if (clone.code !== 0) throw new Error(`made and linked, only the clone is missing: ${origin}: ${clone.timedOut ? `more than ${CLONE_S / 60} minutes` : plainly(clone.err)}. A private repository needs a login in projects/env-files/${folder}`)
  // herdr-core's own way in leads here too: it carries nothing but this question.
  if ((await exec(deps, envName(l.id), 'git -C "$HOME/repo" config --get wherdr.environment', [])).out !== l.id) throw new Error('its machine in herdr-core does not lead to it')
  const template = await deps.store.workflow(p.key)
  await project()
  await save({ state: 'testing' })
  const refused = await envRefusal((script, args, timeout) => inside(deps, command, script, args, undefined, timeout), p, template, clone.out)
  if (refused) throw new Error(`not ready for this project: ${refused}`)
}
