// After an agent's turn, every minute before the mechanical moves: a run's
// "done" label becomes the step engine's event; the worker or reviewer that
// holds the current step gets its text once (the reviewer is started for its
// first round); an engine action the task entered starts (outside the tick); a done task's agents
// stop. All of it is read again from the task's state, so a restart loses
// nothing (shared/pm/advance.ts holds the rules).
import { namedAgents } from './settings'
import { agentsMissing } from '../../shared/pm/namedAgents'
import { randomUUID } from 'node:crypto'
import { DONE_CMD, READ_SEP, appendLine, dueText, parseRead, reviewFile, runFiles, runsNow, signalEvent, signalKept, type SignalRead } from '../../shared/pm/advance'
import { landed, onEvent, type PlannedStep } from '../../shared/pm/steps'
import { followedBranch } from '../../shared/pm/branchName'
import { taskRun, taskWorker } from '../../shared/pm/attempts'
import { LABEL, agentEnv, agentLine, correctionRound, duplicateAgents, prefOf, programName, quotaOut, reviewerPlan, runLabels, startBase, taskPlan, tmpDirs, type LabelledTerminal, type Run, type Task } from '../../shared/pm/run'
import { accountOut } from '../../shared/pm/pace'
import { codexError } from '../../shared/codexError'
import { codexLimitReset } from './quotas'
import type { Quotas } from '../../shared/types'
import { reviewAccount, reviewCap, reviewTurn, reviewerOut, runningReviews } from '../../shared/pm/reviewQueue'
import { policyIn, readPolicies } from './pacingPolicies'
import { showIds } from '../../shared/pm/projectKey'
import { launchFailure } from './coreCreate'
import { WRITE_SCRIPT, agentBusy, contextFolders, exec, holdHandoff, linkSkills, mustStop, oneStart, prepareTmp, runOn, settleStopped, startTask, taskAgentLine, unconfirmed, workspaceFiles, type PmLaunchDeps } from './pmLaunch'
import { shortTmp } from './pmHome'
import { contextSection } from '../../shared/pm/context'
import { HerdrError } from './herdr'
import { startAction } from './pmBoard'
import { cleanTask } from './pmCleanup'
import { tickPlanFile } from './pmPlan'
import { readLeakCheck } from './pmVisibility'
import { isPublic, leakText, scanDiff } from '../../shared/pm/visibility'
import type { Project } from '../../shared/pm/project'
import { agentBack, retriesAction, tracksDelivery, wasReleased } from '../../shared/pm/release'
import { reviveWorker } from './pmRelease'
import { readAccounts, recordGone, type CoreList } from './pmIncidents'
import type { Incident } from '../../shared/pm/incident'
import { interruptTask } from './pmRecovery'
import { killTerminal } from './pmProcs'
import { noteTaskError } from './pmSentinel'
import { loginRestartText } from '../../shared/pm/recovery'
import { isBlockedOn } from '../../shared/pm/park'
import { isReadHold } from '../../shared/pm/sentinel'
import { isNoChange, noChangeCmd, noChangeText, parseNoChange, skippedByNoChange, type NoChangeClaim } from '../../shared/pm/noChange'
import { isNeedsHuman } from '../../shared/pm/needsHuman'
import { needsHumanReport } from './pmNeedsHuman'
import { blockedOn } from './pmPark'
import { holdStart, throttleFor } from './pmPlace'
import { forgetMemory } from './pmMemory'
import { throttleOf } from '../../shared/pm/throttle'

// The task's commit, its diff size since the branch started, the worker's note, the verdict file,
// its branch, then its own commits (no merges) and files per line count since its fork from the base ($5), the report file before this round, then the uncommitted changes.
// $7 is the separator, drawn at random for each read (newSeparator): no file's content can contain it.
export const SIGNAL_READ_SCRIPT = `wt=$1 b=$2 base=$5 sep=$7
git -C "$wt" rev-parse -q --verify HEAD; echo "$sep"
s=$(git -C "$wt" config "branch.$b.wherdrstart")
git -C "$wt" diff --numstat \${s:+"$s"} HEAD 2>/dev/null | awk '{n+=$1+$2} END {print n+0}'; echo "$sep"
cat "$3" 2>/dev/null; echo; echo "$sep"
cat "$4" 2>/dev/null; echo; echo "$sep"
git -C "$wt" symbolic-ref -q --short HEAD; echo "$sep"
m=
[ -n "$base" ] && { m=$(git -C "$wt" merge-base HEAD "origin/$base" 2>/dev/null) || m=$(git -C "$wt" merge-base HEAD "$base" 2>/dev/null); }
[ -n "$m" ] || m=$s
git -C "$wt" log --no-merges --format='%at %s' \${m:+"$m..HEAD"} 2>/dev/null | cksum; echo "$sep"
git -C "$wt" diff --numstat \${m:+"$m"} HEAD 2>/dev/null; echo "$sep"
cat "$6" 2>/dev/null; echo; echo "$sep"
git -C "$wt" status --porcelain --untracked-files=no 2>/dev/null; :`
// The commits the worker's branch has over its base ($3): its worktree's HEAD, the task's branch ($2) and the one a report would follow ($4),
// here and on origin as it is now, less one base: origin's $3 (none set: its default branch); the local $3 when origin has none;
// with no origin and no base, the branch's start. Fails when origin cannot be read or no base is known.
export const AHEAD_SCRIPT = `cd "$1" || exit 1
export GIT_TERMINAL_PROMPT=0
ref() { git rev-parse -q --verify "$1^{commit}"; }
tips=$(for b in "$2" "$4"; do [ -z "$b" ] || ref "refs/heads/$b"; done)
base=
if git remote get-url origin >/dev/null 2>&1; then
  seen=$(git ls-remote origin HEAD "refs/heads/$3" "refs/heads/$2" "refs/heads/$4" 2>/dev/null) || exit 1
  at() { printf '%s\\n' "$seen" | awk -v r="$1" '$2 == r { print $1; exit }'; }
  if [ -n "$3" ]; then base=$(at "refs/heads/$3"); else base=$(at HEAD); fi
  tips="$tips $(at "refs/heads/$2") $(at "refs/heads/$4")"
  for c in $base $tips; do git cat-file -e "$c^{commit}" 2>/dev/null || git fetch -q origin "$c" 2>/dev/null || exit 1; done
elif [ -z "$3" ]; then base=$(git config "branch.$2.wherdrstart"); fi
[ -n "$base" ] || [ -z "$3" ] || base=$(ref "refs/heads/$3")
[ -n "$base" ] || exit 1
git rev-list --count HEAD $tips --not $base`
// The task moves to the branch its worker pushed: its start point (and takeover tip) goes with it.
const FOLLOW_SCRIPT = `for k in wherdrstart wherdrtaken; do s=$(git -C "$1" config "branch.$2.$k") && git -C "$1" config "branch.$3.$k" "$s"; done; exit 0`

type Ctx = { task: Task, p: Project, on: string | undefined, plan: PlannedStep[], t: NonNullable<Awaited<ReturnType<PmLaunchDeps['store']['template']>>> }

async function context(deps: PmLaunchDeps, id: string): Promise<Ctx | null> {
  const { task, p, t } = await deps.store.taskWorkflow(id)
  if (!task?.step?.started || !p || !t) return null
  // The worker's machine (its reviewer runs there too); no worker yet: the project's.
  const worker = taskWorker(await deps.store.runs(), task)
  let on: string | undefined
  try { on = runOn(deps, worker ?? p) } catch { return null }
  return { task, p, on, t, plan: taskPlan(t, task, p) }
}

const clearSignal = (deps: PmLaunchDeps, terminal: string, strict = false) =>
  deps.call('terminal.label', { terminal, labels: { [LABEL.report]: '' } }, 8000).catch(e => { if (strict) throw e })
// Reviewer accounts a Codex reviewer's screen showed out ("You've hit your usage
// limit"), until the reset its message gives: the quota reading has no numbers
// then (rate_limits primary and secondary null) and cannot tell.
const screenOut = new Map<string, number>()
export const SCREEN_OUT = screenOut

// A Codex screen ending on its usage-limit message: until when the account is out (an hour when it gives no time).
export function codexLimitHit(screen: string, now: number): number | undefined {
  const e = codexError(screen)
  return e && /usage limit/i.test(e) ? codexLimitReset(e, now) ?? now + 3_600_000 : undefined
}

// Why an account is out by what its reviewer's screen said, until its reset.
function outOnScreen(q: Quotas | null, program: string, machine: string, now: number) {
  const until = screenOut.get(reviewAccount(q, program, machine).key)
  return until && until > now ? quotaOut(program, until) : undefined
}

// The live Codex reviewers holding their review whose screen shows the usage limit: their accounts marked out.
async function readLimits(deps: PmLaunchDeps, alive: (r?: Run) => LabelledTerminal | undefined, now: number) {
  const hit = new Set<string>(), tasks = await deps.store.tasks()
  const held = (await deps.store.runs()).filter(r => r.role === 'reviewer' && r.program === 'codex' && alive(r) && tasks.some(t => t.run === r.id && t.step && !t.step.done && t.step.told === t.step.since))
  if (!held.length) return hit
  const q = await readAccounts(deps)
  for (const r of held) {
    const screen = String((await deps.call<{ text?: string }>('terminal.read', { terminal: r.terminal, lines: 40 }, 3000).catch(() => null))?.text || '')
    const until = codexLimitHit(screen, now)
    if (!until) continue
    screenOut.set(reviewAccount(q, r.program, r.machine).key, until)
    hit.add(r.id)
  }
  return hit
}

// Stopped meanwhile: the stop stays.
const waitFor = async (deps: PmLaunchDeps, id: string, reason: string) =>
  (await deps.store.updateTask(id, t => (t.stopped ? null : { ...t, state: 'waiting', waiting: reason, waitKind: undefined, held: undefined, startWait: undefined }), { by: 'engine', text: reason }))
    ?? (await deps.store.task(id))!

export async function advanceTick(deps: PmLaunchDeps, now = Date.now()) {
  const { store } = deps
  const list = await deps.call<CoreList>('terminal.list', { all: true, labels: { [LABEL.install]: await store.install() } }, 8000)
  const { terminals } = list
  const alive = (r?: Run) => (r?.terminal && r.state !== 'ended' ? terminals.find(x => x.address === r.terminal && x.state !== 'finished') : undefined)
  await endDuplicates(deps, terminals).catch(() => {})
  // An agent killed, crashed or gone with its machine while wherdr runs: an incident (an agent that exited with 0 ended on its own).
  const gone = (await store.runs()).filter(r => r.terminal && r.state !== 'ended' && !r.ending && !alive(r) && terminals.find(x => x.address === r.terminal)?.exit_code !== 0)
  const why = gone.length ? await recordGone(deps, gone, list, now).catch(() => new Map<string, Incident>()) : new Map<string, Incident>()
  await endGoneBeside(deps, alive).catch(() => {})
  for (const run of await store.runs()) {
    const said = alive(run)?.labels?.[LABEL.report]
    // Blocked on another task or repository: parked (park.ts), its signal cleared once handled.
    if (isBlockedOn(said)) { if (await blockedOn(deps, run, said!, now).then(() => true, () => false)) await clearSignal(deps, run.terminal!); continue }
    if (isNeedsHuman(said)) { if (await needsHumanReport(deps, run, said!, now).then(() => true, () => false)) await clearSignal(deps, run.terminal!); continue }
    if (said !== 'done' && !isNoChange(said)) continue
    // Cleared once handled; a failure leaves it for the next tick.
    if (await signal(deps, run, now, said === 'done' ? undefined : said).then(kept => !kept, () => false)) await clearSignal(deps, run.terminal!)
  }
  const limited = await readLimits(deps, alive, now).catch(() => new Set<string>())
  // One task's error is logged on it, once, and never stops the others' pass.
  for (const task of await store.tasks()) await advance(deps, task.id, alive, why, limited).catch(e => noteTaskError(store, task.id, e))
}

// A run said it is done, or that nothing needs to change (noChange: its label): the engine's event for the current step.
// true: its label was cleared here already, or stays for a later pass.
async function signal(deps: PmLaunchDeps, run: Run, now: number, noChange?: string) {
  const c = await context(deps, run.task)
  // Stopped: its agent's report moves nothing (it is taken up again by the user or the coordinator).
  if (!c || c.task.step!.done || c.task.stopped) return
  const s = c.task.step!, step = c.plan[s.at]
  const strict = tracksDelivery(c.plan, step) && !(s.agent && run.role === 'worker' && step?.holder !== 'worker')
  if (strict && (step?.holder !== run.role || s.since === undefined || s.told !== s.since
    || c.task.parked || (s.yourTurn && s.yourTurn.reason !== 'timeout'))) return
  const runs = await deps.store.runs()
  // The review ended while the worker was given work of its own (red CI, a catch-up), was started again
  // for it, or had just ended it: its verdict read commits that change. It is asked again once that work is in (advance).
  if (strict && run.role === 'reviewer' && taskRun(runs, c.task, 'reviewer')?.id === run.id && (s.agent || s.reviewAgain === s.since || c.task.run !== run.id)) {
    await deps.store.updateTask(run.task, x => (x.step?.since === s.since && x.step?.at === s.at && !x.step?.done ? { ...x, step: { ...x.step!, told: undefined } } : null),
      { by: 'engine', text: `${step!.id}: ended while the worker was given other work (${s.agent?.kind ?? 'started again'}): reviewed again once it is in` })
    return
  }
  if (strict && c.task.run !== run.id) return
  // It says it is done with a text it was not known to have: it had it.
  if (strict && c.task.state === 'waiting' && !c.task.waitKind && c.task.handoffWait === s.since)
    c.task = await deps.store.updateTask(run.task, x => (x.state === 'waiting' && !x.waitKind && !x.stopped && x.handoffWait === s.since && x.step?.since === s.since
      ? { ...x, state: 'working', waiting: undefined, handoffWait: undefined } : null), { by: 'engine', text: `${step!.id}: the ${run.role} says it is done: its work is read again` }) ?? c.task
  // The mechanic clears an answered question or permission wait later in the pass: the holder's report is kept
  // until then. A review the throttle queued still ends with its running reviewer's verdict.
  if (strict && c.task.state !== 'working' && !(run.role === 'reviewer' && c.task.startWait?.kind === 'reviewer')) return !!c.task.waitKind
  const files = runFiles(taskWorker(runs, c.task)?.instructions ?? run.instructions)
  const sep = `${READ_SEP}-${randomUUID()}`
  const r = await exec(deps, c.on, SIGNAL_READ_SCRIPT, [run.worktree, run.branch, files.note, files.verdict, c.task.base ?? '', files.before, sep])
  const read = parseRead(r.out, sep)
  // The worker rewrote its report file: the earlier rounds go back on top.
  if (read.rewrote && run.role === 'worker') await exec(deps, c.on, 'printf \'%s\\n\' "$2" > "$1"', [files.note, read.whole!])
  const tell = async (text: string) => {
    const untold = (why: string) => `${step!.id}: the ${run.role} may not have been told what is missing (${why}). It was: ${text}`
    try {
      if (strict) {
        // Kept before its "done" is cleared: a restart before the text is sent says it (reconcileRuns).
        const refusal = { since: s.since!, text: untold('wherdr restarted') }
        if (!await deps.store.updateTask(run.task, x => (x.run === run.id && x.step?.since === s.since && x.state === 'working' && !x.stopped && !x.parked ? { ...x, refusal } : null))) return
        await clearSignal(deps, run.terminal!, true)
      }
      await deps.call('terminal.send', { terminal: run.terminal, text: showIds([c.p], text) }, 30000)
    } catch (e) {
      if (!strict) throw e
      // Its "done" is cleared, or may be: said on the task, never lost. One still there is read again next pass.
      await holdHandoff(deps, run.task, s.since, untold((e as Error).message))
      return
    }
    if (strict) await deps.store.updateTask(run.task, x => (x.refusal?.since === s.since ? { ...x, refusal: undefined } : null))
  }
  const claim = noChange === undefined ? undefined : await noChangeClaim(deps, c, run, read, noChange)
  if (claim && 'refused' in claim) {
    await deps.store.logTask(c.task, 'engine', `${step?.id ?? 'step'}: ${claim.refused}`)
    await tell(claim.refused)
    return strict
  }
  const ev = signalEvent(step, run.role, read, claim)
  const moved = !claim && ev && 'kind' in ev && ev.kind === 'report' ? workerBranch(c, run, read) : undefined
  if (moved) await follow(deps, c, run, moved)
  // The worker reports the work the engine handed it (a catch-up, red CI): the step's Your turn, if any, comes back.
  const work = c.task.step!.agent
  if (!ev && work && run.role === 'worker') {
    const retry = retriesAction(c.plan, c.task.step!)
    unmoved(await deps.store.updateTask(run.task, x => (sameTurn(x, c.task) ? { ...x, step: agentBack(x.step!, c.plan), needsHuman: undefined } : null), { by: 'engine', text: `${work.kind}: the worker says it is done${retry ? `, ${step!.id} is tried again` : ''}` }))
    // A failed action it fixed: tried again now; failing again, it is back in Your turn with the new error.
    if (retry) startAction(deps, run.task, () => {})
    return
  }
  if (!ev) return
  if ('fix' in ev) { await tell(ev.fix); return strict }
  // A public repository with no leak check of its own: the engine scans the diff first.
  if (run.role === 'worker' && isPublic(c.p)) {
    const own = await readLeakCheck(deps, c.on, run, true)
    const leaks = own.check === undefined ? scanDiff(own.diff) : []
    if (leaks.length) {
      await deps.store.logTask(c.task, 'engine', `${step!.id}: leak scan, ${leaks.length} finding(s)`)
      await tell(`${leakText(leaks)}\n\nWhen done: ${DONE_CMD}`)
      return strict
    }
  }
  const res = onEvent(c.plan, c.task.step!, ev, now)
  // A proof is missing: the agent is told which, the step stays.
  if (res.refused) {
    await deps.store.logTask(c.task, 'engine', `${step!.id}: ${res.refused}`)
    await tell(`${res.refused}\n\nWhen done: ${DONE_CMD}`)
    return strict
  }
  // A new visit can start in the same clock millisecond as the previous one:
  // it is not delivered until its own holder is told.
  const visit = res.state.at !== s.at || res.state.backFrom !== s.backFrom
  const next = visit && (strict || tracksDelivery(c.plan, c.plan[res.state.at])) ? { ...res.state, told: undefined } : res.state
  const said = res.state.noChange && noChangeText(res.state.noChange)
  const skipped = claim ? c.plan.slice(c.task.step!.at + 1).filter(p => p.ends && skippedByNoChange(p)).map(p => p.id) : []
  const what = ev.kind === 'verdict' ? `verdict, ${ev.findings.length} finding(s)${said && res.state.done ? `; ${said}` : ''}`
    : said ? `${said}${skipped.length ? ` (skipped: ${skipped.join(', ')})` : ''}` : 'done'
  // Computed from the task read first: one stopped, answered, archived or taken as it is meanwhile is kept.
  unmoved(await deps.store.updateTask(run.task, x => {
    if (!sameTurn(x, c.task) || (strict && x.parked)) return null
    // A review the throttle queued (todo) ends with the verdict of the reviewer still running: back at work.
    const reviewed = run.role === 'reviewer' && x.startWait?.kind === 'reviewer'
    // Nothing to change: its PR is no longer read, so what kept the engine from reading it no longer holds.
    const unread = res.state.noChange && isReadHold(x.held)
    return { ...x, ...(x.refusal ? { refusal: undefined } : {}), ...(unread ? { held: undefined } : {}), ...(reviewed ? { state: 'working' as const, held: undefined, startWait: undefined } : {}), step: next, needsHuman: undefined, ...signalKept(x, step!.id, ev, read) }
  }, { by: `${run.role} ${run.program} ${run.model}`, text: `${step!.id}: ${what}` }))
}

// The other branch a worker's report moves its task to: the one its note names, else the one it checked out.
const workerBranch = (c: Ctx, run: Run, read: SignalRead) => followedBranch(run.branch, read, c.task.branchStart ?? `task/${c.task.id}`)

// What a worker's "nothing to change" claims, with what its branch says; refused when it gives no reason
// or its task is not at a step it reports on. The step's own rules are the step engine's (noChangeRefusal).
async function noChangeClaim(deps: PmLaunchDeps, c: Ctx, run: Run, read: SignalRead, label: string): Promise<NoChangeClaim | { refused: string }> {
  const step = c.plan[c.task.step!.at]
  if (run.role !== 'worker' || step?.holder !== 'worker' || step.ends !== 'report') return { refused: `Refused: only a worker's own step ends with nothing to change, and the task is at step "${step?.id ?? '?'}".` }
  const reason = parseNoChange(label)
  if (!reason) return { refused: `Refused: say why nothing needs to change, in one sentence: ${noChangeCmd()}` }
  if (!step.allowNoChange) return { reason }
  const r = await exec(deps, c.on, AHEAD_SCRIPT, [run.worktree, run.branch, startBase(c.t, c.task, c.p).base ?? '', workerBranch(c, run, read) ?? ''])
  const ahead = r.code === 0 && /^\d+$/.test(r.out) ? Number(r.out) : undefined
  return { reason, ...(ahead !== undefined ? { ahead } : {}) }
}

// The task's step, state, stop and run are still those a copy read before its awaits.
export const sameTurn = (fresh: Task, read: Task) => JSON.stringify(fresh.step) === JSON.stringify(read.step)
  && fresh.state === read.state && fresh.stopped?.at === read.stopped?.at && fresh.run === read.run
// Not written (the task moved meanwhile): the signal stays for the next pass, which reads the task again.
const unmoved = (saved: Task | null) => { if (!saved) throw new Error('the task changed while its signal was read') }

// The worker pushed another branch than the task's: the engine pushes, opens
// PRs and checks merges on that one from now on, never on the old one.
async function follow(deps: PmLaunchDeps, c: Ctx, run: Run, branch: string) {
  await exec(deps, c.on, FOLLOW_SCRIPT, [run.worktree, run.branch, branch]).catch(() => {})
  for (const r of (await deps.store.runs()).filter(x => x.task === run.task && x.branch === run.branch)) await deps.store.saveRun({ ...r, branch })
  await deps.store.logTask({ ...(await deps.store.task(run.task))!, branch }, 'engine', `follows branch ${branch}, the worker's (was ${run.branch})`)
  run.branch = branch
}

// Two live agents of one role on a task: the tracked one stays, the others
// end (terminal killed, run ended), each with a line in the task's log.
async function endDuplicates(deps: PmLaunchDeps, terminals: LabelledTerminal[]) {
  const { store } = deps
  const runs = await store.runs()
  for (const d of duplicateAgents(terminals, runs, await store.tasks(), await store.install())) {
    for (const x of d.end) {
      await killTerminal(deps, x.address).catch(() => {})
      x.state = 'finished'
      const r = runs.find(y => y.id === x.labels?.[LABEL.run])
      if (r && r.state !== 'ended') await store.saveRun({ ...r, state: 'ended', endedBy: 'stopped' })
      const task = await store.task(d.task)
      if (task) await store.logTask(task, 'engine', `ended a second ${d.role} (run ${x.labels?.[LABEL.run] ?? '?'}): one ${d.role} per task, run ${d.keep.labels?.[LABEL.run] ?? '?'} goes on`)
    }
  }
}

// A second one whose agent is gone while the task's own still has its run: its run ends first, so that it is never taken up again (attempts.ts).
async function endGoneBeside({ store }: PmLaunchDeps, alive: (r?: Run) => LabelledTerminal | undefined) {
  const live = (await store.runs()).filter(r => r.state !== 'ended')
  for (const r of live.filter(r => r.terminal && !r.ending && !alive(r))) {
    const task = await store.task(r.task)
    if (task && taskRun(live, task, r.role) !== r) await store.saveRun({ ...r, state: 'ended', endedBy: 'lost' })
  }
}

// The task's current step, carried on: its action run, its holder told, or its agents stopped.
async function advance(deps: PmLaunchDeps, id: string, alive: (r?: Run) => LabelledTerminal | undefined, why = new Map<string, Incident>(), limited = new Set<string>()) {
  const c = await context(deps, id)
  if (!c) return
  const { task, plan } = c, s = task.step!
  const runs = await deps.store.runs()
  if (s.done) {
    let pending = false
    for (const r of runs.filter(x => x.task === id && x.state !== 'ended')) {
      if (r.state === 'starting') { pending = true; continue }
      if (alive(r)) await killTerminal(deps, r.terminal!).catch(() => {})
      await deps.store.saveRun({ ...r, state: 'ended', endedBy: 'exit' })
    }
    if (pending) return // the watchdog settles the receipt before the worktree goes
    // Its agents ended: its worktree (and, merged, its local branch) goes, once tried.
    if (!task.cleanup) void cleanTask(deps, id).catch(() => {})
    // Done with its whole workflow: its plan lines are ticked, once (pmPlan.ts).
    if (task.refs?.length && landed(s) && !task.planTick) void tickPlanFile(deps, id).catch(() => {})
    return
  }
  const queued = task.startWait?.kind === 'reviewer' ? task.startWait : undefined
  if (task.state === 'todo' && !queued) return
  // Stopped on a failure: it waits for the user, nothing is tried again alone.
  if (task.state === 'waiting' && !task.waitKind) return
  // Started, never waited for: one slow action holds no other task (pmBoard.ts startAction).
  if (runsNow(plan[s.at], s)) return void startAction(deps, id)
  const busy = (e: Error) => { if (!(e instanceof HerdrError && e.code === 'busy')) throw e }
  // The review agent hit its account limit during the review (it ended on it, or
  // sits idle on Codex's usage-limit message): with a fallback set, the fallback
  // takes the review over from the start, at once.
  const rv = taskRun(runs, task, 'reviewer'), main = reviewerPlan(c.t, task, undefined, await namedAgents())
  const hit = rv && (limited.has(rv.id) || (!alive(rv) && why.get(rv.id)?.cause === 'limit'))
  if (plan[s.at]?.holder === 'reviewer' && s.told === s.since && rv && rv.state !== 'ended' && hit
    && prefOf(c.t, task, 'reviewFallbackAgent') && 'program' in main && main.program === rv.program && main.model === rv.model) {
    if (alive(rv)) await killTerminal(deps, rv.terminal!).catch(() => {})
    await deps.store.saveRun({ ...rv, state: 'ended', endedBy: 'lost' })
    const again = dueText(plan, { ...s, told: undefined })!, q = await readAccounts(deps), now = Date.now()
    const out = outOnScreen(q, rv.program, rv.machine, now) ?? accountOut(q, rv.program, rv.machine, now) ?? `${programName(rv.program)} hit its account limit during the review`
    return oneStart(id, 'reviewer', () => reviewer(deps, c, again.text, false, out)).catch(busy)
  }
  const due = dueText(plan, queued ? { ...s, told: undefined } : s)
  if (!due) return
  // Its agent has no model and is being ended: the watchdog goes on once that is confirmed.
  if (taskRun(runs, task, due.holder === 'reviewer' ? 'reviewer' : 'worker')?.ending) return
  const told = { ...s, told: s.since }
  // A review asked again waits for the work its worker was given meanwhile (signal).
  if (due.holder === 'reviewer' && s.agent && tracksDelivery(plan, plan[s.at])) return
  if (due.holder === 'reviewer') return oneStart(id, 'reviewer', () => reviewer(deps, c, due.text, alive(rv) && rv, queued?.out)).catch(busy)
  let worker = taskWorker(runs, task)
  const correction = correctionRound(plan, s)
  if (correction) {
    if (task.state !== 'working' || task.stopped || task.parked || task.waitKind || task.recovery?.waits) return
    return void await startTask(deps, id, { revive: true, correction }).catch(busy)
  }
  if (worker?.state === 'starting' && tracksDelivery(plan, plan[s.at])) return // the watchdog settles it first
  // A correction's worker keeps its stronger model for its own review's rounds only: another review's
  // send-back, or its model taken out of the workflow, goes to the configured worker, started below.
  const stronger = worker?.correction ? alive(worker) : undefined
  if (worker && stronger) {
    if (task.state !== 'working' || task.parked || agentBusy(stronger)) return
    await killTerminal(deps, stronger.address)
    worker = { ...worker, state: 'ended', endedBy: 'released', endedAt: Date.now() }
    await deps.store.saveRun(worker)
    await deps.store.updateTask(id, x => x, { by: 'engine', text: `${plan[s.at]!.id}: ended the correction worker (${worker.model}), the configured worker takes this step` })
  }
  // The report file is kept, a copy of it too, before the worker is told or revived:
  // this round's section, added at its end, alone gives this step's proofs (parseRead).
  const files = runFiles(worker?.instructions ?? '')
  if (worker) await exec(deps, c.on, 'if [ -s "$1" ]; then cp -f "$1" "$2"; else rm -f "$2"; fi', [files.note, files.before])
  // Released while the task waited for the user, or ended earlier (on its own, or
  // by a stop the task went on from) with no incident: a step due for it (a
  // send-back, the user's or the engine's) starts it again, the handover gives the step.
  if (!alive(worker) && (wasReleased(worker) || (worker?.state === 'ended' && !task.stopped && task.state !== 'waiting' && !why.has(worker.id))))
    return void await reviveWorker(deps, id, `${plan[s.at]!.id} needs it`, undefined, undefined, worker?.correction ? 'this step goes to the configured worker, no longer to the correction model' : undefined)
  if (!alive(worker)) {
    if (task.state === 'waiting') return
    const i = why.get(worker?.id ?? '')
    // Ended with no incident (on its own, or unread after a restart): the watchdog starts it again (pmWatchdog.ts).
    if (!i) return void (worker && worker.state !== 'ended' && await deps.store.saveRun({ ...worker, state: 'ended', endedBy: 'exit' }))
    // An incident: its run ends, the engine resumes the task once the cause is gone (pmRecovery.ts).
    await deps.store.saveRun({ ...worker!, state: 'ended', endedBy: 'lost' })
    return void await interruptTask(deps, task, i)
  }
  // The workspace's instructions files changed since the worker read them: the step gives them again.
  const ws = await workspaceFiles(deps, task, c.p, true)
  const again = ws.changed ? ['', '', 'The workspace\'s instructions files changed: follow them from now on.', '', ...ws.lines].join('\n') : ''
  await clearSignal(deps, worker!.terminal!, tracksDelivery(plan, plan[s.at]))
  await deps.call('terminal.send', { terminal: worker!.terminal, text: showIds([c.p], `${due.text}\n\n${appendLine(files.note)}${again}`) }, 30000)
  await deps.store.logTask({ ...ws.task, step: told, run: worker!.id }, 'engine', `${plan[s.at]!.id}: sent to the worker`)
}

// The reviewer's turn: its file written, then the running reviewer told, or a
// new one started in the worker's worktree (another model, pinned).
// out: the review agent is known to be out of quota (it hit its limit during the review).
async function reviewer(deps: PmLaunchDeps, { task, p, t, on, plan: steps }: Ctx, text: string, live: Run | undefined | false, out?: string) {
  const { store } = deps
  const runs = await store.runs()
  const strict = tracksDelivery(steps, steps[task.step!.at])
  // A start not confirmed yet, a worker's too (its turn ended meanwhile): settled first, it may still edit the worktree.
  if (runs.some(r => r.task === task.id && r.state === 'starting' && (strict || r.role === 'reviewer'))) return
  // Stopped since this pass read it: the stop stays, and nothing starts.
  const write = (next: Task, line: string) => store.updateTask(next.id, now => (now.stopped ? null : next), { by: 'engine', text: line })
  const worker = taskWorker(runs, task)
  const named = await namedAgents()
  const type = task.type // names can change while this already resolved plan runs
  const main = reviewerPlan(t, task, undefined, named), now = Date.now(), q = await readAccounts(deps)
  let handover = !!out
  const fallback = !!prefOf(t, task, 'reviewFallbackAgent'), policies = fallback ? await readPolicies() : {}
  // The review agent's account at its limit, near it, or held by its pace: why, for the fallback.
  const busy = () => worker && 'program' in main ? outOnScreen(q, main.program, worker.machine, now) ?? reviewerOut(q, main.program, worker.machine, k => policyIn(policies, k), now) : undefined
  const isMain = (r: Run) => 'program' in main && r.program === main.program && r.model === main.model
  // A new reviewer or round, a fallback set: the review agent's account read first.
  if (!out && fallback && (!live || isMain(live))) out = busy()
  const replaceMain = live && out && isMain(live)
  const replaceFallback = live && worker && 'program' in main && !isMain(live) && fallback && !busy()
  if (worker && (!live || replaceMain || replaceFallback)) {
    const throttle = await throttleFor(deps, p, { ...task, machine: worker.machine })
    if (throttle) {
      // Only a hand-over's `out` is kept: a new review's account reading is taken again at its start, in its account's queue.
      await holdStart(store, task, 'engine', throttle.hold, { fromWorking: true, startWait: { kind: 'reviewer', ...(handover && out ? { out } : {}) } })
      return
    }
  }
  // The live review agent's account is out: it ends, the fallback takes this round.
  if (replaceMain && live) {
    await killTerminal(deps, live.terminal!).catch(() => {})
    await store.saveRun({ ...live, state: 'ended', endedBy: 'stopped' })
    live = false
    handover = true
  }
  // A live fallback reviewer: once the review agent has room again, it ends and the review agent takes this round.
  if (replaceFallback && live && 'program' in main) {
    await killTerminal(deps, live.terminal!).catch(() => {})
    await store.saveRun({ ...live, state: 'ended', endedBy: 'stopped' })
    task = await store.logTask(task, 'engine', `review: ${programName(main.program)} has quota again, the fallback reviewer (${live.program} ${live.model}) ends`)
    live = false
  }
  const plan = out ? reviewerPlan(t, task, out, named) : main
  if (!worker || 'reason' in plan) return void (task.state !== 'waiting' && await waitFor(deps, task.id, worker ? (plan as { reason: string }).reason : 'No worktree: the task never started'))
  const lacking = plan.agent ? agentsMissing([plan.agent], named, worker.machine) : undefined
  if (lacking) return void (task.state !== 'waiting' && await waitFor(deps, task.id, `The reviewer cannot start on the worker's machine: ${lacking}`))
  // A new review (not a hand-over) waits its turn in its account's queue, oldest first.
  if (!live && !handover) {
    const acc = reviewAccount(q, plan.program, worker.machine), tasks = await store.tasks()
    const running = runningReviews(tasks, await store.runs(), r => reviewAccount(q, r.program, r.machine).key).get(acc.key) ?? 0
    const turn = reviewTurn(task, acc.key, tasks, running, reviewCap(acc.quota, now))
    if ('ahead' in turn) {
      const held = `Review waits: ${turn.ahead} ahead on ${acc.name}`
      if (task.reviewWait !== acc.key) await store.logTask({ ...task, held, reviewWait: acc.key }, 'engine', `review: waits, ${turn.ahead} ahead on ${acc.name}`)
      else if (task.held !== held) await store.saveTask({ ...task, held })
      return
    }
  }
  task = { ...task, ...(task.startWait?.kind === 'reviewer' ? { state: 'working' as const, startWait: undefined } : {}), held: undefined, reviewWait: undefined }
  const ws = await workspaceFiles(deps, task, p)
  task = ws.task
  // A new reviewer reads the commits its worker read; a running one keeps its own (its folders were allowed at its start).
  const ctx = live ? { task, folders: live.context ?? [], lines: contextSection(live.context ?? []) } : await contextFolders(deps, task.type === type ? task : { ...task, type }, p, t, worker.machine, worker.context)
  task = ctx.task
  const files = runFiles(worker.instructions)
  if ((await exec(deps, on, `rm -f "$2" && ${WRITE_SCRIPT}`, [files.review, files.verdict], showIds([p], reviewFile(task, worker, text, files.verdict, isPublic(p), [...ws.lines, ...ctx.lines])))).code !== 0)
    return void await waitFor(deps, task.id, 'Could not write the review file')
  const told = { ...task.step!, told: task.step!.since, reviewAgain: undefined }
  if (live) {
    await clearSignal(deps, live.terminal!, strict)
    await deps.call('terminal.send', { terminal: live.terminal, text: `Review again: read ${files.review} and follow it.` }, 30000)
    return void await write({ ...task, step: told, run: live.id }, 'review: sent to the reviewer')
  }
  const tmpWhy = await prepareTmp(deps, on, worker.worktree)
  if (tmpWhy) return void await waitFor(deps, task.id, `The reviewer was not started: ${tmpWhy}`)
  // Skills added at the workspace's root since the worker started are linked too (the worker's start logged them).
  const skills = await linkSkills(deps, store, on, p, worker.machine, worker.worktree)
  if (skills.includes('could not')) {
    const noted = await write(task, skills)
    if (!noted) return
    task = noted
  }
  const { switched, command: _command, ...who } = plan
  let run: Run = { id: randomUUID().replace(/-/g, '').slice(0, 12), task: task.id, role: 'reviewer', ...who, machine: worker.machine, worktree: worker.worktree, branch: worker.branch, instructions: files.review, attempt: 1, state: 'starting', startedAt: Date.now(), ...(ctx.folders.length ? { context: ctx.folders } : {}) }
  // The receipt first: an unconfirmed start is found again by its labels, never started twice.
  await store.saveRun(run)
  const again = wasReleased(taskRun(await store.runs(), task, 'reviewer')) ? ' again in its worktree' : ''
  // Restarted after a login incident: told once to go on, in its first message.
  const said = task.recovery?.say ? loginRestartText('reviewer') : undefined
  if (!(await write({ ...task, step: told, run: run.id, ...(said ? { recovery: { ...task.recovery!, say: undefined } } : {}) },
    (switched ? `review: ${switched}, reviewed by ${plan.program} ${plan.model}` : `review: started the reviewer${again} (${plan.program} ${plan.model})`) + (said ? `; told it: ${said}` : ''))))
    return void await store.saveRun({ ...run, state: 'ended', endedBy: 'stopped', gone: true, spare: true })
  let address: string
  if (throttleOf(p) !== undefined) forgetMemory(worker.machine)
  try {
    address = (await deps.call<{ address: string }>('terminal.run', {
      cwd: worker.worktree, ...(on ? { on } : {}), no_parent: true, wait: false, env: agentEnv(worker.worktree, shortTmp(worker.worktree)),
      labels: runLabels(await store.install(), run), line: taskAgentLine(plan, agentLine(plan, plan.model, files.review, undefined, said, [...ctx.folders.map(f => f.dir), ...tmpDirs(plan.program, shortTmp(worker.worktree))])),
    }, 30000)).address
  } catch (e) {
    // Unconfirmed: it may run anyway; the watchdog finds it by its labels, or ends the run (staleStarts).
    if (unconfirmed(e)) return
    await store.saveRun({ ...run, state: 'ended', endedBy: 'exit' })
    return void await waitFor(deps, task.id, `herdr-core refused to start the reviewer (${plan.program}): ${(e as Error).message}`)
  }
  run = { ...run, terminal: address, state: 'running', startedAt: Date.now() }
  // Saved first: a stop from now on ends it itself; one while herdr-core started it knew no terminal of it yet.
  await store.saveRun(run)
  if (mustStop(await store.task(task.id), run)) return void await settleStopped(deps, run, address)
  const failed = await launchFailure(deps, address, deps.launchWatchMs ?? 5000, run.program === 'agy')
  if (!failed) return
  await store.updateRun(run.id, r => (r.state === 'ended' ? null : { ...r, state: 'ended', endedBy: 'exit' }))
  await waitFor(deps, task.id, `The reviewer (${plan.program}) stopped right after starting (exit code ${failed.code}). Last output:\n${failed.lines || '(none)'}`)
}

