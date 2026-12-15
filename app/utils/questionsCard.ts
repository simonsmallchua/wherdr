// The answers of a `questions` card (utils/markdown.ts, QuestionsCard.vue) as
// the one message it sends, and back, one answer per line:
//   1A Postgres
//   2 my own words
//   3 skip
// Each answer starts with the question's number, then the option's letter
// when one was picked (readable as "1A 2B" too); a question left unanswered
// is sent as `skip`. An answer is one line (an option, or the card's
// one-line field), so the line breaks alone separate them: the user's words
// reach the agent exactly as typed, and the reply reads back whole.
// An optional comment for the whole card goes last, on
// its own line: `Note: <words>`, never read as an answer (no leading number).
import type { WherdrQuestion } from './markdown'

// The option picked (its index), or the words typed instead.
export type QuestionPick = { option: number } | { text: string } | null
export const SKIP = 'skip'
const SEP = '\n'
export const optionLetter = (i: number) => String.fromCharCode(65 + i)
// Only a line break, which a one-line answer cannot hold, is ever changed.
const clean = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim()

export const NOTE = 'Note: '
// A reply with its comment, if any, as its last line.
function withNote(reply: string, note = ''): string {
  const text = clean(note)
  return text ? `${reply}${SEP}${NOTE}${text}` : reply
}
// A sent reply split from its comment.
export function splitNote(reply: string): { reply: string, note: string } {
  const at = reply.lastIndexOf(`${SEP}${NOTE}`)
  return at < 0 ? { reply, note: '' } : { reply: reply.slice(0, at), note: reply.slice(at + SEP.length + NOTE.length).trim() }
}

export function questionsReply(items: WherdrQuestion[], picks: QuestionPick[], note = ''): string {
  return withNote(items.map((q, i) => {
    const p = picks[i]
    if (p && 'option' in p && q.options[p.option] !== undefined) return `${i + 1}${optionLetter(p.option)} ${clean(q.options[p.option]!)}`
    const text = p && 'text' in p ? clean(p.text) : ''
    return `${i + 1} ${text || SKIP}`
  }).join(SEP), note)
}

// A sent reply read back, so that an answered card shows what was given.
export function readQuestionsReply(items: WherdrQuestion[], reply: string): QuestionPick[] {
  const picks: QuestionPick[] = items.map(() => null)
  for (const part of splitNote(reply).reply.split(SEP)) {
    const m = /^\s*(\d+)([A-D])? (.*?)\s*$/.exec(part)
    const i = m ? Number(m[1]) - 1 : -1
    if (!m || !items[i] || picks[i]) continue
    const option = m[2] ? m[2].charCodeAt(0) - 65 : items[i]!.options.findIndex(o => clean(o).toLowerCase() === m[3]!.toLowerCase())
    if (option >= 0 && option < items[i]!.options.length) picks[i] = { option }
    else if (m[3] && m[3].toLowerCase() !== SKIP) picks[i] = { text: m[3] }
  }
  return picks
}

// What a view gives its `questions` cards (provided by ChatView and
// ReviewQuestion, injected in ChatMarkdown): for the card's place, whether it
// can be answered, the reply it got (or elsewhere: why it is closed, answered
// elsewhere) and sending the reply.
export interface QuestionsHost {
  state: (el: HTMLElement) => { live: boolean, given: string | null, elsewhere?: string | null }
  send: (el: HTMLElement, text: string) => void
}
export const QUESTIONS_HOST = 'questionsHost'
