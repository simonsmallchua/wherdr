// Is an agent at rest, by its conversation file alone? Only when the file's end proves it: the program's own
// mark that the last turn ended with a reply, and nothing after it but the few records known to mean
// nothing. A record since its start that is not known here, has no certain date (lineDate.ts) or cannot be
// read is no proof (agentSleep.ts).
import { agentMessages, typedText } from '../../shared/agentMessage'
import { imageTagCount, uploadNames } from '../../shared/queuedMatch'
import { NEAR_MS, lineDate } from './lineDate'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Said { text: string, at: number }
/** `given`: the messages it was given since it started (images: how many each has); `said`: its replies since the user's own last one. Newest first. */
export interface Rest { given: (Said & { images: number })[], said: Said[] }

// What a record is: a reply, a message given to the agent, what the program adds by itself (undefined), or
// what makes the file no proof (null).
type Part = { said: string } | { given: string, images: number } | undefined | null
interface Kind {
  /** Records with no date, by their type. */
  undated: RegExp
  /** Is it a dated record that is known? */
  known: (r: Json) => boolean
  /** May follow the end of a turn. */
  nothing: (r: Json) => boolean
  /** Ends a turn with a reply. */
  ends: (r: Json) => boolean
  /** `last`: no reply of the last turn was seen yet. */
  part: (r: Json, last: boolean) => Part
}
const texts = (c: unknown, type: string) => typeof c === 'string' ? [c] : Array.isArray(c) ? (c as Json[]).filter(p => p?.type === type).map(p => String(p.text ?? '')) : []
const images = (c: unknown) => Array.isArray(c) ? (c as Json[]).filter(p => /image/.test(p?.type)).length : 0
const has = (words: string) => { const all = new Set(words.split(/\s+/)); return (x: unknown) => all.has(String(x)) }

const CLAUDE_RECORD = has('user api-request api-request-shape call-started pr-link')
const CLAUDE_SYSTEM = has('stop_hook_summary turn_duration local_command informational compact_boundary api_error')
const CLAUDE_STOP = has('null end_turn stop_sequence tool_use max_tokens pause_turn refusal')
const CLAUDE_QUEUE = has('enqueue dequeue remove popAll')
const CLAUDE_ATTACHMENT = has(`agent_listing_delta auto_mode auto_mode_rules command_permissions compact_file_reference credential_org
  critical_system_reminder date deferred_tools_delta deferred_tools_record environment hook_success instructions invoked_skills
  mcp_instructions_delta model output_style output_style_instructions prompt_snapshot queued_command remote_session_change session_context
  silent_turn_reminder skill_listing thinking_drop total_tokens_reminder`)
// A slash command, as Claude writes it down.
const COMMAND = /^\s*(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>([^<]*)<\/command-name>[\s\S]*?(?:<command-args>([\s\S]*?)<\/command-args>|$)/
const claude: Kind = {
  undated: /^(?:last-prompt|ai-title|custom-title|mode|permission-mode|session-owner|atis-latch|api-request-route|api-request-blob|cost-state|file-history-snapshot|tools-used)$/,
  known: r => r.type === 'assistant' ? CLAUDE_STOP(r.message?.stop_reason ?? null) : r.type === 'system' ? CLAUDE_SYSTEM(r.subtype)
    : r.type === 'attachment' ? CLAUDE_ATTACHMENT(r.attachment?.type) : r.type === 'queue-operation' ? CLAUDE_QUEUE(r.operation) : CLAUDE_RECORD(r.type),
  nothing: r => /^(?:last-prompt|ai-title|custom-title|mode|permission-mode|session-owner|atis-latch|api-request-route|cost-state)$/.test(r.type),
  ends: r => r.type === 'system' && r.subtype === 'turn_duration',
  part({ type, message: m, attachment: a, ...r }, last) {
    if (r.isSidechain || r.isMeta || r.isCompactSummary) return
    if (type === 'assistant') return last && (r.isApiErrorMessage || r.error || !/^(?:end_turn|stop_sequence)$/.test(m?.stop_reason)) ? null : { said: texts(m?.content, 'text').join('\n') }
    // One it took while it worked; a command that starts no turn.
    const c = type === 'attachment' && a?.type === 'queued_command' ? a.prompt : type === 'user' ? m?.content : r.subtype === 'local_command' ? r.content : undefined
    if (c === undefined || (Array.isArray(c) && c.some(p => p?.type === 'tool_result'))) return
    const given = texts(c, 'text').join('\n')
    if (/^\s*<(?:task-notification|local-command-\w+|bash-std\w+)>/.test(given)) return
    const command = COMMAND.exec(given), shell = /^\s*<bash-input>([\s\S]*)<\/bash-input>\s*$/.exec(given)
    return { given: command ? `${command[1]} ${command[2] ?? ''}` : shell ? `!${shell[1]}` : given, images: images(c) }
  },
}
const OMP_RECORD = has('model_usage model_change title_change thinking_level_change session credential_pin compaction ttsr_injection reset_boundary service_tier_change branch_summary')
const OMP_ROLE = has('user toolResult developer custom pythonExecution')
const OMP_STOP = has('stop toolUse error aborted length')
const OMP_CUSTOM = has('tool_execution_start job_result date-cwd-reminder committed-head session_activation session_exit todo_hud_state system-prompt-digest')
const OMP_MESSAGE = has(`async-result eager-task-prelude pr-monitor eval-prelude-guide irc:incoming tool-command-mount-notice mcp-instructions-notice
  mid-run-todo-nudge eval-prelude-notice image-attachment launch-completion skill-prompt eval-state-context async-notify btw-inject workflow-notice
  interrupted-thinking skill-notice`)
const omp: Kind = {
  undated: /^title$/,
  known: ({ type, customType, message: m }) => type === 'message' ? m?.role === 'assistant' ? OMP_STOP(m.stopReason) : OMP_ROLE(m?.role)
    : type === 'custom' ? OMP_CUSTOM(customType) : type === 'custom_message' ? OMP_MESSAGE(customType) : OMP_RECORD(type),
  nothing: r => /^(?:model_usage|credential_pin|title_change|title)$/.test(r.type) || (r.type === 'custom' && /^(?:todo_hud_state|session_exit|session_activation)$/.test(r.customType)),
  ends: ({ type, message: m }) => type === 'message' && m?.role === 'assistant' && m.stopReason === 'stop' && !m.errorMessage && !(Array.isArray(m.content) && m.content.some((p: Json) => p?.type === 'toolCall')),
  part({ type, message: m }) {
    if (type !== 'message') return
    if (m?.role === 'assistant') return { said: texts(m.content, 'text').join('\n') }
    if (m?.role === 'user' && !m.synthetic) return { given: texts(m.content, 'text').join('\n'), images: images(m.content) }
  },
}
const KINDS: Record<string, Kind> = { claude, omp }

/** `since`: when the agent started. null: not proven; 'more': that, or the user's own last message, is before `text` (`whole`: it is the file from its start). */
export function restOf(text: string, kind: string, whole: boolean, since: number): Rest | null | 'more' {
  const k = KINDS[kind]
  // Its last line is being written.
  if (!k || !text.endsWith('\n')) return null
  const rest: Rest = { given: [], said: [] }
  // `before`: at the lines from before its start. `own`: the user's own last message was seen.
  let ended = false, before = false, near = false, own = false
  for (let to = text.length - 1; to >= 0;) {
    const from = to && text.lastIndexOf('\n', to - 1) + 1, line = text.slice(from, to)
    to = from - 1
    if (!line) continue
    let r: Json
    try { r = JSON.parse(line) as Json } catch { return null }
    if (!r || typeof r !== 'object') return null
    const at = lineDate(r.timestamp)
    if (at === null ? r.timestamp !== undefined || !k.undated.test(r.type) : !before && !k.known(r)) return null
    // A line from before its start, after one written since: one of the two dates is wrong.
    if (at !== null && at < since) { before = true; near ||= at >= since - NEAR_MS }
    else if (at !== null && before) return null
    if (!ended) {
      if (k.nothing(r)) continue
      if (!k.ends(r)) return null
      ended = true
    }
    if (at === null || (before && own)) continue
    const part = k.part(r, !rest.said.length)
    if (part === null) return null
    if (!part) continue
    if ('said' in part) {
      if (part.said.trim()) { if (!own) rest.said.push({ text: part.said, at }) }
      else if (!rest.said.length && kind === 'omp') return null
      continue
    }
    // Given after its last reply.
    if (!rest.said.length) return null
    const { given, images: n } = part
    if (!before) rest.given.push({ text: typedText(given), at, images: Math.max(n, imageTagCount(given), uploadNames(given).length) })
    // Another agent's message answers nothing the user was asked.
    own ||= !agentMessages(given)
  }
  return !ended || (whole && !rest.said.length) ? null : whole || (near && own) ? rest : 'more'
}
