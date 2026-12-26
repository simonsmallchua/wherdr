// herdr-core agents: what the screen says (WHR-260). hc often reports no status
// for Claude Code (no OSC 7501) and never describes a question, so the visible
// screen (terminal.read) fills in `prompt`, `interaction` and, when core
// reports nothing, the status. Reads are cached, bounded and never fatal.
import type { Choices, ClaudeScreen, OmpActivity, OmpStatus, Pane } from '../../shared/types'
import { classifyScreen, confirmedInput } from '../../shared/interactiveScreen'
import { codexError } from '../../shared/codexError'
import { hasTranscript } from '../../shared/agentKind'
import { parseOmpStatus } from '../../shared/ompStatus'
import { parseChoices, parseOmpPrompt, looseIdentity, callIdentity, pickCall, completeClaudeAsk, type ClaudeAsked } from './choices'
import type { PendingCall } from './promptDetail'
import { queueSendNow, readDraft, sameText } from './coreDraft'
import { lastSentText, sendingTo } from './submitting'
import { fieldHolds } from '../../shared/queuedMatch'
import { parseClaudeActivity, parseClaudeBackground, parseClaudeScreen } from './claudeScreen'
import { ompActivityOf, parseOmpActivity } from './ompActivity'

const WORKING = /\besc(?:ape)? to interrupt\b/i
// Antigravity's running turn offers "esc to cancel"; its pickers number their
// options, so a visible option list rules the turn out.
const AGY_WORKING = /\besc(?:ape)? to cancel\b/i
// agy 1.5.14's live status line (a braille spinner, "⣷  Running command...")
// and a running background command in its footer, neither mentioning cancel.
const AGY_SPINNER = /^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s+\S.*(?:\.\.\.|…)/m
const AGY_RUNNING = /^\s*●\s+\[\d{2}:\d{2}:\d{2}\]\s+.*\brunning\s*$/m
const NUMBERED_OPTION = /^\s*[❯›>]?\s*\d{1,2}\.\s+\S/m
// Claude's trust boxes (its own folder; a folder added with --add-dir, WHR-648):
// unnumbered options ("❯ No, exit / Yes, add it"), so they need the non-strict
// reading even while core reports no status. Only the live box counts (WHR-659): the
// question, then at the bottom of the screen its options (one marked ❯, one "Yes,") and
// the confirm legend, nothing after. A reply that quotes the box sits above the prompt.
// Wraps to more lines on a narrow screen.
const TRUST_QUESTION = /Is\s+this\s+a\s+(?:project|directory|folder)\s+you\s+created\s+or\s+one\s+you\s+trust\?/
const TRUST_LEGEND = /^\s*Enter\s+to\s+confirm\s*·\s*Esc\s+to\s+cancel\s*$/
const TRUST_YES = /^\s*(?:❯\s*)?(?:\d+\.\s+)?Yes,/
export function asksTrust(text: string): boolean {
  const lines = text.trimEnd().split('\n').slice(-40)
  // The legend, possibly wrapped: the last non-blank lines up to the blank line above them.
  let i = lines.length
  while (i > 0 && lines[i - 1]!.trim()) i--
  if (!TRUST_LEGEND.test(lines.slice(i).join(' '))) return false
  while (i > 0 && !lines[i - 1]!.trim()) i--
  // The options: the non-blank lines right above it.
  const end = i
  while (i > 0 && lines[i - 1]!.trim()) i--
  const options = lines.slice(i, end)
  return options.some(l => TRUST_YES.test(l)) && options.some(l => /^\s*❯/.test(l))
    && TRUST_QUESTION.test(lines.slice(0, end).join('\n'))
}
// Antigravity's unnumbered `>` picker (workspace trust, permissions): its
// navigation legend is what distinguishes it from the plain `>` input prompt.
const AGY_PICKER = /(?:↑\/↓\s*Navigate\s*·\s*enter\s*(?:Confirm|Select)|Do you trust the contents of this project\?)/i
// Claude's spinner line: "✻ Pondering… (12s · ↑ 1.2k tokens)".
const SPINNER = /^\s*[*✢✳✶✻✽·]\s+\S.*…\s*\(\d+[smh]/

export interface CoreReading {
  status: 'working' | 'blocked' | 'idle' | null
  choices: Choices | null
  interaction: NonNullable<Pane['interaction']>
}

// Pure: screen text of an agent -> what to show. `status`: core's own, if any.
export function readCoreScreen(text: string, agent: string | null | undefined, status: string | null | undefined): CoreReading {
  const tail = text.trimEnd().split('\n').slice(-14).join('\n')
  const working = WORKING.test(tail)
    || (agent === 'agy' && !NUMBERED_OPTION.test(tail)
      && (AGY_WORKING.test(tail) || AGY_SPINNER.test(tail) || AGY_RUNNING.test(tail)))
    || tail.split('\n').some(l => SPINNER.test(l))
  let choices: Choices | null = null
  if (!working) {
    choices = agent === 'omp' ? parseOmpPrompt(text) : parseChoices(text, {
      agent,
      strict: status !== 'blocked'
        && !(agent === 'claude' && asksTrust(text))
        && !(agent === 'agy' && AGY_PICKER.test(tail)),
    })
    if (choices) choices.identity = looseIdentity(choices)
  }
  const known = status && status !== 'unknown' ? status : null
  const derived = known ? null : working ? 'working' : choices ? 'blocked' : confirmedInput(text, agent) ? 'idle' : null
  // `screen`/`menu` cards have no core route yet: such screens stay terminals.
  const interaction = (derived || known) === 'working' ? 'working'
    : classifyScreen({ text, agent, choices, status: known || derived || 'unknown' })
  // hc reports a starting Codex as idle while its folder-trust question is up:
  // a question on screen is Your turn whatever core says.
  // Never for a Claude whose choices are not its live trust box (a reply quoting one).
  if (known === 'idle' && choices && interaction === 'native' && (agent !== 'claude' || asksTrust(text))) return { status: 'blocked', choices, interaction }
  return { status: derived, choices, interaction }
}

export interface TranscriptDeps {
  asked?: (p: Pane) => Promise<ClaudeAsked[]>
  pending?: (p: Pane) => Promise<PendingCall[]>
}
// The question on screen completed by the transcript (WHR-607): Claude's
// AskUserQuestion, or the tool call a permission asks for. Its id becomes the
// card's identity, and its full command the card's detail (never cut by the width).
export async function withTranscript(deps: TranscriptDeps, p: Pane, choices: Choices, text: string): Promise<Choices> {
  if (p.agent === 'claude' && deps.asked) {
    const asked = completeClaudeAsk(choices, await deps.asked(p).catch(() => []))
    if (asked !== choices) return asked
  }
  if (!deps.pending || !['claude', 'codex', 'omp'].includes(p.agent || '')) return choices
  const call = pickCall(await deps.pending(p).catch(() => []), text, choices)
  return call ? { ...choices, detail: call.detail, identity: callIdentity(call.call) } : choices
}

export interface CoreScreenDeps extends TranscriptDeps {
  call: (method: string, params: object, timeout: number) => Promise<{ text?: string }>
  viewed: (id: string) => boolean
  /** Colored screen (see corePaint): without it, no draft is shown. */
  colors?: (p: Pane) => Promise<string>
  /** Ask for a poll in `ms`: a suppressed 'terminal' wants its second read. */
  wake?: (ms: number) => void
  now?: () => number
}

const VIEWED_MS = 1000
const IDLE_MS = 5000
// An unconfirmed 'terminal' observation is re-read at this faster pace so a
// real interactive screen still opens quickly on an otherwise quiet server.
const CONFIRM_MS = 250
const MAX_READS = 6
// A draft is shown once it stayed the same this long (not while someone types it)
// and the colored screen confirms it.
const DRAFT_MS = 2000
// A new agent that is not yet at a question or at work (Claude starting before its trust
// box, a Codex that hc already calls idle) is read at every poll during its first
// STARTUP_MS, not at the background pace: the poll its drawing triggers then shows the
// question at once, in step with the card's preview.
const STARTUP_MS = 30_000
// After a key from the key bar, the agent is read at every poll this long, and a changed
// draft is shown at once: the change is the key's, nobody is typing it.
const KEYED_MS = 2000
// A working Claude whose screen still shows the last turn's end this long after core
// said it works has really ended its turn (only background jobs run).
const TURN_START_MS = 3000

// What one screen text says, kept while the text, the agent and core's status
// stay the same: most polls see the screens they saw before.
interface Parsed { agent: string | null | undefined, status: string | null | undefined, r: CoreReading, error: ReturnType<typeof codexError>, sendNow: boolean, draft?: ReturnType<typeof readDraft>, claude?: ClaudeScreen | null, verb?: string | null }

export function createCoreScreens(deps: CoreScreenDeps) {
  const now = deps.now ?? Date.now
  const cache = new Map<string, { at: number, text: string, open?: boolean, working?: boolean, parsed?: Parsed, background?: string | null }>()
  const born = new Map<string, number>()
  const failed = new Set<string>()
  const drafts = new Map<string, { text: string, since: number, real?: boolean }>()
  const keyed = new Map<string, number>()
  // omp's status line and context gauge, kept between reads (an unviewed resting omp
  // is read at the background pace), and its running step while it works.
  const omps = new Map<string, { at: number, status: OmpStatus | null, activity?: OmpActivity | null }>()
  // Consecutive 'terminal' observations per pane, keyed to the read that
  // produced them (at): a frame caught mid-redraw (footer or rule not yet
  // painted, a resize) classifies 'terminal' for one read, and the window that
  // opens on it flaps. Only a reading seen in two consecutive reads is
  // published; while unconfirmed the pane keeps its last published interaction
  // instead of dropping to 'unknown'. Re-parsing the same cached text never counts.
  const terms = new Map<string, { at: number, streak: number, published?: NonNullable<Pane['interaction']> }>()
  const terminalPending = (id: string) => {
    const t = terms.get(id)
    return Boolean(t && t.streak > 0 && t.published !== 'terminal')
  }
  const isKeyed = (id: string) => (keyed.get(id) ?? -Infinity) > now()
  const read = async (p: Pane) => {
    try {
      const r = await deps.call('terminal.read', { terminal: p.coreAddress, lines: 0 }, 3000)
      const text = String(r?.text ?? '')
      const old = cache.get(p.id)
      cache.set(p.id, { at: now(), text, working: p.status === 'working', ...(old?.text === text ? { parsed: old.parsed, background: old.background } : {}) })
      failed.delete(p.id)
    } catch { failed.add(p.id) }
  }
  function readOmpStatus(p: Pane) {
    const c = cache.get(p.id)
    let o = omps.get(p.id)
    if (c && !failed.has(p.id) && o?.at !== c.at) {
      const parsed = parseOmpStatus(c.text)
      // A screen without the gauge (a full-screen panel) keeps the last one, marked old.
      const status = parsed ? { ...parsed, meters: parsed.meters ?? o?.status?.meters ?? null, metersFresh: Boolean(parsed.meters) && p.status === 'working' }
        : o?.status ? { ...o.status, metersFresh: false } : null
      // The step of this turn only: a read from before it (or at rest) has none.
      const activity = p.status === 'working' && c.working ? ompActivityOf(parseOmpActivity(c.text), o?.activity, c.at) : null
      omps.set(p.id, o = { at: c.at, status, activity })
    }
    if (p.status === 'working' && o?.activity) p.ompActivity = o.activity
    else delete p.ompActivity
    if (!o?.status) return
    // Read before this turn, or not read lately: the last known value.
    p.ompStatus = p.status === 'working' && !failed.has(p.id) ? o.status : { ...o.status, metersFresh: false }
  }
  return {
    forget: (id: string) => {
      cache.delete(id)
      // The screen we knew is gone: its terminal streak starts over.
      const t = terms.get(id)
      if (t) t.streak = 0
    },
    /** Keys were just pressed in this agent (key bar): read it again, its draft follows. */
    keyed: (id: string) => {
      cache.delete(id)
      if (drafts.has(id)) keyed.set(id, now() + KEYED_MS)
    },
    /** Fresh screen of one agent (before validating an answer). */
    async fresh(p: Pane): Promise<string> {
      const r = await deps.call('terminal.read', { terminal: p.coreAddress, lines: 0 }, 3000)
      return String(r?.text ?? '')
    },
    // Fills the agents of one state (in place). Working agents whose status core
    // reports are not read: normal activity is not a question. An open Claude
    // conversation still is, for its queue's "send now".
    async enrich(panes: Pane[]): Promise<void> {
      const agents = panes.filter(p => p.coreAddress && p.agent && !p.asleep && hasTranscript(p.agent)
        && (p.status !== 'working' || (p.agent === 'claude' && deps.viewed(p.id))))
      // A working omp is read too, for its context gauge only.
      const ompWorking = panes.filter(p => p.coreAddress && p.agent === 'omp' && p.status === 'working')
      const due = [...agents, ...ompWorking].filter(p => {
        const c = cache.get(p.id)
        if (!c || isKeyed(p.id) || (c.open && now() - (born.get(p.id) ?? 0) < STARTUP_MS)) return true
        // A screen read during the turn (omp's gauge) says nothing of the question that ends it.
        if (c.working && p.status !== 'working') return true
        return now() - c.at >= (!deps.viewed(p.id) ? IDLE_MS : terminalPending(p.id) ? CONFIRM_MS : VIEWED_MS)
      }).sort((a, b) => Number(deps.viewed(b.id)) - Number(deps.viewed(a.id))).slice(0, MAX_READS)
      await Promise.all(due.map(read))
      const alive = new Set(panes.map(p => p.id))
      for (const id of cache.keys()) if (!alive.has(id)) cache.delete(id)
      for (const id of born.keys()) if (!alive.has(id)) born.delete(id)
      for (const id of drafts.keys()) if (!alive.has(id)) drafts.delete(id)
      for (const id of keyed.keys()) if (!alive.has(id) || !isKeyed(id)) keyed.delete(id)
      for (const id of terms.keys()) if (!alive.has(id)) terms.delete(id)
      for (const id of omps.keys()) if (!alive.has(id) || panes.find(p => p.id === id)?.agent !== 'omp') omps.delete(id)
      for (const p of panes) if (p.agent === 'omp') readOmpStatus(p)
      // Work redraws the whole screen: a terminal streak never spans it. The
      // last published interaction stays (the first read after it is unconfirmed).
      for (const p of panes) {
        const t = p.status === 'working' ? terms.get(p.id) : undefined
        if (t) t.streak = 0
      }
      for (const p of agents) {
        const c = cache.get(p.id)
        if (!c) continue
        // Claude's turn is over and only background jobs run ("1 shell"): at rest, even when
        // core still reports the turn as working. A read from the first moments of a turn
        // (no verb drawn yet, the last turn's line still up) does not count.
        if (p.agent === 'claude' && !failed.has(p.id)) {
          const background = c.background === undefined ? c.background = parseClaudeBackground(c.text) : c.background
          const settled = p.status !== 'working' || (c.working && c.at - (p.since ?? 0) >= TURN_START_MS)
          if (background && settled) {
            p.background = background
            if (p.status === 'working') p.status = 'idle'
          } else delete p.background
        }
        if (c.parsed?.agent !== p.agent || c.parsed.status !== p.status) {
          c.parsed = { agent: p.agent, status: p.status, r: readCoreScreen(c.text, p.agent, p.status),
            error: p.agent === 'codex' ? codexError(c.text) : null, sendNow: queueSendNow(c.text, p.agent) }
        }
        const parsed = c.parsed
        const r = parsed.r
        if (!born.has(p.id)) born.set(p.id, c.at)
        const status = r.status || p.status
        c.open = status !== 'blocked' && status !== 'working'
        const choices = r.choices && r.interaction === 'native' ? await withTranscript(deps, p, r.choices, c.text) : null
        if (r.status) p.status = r.status
        // A task's agent at a trust box wherdr leaves to the user: its task waits (pmMechanic's syncWaits).
        if (r.status === 'blocked' && p.task && !p.wait && p.agent === 'claude' && asksTrust(c.text)) p.wait = 'permission'
        const error = parsed.error
        if (error) p.error = error
        else delete p.error
        const raw = failed.has(p.id) ? 'unknown' : r.interaction
        // Any agent can be caught mid-repaint: only a 'terminal' seen in two
        // consecutive reads is published (see terms).
        const prev = terms.get(p.id)
        // Only a new read (another c.at) advances the streak.
        const streak = raw !== 'terminal' ? 0 : prev?.at === c.at && prev.streak ? prev.streak : (prev?.streak ?? 0) + 1
        const published = raw === 'terminal' && streak < 2 ? prev?.published ?? 'unknown' : raw
        terms.set(p.id, { at: c.at, streak, published })
        p.interaction = published
        if (choices) p.prompt = choices
        if (parsed.sendNow) p.queueSendNow = true
        // wherdr is still submitting a message here (a photo becoming an image):
        // what its field holds is that message on its way, not "Not sent".
        if (p.agent === 'claude' && sendingTo(p.coreAddress)) p.sending = true
        // A working Claude's screen: the "!" command running (its output so far)
        // and its queue, which the transcript only has at the end (ChatView).
        if (p.agent === 'claude' && p.status === 'working' && !failed.has(p.id)) {
          const screen = parsed.claude === undefined ? parsed.claude = parseClaudeScreen(c.text, c.at) : parsed.claude
          if (screen) p.claudeScreen = screen
          // Its own verb ("✻ Orbiting…"), for the conversation's status line.
          const verb = parsed.verb === undefined ? parsed.verb = parseClaudeActivity(c.text) : parsed.verb
          if (verb) p.activity = verb
          else delete p.activity
        } else if (p.agent === 'claude') delete p.activity
        const draft = !failed.has(p.id) && r.interaction === 'input' && p.status !== 'working' ? (parsed.draft === undefined ? parsed.draft = readDraft(c.text, p.agent) : parsed.draft) : null
        let seen = drafts.get(p.id)
        if (!draft) drafts.delete(p.id)
        else {
          if (seen?.text !== draft.text) drafts.set(p.id, seen = { text: draft.text, since: isKeyed(p.id) ? c.at - DRAFT_MS : c.at })
          if (c.at - seen.since >= DRAFT_MS && deps.colors) {
            // Once per text: is it typed, or Claude's gray suggestion (same bytes on the plain screen)?
            seen.real ??= await deps.colors(p).then(ansi => sameText(readDraft(ansi, p.agent)?.text ?? '', draft.text), () => false)
            if (seen.real) p.draft = draft
            // Claude's field may show only "[Pasted text #N]": the message wherdr sent it, as the user wrote it (WHR-472).
            const own = seen.real ? lastSentText(p.coreAddress) : undefined
            if (own && fieldHolds(draft.text, own, true, true)) p.inputText = own
          }
        }
      }
      // An unconfirmed 'terminal' on a viewed pane waits for its second read,
      // CONFIRM_MS away: ask for that poll instead of the next core event.
      if (deps.wake && agents.some(p => deps.viewed(p.id) && terminalPending(p.id))) deps.wake(CONFIRM_MS)
    },
  }
}
