// A recipe's files as the user reads them before a yes: whole, or against the approved
// ones. Nothing may hide: a character that does not show is written out, and so is the
// bracket of those marks, so that a file's own text never reads as one.
import type { EnvFile } from '../../shared/pm/envRecipe'
import { lineDiff } from '../../shared/pm/coordinator'

const HIDDEN = /([\p{C}\p{Z}\p{M}\u115F\u1160\u2800\u3164\uFFA0⟨])\1*/gu
const mark = (run: string, c: string) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}${run.length > c.length ? ` ×${run.length / c.length}` : ''}⟩`
const BLANK = /^[\p{C}\p{Z}\p{M}\u115F\u1160\u2800\u3164\uFFA0]$/u
// One line. Spaces and tabs stay as they are, but after its last character that shows (a
// CRLF's carriage return may follow them); tabs: written out everywhere.
export function visible(s: string, tabs = false) {
  let end = s.length
  while (end) {
    const from = end - (/[\uDC00-\uDFFF]/.test(s[end - 1]!) ? 2 : 1)
    if (!BLANK.test(s.slice(Math.max(from, 0), end))) break
    end = from
  }
  return s.slice(0, end).replace(HIDDEN, (run, c) => (c === ' ' || (c === '\t' && !tabs) ? run : mark(run, c))) + s.slice(end).replace(HIDDEN, mark)
}

const modeOf = (f?: EnvFile) => (f?.mode === '100755' ? 'executable' : f?.mode === '120000' ? 'link' : 'file')
// Lines next to each other of one kind are one run: the page holds an element per run, not per line.
export interface EnvRun { k: '' | 'add' | 'del', t: string }
const SIGN = { '': '  ', add: '+ ', del: '- ' }
const run = (k: EnvRun['k'], lines: string[]): EnvRun => ({ k, t: lines.map(l => SIGN[k] + visible(l, k !== '')).join('\n') })
function runsOf(diff: string[]) {
  const out: { k: EnvRun['k'], lines: string[] }[] = []
  for (const d of diff) {
    const k = d[0] === '+' ? 'add' : d[0] === '-' ? 'del' : ''
    if (out.at(-1)?.k !== k) out.push({ k, lines: [] })
    out.at(-1)!.lines.push(d.slice(2))
  }
  return out
}

// What all the diffs of a page may take together. Past it, a file shows all its old lines, then all its new ones.
export const envBudget = () => ({ cells: 4_000_000, runs: 4000 })

export function envDiff(files: EnvFile[], was?: EnvFile[], left = envBudget()) {
  const old = new Map(was?.map(f => [f.path, f])), now = new Set(files.map(f => f.path))
  const diff = (x: string[], y: string[]): EnvRun[] => {
    const cells = x.length * y.length
    if (cells <= left.cells) {
      left.cells -= cells
      const runs = runsOf(lineDiff(x, y, true))
      if (runs.length <= left.runs) { left.runs -= runs.length; return runs.map(r => run(r.k, r.lines)) }
    }
    return [run('del', x), run('add', y)]
  }
  const row = (path: string, a: EnvFile | undefined, b: EnvFile | undefined) => {
    const x = a ? (a.text ?? '').split('\n') : [], y = b ? (b.text ?? '').split('\n') : []
    const same = !!a && a.text === b?.text && a.mode === b?.mode
    return {
      path, kind: !was ? '' : same ? 'same' : !a ? 'new' : !b ? 'removed' : 'changed',
      mode: a && b && a.mode !== b.mode ? `${modeOf(a)} → ${modeOf(b)}` : modeOf(b ?? a),
      runs: !was || same ? [{ k: '' as const, t: y.map(l => visible(l)).join('\n') }] : diff(x, y),
    }
  }
  return [...files.map(f => row(f.path, old.get(f.path), f)), ...(was ?? []).filter(f => !now.has(f.path)).map(f => row(f.path, f, undefined))]
    .sort((a, b) => Number(a.kind === 'same') - Number(b.kind === 'same'))
}
