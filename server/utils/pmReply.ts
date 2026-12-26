// The user acts on a task outside its coordinators' conversations: answers the task's agent directly, from
// its conversation (prompt.post.ts), raw input (input.post.ts) or the terminal stream (ws/term.ts), presses a
// step's button or marks it done. Nobody else would learn it, so it is told:
// - a reply: the task's log line and `Task.replied` (its sheet: "You replied to the agent at 14:05"),
// - a reply: a wake of the task's own coordinator at once (kind 'reply', about the task, replies within a
//   minute batched; never for the coordinator's own tell, which is not a message of the user's), and again
//   with the agent's answer when it next reports (answerWake),
// - an `Elsewhere` entry on the task's coordinator and on Alfred (shared/pm/elsewhere.ts), said in
//   their next ordinary wake (noticeLines, pmWakes.ts). A reply the coordinator's own Reply wake carries is
//   not said again; Alfred is never woken by one. A step button or Mark done wakes none, and stays in the
//   record's `elsewhere`: the open cards about the task read as answered (answeredElsewhere).
//   Kept apart from the coordinator's record, in the store's queue (updateReplies): entries at once all
//   stay, and no save of the record from an older copy drops one.
// Nothing here moves a task's step, guards or state, or its agent's labels.
import { randomUUID } from 'node:crypto'
import { attemptOfRun, racing, withAttempt, type Attempt } from '../../shared/pm/attempts'
import { MAIN } from '../../shared/pm/coordinator'
import { noticeText, recordElsewhere, type Answered, type Elsewhere, type ElsewhereWhat } from '../../shared/pm/elsewhere'
import { showIds } from '../../shared/pm/projectKey'
import { isSlashCommand } from '../../shared/queuedMatch'
import { coordinatorKey } from '../../shared/pm/workspace'
import { enqueue, replyAfter } from '../../shared/pm/wakes'
import type { Run, Task } from '../../shared/pm/run'
import { hearsWakes } from './pmCoordinatorRest'
import type { PmStore } from './pmStore'

export const SAID_CHARS = 80, WAKE_CHARS = 120, ANSWER_CHARS = 400
// The first words of what the user said, on one line.
const oneLine = (text: string, max: number) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one
}
export const saidOf = (text: string) => oneLine(text, SAID_CHARS)

// Sends the user's message (`send`: coreSend given this beforeSend) and logs it as a reply only when
// this request typed it: not a retry of one already typed or being typed, not one held while the agent installs.
export async function sendThenLog<R>(send: (beforeSend: () => Promise<void>) => Promise<R>, before: () => Promise<void>, log: () => Promise<unknown>): Promise<R> {
  let typing = false
  const sent = await send(async () => { typing = true; await before() })
  if (typing && !(sent && typeof sent === 'object' && 'queued' in sent && sent.queued)) await log().catch(() => {})
  return sent
}

// What the engine accepted last from a task's agent: a report, a verdict (its step) or a question.
// A change while the user's message is being sent means the agent answered meanwhile.
// Of one of its attempts: that one's own state.
const responseOf = (t: Task, run: Run) => {
  if (!racing(t)) return JSON.stringify([t.workReports?.length, t.workReports?.at(-1), t.work, t.step, t.question])
  const a = attemptOfRun(t, run)
  return JSON.stringify([a?.state, a?.asks?.at])
}

// The run the user's message to the agent in `terminal` answers: the newest run of a task there (worker or
// reviewer, not ended) only; a slash command answers none. With its task's response state, noted before the send.
export interface ReplyTarget { run: Run, response: string }
export async function replyTarget(store: PmStore, terminal: string | undefined, text: string): Promise<ReplyTarget | undefined> {
  if (!terminal || !saidOf(text) || isSlashCommand(text) || !(await store.enabled())) return undefined
  const run = (await store.runs())
    .filter(r => r.terminal === terminal && r.state !== 'ended' && (r.role === 'worker' || r.role === 'reviewer'))
    .reduce<Run | undefined>((a, r) => (!a || r.startedAt > a.startedAt || (r.startedAt === a.startedAt && r.id > a.id) ? r : a), undefined)
  const task = run && await store.task(run.task)
  return run && task ? { run, response: responseOf(task, run) } : undefined
}

// The entry on every coordinator that should learn of it: the task's own and Alfred. `woken`: the task's own
// coordinator is woken by it (a reply), so its next ordinary wake need not say it again, only drop it.
// A step or a done stays too in the record of each (when it has one), for its cards.
async function tell(store: PmStore, task: Pick<Task, 'id' | 'project'>, e: Pick<Elsewhere, 'what' | 'at' | 'role' | 'said' | 'attempt'>, now: number, woken = false) {
  const projects = await store.projects(), own = coordinatorKey(task.project, projects)
  const entry: Elsewhere = { id: randomUUID(), task: task.id, shown: showIds(projects, task.id), ...e }
  for (const key of new Set([own, MAIN])) {
    await store.updateReplies(key, list => recordElsewhere(list, woken && key === own ? { ...entry, woken: true } : entry, now))
    if (e.what !== 'reply') await store.updateCoordinator(key, c => c && ({ ...c, elsewhere: recordElsewhere(c.elsewhere ?? [], entry, now) }))
  }
}

const newId = () => randomUUID().replace(/-/g, '').slice(0, 8)

// One at a time: replies made together join one wake instead of each making its own.
let waking: Promise<unknown> = Promise.resolve()

// Wakes the task's coordinator (when it has run, or a wake may start it) with `reason`: joins its pending reply wake for the task,
// whose delivery waits for more replies (replyAfter). Returns whether a wake carries it.
function wakeReply(store: PmStore, task: Pick<Task, 'id' | 'project'>, reason: string, now: number): Promise<boolean> {
  const woke = waking.then(async () => {
    const projects = await store.projects(), key = coordinatorKey(task.project, projects)
    if (!(await hearsWakes(store, key, task.project))) return false
    const w = enqueue(await store.wakes(), key, [reason], now, newId(), false, { kind: 'reply', about: `${task.id} (reply)`, projects: [task.project] })
    await store.saveWakes([{ ...w, after: replyAfter(w.createdAt, now) }])
    return true
  })
  waking = woke.catch(() => {})
  return woke
}

// What the agent said after the user's reply: its question, its last report, or that it gave its verdict.
export function answerOf(t: Pick<Task, 'question' | 'workReports'>, how: Answered): string {
  const text = (how === 'question' ? t.question : how === 'report' ? t.workReports?.at(-1)?.text : undefined)?.trim()
  if (text) return oneLine(text, ANSWER_CHARS)
  return how === 'verdict' ? 'it gave its verdict (see the task)' : how === 'question' ? 'it asked a question (see the task)' : 'it reported (see the task)'
}

// Later than this, its coordinator no longer needs the agent's answer to the user's reply.
const ANSWER_MAX_AGE = 6 * 3_600_000
// The agent has reported, asked or ruled since the user's reply (the engine closed its mark: `answered`): the
// mark goes, and the task's coordinator hears the answer, once, when the reply is recent.
export async function answerWake(store: PmStore, t: Task, now: number) {
  const r = t.replied
  if (!r?.answered) return
  const saved = await store.updateTask(t.id, c => (c.replied?.answered && c.replied.at === r.at ? { ...c, replied: undefined } : null))
  if (saved && now - r.at <= ANSWER_MAX_AGE) await wakeReply(store, t, `${t.id}'s ${r.role} answered: ${answerOf(t, r.answered)}`, now)
}

// The same for one attempt (a: as it was before it asked or reported): its mark is its own, gone with what answers it.
export async function attemptAnswered(store: PmStore, task: Task, a: Attempt, text: string, now: number) {
  if (a.replied && now - a.replied.at <= ANSWER_MAX_AGE) await wakeReply(store, task, `${task.id}'s attempt ${a.key.toUpperCase()} answered: ${oneLine(text, ANSWER_CHARS)}`, now)
}

// Logs the user's message once sent (`target`: noted before the send, else now). Returns whether it was
// logged. The sheet's mark is set only when the agent's response did not change during the send.
export async function userRepliedTo(store: PmStore, terminal: string | undefined, text: string, now = Date.now(), target?: ReplyTarget | null): Promise<boolean> {
  const t = target === undefined ? await replyTarget(store, terminal, text) : target
  if (!t) return false
  const said = saidOf(text), role = t.run.role as 'worker' | 'reviewer'
  const attempt = t.run.variant, who = attempt ? `attempt ${attempt.toUpperCase()}` : role
  const task = await store.updateTask(t.run.task, (x) => {
    if (responseOf(x, t.run) !== t.response) return x
    if (racing(x)) return attemptOfRun(x, t.run) ? withAttempt(x, attempt!, { replied: { at: now } }) : x
    return { ...x, replied: { at: now, role, said } }
  }, { by: 'user', text: `you replied to ${attempt ? who : `the ${role}`}: ${said}` })
  if (!task) return false
  const woken = await wakeReply(store, task, `You replied to ${task.id}'s ${who} at ${hhmm(now)} UTC: ${oneLine(text, WAKE_CHARS)}`, now)
  await tell(store, task, { at: now, what: 'reply', role, said, ...(attempt ? { attempt } : {}) }, now, woken)
  return true
}

// The user pressed a step's button themselves or marked the task done (what: 'step' | 'done').
export async function userActedOn(store: PmStore, id: string, what: Exclude<ElsewhereWhat, 'reply'>, now = Date.now()) {
  const task = await store.task(id)
  if (task) await tell(store, task, { at: now, what }, now)
}

const pad = (n: number) => String(n).padStart(2, '0')
// In UTC: the server's zone need not be the user's (noticeText says UTC).
export const hhmm = (at: number) => { const d = new Date(at); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` }

const NOTICES = 10
// What a wake says of the entries not said yet, one line each, oldest first, and the ids it drops once sent:
// only those; the ones past the cap are counted and wait for the next wake. A reply the coordinator's own Reply
// wake carries (`woken`) is not said again, only dropped.
export function noticeLines(list: readonly Elsewhere[] | undefined): { lines: string[], ids: string[] } {
  const all = list ?? [], fresh = all.filter(e => !e.woken), said = fresh.slice(0, NOTICES)
  return {
    lines: [...said.map(e => noticeText(e, hhmm(e.at))), ...(fresh.length > NOTICES ? [`and ${fresh.length - NOTICES} more actions of the user on tasks outside your conversation, said at your next wake`] : [])],
    ids: [...all.filter(e => e.woken), ...said].map(e => e.id),
  }
}

// ---- the terminal stream: raw keystrokes into submitted lines ----

const PASTE_ON = '\x1b[200~', PASTE_OFF = '\x1b[201~'
const ESC = /\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1bO.|\x1b[\s\S]?/y
const BUFFER_MAX = 4000

// Typed text since the last line, and the lines Enter submitted: `data` as the terminal got it.
// Escape sequences (arrows, mouse, focus) are dropped; Backspace and Ctrl-U/C edit the line;
// a bracketed paste's line breaks stay in the line.
export function typed(buf: string, data: string): { buf: string, lines: string[] } {
  const lines: string[] = []
  let line = buf, paste = false
  for (let i = 0; i < data.length;) {
    if (data.startsWith(PASTE_ON, i)) { paste = true; i += PASTE_ON.length; continue }
    if (data.startsWith(PASTE_OFF, i)) { paste = false; i += PASTE_OFF.length; continue }
    const ch = data[i]!
    if (ch === '\x1b') { ESC.lastIndex = i; const m = ESC.exec(data); i += m ? m[0].length : 1; continue }
    i++
    if ((ch === '\r' || ch === '\n') && !paste) { if (line.trim()) lines.push(line); line = '' }
    else if (ch === '\r' || ch === '\n') line += ' '
    else if (ch === '\x7f' || ch === '\b') line = [...line].slice(0, -1).join('')
    else if (ch === '\x15' || ch === '\x03' || ch === '\x04') line = ''
    else if (ch === '\t' || ch >= ' ') line += ch
  }
  return { buf: line.length > BUFFER_MAX ? line.slice(-BUFFER_MAX) : line, lines }
}

// The input a terminal.input / paste frame of the browser carries (text, or base64 bytes), and
// the keys frame's: Enter submits, Backspace edits. undefined: not an input frame.
export function frameInput(raw: string): string | undefined {
  let m: { type?: unknown, text?: unknown, bytes?: unknown, keys?: unknown }
  try { m = JSON.parse(raw) } catch { return undefined }
  if (m?.type === 'terminal.input' || m?.type === 'paste') {
    if (typeof m.text === 'string') return m.text
    if (typeof m.bytes === 'string') return Buffer.from(m.bytes, 'base64').toString('utf8')
  }
  if (m?.type === 'keys' && Array.isArray(m.keys)) return m.keys.map(k => (k === 'enter' || k === 'Enter' ? '\r' : k === 'backspace' || k === 'BSpace' ? '\x7f' : '')).join('')
  return undefined
}
