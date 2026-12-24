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

const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/
const CARD = /^\s*(?:choices\s|questions\s*$)/
// Markdown a question never sits in, or that starts a block of its own.
const APART = /^\s*(?:>|\|)/
const BLOCK = /^\s*(?:[-*+]|\d+[.)]|#{1,6})\s+/

// What a whole Markdown message asks: `card`, a `choices` or `questions` line in a
// `wherdr` fence (one never closed too: the message was cut); `question`, one in its
// text, read block by block as the conversation does (code, quotes and tables apart).
export function asksIn(message: string): { card: boolean, question: boolean } {
  let card = false, fence = '', wherdr = false
  const blocks = ['']
  for (const line of message.split(/\r?\n/)) {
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
  const question = blocks.some(b => questionsIn(b.replace(/`[^`]*`/g, c => c.replace(/[?!.…]/g, 'x')).replace(/\]\([^)\s]*\)/g, ']')).length > 0)
  return { card, question }
}
