// The coordinator's wake queue (DATA_DIR/projects/wakes.jsonl). Pure: the
// server (server/utils/pmWakes.ts) reads the queue, feeds it what herdr-core
// says of the coordinator, and carries out what comes back.
//
// A wake waits until the coordinator is idle and the user has not written for
// a minute; its pending reasons go as one message whose first line names its
// kind (Autopilot, Step check, Engine, Incident, Reply). Delivered, it
// is open until the coordinator acks it, stays idle 2 min, quits, or 1 h
// passes; no other wake goes while one is open, except the user's "run now".
// One still pending an hour after it was made, its coordinator gone, ends unsent.
// Not acked within 15 min (and its turn over): delivered once more, then the user is told.
import { FIXES_PER_STEP, FIX_KINDS, FIX_TEXT, inHours, type Autopilot } from './autopilot'

// Who sends it: the autopilot (its schedule with the health lines, events, the
// user's "run now"), a step the coordinator holds (its start, recheck or
// timeout), the engine giving up on a block, or an incident (incidentWake.ts,
// about: its id). Old wakes without one: the autopilot. 'health': the separate
// health check of older versions, still read in the chat and the timeline. 'reply': the user answered
// a task's agent in its own session, or the agent answered after it (about: "<task> (reply)", server/utils/pmReply.ts).
export type WakeKind = 'autopilot' | 'step' | 'engine' | 'health' | 'incident' | 'reply'
export const WAKE_LABEL: Record<WakeKind, string> = { autopilot: 'Autopilot', step: 'Step check', engine: 'Engine', health: 'Health check', incident: 'Incident', reply: 'Reply' }

export interface Wake {
  id: string
  coordinator: string // project key
  kind?: WakeKind
  about?: string // a step check's task and step: "CO-1 (deploy)"
  reasons: string[]
  createdAt: number
  // Each project it is about (a workspace's members, else the coordinator's own) and when that one last gave it something
  // new: a stopped coordinator starts only for one that did since the stop and whose own choice allows it. Absent (older): askedOf.
  asked?: Record<string, number>
  projects?: string[] // older wakes: those it is about, when not the coordinator's own alone
  askedAt?: number // older wakes: when any of them last gave it something new
  deliveredAt?: number
  ackedAt?: number
  tries: number // deliveries so far
  idleSince?: number // first tick seen idle since delivery
  endedAt?: number
  ended?: 'ack' | 'idle' | 'quit' | 'timeout' | 'unanswered' | 'merged'
  now?: true // the user's "run now"
  scheduled?: true // holds the autopilot's scheduled wake: its first line says so
  started?: true // its coordinator was stopped and this wake tried to start it (pmCoordinatorRest.ts): once per wake
  after?: number // not delivered before: a reply wake waits for more replies to the same task (replyAfter)
}

export const WAKE = { QUIET_MS: 60_000, ACK_MS: 15 * 60_000, IDLE_MS: 2 * 60_000, TIMEOUT_MS: 3_600_000, TRIES: 2 } as const

// A later unanswered wake supersedes the old one; a later acknowledgement
// clears it. A late ack can leave `ended: 'unanswered'` for the history.
export function outstandingWake(queue: readonly Wake[], coordinator: string): Wake | undefined {
  let latest: Wake | undefined
  for (const w of queue) {
    if (w.coordinator !== coordinator || (w.ended !== 'unanswered' && w.ackedAt === undefined)) continue
    if (!latest || w.createdAt >= latest.createdAt) latest = w
  }
  return latest?.ended === 'unanswered' && latest.ackedAt === undefined ? latest : undefined
}

const mine = (q: Wake[], c: string) => q.filter(w => w.coordinator === c)
const same = (a: Pick<Wake, 'kind' | 'about'>, b: Pick<Wake, 'kind' | 'about'>) => (a.kind ?? 'autopilot') === (b.kind ?? 'autopilot') && a.about === b.about
const pendings = (q: Wake[], c: string) => mine(q, c).filter(w => w.deliveredAt === undefined && !w.ended)
const pendingOf = (q: Wake[], c: string, like?: Pick<Wake, 'kind' | 'about'>) => pendings(q, c).find(w => !like || same(w, like))
// A reply wake goes once the user has not replied to the task for REPLY_QUIET_MS, at the latest REPLY_BATCH_MS after the first.
export const REPLY_QUIET_MS = 15_000, REPLY_BATCH_MS = 60_000
export const replyAfter = (createdAt: number, now: number) => Math.min(now + REPLY_QUIET_MS, createdAt + REPLY_BATCH_MS)
const isOpen = (w: Wake) => w.deliveredAt !== undefined && w.endedAt === undefined
// Older: which of several projects came last is not known, so each counts from the first reason.
const askedOf = (w: Wake) => {
  if (w.asked) return w.asked
  const about = w.projects ?? [w.coordinator]
  return Object.fromEntries(about.map(k => [k, (about.length === 1 ? w.askedAt : undefined) ?? w.createdAt]))
}

// New reasons join the coordinator's pending wake of the same kind (and step),
// or start one: each wake keeps one source. Returns the changed wake.
// projects: those that all of these reasons are about (none: the coordinator's own).
export type WakeFrom = Pick<Wake, 'kind' | 'about' | 'scheduled'> & { projects?: string[] }
export function enqueue(q: Wake[], coordinator: string, reasons: string[], now: number, id: string, runNow = false, from: WakeFrom = {}): Wake {
  const like = { kind: from.kind ?? 'autopilot', ...(from.about ? { about: from.about } : {}) }
  const p = pendingOf(q, coordinator, like)
  const add = (old: string[]) => [...old, ...reasons.filter(r => !old.includes(r))]
  const flags = { ...(runNow ? { now: true as const } : {}), ...(from.scheduled ? { scheduled: true as const } : {}) }
  const asked = Object.fromEntries((from.projects ?? [coordinator]).map(k => [k, now]))
  if (!p) return { id, coordinator, ...like, reasons: add([]), createdAt: now, tries: 0, asked, ...flags }
  const all = add(p.reasons), { started, ...rest } = p
  // Something new to say: it may start its stopped coordinator again.
  const news = runNow || all.length > p.reasons.length
  return { ...rest, reasons: all, ...(news ? { asked: { ...askedOf(p), ...asked } } : started ? { started } : {}), ...flags }
}

// The first line: its kind, a step check's task and step, a scheduled wake, its id.
export const wakeHead = (w: Wake) =>
  `${WAKE_LABEL[w.kind ?? 'autopilot']}: ${w.about ? `${w.about}, ` : ''}${w.scheduled ? 'scheduled ' : ''}wake ${w.id}${w.tries > 1 ? ` (again: no ack after ${WAKE.ACK_MS / 60_000} min)` : ''}`

// A message's wake kind, read from its first line (the chat's label); null: not a wake.
// Its queued or pasted form reads the same: a leading <pasted_content> wrapper or blank lines are skipped.
const HEAD_RE = new RegExp(`^(?:\\s*<pasted_content[^>]*>)?\\s*(${Object.values(WAKE_LABEL).join('|')}): (?:.*, )?(?:scheduled )?wake \\S+`)
export const wakeKindOf = (text: string): WakeKind | null => {
  const m = HEAD_RE.exec(text)
  return m ? (Object.keys(WAKE_LABEL) as WakeKind[]).find(k => WAKE_LABEL[k] === m[1]) ?? null : null
}

// A user turn split into the user's own parts and its wakes, in order. Claude
// may take a wake and a message sent at the same moment as one turn: each wake
// runs from its head line (`<Kind>: …wake <id>`, maybe in a <pasted_content>
// wrapper) to its own ack line (else to the next head or the end); the rest is
// the user's. A turn without a wake: one user part.
export interface TurnPart { wake: boolean, text: string }
const LINE_HEAD_RE = new RegExp(`^\\s*(?:<pasted_content[^>]*>\\s*)?(?:${Object.values(WAKE_LABEL).join('|')}): (?:.*, )?(?:scheduled )?wake (\\S+)`)
const PASTE_OPEN = /^\s*<pasted_content[^>]*>\s*$/
export function splitWakes(text: string): TurnPart[] {
  const lines = text.split('\n')
  const parts: TurnPart[] = []
  let user: string[] = []
  const endUser = () => {
    const t = user.join('\n').trim()
    if (t) parts.push({ wake: false, text: t })
    user = []
  }
  for (let i = 0; i < lines.length; i++) {
    const m = LINE_HEAD_RE.exec(lines[i]!)
    if (!m) { user.push(lines[i]!); continue }
    // A wrapper opened on the line before belongs to the wake.
    const k = user.findLastIndex(l => l.trim())
    const open = k >= 0 && PASTE_OPEN.test(user[k]!) ? user.splice(k).filter(l => l.trim()) : []
    endUser()
    const ack = `When you have handled this, run: wherdr pm ack ${m[1]}`
    let end = i + 1
    while (end < lines.length && lines[end]!.trim() !== ack && !LINE_HEAD_RE.test(lines[end]!)) end++
    if (end < lines.length && lines[end]!.trim() === ack) end++
    // Its wrapper's closing tag goes with it.
    const close = lines.slice(end).findIndex(l => l.trim())
    if ((open.length || lines[i]!.includes('<pasted_content')) && close >= 0 && lines[end + close]!.trim() === '</pasted_content>') end += close + 1
    parts.push({ wake: true, text: [...open, ...lines.slice(i, end)].join('\n').trim() })
    i = end - 1
  }
  endUser()
  return parts
}

// The coordinators (keys: the task's project, the main one) that get the
// engine's give-up on a block (selfFix.ts): each running (or `hears`: never
// started, and a wake may start it) with its autopilot
// on, in its hours. A give-up needs judgment: it wakes whatever the events.
export const wakesFor = (keys: string[], coordinator: (key: string) => { terminal?: string, hears?: boolean, autopilot?: Autopilot } | undefined, now: number) =>
  keys.filter((key) => {
    const c = coordinator(key), ap = c?.autopilot
    return (!!c?.terminal || !!c?.hears) && !!ap?.on && inHours(ap.hours, new Date(now))
  })

// What a wake may do beyond answering a question: a project coordinator's, its autopilot on.
export const FIX_LINE = `In this wake you may unblock a task of your project when the block is mechanical, with \`wherdr pm tell <task> "<what to do>" --fix <kind> --reason "<one sentence>"\`: ${FIX_KINDS.map(k => `${k} (${FIX_TEXT[k]})`).join(', ')}. A worker that was let go or has ended starts again with your message. At most ${FIXES_PER_STEP} times per task and step; then tell the user. A permission request, merging, approving, guards, settings and limits stay the user's.`

// The text the coordinator gets: its reasons, what it may fix, and how to say it handled them.
export const wakeText = (w: Wake, fixes = false) => [
  wakeHead(w),
  ...w.reasons,
  ...(fixes ? [FIX_LINE] : []),
  `When you have handled this, run: wherdr pm ack ${w.id}`,
].join('\n\n')

// What herdr-core says of the coordinator's terminal on this tick.
export type CoordStatus = 'idle' | 'working' | 'gone'
export interface TickInput { status: CoordStatus, lastUserAt?: number, now: number }
// changed: wakes to save. deliver: send now. notify: tell the user it does not answer.
export interface TickResult { changed: Wake[], deliver?: Wake, notify?: Wake }

// One tick for one coordinator: open wakes end, missed acks come back once,
// then the next pending wake goes if the coordinator may get it now.
export function tickWakes(q: Wake[], coordinator: string, { status, lastUserAt, now }: TickInput): TickResult {
  const changed = new Map<string, Wake>()
  const cur = () => mine(q, coordinator).map(w => changed.get(w.id) ?? w)
  const put = (w: Wake) => { changed.set(w.id, w); return w }
  let notify: Wake | undefined
  for (const w of cur()) {
    if (isOpen(w)) {
      const idleSince = status === 'idle' ? w.idleSince ?? now : undefined
      const end = status === 'gone' ? 'quit' as const
        : idleSince !== undefined && now - idleSince >= WAKE.IDLE_MS ? 'idle' as const
        : now - w.deliveredAt! >= WAKE.TIMEOUT_MS ? 'timeout' as const : undefined
      if (end) put({ ...w, idleSince, endedAt: now, ended: end })
      else if (idleSince !== w.idleSince) put({ ...w, idleSince })
    }
  }
  // A coordinator that quit: its pending wakes older than an hour end, never delivered stale at its next start.
  if (status === 'gone') for (const w of pendings(cur(), coordinator)) if (now - w.createdAt >= WAKE.TIMEOUT_MS) put({ ...w, endedAt: now, ended: 'quit' })
  // No ack within 15 min, its turn over: once more (with what waits meanwhile), then the user.
  for (const w of cur()) {
    if (w.deliveredAt === undefined || isOpen(w) || w.ackedAt !== undefined || w.ended === 'unanswered' || now - w.deliveredAt < WAKE.ACK_MS) continue
    if (w.tries >= WAKE.TRIES || status === 'gone') { notify = put({ ...w, endedAt: w.endedAt ?? now, ended: 'unanswered' }); continue }
    const other = pendingOf(cur(), coordinator, w)
    if (other) put({ ...other, ended: 'merged', endedAt: now })
    put({ ...w, deliveredAt: undefined, idleSince: undefined, endedAt: undefined, ended: undefined, reasons: [...w.reasons, ...(other?.reasons ?? []).filter(r => !w.reasons.includes(r))], ...(other?.now ? { now: true as const } : {}), ...(other?.scheduled ? { scheduled: true as const } : {}), ...(other ? { asked: { ...askedOf(w), ...askedOf(other) } } : {}) })
  }
  // Never in the middle of a turn; not within a minute of the user's message,
  // nor over an open wake, unless the user asked to run now.
  const ready = pendings(cur(), coordinator).filter(w => w.after === undefined || w.after <= now)
  const next = ready.find(w => w.now) ?? ready[0]
  let deliver: Wake | undefined
  if (next && status === 'idle' && (next.now || ((lastUserAt === undefined || now - lastUserAt >= WAKE.QUIET_MS) && !cur().some(isOpen)))) {
    for (const w of cur().filter(isOpen)) put({ ...w, endedAt: now, ended: w.ackedAt !== undefined ? 'ack' : 'idle' })
    deliver = put({ ...next, deliveredAt: now, tries: next.tries + 1, idleSince: undefined, now: undefined })
  }
  return { changed: [...changed.values()], ...(deliver ? { deliver } : {}), ...(notify ? { notify } : {}) }
}

// `wherdr pm ack <id>…`: the coordinator's own delivered wakes only.
export function ackWakes(q: Wake[], coordinator: string, ids: string[], now: number): { changed: Wake[], unknown: string[] } {
  const changed: Wake[] = [], unknown: string[] = []
  for (const id of ids) {
    const w = q.find(x => x.id === id && x.coordinator === coordinator && (x.deliveredAt !== undefined || x.tries > 0))
    if (!w) { unknown.push(id); continue }
    if (w.ackedAt === undefined) changed.push({ ...w, ackedAt: now, endedAt: w.endedAt ?? now, ended: w.ended === 'unanswered' ? w.ended : w.ended ?? 'ack' })
  }
  return { changed, unknown }
}

// A wake the engine did not send, and why: the coordinator's last three days,
// newest last, shown by `wherdr pm autopilot show`, never in its chat.
export interface WakeSkip { at: number, what: WakeKind | 'question', why: string }
// Kept three days (the timeline shows yesterday and today, a clock change included).
export const SKIPS_KEPT_MS = 3 * 86_400_000
const SKIP_AGAIN_MS = 12 * 3_600_000
// The list with this skip, unless the same one is noted within 12 h: only for
// what is seen every tick (an engine block, a question); a scheduled wake is
// skipped once per slot, each one noted (the Autopilot tab's timeline).
const PER_TICK = new Set<WakeSkip['what']>(['engine', 'question'])
export const addSkip = (skips: WakeSkip[] | undefined, s: WakeSkip): WakeSkip[] | undefined =>
  PER_TICK.has(s.what) && skips?.some(x => x.what === s.what && x.why === s.why && s.at - x.at < SKIP_AGAIN_MS) ? undefined : [...(skips ?? []).filter(x => s.at - x.at < SKIPS_KEPT_MS), s]

// The pending wake that may start its stopped coordinator now, and the projects it does so for: ready, not too old to be
// delivered, not tried yet. A project counts when it gave a reason once the coordinator was stopped (one queued while it
// ran does not undo the user's Stop) and the user chose so for it (on).
export function startingWake(q: Wake[], coordinator: string, now: number, stoppedAt: number, on: (project: string) => boolean): { wake: Wake, projects: string[] } | undefined {
  for (const wake of pendings(q, coordinator)) {
    if (wake.started || (wake.after !== undefined && wake.after > now) || now - wake.createdAt >= WAKE.TIMEOUT_MS) continue
    const projects = Object.entries(askedOf(wake)).flatMap(([k, at]) => at >= stoppedAt && on(k) ? [k] : [])
    if (projects.length) return { wake, projects }
  }
}

// Nothing left of its wakes: none waits, and each one sent is acked, or given up after its second try.
export const wakesSettled = (q: Wake[], coordinator: string) =>
  mine(q, coordinator).every(w => w.ackedAt !== undefined || w.ended === 'unanswered' || w.ended === 'merged' || (w.ended !== undefined && w.deliveredAt === undefined))

// Is the coordinator's current turn a wake? Only while a delivered wake is open.
export const inWake = (q: Wake[], coordinator: string) => mine(q, coordinator).some(isOpen)

// The Autopilot tab's window starts at yesterday's local midnight (a 23 or 25 h day included).
export const sinceYesterday = (now: number) => { const d = new Date(now); d.setDate(d.getDate() - 1); return d.setHours(0, 0, 0, 0) }

// Last record per id wins (the file is append-only); old ended wakes dropped.
export function readQueue(lines: string[], now: number, keepMs = 86_400_000, strict = false): Wake[] {
  const byId = new Map<string, Wake>()
  for (const l of lines) {
    if (!l.trim()) continue
    try {
      const w = JSON.parse(l) as Wake
      if (w && typeof w.id === 'string' && typeof w.coordinator === 'string') byId.set(w.id, w)
      else if (strict) throw new Error('Invalid wake record')
    } catch (error) {
      if (strict) throw error
      // Tolerate a cut line for other readers.
    }
  }
  return [...byId.values()].filter(w => w.endedAt === undefined || now - w.endedAt < keepMs)
}
