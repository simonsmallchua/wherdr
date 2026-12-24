// What an agent's message asks the user: the questions of its text (the
// conversation gives each a Reply button, app/utils/questionReply.ts) and its
// `wherdr` cards to answer. The server reads them too: a coordinator with one
// open is not stopped (server/utils/pmCoordinatorRest.ts).

export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
// What may close a question after its "?": quotes, brackets, emphasis, spaces.
const QUESTION_END = /\?[\s"'»”’)\]*_~]*$/
// A "?" closed by a quote mark belongs to quoted words (what the user asked,
// a label): 'You asked "can it be faster?"' is a statement.
const QUOTED_END = /\?\s*["'»”’][\s"'»”’)\]*_~]*$/
// Sentence boundary: end punctuation (and its closers) followed by a space,
// so that "v1.2" or "?x=1" never cuts a sentence; never before a French
// spaced "?", "!", ":" or ";" ("en Ethernet… ?"), nor before a lowercase
// letter ('"Why?" you asked', "e.g. this").
const SENTENCE_BREAK = /(?<=[.!?…]["'»”’)\]*_~]*)\s+(?=[^?!:;»\p{Ll}])/gu
// A statement that answers the question before it: the agent was not asking.
const SELF_ANSWER = /^[\s"'«“‘(*_~]*(?:yes|yep|no|nope|because|oui|non|si|parce\s+qu|car)(?![\p{L}\p{N}])/iu
export const words = (s: string) => s.match(/[\p{L}\p{N}]+/gu)?.length || 0
export const isQuestion = (s: string) => QUESTION_END.test(s) && !QUOTED_END.test(s) && words(s) > 0

// A question of a block of text: its words on one line, and where it sits in
// the block (`end` is right after its "?" and what closes it).
export interface Question { text: string, start: number, end: number }

// Questions asked by a block of text, in order. Consecutive question
// sentences are one question to answer ("Shall I push? Or wait?"); sentences
// that are not questions separate them, wherever they are in the block:
//   "Done. Shall I start step 1 now? A slot is free." → "Shall I start step 1 now?"
// A question the block answers itself ("Is it done? Yes.") or a one-word
// lead-in to a statement ("Why? Because…") is not one to reply to.
export function questionsIn(text: string): Question[] {
  if (!text.includes('?')) return []
  const sentences: { start: number, end: number, q: boolean }[] = []
  let from = 0
  const push = (to: number) => {
    const raw = text.slice(from, to)
    const start = from + raw.length - raw.trimStart().length
    const end = from + raw.trimEnd().length
    if (end > start) sentences.push({ start, end, q: isQuestion(text.slice(start, end)) })
  }
  for (const m of text.matchAll(SENTENCE_BREAK)) {
    push(m.index)
    from = m.index + m[0].length
  }
  push(text.length)
  const out: Question[] = []
  for (let i = 0; i < sentences.length; i++) {
    if (!sentences[i]!.q) continue
    let j = i
    while (j + 1 < sentences.length && sentences[j + 1]!.q) j++
    const start = sentences[i]!.start
    const end = sentences[j]!.end
    const next = sentences[j + 1]
    const q = oneLine(text.slice(start, end))
    const rhetorical = next && (SELF_ANSWER.test(text.slice(next.start, next.end)) || (i === j && words(q) < 2))
    if (!rhetorical) out.push({ text: q, start, end })
    i = j
  }
  return out
}

// Decision table: a Markdown table whose rows are numbered questions, as a
// coordinator writes them ("# | Question | My advice"). It must have:
// - a number column: a header that says so ("#", "N°", "No", "Num", "ID",
//   "Q") over cells that all hold a short number ("1", "2.", "Q3"), each once;
// - a question column, by one of three signs: a header that names it
//   ("Question", "Decision", "Choix"…); or cells that all end with "?"; or an
//   advice column next to it ("Avis", "Recommendation", "Suggestion"…), the
//   question then being the first column left.
// Any other table (a list of files, a comparison) gets nothing.
const NUM_HEAD = /^(?:#|n[°º]|no\.?|num(?:[ée]ro)?\.?|id|q)$/i
const NUM_CELL = /^(?:[#qd]|n[°º])?\s*\d{1,3}[.)]?$/i
const QUESTION_HEAD = /question|d[ée]cision|choix|choice|to decide|à décider|à trancher/i
const ADVICE_HEAD = /avis|recomm|suggestion|proposition|proposal|opinion|my take|my pick|conseil|advice/i
// `all`: the whole table the row belongs to (its rows, their questions), when it has several rows.
// `table`: rank of that table among the decision tables of its message, from 1.
export interface DecisionRow { n: string, text: string, all?: { n: string, text: string } | null, table?: number }
export function decisionRows(header: string[], rows: string[][]): DecisionRow[] | null {
  const head = header.map(oneLine)
  const body = rows.map(r => r.map(oneLine))
  if (head.length < 2 || !body.length || body.some(r => r.length < head.length)) return null
  const column = (i: number) => body.map(r => r[i]!)
  const label = (cell: string) => cell.replace(/[.)]$/, '')
  const num = head.findIndex((h, i) => NUM_HEAD.test(h) && column(i).every(c => NUM_CELL.test(c))
    && new Set(column(i).map(c => label(c).toLowerCase())).size === body.length)
  if (num < 0) return null
  const others = head.map((_, i) => i).filter(i => i !== num)
  const advice = others.filter(i => ADVICE_HEAD.test(head[i]!))
  let question = others.find(i => QUESTION_HEAD.test(head[i]!) && !advice.includes(i))
  question ??= others.find(i => column(i).every(isQuestion))
  if (question === undefined && advice.length) question = others.find(i => !advice.includes(i))
  if (question === undefined || column(question).some(c => !words(c))) return null
  return body.map(r => ({ n: label(r[num]!), text: r[question]! }))
}

// A Markdown table: its header, the line of dashes under it, then rows up to a blank line or another block.
const DASHES = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
// What ends its rows, as the conversation's Markdown (marked) does: a blank line, a rule, a heading, a quote,
// indented code, a fence, a list (numbered: only from 1) or HTML.
const ROWS_END = /^\s*$|^ {0,3}(?:(?:-[\t ]*){3,}$|(?:_[\t ]*){3,}$|(?:\*[\t ]*){3,}$|#{1,6}(?:\s|$)|>|`{3,}|~{3,}|(?:[*+-]|1[.)]) )|^(?: {4}| {0,3}\t)|^<(?:\/?(?:details|summary|div|p|ul|ol|li|table|h[1-6]|hr|pre)\b|!--)/i
// A row's cells as the reader sees them, without the marks of bold, code or links.
const cellsOf = (line: string) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/)
  .map(c => c.replace(/\]\([^)\s]*\)/g, ']').replace(/[*_`~[\]\\]/g, '').trim())

const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/
const CARD = /^\s*(?:choices\s|questions\s*$)/
// Markdown a question never sits in, or that starts a block of its own.
const APART = /^\s*(?:>|\|)/
const BLOCK = /^\s*(?:[-*+]|\d+[.)]|#{1,6})\s+/

// What a whole Markdown message asks: `card`, a `choices` or `questions` line in a
// `wherdr` fence (one never closed too: the message was cut); `question`, one in its
// text, read block by block as the conversation does (code, quotes and tables apart), or a decision table.
export function asksIn(message: string): { card: boolean, question: boolean } {
  let card = false, decisions = false, fence = '', wherdr = false
  const blocks = [''], lines = message.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!fence && line.includes('|') && !/^\s*>/.test(line) && lines[i + 1]?.includes('-') && DASHES.test(lines[i + 1]!)) {
      const head = cellsOf(line)
      if (head.length === cellsOf(lines[i + 1]!).length) {
        const rows: string[][] = []
        for (i += 2; i < lines.length && !ROWS_END.test(lines[i]!); i++) {
          const row = cellsOf(lines[i]!)
          rows.push(head.map((_, n) => row[n] ?? ''))
        }
        i--
        if (decisionRows(head, rows)) decisions = true
        blocks.push('')
        continue
      }
    }
    const f = FENCE.exec(line)
    if (fence) {
      if (f && f[1]!.startsWith(fence) && !f[2]) fence = ''
      else if (wherdr && CARD.test(line)) card = true
    } else if (f) {
      fence = f[1]!
      wherdr = f[2]!.toLowerCase() === 'wherdr'
      blocks.push('')
    } else if (!line.trim() || APART.test(line)) blocks.push('')
    else if (BLOCK.test(line)) blocks.push(line.replace(BLOCK, ''))
    else blocks[blocks.length - 1] += `\n${line}`
  }
  // Inline code asks nothing; a link reads as its words.
  const question = decisions || blocks.some(b => questionsIn(b.replace(/`[^`]*`/g, c => c.replace(/[?!.…]/g, 'x')).replace(/\]\([^)\s]*\)/g, ']')).length > 0)
  return { card, question }
}
