// What each started task touches (shared/pm/files.ts), read from its worktree:
// the paths its worker declared in its files marker, and the files it changed.
// With a recorded start (branch.<b>.wherdrstart) these are the task's own commits
// (start..HEAD on its first parent, merges left out, so what a merge of staging or the
// base brought in is never counted) plus uncommitted and new files. Without one, the
// files changed since its fork from its base as of now:
// origin's base, fetched now (the task's base, else its workflow's PR base, else
// origin's default branch when neither names one,
// asked of origin when origin/HEAD is unset), else the local one when origin has
// no such branch or there is no origin, else where its branch started. When
// origin cannot be reached, nothing is read (exit 1): a stale origin/<base>, a
// local base behind origin or that start would count origin's changes as the task's.
// Then the to-do tasks that wait behind one of them start once it no longer touches
// their files (it is done or only waits for its merge, or its files moved on).
import { beyond, fileConflict, parseFiles } from '../../shared/pm/files'
import { runFiles } from '../../shared/pm/advance'
import { startBase, type Task } from '../../shared/pm/run'
import { attemptRuns, taskWorker } from '../../shared/pm/attempts'
import type { Template } from '../../shared/pm/workflow'
import { HerdrError } from './herdr'
import { RoomTaken, exec, filesNow, noteWorkflowBase, runOn, startTask, type PmLaunchDeps } from './pmLaunch'
import { goesTo, holdStart, placeFor } from './pmPlace'
import { attemptsOn, forgetMemory, placesTaken } from './pmMemory'

const SEP = '--wherdr-files--'
export const FILES_SCRIPT = `wt=$1 b=$2 base=$4
cat "$3" 2>/dev/null; echo; echo "${SEP}"
st=$(git -C "$wt" config "branch.$b.wherdrstart" 2>/dev/null)
s=
if git -C "$wt" remote get-url origin >/dev/null 2>&1; then
  [ -n "$base" ] || base=$(git -C "$wt" symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')
  [ -n "$base" ] || base=$(git -C "$wt" ls-remote --symref origin HEAD 2>/dev/null | awk '$1 == "ref:" && $3 == "HEAD" { sub("^refs/heads/", "", $2); print $2; exit }')
  [ -n "$base" ] || exit 1
  if git -C "$wt" fetch -q origin "$base" 2>/dev/null; then s=$(git -C "$wt" merge-base HEAD "origin/$base" 2>/dev/null)
  else r=0; git -C "$wt" ls-remote -q --exit-code origin "refs/heads/$base" >/dev/null 2>&1 || r=$?; [ "$r" = 2 ] || exit 1; fi
fi
[ -n "$s" ] || [ -z "$base" ] || s=$(git -C "$wt" merge-base HEAD "$base" 2>/dev/null)
if [ -n "$st" ]; then
  # The task's own commits: its first-parent line from its start (or from the base it fast-forwarded to), merges left out.
  if [ -n "$s" ] && git -C "$wt" merge-base --is-ancestor "$st" "$s" 2>/dev/null; then st=$s; fi
  git -C "$wt" log --first-parent --no-merges --name-only --format= "$st..HEAD" 2>/dev/null; git -C "$wt" diff --name-only HEAD 2>/dev/null
  git -C "$wt" ls-files --others --exclude-standard 2>/dev/null; exit 0
fi
[ -n "$s" ] || exit 0
git -C "$wt" diff --name-only "$s" 2>/dev/null; git -C "$wt" ls-files --others --exclude-standard 2>/dev/null`

// The separator is a line of its own; the output may come trimmed, with nothing after it.
export function parseFilesRead(out: string): { files: string[], changed: string[] } {
  const at = new RegExp(`^${SEP}$`, 'm').exec(out)
  const marker = at ? out.slice(0, at.index) : out, diff = at ? out.slice(at.index + SEP.length) : ''
  const paths = (s: string) => parseFiles(s).filter(f => f !== SEP)
  return { files: paths(marker), changed: paths(diff) }
}

const READ_EVERY_MS = 5 * 60_000
const readAt = new Map<string, number>() // task → when its worktree was last read
const same = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((x, i) => x === b[i])

// Each started task not done, every 5 minutes. A marker left empty keeps the
// paths the task had (the coordinator's). New changes beyond them go to its log.
export async function syncFiles(deps: PmLaunchDeps, now = Date.now()) {
  const { store } = deps
  const runs = await store.runs()
  const projects = await store.projects(), workflows = new Map<string, Promise<Template | null>>()
  const workflow = (key: string) => workflows.get(key) ?? workflows.set(key, store.workflow(key).catch(() => null)).get(key)!
  for (const task of await store.tasks()) {
    if (!task.step?.started || task.step.done || now - (readAt.get(task.id) ?? 0) < READ_EVERY_MS) continue
    const worker = taskWorker(runs, task), mine = task.attempts ? attemptRuns(runs, task) : worker ? [worker] : []
    if (!mine.length) continue
    readAt.set(task.id, now)
    // A task started with no base (none set then): its workflow's PR base, as a new start would take.
    let base = task.base
    if (!base) {
      const b = startBase(await workflow(task.project), { ...task, base: '' }, projects.find(p => p.key === task.project))
      if (b.fromWorkflow) await noteWorkflowBase(store, task.project, b.base!).catch(() => {})
      base = b.base
    }
    const reads = await Promise.all(mine.map(async (run) => {
      const r = await exec(deps, runOn(deps, run), FILES_SCRIPT, [run.worktree, run.branch, runFiles(run.instructions).files, base ?? '']).catch(() => null)
      return r?.code === 0 ? parseFilesRead(r.out) : undefined
    }).map(r => r.catch(() => undefined)))
    const read = reads.filter(r => !!r)
    if (!read.length) continue
    // Its attempts' files together; one not read, or that declared none, keeps those the task had.
    const all = (lists: string[][], kept: boolean, had: string[] = []) => [...new Set([...(kept ? had : []), ...lists.flat()])]
    const declared = read.map(r => r.files), files = declared.some(f => f.length) ? all(declared, mine.length > 1 && (read.length < mine.length || declared.some(f => !f.length)), task.files) : task.files
    const changed = all(read.map(r => r.changed), read.length < mine.length, task.changed)
    if (same(files, task.files) && same(changed, task.changed)) continue
    const was = beyond(task), added = beyond({ files, changed }).filter(f => !was.includes(f))
    // On the task as it is now: a stop, or anything else written while git was read, stays.
    await store.updateTask(task.id, x => (x.step?.done ? null : { ...x, files, changed }), added.length ? { by: 'engine', text: `changed files beyond the declared ones: ${added.slice(0, 5).join(', ')}${added.length > 5 ? '…' : ''}` } : undefined)
  }
}

// Why a task that waited behind `id` for its files waits no more.
export function releaseReason(id: string, tasks: Task[], merging: (t: Task) => boolean): string {
  const t = tasks.find(x => x.id === id)
  if (!t) return `${id} is gone`
  if (t.step?.done) return `${id} is done`
  if (!t.step?.started) return `${id} is not started`
  if (merging(t)) return `${id} is at merge`
  return `${id} no longer changes these files`
}

// To-do tasks that wait behind another for their files: once it no longer
// touches them, they wait no more. A chained or held task then starts by its
// own rule (startChained, startHeld); any other starts now, one per project and tick.
export async function startFileWaits(deps: PmLaunchDeps) {
  const { store } = deps
  const started: string[] = [], projects = new Set<string>()
  for (const t of (await store.tasks()).filter(x => x.sameFiles && x.state === 'todo')) {
    const { tasks, merging } = await filesNow(store)
    const c = fileConflict(t, tasks, merging)
    if (c?.task === t.sameFiles) continue
    if (c) { await store.logTask({ ...t, sameFiles: c.task }, 'engine', `waits for ${c.task}: same files (${c.files.join(', ')})`); continue }
    const own = !t.after && !t.held
    if (own && projects.has(t.project)) continue
    const free = await store.logTask({ ...t, sameFiles: undefined }, 'engine', `no longer waits for ${t.sameFiles}: ${releaseReason(t.sameFiles!, tasks, merging)}`)
    if (!own) continue
    projects.add(free.project)
    // Already starting from elsewhere (busy): that start goes on.
    // Any other failure is saved: no longer behind the files, it would stay to do with nothing to start it.
    const r = await (async () => {
      const room = placesTaken.attempts, placed = await placeFor(deps, free)
      // It goes past ordinary room, as before, but never past a place an attempt has: startHeld starts it then.
      const retry = 'machine' in placed ? undefined : placed.waitFor ?? (placed.best !== undefined && await attemptsOn(store, placed.best) ? placed.best : undefined)
      const wait = async (hold: string, retry: string) => { await holdStart(store, free, 'engine', hold, { retry }); return null }
      if ('hold' in placed && retry !== undefined) return wait(placed.hold, retry)
      const { on } = goesTo(placed as Exclude<typeof placed, { waitFor: string }>)
      if (on !== undefined) forgetMemory(on)
      return startTask(deps, free.id, { on, room }).catch((e) => { if (e instanceof RoomTaken) return wait(e.message, on ?? ''); throw e })
    })().catch((e: Error) => e instanceof HerdrError && e.code === 'busy' ? null : store.saveTask({ ...free, state: 'waiting', waiting: e.message }))
    if (!r) continue
    await store.logTask((await store.task(free.id))!, 'engine', r.state === 'working' ? 'started: its files are free' : `could not start: ${r.waiting ?? r.held ?? ''}`)
    started.push(free.id)
  }
  return started
}
