import type { ChatItem, MessageSender } from './types'

// A message another terminal sent with `hc send`: herdr-core types it into the
// agent as <hc from="t7 review" reach="…">…</hc> (any attributes, in any order;
// `from` is an address, `machine/t7` from another machine, with the terminal's
// name when it has one). In the conversation it is another agent's message
// (a notice, ChatView.vue), never the user's.
export const AGENT_MESSAGE = 'hc'
export const isAgentMessage = (i: Pick<ChatItem, 'role' | 'name'>) => i.role === 'notice' && i.name === AGENT_MESSAGE

const OPEN = /^<hc((?:\s+[\w-]+="[^"]*")+)\s*>/
const ADDRESS = /^(?:[^\s/]+\/)?t[0-9a-z]+(?: \S.*)?$/
const TAGS = /<hc\s[^>]*>|<\/hc>/g
// What omp puts before a message that arrives while it works.
const OMP_NOTE = /^<system-notice>\s*User interjection during work[^<]*<\/system-notice>\s*(?=<hc\s)/
// Claude Code's paste wrapper (a long send is a paste), and the image tags before the text.
const PASTE = /<pasted_content(?:\s[^>]*)?>\n?|\n?<\/pasted_content(?:\s[^>]*)?>/g
const IMAGE_TAGS = /^(?:\s*\[Image #\d+(?:, \d+x\d+)?\])+/

// The messages `raw` is made of; null when it holds anything else: the user may
// quote a wrapper in their own words, and a broken or unknown one stays as it is.
export function agentMessages(raw: string): { from: string, text: string }[] | null {
  if (!raw.includes('<hc ')) return null
  let rest = raw.replace(PASTE, '').replace(IMAGE_TAGS, '').trim().replace(OMP_NOTE, '')
  const out: { from: string, text: string }[] = []
  while (rest) {
    const open = OPEN.exec(rest)
    const from = open && /\sfrom="([^"]*)"/.exec(open[1]!)?.[1]?.trim()
    if (!open || !from || !ADDRESS.test(from)) return null
    // Its own closing tag: a message may quote whole wrappers.
    let depth = 0, end = -1
    for (const m of rest.matchAll(TAGS)) {
      depth += m[0] === '</hc>' ? -1 : 1
      if (!depth) { end = m.index; break }
    }
    // An opening tag quoted alone: the message goes to the end.
    if (end < 0 && rest.endsWith('</hc>')) end = rest.length - '</hc>'.length
    if (end < 0) return null
    out.push({ from, text: rest.slice(open[0].length, end).trim() })
    rest = rest.slice(end + '</hc>'.length).trim()
  }
  return out.length ? out : null
}

// The address in `from`, without the terminal's name.
export const senderAddress = (from: string) => from.split(' ')[0]!
// Who sent it, before the server names it (server/utils/agentSenders.ts).
export const senderOf = (i: Pick<ChatItem, 'from' | 'sender'>): MessageSender => i.sender ?? { name: i.from ?? '' }
