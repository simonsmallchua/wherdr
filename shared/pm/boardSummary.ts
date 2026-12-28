// The board's summary view, `GET /api/pm/board?view=summary&projects=A,B`: the cards of the
// named projects without what only a card's sheet needs (description, log, plan, the whole step state,
// reports, times), what its card on the board shows worked out from them instead, each with the one native answer to "does this wait for the user" (`waitsOnYou`,
// the rule of Tasks to handle) and the user's snooze or dismissal (`hidden`). A pure projection of
// the cards the board already builds: the server (pmBoard.ts) picks the tasks, this keeps the shape.
import { branchLine, cardStatus, mergeGoesNow, mergeStuck, mergeWaits, needsPerson, prUpdating, waitsOnYou, type BranchLine, type Board, type Card, type CardStatus, type BoardProject } from './board'
import { canCheckGithub } from './ghCheck'
import { turnText } from './refusal'
import type { StepState } from './steps'
import { KEY_RE } from './project'

export const SUMMARY_VERSION = 1
// A filter names projects by the key they have now, the one they had before a rename or their
// fixed key (projectKey.ts projectOf); the longest key is 10 characters. A longer list is a mistake.
export const SUMMARY_MAX_PROJECTS = 64

// What a card tells without its sheet. Optional fields are absent when empty, as on the full card.
// `waitsOnYou` is the board's one rule (board.ts waitsOnYou): a badge, not done, not snoozed or
// dismissed, project management on, and either no agent working or a need only a person meets. `yourTurn` stays when it is
// hidden, so a consumer can say "snoozed" instead of "nothing".
export interface SummaryCard {
  id: string // the stored id: stable for good
  shown: string // the id as the user sees it now
  project: string // the project's fixed key
  color?: string
  title: string
  tags: string[]
  links: { label: string, url: string }[]
  kind?: 'feature'
  feature?: string
  column: string
  phase: Card['phase']
  step?: string
  holder: Card['holder']
  waitsOnYou: boolean
  yourTurn?: string
  hidden?: Card['hidden']
  needsHuman?: Card['needsHuman']
  setupFallback?: Card['setupFallback']
  needsPerson?: true // what needs a person whatever its agent does (a *Needs you now* item, a question, a red CI)
  userLabel?: string
  asks?: { kind: NonNullable<Card['asks']>['kind'], text: string } // the first line only: the whole question is on the card's sheet
  stopped?: Card['stopped']
  stall?: Card['stall']
  held?: string
  parked?: Card['parked']
  after?: string[]
  mergeAfter?: string[]
  sameFiles?: string
  queue?: number
  queueOut?: string
  status?: CardStatus // the card's status line, as the board words it
  prNow?: string
  pr?: Card['pr']
  branch?: string
  terminal?: string
  report?: { at: number, block: boolean, text: string } // a problem the user reported, open: its first line (the whole on the sheet)
  // What the board's card shows, from the step state and times the summary leaves out.
  state?: Pick<StepState, 'started' | 'since'> & Partial<Pick<StepState, 'done' | 'abandoned' | 'markedDone' | 'noChange'>>
  times?: { total: number } // start to done, once done
  turn?: string // what Your turn says when it is not yourTurn itself ('' none: the agent fixes a refusal, turnText)
  mergeStuck?: string // an approved merge the engine cannot go on with alone (mergeStuck)
  merging?: string // an approved merge on its way: what it waits for (mergeGoesNow, mergeWaits)
  updating?: true // its PR being brought up to date: not the user's turn meanwhile (prUpdating)
  line?: BranchLine // the branch its work goes into, when a step names it (branchLine without the project's base)
  checkable?: true // Check on GitHub applies (canCheckGithub)
  machine?: string
  removable?: true
  order?: string
  closed?: true
}

// base, machines and types: the board's branch line, Start on… and Add a task.
export interface BoardSummaryProject extends Pick<BoardProject, 'key' | 'label' | 'aliases' | 'name' | 'color' | 'kind' | 'workspace' | 'columns' | 'base' | 'machines' | 'types'> {}

// readAt: the server's clock when it read the tasks. archived: the count per named project, as on the full board.
export interface BoardSummary { v: typeof SUMMARY_VERSION, readAt: number, projects: BoardSummaryProject[], cards: SummaryCard[], archived: Record<string, number> }

export const summaryProject = (p: BoardProject): BoardSummaryProject => ({
  key: p.key, name: p.name, columns: p.columns, types: p.types, ...(p.base ? { base: p.base } : {}), ...(p.machines ? { machines: p.machines } : {}),
  ...(p.label ? { label: p.label } : {}), ...(p.aliases ? { aliases: p.aliases } : {}), ...(p.color ? { color: p.color } : {}),
  ...(p.kind ? { kind: p.kind } : {}), ...(p.workspace ? { workspace: p.workspace } : {}),
})

// A card as the summary tells it. No agent's live state is known to the server (waitsOnYou's `working`).
// enabled: project management is on; off, nothing waits for the user (GET /api/pm/handle lists none), the card says the rest.
export function summaryCard(c: Card, enabled = true): SummaryCard {
  const status = cardStatus(c), s = c.state, turn = turnText(c), stuck = mergeStuck(c), line = branchLine(c)
  const merging = mergeGoesNow(c) ? mergeWaits(c) : undefined
  return {
    id: c.id, shown: c.shown, project: c.project, ...(c.color ? { color: c.color } : {}), title: c.title, tags: c.tags, links: c.links,
    ...(c.kind ? { kind: c.kind } : {}), ...(c.feature ? { feature: c.feature } : {}),
    column: c.column, phase: c.phase, ...(c.step ? { step: c.step } : {}), holder: c.holder,
    waitsOnYou: enabled && waitsOnYou(c),
    ...(c.yourTurn ? { yourTurn: c.yourTurn } : {}), ...(c.hidden ? { hidden: c.hidden } : {}),
    ...(c.needsHuman ? { needsHuman: c.needsHuman } : {}), ...(needsPerson(c) ? { needsPerson: true as const } : {}),
    ...(c.userLabel ? { userLabel: c.userLabel } : {}),
    ...(c.setupFallback ? { setupFallback: c.setupFallback } : {}),
    ...(c.asks ? { asks: { kind: c.asks.kind, text: c.asks.text } } : {}),
    ...(c.stopped ? { stopped: c.stopped } : {}), ...(c.stall ? { stall: c.stall } : {}), ...(c.held ? { held: c.held } : {}),
    ...(c.parked ? { parked: c.parked } : {}), ...(c.after ? { after: c.after } : {}), ...(c.mergeAfter ? { mergeAfter: c.mergeAfter } : {}),
    ...(c.sameFiles ? { sameFiles: c.sameFiles } : {}), ...(c.queue ? { queue: c.queue } : {}), ...(c.queueOut ? { queueOut: c.queueOut } : {}),
    ...(status ? { status } : {}), ...(c.prNow ? { prNow: c.prNow } : {}), ...(c.pr ? { pr: c.pr } : {}), ...(c.branch ? { branch: c.branch } : {}),
    ...(c.terminal ? { terminal: c.terminal } : {}),
    ...(c.report ? { report: { at: c.report.at, block: c.report.block, text: c.report.text.split('\n')[0]!.slice(0, 200) } } : {}),
    ...(s ? { state: { started: s.started, ...(s.since !== undefined ? { since: s.since } : {}), ...(s.done ? { done: true } : {}), ...(s.abandoned ? { abandoned: true as const } : {}), ...(s.markedDone ? { markedDone: true as const } : {}), ...(s.noChange ? { noChange: s.noChange } : {}) } } : {}),
    ...(c.times?.total !== undefined ? { times: { total: c.times.total } } : {}),
    ...(turn !== c.yourTurn ? { turn: turn ?? '' } : {}), ...(stuck ? { mergeStuck: stuck } : {}), ...(merging ? { merging } : {}),
    ...(prUpdating(c) ? { updating: true as const } : {}), ...(line ? { line } : {}), ...(canCheckGithub(c) ? { checkable: true as const } : {}),
    ...(c.machine ? { machine: c.machine } : {}), ...(c.removable ? { removable: true as const } : {}), ...(c.order ? { order: c.order } : {}), ...(c.closed ? { closed: true as const } : {}),
  }
}

// What the board's ETag hashes (server/utils/http.ts): the answer without its read time, so an
// unchanged board polled again is a 304.
export const boardTagPart = <T extends object>(out: T): T => ('readAt' in out ? { ...out, readAt: 0 } : out)
// A whole board as its summary (the demo, tests): the server builds it from the projects it picks (pmBoard.ts).
export const summaryOf = (b: Board, readAt: number, enabled = true, part?: string | null): BoardSummary =>
  ({ v: SUMMARY_VERSION, readAt, projects: b.projects.map(summaryProject), archived: b.archived ?? {},
    cards: b.cards.filter(c => !part || (part === 'done') === (c.phase === 'done')).map(c => summaryCard(c, enabled)) })

// cards: only the active ones (every lane but Done) or only the done ones still on the board; none: both.
export type SummaryCards = 'active' | 'done'
export type BoardQuery = { view: 'full' } | { view: 'summary', projects?: string[], cards?: SummaryCards } | { refused: string }

// The query of GET /api/pm/board. None, or `view=full`: the whole board, as it always was (any other
// parameter is ignored, as before). `view=summary` takes only `projects`, a comma-separated list of
// project keys, and `cards`, active or done (the board reads its active lanes first); an unknown parameter, a repeated one, an empty name or a name that is no key is
// refused, so a typo never reads as "no filter". `projects` without `view=summary` is refused too: the
// full board has no filter, and a consumer that sent one would take everything for a filtered answer.
export function parseBoardQuery(q: Record<string, unknown>): BoardQuery {
  const view = q.view
  if (view === undefined && q.projects === undefined) return { view: 'full' }
  if (view !== undefined && view !== 'summary' && view !== 'full') return { refused: 'view: summary or full' }
  if (view !== 'summary') return q.projects === undefined ? { view: 'full' } : { refused: 'projects: only with view=summary' }
  const unknown = Object.keys(q).find(k => k !== 'view' && k !== 'projects' && k !== 'cards')
  if (unknown !== undefined) return { refused: `Unknown parameter: ${unknown.slice(0, 40)}` }
  if (q.cards !== undefined && q.cards !== 'active' && q.cards !== 'done') return { refused: 'cards: active or done' }
  const cards = q.cards === undefined ? {} : { cards: q.cards as SummaryCards }
  if (q.projects === undefined) return { view: 'summary', ...cards }
  if (typeof q.projects !== 'string') return { refused: 'projects: one comma-separated list' }
  const names = q.projects.split(',').map(n => n.trim().toUpperCase())
  if (names.some(n => !KEY_RE.test(n))) return { refused: 'projects: comma-separated project keys' }
  if (names.length > SUMMARY_MAX_PROJECTS) return { refused: `projects: at most ${SUMMARY_MAX_PROJECTS}` }
  return { view: 'summary', projects: [...new Set(names)], ...cards }
}
