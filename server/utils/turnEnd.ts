// How an agent's last turn ended, from the end of its conversation file: the conversation as wherdr
// shows it leaves out what Codex says of a turn it gave up (agentSleep.ts).
type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

// What one record says of the turn: it ended with a reply (true), it did not (false), or nothing.
function codex({ type, payload: p }: Json): boolean | undefined {
  if (type !== 'event_msg' || !/^(?:(?:task|turn)_(?:started|complete|aborted)|error)$/.test(p?.type)) return
  return /_complete$/.test(p.type) && !p.error && !!p.last_agent_message?.trim()
}
function claude({ type, subtype, message, isSidechain, isMeta, isApiErrorMessage, error }: Json): boolean | undefined {
  if (isSidechain) return
  if (type === 'system' && subtype === 'api_error') return false
  if (type === 'assistant') return !isApiErrorMessage && !error && /^(?:end_turn|stop_sequence)$/.test(message?.stop_reason)
  // A command of its own, as /model, starts no turn.
  if (type === 'user' && !isMeta && !(typeof message?.content === 'string' && /^\s*<(?:command-name|local-command-)/.test(message.content))) return false
}
function omp({ type, message: m }: Json): boolean | undefined {
  if (type !== 'message') return
  if (m?.role === 'assistant') return m.stopReason === 'stop' && !m.errorMessage
  if (m?.role === 'user' || m?.role === 'toolResult') return false
}
const KINDS = { codex, claude, omp }

/** Did the last turn end by itself, with a reply? null: not known, no record says so before one that cannot be read. */
export function turnOver(text: string, kind: string): boolean | null {
  const says = KINDS[kind as keyof typeof KINDS]
  if (!says) return null
  for (const line of text.split('\n').reverse()) {
    if (!line) continue
    try {
      const over = says(JSON.parse(line) as Json)
      if (over !== undefined) return over
    } catch { return null }
  }
  return null
}
