// Is a machine other than the project's own ready to take its task? Run before
// a task's first start there (shared/pm/ready.ts): the start is refused with
// each failed check. A machine found ready is trusted for 10 minutes; any
// result is kept for the board's "Start on…" menu.
import { HerdrError } from './herdr'
import { shq } from './fsx'
import { PATH_SETUP, homeOf, machineOn } from './coreCreate'
import { exec, wherdrBase, type PmLaunchDeps } from './pmLaunch'
import { READY_SCRIPT, readyCut, readyName, readyOf, readyRefusal, type Readiness } from '../../shared/pm/ready'
import { prefOf, reviewerPlan, shotStep, taskBase, taskPlan, workerPlan, type Task } from '../../shared/pm/run'
import { namedAgents } from './settings'
import { cloneOn, type Project } from '../../shared/pm/project'
import type { Template } from '../../shared/pm/workflow'
import { pmDir } from './pmHome'

const FRESH_MS = 10 * 60_000
const last = new Map<string, Readiness & { refused?: string }>() // project|machine|visual|relay → its last check

// What a task's check depends on besides the project and the machine.
const needsRelay = (t: Template | null, task: Pick<Task, 'type' | 'prefs'> | undefined) => !!t && !!task && prefOf(t, task, 'browser') === 'relay'
const keyOf = (project: string, machine: string, visual: boolean, relay: boolean) => `${project}|${machine}|${visual ? 1 : 0}|${relay ? 1 : 0}`

function cachedCheck(project: string, t: Template | null, task: Task, machine: string) {
  const seen = last.get(keyOf(project, machine, !!t && !!shotStep(t, task.type), needsRelay(t, task)))
  return seen && Date.now() - seen.at < FRESH_MS ? seen : undefined
}

// A read-only task check for the Machines view; undefined is unverified.
export function cachedReadiness(project: string, t: Template | null, task: Task, machine: string) {
  const seen = cachedCheck(project, t, task, machine)
  return seen && (seen.refused ?? '')
}

// The last check's failure, for the board ('' ready, undefined never checked).
export const lastReadiness = (project: string, machine: string) => {
  const r = [0, 1].flatMap(v => [0, 1].map(x => last.get(`${project}|${machine}|${v}|${x}`))).find(Boolean)
  return r && (r.refused ?? '')
}

// Runs READY_SCRIPT for a task of the project (none: a task of its workflow's
// first type, without the visual checks). wherdr: its address, for a visual task.
type Run = (script: string, args: string[], timeout: number) => ReturnType<typeof exec>
async function probe(run: Run, p: Project, t: Template | null, task: Task | undefined, clone: string, origin: string | undefined, wherdr = '') {
  const visual = !!task && !!t && !!shotStep(t, task.type)
  const type = task?.type ?? Object.keys(t?.taskTypes ?? {})[0]
  const as = task ?? (type ? { type } as Task : undefined)
  const named = await namedAgents()
  const programs = t && as ? [...new Set([workerPlan(t, as, named), reviewerPlan(t, as, undefined, named)].flatMap(x => ('program' in x ? [x.program] : [])))] : []
  const gh = !!t && !!as && taskPlan(t, as, p).some(s => s.action?.kind.startsWith('github.'))
  const base = as ? taskBase(as, p) ?? '' : p.base ?? ''
  const reach = visual ? wherdr : '', relay = needsRelay(t, task)
  const args = [clone, base, reach, gh ? '1' : '0', visual ? '1' : '0', relay ? '1' : '0', ...programs]
  const need = ['clone', 'fetch', 'push', ...(gh ? ['gh'] : []), ...(relay ? ['relay'] : []), ...programs.map(x => `agent:${x}`), 'pm', 'disk', ...(reach ? ['reach'] : []), ...(visual ? ['browsers'] : [])]
  const r = await run(`${PATH_SETUP}\nWHERDR_PM_DIR=${shq(pmDir())}\n${READY_SCRIPT}`, args, 90).catch(() => ({ code: null, out: '' }))
  const ready = readyOf(r.out, origin), cut = ready.items.length ? readyCut(r, need) : undefined
  return { ...ready, cut: cut && `the check is not complete (${cut})` }
}

// What a program said in an environment, in words of our own: its text can hold a login (an address rewritten by the user's .gitconfig).
const SAYS: [RegExp, string][] = [
  [/could not read (username|password)|terminal prompts disabled/i, 'it asks for a login'],
  [/permission denied|authentication failed|access denied|marked as read only|\b40[13]\b/i, 'the login was refused'],
  [/host key verification failed/i, 'its host is not in .ssh/known_hosts'],
  [/cannot run ssh|ssh: not found/i, 'ssh is not installed there'],
  [/could not resolve|failed to connect|could not connect|unable to connect|connection (refused|timed out)/i, 'it cannot be reached'],
  [/not found|does not exist|not appear to be a git repository/i, 'it was not found'],
  [/could not read from remote|and the repository exists/i, 'it has no login that works there, or it was not found'], // git's last lines, whatever the cause
]
export const plainly = (said: string) => SAYS.find(([re]) => re.test(said))?.[1] ?? 'it failed'

// Why a project's environment, just made and cloned (pmEnvLink.ts), is not ready. Nothing is kept: it goes at once.
export async function envRefusal(run: Run, p: Project, t: Template | null, clone: string) {
  const { cut, ...ready } = await probe(run, p, t, undefined, clone, undefined)
  if (!ready.items.length) return readyRefusal(ready)
  const failed = ready.items.filter(i => !i.ok).map(i => `${readyName(i.id)}: ${i.id === 'disk' || i.id.startsWith('agent:') ? i.detail : plainly(i.detail)}`)
  return [...failed, ...(cut ? [cut] : [])].join('; ') || undefined
}

// A machine's check: its result is kept.
async function runCheck(deps: PmLaunchDeps, p: Project, t: Template | null, task: Task | undefined, machine: string, clone: string) {
  const on = machineOn(deps, machine).on
  const origin = await exec(deps, machineOn(deps, p.machine).on, 'git -C "$1" remote get-url origin', [p.path]).catch(() => ({ out: '' }))
  const { cut, ...ready } = await probe((script, args, timeout) => exec(deps, on, script, args, undefined, timeout), p, t, task, clone, origin.out.trim(), wherdrBase(machine, deps.origin))
  const refused = [readyRefusal(ready), cut].filter(Boolean).join('; '), result = { ...ready, ...(refused ? { refused } : {}) }
  last.set(keyOf(p.key, machine, !!task && !!t && !!shotStep(t, task.type), needsRelay(t, task)), result)
  return result
}

// Throws 'refused' when the machine cannot take the task: what fails there. now: never from the cache.
export async function ensureReady(deps: PmLaunchDeps, p: Project, t: Template, task: Task, machine: string, clone: string, now = false) {
  const seen = now ? undefined : cachedCheck(p.key, t, task, machine)
  if (seen && !seen.refused) return
  const { refused } = await runCheck(deps, p, t, task, machine, clone)
  if (refused) throw new HerdrError('refused', `${machineOn(deps, machine).m.label} is not ready for this project: ${refused}`)
}

// For placement: why the machine cannot take the task ('' ready). Any result
// is trusted for 10 minutes, so a machine that fails is not checked every tick.
export async function readiness(deps: PmLaunchDeps, p: Project, t: Template | null, task: Task, machine: string): Promise<string> {
  const seen = cachedReadiness(p.key, t, task, machine)
  if (seen !== undefined) return seen
  const clone = cloneOn(p, machine, await homeOf(deps, machineOn(deps, machine).on))
  if (!clone) return 'no clone path'
  return (await runCheck(deps, p, t, task, machine, clone)).refused ?? ''
}

// An allowed machine's check for the project (its sheet, after adding it):
// each check's result, and refused when one fails.
export async function checkMachine(deps: PmLaunchDeps, key: unknown, machine: unknown) {
  const p = await deps.store.project(key)
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  const m = String(machine ?? '')
  const { on } = machineOn(deps, m)
  const clone = cloneOn(p, m, await homeOf(deps, on))
  if (!clone) throw new HerdrError('bad_input', 'This machine is not allowed for the project, or has no clone path')
  return runCheck(deps, p, await deps.store.workflow(p.key), undefined, m, clone)
}
