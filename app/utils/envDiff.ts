// A recipe's files as the user reads them before a yes: whole, or against the approved
// ones. Nothing may hide: a character that does not show is written out.
import type { EnvFile } from '../../shared/pm/envRecipe'
import { lineDiff } from '../../shared/pm/coordinator'

const HIDDEN = /[\p{C}\p{Z}\p{Variation_Selector}\u034F\u115F\u1160\u3164\uFFA0]/gu
export const visible = (s: string) => s.replace(HIDDEN, c => (c === ' ' || c === '\t' ? c : `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`))

const modeOf = (f?: EnvFile) => (f?.mode === '100755' ? 'executable' : f?.mode === '120000' ? 'link' : 'file')
const MAX_CELLS = 4_000_000 // past it, lineDiff is too slow: all the old lines, then all the new ones

export function envDiff(files: EnvFile[], was?: EnvFile[]) {
  const old = new Map(was?.map(f => [f.path, f])), now = new Set(files.map(f => f.path))
  const row = (path: string, a: EnvFile | undefined, b: EnvFile | undefined) => {
    const x = a ? (a.text ?? '').split('\n') : [], y = b ? (b.text ?? '').split('\n') : []
    const same = !!a && a.text === b?.text && a.mode === b?.mode
    const lines = !was || same ? y : x.length * y.length > MAX_CELLS ? [...x.map(l => `- ${l}`), ...y.map(l => `+ ${l}`)] : lineDiff(x, y, true)
    return {
      path, kind: !was ? '' : same ? 'same' : !a ? 'new' : !b ? 'removed' : 'changed',
      mode: a && b && a.mode !== b.mode ? `${modeOf(a)} → ${modeOf(b)}` : modeOf(b ?? a),
      lines: lines.map(l => ({ l: visible(l), k: !was || same ? '' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : '' })),
    }
  }
  return [...files.map(f => row(f.path, old.get(f.path), f)), ...(was ?? []).filter(f => !now.has(f.path)).map(f => row(f.path, f, undefined))]
    .sort((a, b) => Number(a.kind === 'same') - Number(b.kind === 'same'))
}
