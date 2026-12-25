import { AGENT_MESSAGE, agentMessages } from '../../shared/agentMessage'
import type { ChatItem } from '../../shared/types'
import { clip } from './transcriptText'

// The items of a message typed into the agent: the user's (`item`), or, when
// `raw` (its text before any cut) was sent with `hc send`, one notice per
// message, the images on the first.
export function saidItems(item: ChatItem, raw = item.text): ChatItem[] {
  const sent = agentMessages(raw)
  if (!sent) return [item]
  const { pasted: _, ...first } = item
  return sent.map((m, i) => ({ ...(i ? { ts: item.ts } : first), role: 'notice', name: AGENT_MESSAGE, from: m.from, text: clip(m.text) }))
}
