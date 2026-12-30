// The questions of a message's `wherdr` cards to answer, each with its text and its
// options: a `choices` line after the paragraph before its block (the sentence that asks
// it), and each numbered line of a `questions` card, its number apart. Spacing aside, a
// question said again gives the same line; another question with the same options does not.
const flat = (s: string) => s.replace(/\s+/g, ' ').trim()

export function askedLines(message: string): string[] {
  const out = new Set<string>()
  for (const m of message.matchAll(/^[ \t]*```wherdr[ \t]*\r?\n([\s\S]*?)(?:^[ \t]*```|$(?![\s\S]))/gm)) {
    const asked = flat(message.slice(0, m.index).split(/\n[ \t]*\n/).filter(p => p.trim()).at(-1) ?? '')
    for (const raw of m[1]!.split('\n')) {
      const line = flat(raw)
      const q = /^choices ["“]/.test(line) ? (asked ? `${asked}\n${line}` : line) : /^\d+[.)]? (["“].*)$/.exec(line)?.[1]
      if (q) out.add(q)
    }
  }
  return [...out]
}
