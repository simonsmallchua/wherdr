import type { ChatItem, ConversationHit } from '../../shared/types'
import { rawOf } from './agentMessages'
import { isAgentMessage } from '../../shared/agentMessage'
import { claudeParser, parseLines } from './transcripts'
import type { MachineFs } from './fsx'
import { excerpt, matchAt } from '../../shared/searchText'

export const SEARCH_WINDOW = 256 * 1024
export const SEARCH_BYTES_PER_AGENT = 8 * 1024 * 1024
export const SEARCH_MAX_RESULTS = 60
export const SEARCH_DEADLINE_MS = 5000

export { foldSearch, matchAt, excerpt } from '../../shared/searchText'

// `raw`: an agent message as typed, to tell the user's own (ownHits).
export type SearchHit = Omit<ConversationHit, 'pane' | 'agent' | 'title'> & Pick<ChatItem, 'raw'>
const isHitItem = (i: ChatItem) => i.role === 'user' || i.role === 'assistant' || isAgentMessage(i)

export function hitsInLine(line: string, kind: string, base: number, query: string, home = '', items: ChatItem[] = parseLines(line + '\n', kind, base, home)): SearchHit[] {
  return items.filter(isHitItem).flatMap(item => {
    const at = matchAt(item.text, query)
    const raw = rawOf(items, item)
    return at < 0 ? [] : [{ ...(raw === undefined ? {} : { raw }), role: item.role, text: item.text.slice(0, 180), excerpt: excerpt(item.text, at, 120, query), ts: item.ts, offset: base }]
  })
}

// Claude may give several queued messages in one text, and only its queue tells
// an agent's (`hc send`) from the user's, as in the conversation: such a line is
// read after the ones above it that hold agent messages, up to where it was queued.
const WRAPPER = '<hc '
const BEFORE_STEP = 1024 * 1024
function claudeBatches(fs: MachineFs, file: string, home: string, deadline: number) {
  // The lines with agent messages from `from` on, in order: read once for the whole walk.
  let above: { at: number, line: string }[] = []
  let from = Infinity
  const readAbove = async () => {
    const start = Math.max(0, from - BEFORE_STEP)
    const buf = await fs.read(file, start, from - start, Math.max(100, deadline - Date.now()))
    // The line `start` cuts is left to the next read; one longer than a step is skipped.
    const first = start ? buf.indexOf(10) + 1 : 0
    const cut = first < buf.length ? first : 0
    let at = start + cut
    const lines = buf.subarray(cut).toString('utf8').split('\n').flatMap((line) => {
      const here = at
      at += Buffer.byteLength(line) + 1
      return line.includes(WRAPPER) ? [{ at: here, line }] : []
    })
    above = [...lines, ...above]
    from = start + cut
    return lines.length > 0
  }
  // `line` starts at `offset`, in a window that starts at `start` with `window` before it.
  return async (line: string, offset: number, start: number, window: string[]): Promise<ChatItem[]> => {
    if (from > start) { above = []; from = start }
    const near = window.filter(l => l.includes(WRAPPER))
    const read = () => {
      const parser = claudeParser(home)
      parser.feed([...above.filter(l => l.at < start).map(l => l.line), ...near])
      const known = new Set(parser.result())
      parser.feed([line])
      return parser.result().filter(i => !known.has(i))
    }
    let items = read()
    const split = () => items.some(isAgentMessage) && !items.some(i => i.role === 'user' && i.text.includes(WRAPPER))
    while (!split() && from && offset - from < SEARCH_BYTES_PER_AGENT && Date.now() < deadline) if (await readAbove()) items = read()
    return items
  }
}

export async function searchFile(fs: MachineFs, file: string, kind: string, home: string, query: string, deadline: number, maxHits = 8) {
  const size = (await fs.stat(file)).size
  let end = size
  let read = 0
  const hits: ReturnType<typeof hitsInLine> = []
  let limited = false
  const inBatch = claudeBatches(fs, file, home, deadline)
  while (end > 0 && read < SEARCH_BYTES_PER_AGENT && hits.length < maxHits) {
    if (Date.now() >= deadline) { limited = true; break }
    const start = Math.max(0, end - Math.min(SEARCH_WINDOW, SEARCH_BYTES_PER_AGENT - read))
    const buf = await fs.read(file, start, end - start, Math.max(100, deadline - Date.now()))
    read += buf.length
    // A window starting in the middle of a line skips that line. The
    // previous window will pick it up from its start; a giant line is
    // ignored under the byte cap.
    const first = start ? buf.indexOf(10) + 1 : 0
    // A window inside one giant line holds no complete line: none of its
    // bytes is a newline, or only the last one is. Repeating it would
    // leave `end` unchanged, so the walk jumps to its start instead.
    if (start && (first === 0 || first === buf.length)) { end = start; continue }
    const body = buf.subarray(first).toString('utf8')
    const lines = body.split('\n')
    let offset = start + first
    const found: typeof hits = []
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      if (i < lines.length - 1 || end === size) {
        let items = parseLines(line + '\n', kind, offset, home)
        if (kind === 'claude' && line.includes(WRAPPER) && items.some(i => i.role === 'user')) items = await inBatch(line, offset, start + first, lines.slice(0, i))
        found.push(...hitsInLine(line, kind, offset, query, home, items))
      }
      offset += Buffer.byteLength(line) + 1
    }
    hits.push(...found.reverse().slice(0, maxHits - hits.length))
    end = start + first
    // Yields between two windows, even on a fast local disk.
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  return { hits, limited: limited || (end > 0 && (read >= SEARCH_BYTES_PER_AGENT || hits.length >= maxHits)) }
}
