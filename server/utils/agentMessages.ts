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
// A delivery is in the transcript within a day (Claude may queue it): the same
// words much later are another message, the delivery's own being further up.
const LAND_MS = 86_400_000
const since = (r: DeliveredRecord, ts: string | null) => Boolean(ts) && Date.parse(ts!) >= r.at - SKEW_MS && Date.parse(ts!) <= r.at + LAND_MS
// `raw` is what `r` sent. A receipt from before `hc` has the hash of its text only.
const sentAs = (raw: string) => {
  const hash = wrapperHash(raw), text = createHash('sha256').update(typedText(raw)).digest('hex')
  return (r: DeliveredRecord) => (r.hc ? r.hc === hash : r.hash === text)
}

// What the user sent from wherdr stays theirs, though it reads as an agent's:
// each delivery claims the first such message at or after its time. `raw`
// (what tells) goes no further than the server. `keep`: a receipt from before `hc`
// that matched, to be kept as the others are.
export function ownSends(items: ChatItem[], sent: DeliveredRecord[], keep?: (r: DeliveredRecord, hc: string) => void): ChatItem[] {
  if (!items.some(i => i.raw !== undefined)) return items
  const waiting = [...sent]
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
    const same = sentAs(raw)
    const at = waiting.findIndex(r => same(r) && since(r, it.ts))
    mine = at >= 0
    if (!mine) { out.push(rest); continue }
    const [r] = waiting.splice(at, 1)
    if (!r!.hc) keep?.(r!, wrapperHash(raw))
    const { name: _, from: __, ...own } = rest
    out.push({ ...own, role: 'user', text: clip(typedText(raw)) })
  }
  return out
}

// What a message found by the search was typed as: its first notice has it.
export const rawOf = (items: ChatItem[], found: ChatItem) => (isAgentMessage(found) ? items.slice(0, items.indexOf(found) + 1).findLast(i => i.raw !== undefined)?.raw : undefined)

// The same for one conversation's search hits, newest first: only whose they are.
export function ownHits<T extends Pick<ChatItem, 'role' | 'ts' | 'raw'> & { offset: number }>(hits: T[], sent: DeliveredRecord[]): Omit<T, 'raw'>[] {
  const waiting = [...sent]
  let last: { raw: string, offset: number, mine: boolean } | undefined
  return hits.toReversed().map(({ raw, ...hit }) => {
    if (raw === undefined) return hit
    if (last?.raw !== raw || last.offset !== hit.offset) {
      const same = sentAs(raw), at = waiting.findIndex(r => same(r) && since(r, hit.ts))
      if (at >= 0) waiting.splice(at, 1)
      last = { raw, offset: hit.offset, mine: at >= 0 }
    }
    return last.mine ? { ...hit, role: 'user' as const } : hit
  }).reverse()
}

// The same for Claude's queue: the user's entry shows as waiting, whole.
export const ownQueue = (queue: ClaudeQueueEntry[], sent: DeliveredRecord[]): ClaudeQueueEntry[] => queue.map((q) => {
  if (q.raw === undefined) return q
  const { raw, agent, ...rest } = q
  const same = sentAs(raw)
  return sent.some(r => same(r) && since(r, q.ts)) ? { ...rest, text: typedText(raw) } : { ...rest, agent }
})
