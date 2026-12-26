// Is an agent at rest, by its conversation file alone? Only when the file's end proves it: the program's own
// mark that the last turn ended with a reply, and nothing after it but the few records known to mean
// nothing. Any other record, an undated or unreadable one included, is no proof (agentSleep.ts).
import { agentMessages, typedText } from '../../shared/agentMessage'
import { imageTagCount, uploadNames } from '../../shared/queuedMatch'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Said { text: string, at: number }
/** `last`: the last message it was given (images: how many it has), null when it has none; `said`: its replies since the user's own last one, newest first. */
export interface Rest { last: Said & { images: number } | null, said: Said[] }

// What a record of the last turn, or of one before it, is: a reply, a message given to the agent, what the
// program adds by itself (undefined), or what makes the file no proof (null).
type Part = { said: string } | { given: string, images: number } | undefined | null
interface Kind {
  /** May follow the end of a turn. */
  nothing: (r: Json) => boolean
  /** Ends a turn with a reply. */
  ends: (r: Json) => boolean
  /** `end`: the record that ended the last turn. `last`: no reply of it was seen yet. */
  part: (r: Json, end: Json, last: boolean) => Part
}
const texts = (c: unknown, type: string) => typeof c === 'string' ? [c] : Array.isArray(c) ? (c as Json[]).filter(p => p?.type === type).map(p => String(p.text ?? '')) : []
const images = (c: unknown) => Array.isArray(c) ? (c as Json[]).filter(p => /image/.test(p?.type)).length : 0

const claude: Kind = {
  nothing: r => /^(?:last-prompt|ai-title|custom-title|mode|permission-mode|session-owner|atis-latch|api-request-route|cost-state)$/.test(r.type),
  ends: r => r.type === 'system' && r.subtype === 'turn_duration',
  part({ type, message: m, attachment: a, ...r }, _, last) {
    if (r.isSidechain || r.isMeta || r.isCompactSummary) return
    if (type === 'assistant') return last && (r.isApiErrorMessage || r.error || !/^(?:end_turn|stop_sequence)$/.test(m?.stop_reason)) ? null : { said: texts(m?.content, 'text').join('\n') }
    // One it took while it worked.
    const c = type === 'attachment' && a?.type === 'queued_command' ? a.prompt : type === 'user' ? m?.content : undefined
    if (c === undefined || (Array.isArray(c) && c.some(p => p?.type === 'tool_result'))) return
    const given = texts(c, 'text').join('\n')
    return /^\s*<task-notification>/.test(given) ? undefined : { given, images: images(c) }
  },
}
const codex: Kind = {
  nothing: () => false,
  ends: ({ type, payload: p }) => type === 'event_msg' && p?.type === 'task_complete' && !p.error && !!p.turn_id && !!p.last_agent_message?.trim(),
  part({ type, payload: p }, { payload: end }, last) {
    if (last && ((p?.type === 'task_started' && p.turn_id !== end.turn_id) || /^(?:turn_aborted|error)$/.test(p?.type))) return null
    if (type !== 'response_item' || p?.type !== 'message') return
    if (p.role === 'assistant') return { said: texts(p.content, 'output_text').join('\n') }
    if (p.role !== 'user') return
    // What Codex itself puts there.
    const all = texts(p.content, 'input_text'), own = all.filter(t => !/^\s*(?:# AGENTS\.md instructions for |<environment_context>)/.test(t))
    return all.length && !own.length ? undefined : { given: own.join('\n'), images: images(p.content) }
  },
}
const omp: Kind = {
  nothing: r => /^(?:model_usage|credential_pin|title_change|title)$/.test(r.type) || (r.type === 'custom' && /^(?:todo_hud_state|session_exit|session_activation)$/.test(r.customType)),
  ends: ({ type, message: m }) => type === 'message' && m?.role === 'assistant' && m.stopReason === 'stop' && !m.errorMessage && !(Array.isArray(m.content) && m.content.some((p: Json) => p?.type === 'toolCall')),
  part({ type, message: m }) {
    if (type !== 'message') return
    if (m?.role === 'assistant') return { said: texts(m.content, 'text').join('\n') }
    if (m?.role === 'user' && !m.synthetic) return { given: texts(m.content, 'text').join('\n'), images: images(m.content) }
  },
}
const KINDS: Record<string, Kind> = { claude, codex, omp }

/** null: not proven; 'more': the user's own last message is before `text` (`whole`: it is the file from its start). */
export function restOf(text: string, kind: string, whole: boolean): Rest | null | 'more' {
  const k = KINDS[kind]
  // Its last line is being written.
  if (!k || !text.endsWith('\n')) return null
  const rest: Rest = { last: null, said: [] }
  let end: Json | undefined
  for (let to = text.length - 1; to >= 0;) {
    const from = to && text.lastIndexOf('\n', to - 1) + 1, line = text.slice(from, to)
    to = from - 1
    if (!line) continue
    let r: Json
    try { r = JSON.parse(line) as Json } catch { return null }
    if (!r || typeof r !== 'object') return null
    if (!end) {
      if (k.nothing(r)) continue
      if (!k.ends(r) || Number.isNaN(Date.parse(r.timestamp))) return null
      end = r
    }
    const part = k.part(r, end, !rest.said.length), at = Date.parse(r.timestamp)
    if (part === null) return null
    if (!part) continue
    if (Number.isNaN(at)) return null
    if ('said' in part) {
      if (part.said.trim()) rest.said.push({ text: part.said, at })
      else if (!rest.said.length && kind === 'omp') return null
      continue
    }
    // Given after its last reply.
    if (!rest.said.length) return null
    const { given, images: n } = part
    rest.last ??= { text: typedText(given), at, images: Math.max(n, imageTagCount(given), uploadNames(given).length) }
    // Another agent's message answers nothing the user was asked.
    if (!agentMessages(given)) return rest
  }
  return !end ? null : whole ? rest.said.length ? rest : null : 'more'
}
