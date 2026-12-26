// A worker's `needs-human: <kind> <url>` report carried out (rules in
// shared/pm/needsHuman.ts): saved on the task, and a push straight to the user
// with a link to the task, sent again at 5 and 15 minutes while it is not cleared.
import { NEEDS_HUMAN_CMD, needsHumanDue, needsHumanOpen, parseNeedsHuman, type NeedsHuman } from '../../shared/pm/needsHuman'
import { attemptAtWork, attemptOfRun, racing, withAttempt } from '../../shared/pm/attempts'
import type { Run, Task } from '../../shared/pm/run'
import { shownTaskId } from '../../shared/pm/projectKey'
import type { PmLaunchDeps } from './pmLaunch'
import type { PmStore } from './pmStore'
import { notificationAllowed } from './notificationRules'
import { dropFinishes } from './pmFinish'
import { pushSend } from './push'

export async function needsHumanReport(deps: PmLaunchDeps, run: Run, label: string, now: number) {
  const { store } = deps
  const task = await store.task(run.task)
  if (!task || task.step?.done) return
  const said = parseNeedsHuman(label)
  if (!said) return void await deps.call('terminal.send', { terminal: run.terminal, text: `Not understood. Say it as: ${NEEDS_HUMAN_CMD}` }, 30000)
  // One of its attempts: kept on that one, beside what the others may need.
  if (racing(task)) {
    const a = attemptOfRun(task, run)
    if (!a || (said !== 'clear' && a.needsHuman?.kind === said.kind && a.needsHuman.url === said.url) || (said === 'clear' && !a.needsHuman)) return
    const next = said === 'clear' ? undefined : { ...said, at: now, pushed: 0, step: task.step!.at, attempt: a.key }
    await store.updateTask(task.id, x => (attemptOfRun(x, run) ? withAttempt(x, a.key, { needsHuman: next }) : null),
      { by: 'engine', text: `attempt ${a.key.toUpperCase()} needs a person: ${next ? `${next.kind}${next.url ? ` ${next.url}` : ''}` : `over (${a.needsHuman!.kind})`}` })
    if (next) await needsHumanTick(store, now)
    return
  }
  if (said === 'clear') {
    if (task.needsHuman) await store.logTask({ ...task, needsHuman: undefined }, 'engine', `needs a person: over (${task.needsHuman.kind})`)
    return
  }
  // The same ask said again keeps its clock: no second first push.
  if (task.needsHuman?.kind === said.kind && task.needsHuman.url === said.url) return
  await store.logTask({ ...task, needsHuman: { ...said, at: now, pushed: 0, step: task.step!.at } }, 'engine', `needs a person: ${said.kind}${said.url ? ` ${said.url}` : ''}`)
  await needsHumanTick(store, now)
}

type Notify = (task: Task, n: NeedsHuman, shown: string, again: boolean) => Promise<number>

const askAllowed = (task: Pick<Task, 'machine' | 'project'>) =>
  notificationAllowed('ask', { workspaces: [] }, undefined, { machine: task.machine ?? '', project: task.project, board: true })
const pushNotify: Notify = (task, n, shown, again) => pushSend({
  title: `${shown}${n.attempt ? ` attempt ${n.attempt.toUpperCase()}` : ''} needs you now${again ? ' (again)' : ''}`, body: `${task.title}: ${n.kind}${n.url ? ` ${n.url}` : ''}`.slice(0, 200),
  tag: `pm-needs-human-${task.id}${n.attempt ? `.${n.attempt}` : ''}`, url: `/#/board?task=${encodeURIComponent(task.id)}`,
})

// The pushes due: noted on the task before sending, so a failure never repeats one.
// Whether it went is noted too: its agent's finish and the grouped push give way to it only then.
// One that is done, stopped, archived or parked, or whose step moved on, is over.
export async function needsHumanTick(store: PmStore, now = Date.now(), notify: Notify = pushNotify, allow: (task: Task) => Promise<boolean> = askAllowed) {
  const projects = await store.projects()
  for (const task of await store.tasks()) {
    if (racing(task) && !task.stopped) {
      for (const { key, machine, needsHuman: n } of task.attempts!.list) {
        if (!n || !needsHumanDue(n, now)) continue
        const allowed = await allow({ ...task, machine }).catch(() => false)
        // Only on that same need: cleared or asked anew meanwhile, nothing is sent.
        const mark = (to: Partial<NeedsHuman>) => store.updateTask(task.id, (x) => {
          const a = attemptAtWork(x, key)
          return a?.needsHuman?.at === n.at ? withAttempt(x, key, { needsHuman: { ...a.needsHuman, ...to } }) : null
        })
        if (!await mark({ pushed: n.pushed + 1, ...(allowed ? { told: true } : {}) }) || !allowed) continue
        if (await notify(task, n, shownTaskId(projects, task.id), n.pushed > 0).catch(() => 0)) dropFinishes(task.id)
        else if (!n.told) await mark({ told: undefined })
      }
      continue
    }
    const n = task.needsHuman
    if (!n) continue
    if (task.step?.done || task.stopped || task.archived || task.parked || !needsHumanOpen(task)) { await store.logTask({ ...task, needsHuman: undefined }, 'engine', `needs a person: over (${n.kind})`); continue }
    if (!needsHumanDue(n, now)) continue
    const allowed = await allow(task).catch(() => false)
    await store.saveTask({ ...task, needsHuman: { ...n, pushed: n.pushed + 1, ...(allowed ? { told: true as const } : {}) } })
    if (!allowed) continue
    if (await notify(task, n, shownTaskId(projects, task.id), n.pushed > 0).catch(() => 0)) dropFinishes(task.id)
    // No device reached: told only if an earlier one did.
    else if (!n.told) await store.updateTask(task.id, t => t.needsHuman?.at === n.at ? { ...t, needsHuman: { ...t.needsHuman, told: undefined } } : null)
  }
}
