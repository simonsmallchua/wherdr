// The questions of a message's `wherdr` cards to answer: each `choices` line and each
// numbered line of a `questions` card, its number and spacing apart. A question said
// again gives the same line.
export function askedLines(message: string): string[] {
  const out = new Set<string>()
  for (const [, body] of message.matchAll(/^[ \t]*```wherdr[ \t]*\r?\n([\s\S]*?)(?:^[ \t]*```|$(?![\s\S]))/gm)) {
    for (const raw of body!.split('\n')) {
      const line = raw.replace(/\s+/g, ' ').trim()
      const q = /^choices ["“]/.test(line) ? line : /^\d+[.)]? (["“].*)$/.exec(line)?.[1]
      if (q) out.add(q)
    }
  }
  return [...out]
}
