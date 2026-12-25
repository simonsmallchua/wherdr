import { createHash } from 'node:crypto'
import { AGENT_MESSAGE, agentMessages, isAgentMessage, typedText } from '../../shared/agentMessage'
import { withoutUploads } from '../../shared/queuedMatch'
import type { ChatItem, ClaudeQueueEntry } from '../../shared/types'
import type { DeliveredRecord } from './delivered'
import { clip } from './transcriptText'

// The items of a message typed into the agent: the user's (`item`), or, when
// `raw` (its text before any cut) was sent with `hc send`, one notice per
// message, the images on the first. All carry the row they come from (`ref`).
export function saidItems(item: ChatItem, raw = item.text): ChatItem[] {
  const sent = agentMessages(raw)
  if (!sent) return [item]
  const { pasted: _, ...first } = item
  return sent.map((m, i) => ({ ...(i ? { ts: item.ts, ...(item.ref ? { ref: item.ref } : {}) } : { ...first, raw }), role: 'notice', name: AGENT_MESSAGE, from: m.from, text: clip(m.text) }))
}

// A text the user sent from wherdr that reads as an agent's message (a wrapper
// they pasted alone): its fingerprint, kept with its delivery (delivered.ts).
export const wrapperHash = (text: string) => createHash('sha256').update(typedText(text).replace(/\s+/g, ' ')).digest('hex')
export const sentWrapperHash = (text: string) => {
  const typed = withoutUploads(text)
  return agentMessages(typed) ? wrapperHash(typed) : undefined
}

// The transcript's time against the server's, as the app's LANDED_SKEW_MS.
const SKEW_MS = 10_000
const since = (r: DeliveredRecord, ts: string | null) => Boolean(ts) && Date.parse(ts!) >= r.at - SKEW_MS

// What the user sent from wherdr stays theirs, though it reads as an agent's:
// each delivery claims the first such message at or after its time. `raw`
// (what tells) goes no further than the server.
export function ownSends(items: ChatItem[], sent: DeliveredRecord[]): ChatItem[] {
  if (!items.some(i => i.raw !== undefined)) return items
  const waiting = sent.filter(r => r.hc)
  const out: ChatItem[] = []
  let mine = false
  for (const it of items) {
    if (it.raw === undefined) {
      // The next messages of the same text.
      if (mine && isAgentMessage(it)) continue
      mine = false
      out.push(it)
      continue
    }
    const { raw, ...rest } = it
    const hash = waiting.length ? wrapperHash(raw) : ''
    const at = waiting.findIndex(r => r.hc === hash && since(r, it.ts))
    mine = at >= 0
    if (!mine) { out.push(rest); continue }
    waiting.splice(at, 1)
    const { name: _, from: __, ...own } = rest
    out.push({ ...own, role: 'user', text: clip(typedText(raw)) })
  }
  return out
}

// The same for Claude's queue: the user's entry shows as waiting, whole.
export const ownQueue = (queue: ClaudeQueueEntry[], sent: DeliveredRecord[]): ClaudeQueueEntry[] => queue.map((q) => {
  if (q.raw === undefined) return q
  const { raw, agent, ...rest } = q
  const hash = sent.some(r => r.hc) ? wrapperHash(raw) : ''
  return sent.some(r => r.hc && r.hc === hash && since(r, q.ts)) ? { ...rest, text: typedText(raw) } : { ...rest, agent }
})
