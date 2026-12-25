import type { ChatItem, MessageSender } from './types'

// A message another terminal sent with `hc send`: herdr-core types it into the
// agent as <hc from="t7 review" reach="…">…</hc> (any attributes, in any order;
// `from` is an address, `machine/t7` from another machine, with the terminal's
// name when it has one). In the conversation it is another agent's message
// (a notice, ChatView.vue), never the user's. omp's own notices may have the
// same name, without a `from`.
export const AGENT_MESSAGE = 'hc'
export const isAgentMessage = <T extends Pick<ChatItem, 'role' | 'name' | 'from'>>(i: T): i is T & { from: string } => i.role === 'notice' && i.name === AGENT_MESSAGE && Boolean(i.from)

const OPEN = /\s*<hc((?:\s+[\w-]+="[^"]*")+)\s*>/y
const ADDRESS = /^(?:[^\s/]+\/)?t[0-9a-z]+(?: \S.*)?$/
const TAGS = /<hc\s[^>]*>|<\/hc>/g
const CLOSE = '</hc>'
// What omp puts before a message that arrives while it works.
const OMP_NOTE = /^<system-notice>\s*User interjection during work[^<]*<\/system-notice>\s*(?=<hc\s)/
// Claude Code's paste wrapper (a long send is a paste), and the image tags before the text.
const PASTE = /<pasted_content(?:\s[^>]*)?>\n?|\n?<\/pasted_content(?:\s[^>]*)?>/g
const IMAGE_TAGS = /^(?:\s*\[Image #\d+(?:, \d+x\d+)?\])+/

// What was typed, without what the agent put around it.
export const typedText = (raw: string) => raw.replace(PASTE, '').replace(IMAGE_TAGS, '').trim().replace(OMP_NOTE, '')

// The opening tag at `at` (spaces before it skipped): its sender, and where its text starts.
function openAt(text: string, at: number): { from: string, start: number } | null {
  OPEN.lastIndex = at
  const from = /\sfrom="([^"]*)"/.exec(OPEN.exec(text)?.[1] ?? '')?.[1]?.trim()
  return from && ADDRESS.test(from) ? { from, start: OPEN.lastIndex } : null
}

// Where the message opened just before `start` closes, -1 when it does not. A
// closing tag ends it only when nothing, or another message, follows: a message
// may quote whole wrappers, or one tag alone.
function closeOf(text: string, start: number): number {
  let depth = 1, early = false, unclosed = -1
  TAGS.lastIndex = start
  for (let m = TAGS.exec(text); m; m = TAGS.exec(text)) {
    if (m[0] !== CLOSE) { depth++; continue }
    depth--
    const end = m.index + CLOSE.length
    if (end !== text.length && !openAt(text, end)) { early ||= depth <= 0; continue }
    // Words after a first closing tag, then a whole wrapper: the user's own text.
    if (early ? depth < 0 : depth === 0) return m.index
    if (unclosed < 0) unclosed = m.index
  }
  return early ? -1 : unclosed
}

// The messages `raw` is made of; null when it holds anything else: the user may
// quote a wrapper in their own words, and a broken or unknown one stays as it is.
export function agentMessages(raw: string): { from: string, text: string }[] | null {
  if (!raw.includes('<hc ')) return null
  const text = typedText(raw)
  const out: { from: string, text: string }[] = []
  for (let at = 0; at < text.length;) {
    const open = openAt(text, at), end = open ? closeOf(text, open.start) : -1
    if (!open || end < 0) return null
    out.push({ from: open.from, text: text.slice(open.start, end).trim() })
    at = end + CLOSE.length
  }
  return out.length ? out : null
}

// The address in `from`, without the terminal's name.
export const senderAddress = (from: string) => from.split(' ')[0]!
// Who sent it, before the server names it (server/utils/agentSenders.ts).
export const senderOf = (i: Pick<ChatItem, 'from' | 'sender'>): MessageSender => i.sender ?? { name: i.from ?? '' }
