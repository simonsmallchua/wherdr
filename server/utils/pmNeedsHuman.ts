// A worker's `needs-human: <kind> <url>` report carried out (rules in
// shared/pm/needsHuman.ts): saved on the task, and a push straight to the user
// with a link to the task, sent again at 5 and 15 minutes while it is not cleared.
import { notificationCopy } from '../../shared/notificationCopy'
import { NEEDS_HUMAN_CMD, needsHumanDue, needsHumanOpen, parseNeedsHuman, type NeedsHuman } from '../../shared/pm/needsHuman'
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
  ...notificationCopy('needs-human', shown, n.kind, again ? `Reminder · ${task.title}` : task.title),
  tag: `pm-needs-human-${task.id}`, url: `/#/board?task=${encodeURIComponent(task.id)}`,
  source: { kind: 'needs-human', key: task.id, occurrence: String(n.at) },
})

// One that is done, stopped, archived or parked, or whose step moved on, is over.
export const pendingNeedsHuman = (task: Task) =>
  !task.step?.done && !task.stopped && !task.archived && !task.parked ? needsHumanOpen(task) : undefined

// The pushes due: noted on the task before sending, so a failure never repeats one.
// Whether it went is noted too: its agent's finish and the grouped push give way to it only then.
export async function needsHumanTick(store: PmStore, now = Date.now(), notify: Notify = pushNotify, allow: (task: Task) => Promise<boolean> = askAllowed) {
  const projects = await store.projects()
  for (const task of await store.tasks()) {
    const n = task.needsHuman
    if (!n) continue
    // Written on the task as it is now, while its ask is still this one: the engine may have recorded a report meanwhile.
    const note = (change: Partial<Task>, text?: string) =>
      store.updateTask(task.id, t => (t.needsHuman?.at === n.at ? { ...t, ...change } : null), text ? { by: 'engine', text } : undefined)
    if (!pendingNeedsHuman(task)) { await note({ needsHuman: undefined }, `needs a person: over (${n.kind})`); continue }
    if (!needsHumanDue(n, now)) continue
    const allowed = await allow(task).catch(() => false)
    const noted = await note({ needsHuman: { ...n, pushed: n.pushed + 1, ...(allowed ? { told: true as const } : {}) } })
    if (!noted || !allowed) continue
    if (await notify(task, n, shownTaskId(projects, task.id), n.pushed > 0).catch(() => 0)) dropFinishes(task.id)
    // No device reached: told only if an earlier one did.
    else if (!n.told) await store.updateTask(task.id, t => t.needsHuman?.at === n.at ? { ...t, needsHuman: { ...t.needsHuman, told: undefined } } : null)
  }
}
