// Project management in the browser demo: the board, Tasks to review, Alfred and
// the coordinators, drawn from projects.ts by the app's own code (shared/pm), as
// the server does. The user's button and an answer to an agent's question move a
// task like the real engine; nothing runs and nothing leaves the page.
import { boardColumns, cardOf, goesWhenDone, toHandle, type Board, type Card } from '../../shared/pm/board'
import { onEvent, planSteps } from '../../shared/pm/steps'
import { summaryOf } from '../../shared/pm/boardSummary'
import { publicTask, taskPlan, type Task } from '../../shared/pm/run'
import { MAIN, type CoordinatorView } from '../../shared/pm/coordinator'
import type { UsageDetail, UsageLine, UsageTotal } from '../../shared/pm/usageView'
import { USAGE_RANGES, type UsageHistory, type UsagePoint, type UsageRange, type UsageTop } from '../../shared/pm/usageHistory'
import { dismiss, hideOf, show, snooze, snoozeEnd, type Hidden } from '../../shared/pm/reviewHide'
import { prView } from '../../shared/statusBlock'
import * as P from './projects'
import { taskFiles } from './taskFiles'

const COORD_AT: Record<string, string> = { API: P.API_COORD_AT, WEB: P.WEB_COORD_AT, DOCS: P.DOCS_COORD_AT }

// Made-up memory and CPU use: each coordinator's lines and what was left running on its own. acme-docs
// runs on the offline machine: nothing to read there.
const line = (machine: string, mb: number, cores: number, task?: string, role?: UsageLine['role'], title?: string): UsageLine =>
  ({ machine, mb, cores, ...(task ? { task, title } : {}), ...(role ? { role } : {}) })
const asleep = (at: number, task?: string, role?: UsageLine['role'], title?: string): UsageLine =>
  ({ machine: 'mac-mini', offline: true, seen: at, ...(task ? { task, title } : {}), ...(role ? { role } : {}) })

type Reply = { status: number, body: unknown }
const ok = (body: unknown): Reply => ({ status: 200, body })

export class DemoPm {
  private tasks: Task[]
  private runs
  private projects = P.projects()
  private hidden: Hidden = {}

  constructor(private clock: { now: () => number, setTimeout: (fn: () => void, ms: number) => unknown }) {
    this.tasks = P.tasks(clock.now())
    this.runs = P.runs(clock.now())
  }

  private plan(t: Task) { return taskPlan(P.TEMPLATE, t, this.projects.find(p => p.key === t.project)) }

  board(): Board {
    const now = this.clock.now()
    const done = (t: Task) => !!t.step?.done
    const card = (t: Task): Card => withHide({ ...cardOf(t, this.plan(t), this.runs, now), ...(this.projects.find(p => p.key === t.project)?.color ? { color: this.projects.find(p => p.key === t.project)!.color } : {}) })
    const withHide = (c: Card): Card => { const h = c.yourTurn && !c.state?.done ? hideOf(this.hidden, c, now) : undefined; return h ? { ...c, hidden: h } : c }
    const plans = Object.keys(P.TEMPLATE.taskTypes).map(type => ({ id: type, steps: planSteps(P.TEMPLATE, { type }, 'main') }))
    return {
      projects: this.projects.map(p => ({ key: p.key, name: p.name, base: 'main', ...(p.color ? { color: p.color } : {}), columns: boardColumns(plans.map(x => x.steps)), types: plans.map(x => ({ id: x.id, plan: x.steps.map(s => s.id).join(' → ') })) })),
      cards: [...this.tasks.filter(t => !done(t)), ...this.tasks.filter(done)].map(card),
      archived: {},
    }
  }

  coordinators(): CoordinatorView[] {
    const agent = { program: 'claude' as const }
    return [
      { project: MAIN, main: true, name: 'Alfred', agent, ran: agent, terminal: P.ALFRED_AT },
      ...this.projects.map(p => ({ project: p.key, name: p.name, ...(p.coordinatorName ? { coordinatorName: p.coordinatorName } : {}), ...(p.color ? { color: p.color } : {}), template: 'standard', agent, ran: agent, terminal: COORD_AT[p.key]!, usage: this.usage(p.key).total })),
    ]
  }

  private usage(project: string): UsageDetail {
    const title = (id: string) => this.tasks.find(t => t.id === id)?.title ?? ''
    const seen = this.clock.now() - 25 * 60_000
    const lines: UsageLine[] = project === 'WEB'
      ? [line('studio', 610, 0.02), line('studio', 1180, 0.9, 'WEB-7', 'worker', title('WEB-7')), line('studio', 420, 0.3, 'WEB-7', 'reviewer', title('WEB-7'))]
      : project === 'API'
        ? [line('studio', 540, 0.1), line('studio', 890, 1.4, 'API-12', 'worker', title('API-12')), line('studio', 760, 0.2, 'API-13', 'worker', title('API-13')), line('studio', 180, 0, 'API-9', undefined, title('API-9'))]
        : [asleep(seen), asleep(seen, 'DOCS-4', 'worker', title('DOCS-4'))]
    const total: UsageTotal = project === 'DOCS' ? { offline: ['mac-mini'] } : { mb: lines.reduce((sum, l) => sum + l.mb!, 0), cores: lines.reduce((sum, l) => sum + l.cores!, 0) }
    return { total, lines, apart: project === 'WEB' ? [{ name: 'vite preview', machine: 'studio', mb: 240 }] : [] }
  }

  private usageHistory(q: URLSearchParams): UsageHistory {
    const { ms, step } = USAGE_RANGES[q.get('range') as UsageRange] ?? USAGE_RANGES['24h']
    const to = Math.floor(this.clock.now() / step) * step, from = to - ms
    const top: UsageTop[] = [], points: UsagePoint[] = []
    const add = (id: string, machine: string, title?: string) => {
      const selected = q.get('id') === id && q.get('machine') === machine
      const heavy = id === 'API-12'
      let n = 0, memory = 0, cpu = 0, mbPeak = 0, coresPeak = 0
      for (let at = from; at < to; at += step) {
        const hour = new Date(at).getHours()
        if (hour < 6) continue
        const wave = 1 + Math.sin(at / 2_000_000 + id.length) * 0.25 + Math.cos(at / 720_000) * 0.12
        const mb = Math.round((heavy ? 3200 : title ? 840 : 420) * wave)
        const cores = (heavy ? 2.4 : title ? 0.6 : 0.12) * wave
        const peak = Math.round(mb * 1.2)
        n++
        memory += mb
        cpu += cores
        mbPeak = Math.max(mbPeak, peak)
        coresPeak = Math.max(coresPeak, cores * 1.3)
        if (selected) points.push({ at, to: at + step, mb, mbPeak: peak, cores, coresPeak: cores * 1.3 })
      }
      top.push({ id, machine, ...(title ? { task: true, title } : {}), mb: memory / n, mbPeak, cores: cpu / n, coresPeak, cpuHours: cpu * step / 3_600_000 })
    }
    for (const p of this.projects) {
      const machine = p.key === 'DOCS' ? 'mac-mini' : 'studio'
      add(p.key, machine)
      for (const task of this.tasks) if (task.project === p.key) add(task.id, machine, task.title)
    }
    top.sort((a, b) => b.mbPeak - a.mbPeak)
    return { from, to, step, top, points }
  }

  get(path: string, q: URLSearchParams): Reply | null {
    switch (path) {
      case '/api/alfred': return ok({ name: 'Alfred', program: 'claude', ran: 'claude', terminal: P.ALFRED_AT })
      case '/api/pm/coordinators': return ok(this.coordinators())
      case '/api/pm/usage': return ok(this.usage(q.get('project') ?? ''))
      case '/api/pm/usage-history': return ok(this.usageHistory(q))
      case '/api/pm/overview': return ok({ enabled: true, projects: this.projects, templates: [{ id: 'standard', version: 1 }] })
      case '/api/pm/project': return this.projects.some(p => p.key === q.get('key'))
        ? ok({ workflow: P.TEMPLATE, log: [] })
        : { status: 404, body: { error: 'Project not found' } }
      case '/api/pm/board': return ok(q.get('view') === 'summary' ? summaryOf(this.board(), this.clock.now(), true, q.get('cards')) : this.board())
      case '/api/pm/archived': {
        const { cards } = this.board()
        if (q.has('pr')) return ok({ status: prView(cards, q.get('pr')!) })
        if (q.has('waitingFor')) return ok(goesWhenDone(q.get('waitingFor')!, cards))
        return ok({ card: cards.find(c => c.id === q.get('id')) ?? null })
      }
      case '/api/pm/handle': return ok(toHandle(this.board().cards))
      case '/api/pm/logins': return ok([])
    }
    return null
  }

  post(path: string, body: Record<string, unknown>): Reply | null {
    // The files a task's To review names (the demo has WEB-10's two documents).
    if (path === '/api/pm/task-files') return ok({ found: taskFiles(body.task, body.paths) })
    const t = this.tasks.find(x => x.id === body.id)
    if (path === '/api/pm/step-user' && t) return this.press(t)
    if (path === '/api/pm/review-hide' && t) return this.hide(t, body)
    if (path === '/api/pm/answer' && t) return this.answer(t, String(body.text || ''))
    return null
  }

  // Snooze, dismiss or show an entry of Tasks to review: the task itself stays as it is.
  private hide(t: Task, body: Record<string, unknown>): Reply {
    const now = this.clock.now()
    const until = snoozeEnd(body.until, now)
    if (body.show) this.hidden = show(this.hidden, t.id)
    else if (body.dismiss) this.hidden = dismiss(this.hidden, this.board().cards.find(c => c.id === t.id)!, now)
    else if (until !== undefined) this.hidden = snooze(this.hidden, this.board().cards.find(c => c.id === t.id)!, until, now)
    else return { status: 400, body: { error: 'until, dismiss or show', code: 'bad_input' } }
    return ok({ ok: true })
  }

  private set(t: Task, patch: Partial<Task>) {
    const next = { ...t, ...patch }
    this.tasks = this.tasks.map(x => (x.id === t.id ? next : x))
    return next
  }

  private log(t: Task, by: string, text: string) { return [...t.log ?? [], { at: this.clock.now(), by, text }] }

  // The step's button (Merge): the task moves on; an engine action (the merge)
  // then ends in a moment, as if it went through.
  private press(t: Task): Reply {
    const r = onEvent(this.plan(t), t.step!, { kind: 'user' }, this.clock.now())
    if (r.refused) return { status: 409, body: { error: r.refused, code: 'refused' } }
    const next = this.set(t, { step: r.state, log: this.log(t, 'you', 'Approved') })
    if (!r.state.done) {
      this.clock.setTimeout(() => {
        const cur = this.tasks.find(x => x.id === t.id)!
        this.set(cur, { step: { ...cur.step!, at: this.plan(cur).length - 1, done: true, yourTurn: undefined }, log: this.log(cur, 'engine', 'Merged PR #41 (demo: nothing was merged)') })
      }, 2500)
    }
    return ok({ task: publicTask(next) })
  }

  // An answer to the agent's question: it goes back to work.
  private answer(t: Task, text: string): Reply {
    if (t.state !== 'waiting') return { status: 409, body: { error: 'The task no longer waits', code: 'stale' } }
    const { waiting: _w, waitKind: _k, question: _q, questionTldr: _t, ...rest } = t
    this.tasks = this.tasks.map(x => (x.id === t.id ? { ...rest, state: 'working', log: this.log(t, 'you', `Answered: ${text}`) } : x))
    return ok({ ok: true })
  }
}
