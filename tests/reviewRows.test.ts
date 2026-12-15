import { describe, expect, it } from 'vitest'
import { fileIcon, namedPaths, reviewRows, type ReviewRow, type ReviewShots } from '../shared/pm/reviewRows'
import { reviewItems, type ReviewItem } from '../shared/pm/reviewLinks'
import type { Shot } from '../shared/pm/shots'
import type { FoundFile } from '../shared/pm/taskFiles'

const shot = (n: number, phase: Shot['phase'] = 'after'): Shot => ({ file: `${String(n).padStart(12, 'a')}.png`, phase, at: n })
const shots = (list: Shot[], mode: ReviewShots['mode'] = 'after'): ReviewShots => ({ task: 'T-1', shots: list, mode })
const src = (s: Shot) => `/api/pm/shot?task=T-1&file=${s.file}`
const at = (rel: string, root: FoundFile['root'] = 'worktree'): FoundFile => ({ root, rel })
const named = (path: string, source: 'step' | 'report' = 'step'): ReviewItem => ({ kind: 'named', path, label: path.split('/').at(-1)!, source })
const url = (u: string, label: string, source: 'step' | 'report' | 'task' = 'task'): ReviewItem => ({ kind: 'url', url: u, label, source })
const keys = (rows: ReviewRow[]) => rows.map(r => r.key)
const labels = (rows: ReviewRow[]) => rows.map(r => (r.kind === 'shots' ? `shots ${r.count}` : r.label))
const PR = 'https://git.example.test/acme/web/pull/43'
const items = reviewItems({
  step: ['Try https://preview.example.test/page, then approve'],
  report: 'Docs at https://docs.example.test/guide',
  links: [{ label: 'PR', url: PR }],
})

describe('the rows of the To review block', () => {
  it('lists the step\'s links, then the screenshots, the report\'s and the task\'s, then its files', () => {
    const rows = reviewRows({ items, shots: shots([shot(1), shot(2)]), files: ['report.md', 'mockups/home.html'] })
    expect(labels(rows)).toEqual(['preview.example.test/page', 'shots 2', 'docs.example.test/guide', 'PR #43', 'report.md', 'home.html'])
    expect(rows[5]).toMatchObject({ kind: 'file', path: 'mockups/home.html', dir: 'mockups', icon: 'i-lucide-file-code' })
    expect(rows[3]).toMatchObject({ host: 'git.example.test', icon: 'i-lucide-git-pull-request' })
    expect(rows[0]).toMatchObject({ host: '', icon: 'i-lucide-link' })
  })

  it('lists what the step names, then the screenshots, then the report, then the task links, the files last', () => {
    const texts = reviewItems({
      step: ['Read catalogue.md, then approve'],
      report: 'Plan in plan.md, preview at https://preview.example.test/page',
      links: [{ label: 'PR', url: PR }],
    })
    const found = { 'catalogue.md': at('catalogue.md', 'task'), 'plan.md': at('plan.md') }
    const rows = reviewRows({ items: texts, found, shots: shots([shot(1), shot(2)]), files: ['notes.md'] })
    expect(labels(rows)).toEqual(['catalogue.md', 'shots 2', 'plan.md', 'preview.example.test/page', 'PR #43', 'notes.md'])
    expect(rows.map(r => r.kind)).toEqual(['named', 'shots', 'named', 'url', 'url', 'file'])
    // Within a source, the order of the text holds, files and links mixed.
    const one = [url('https://a.example.test/', 'a', 'report'), named('b.md', 'report'), url('https://c.example.test/', 'c', 'report')]
    expect(keys(reviewRows({ items: one, found: { 'b.md': at('b.md') } }))).toEqual(['url:https://a.example.test/', 'named:worktree:b.md', 'url:https://c.example.test/'])
  })

  it('shows every named file while the server is asked, and the ones it found after', () => {
    const list = [named('a.md'), url('https://x.example.test/p', 'x.example.test/p', 'step'), named('gone.md', 'report')]
    expect(reviewRows({ items: list }).map(r => (r.kind === 'named' ? r.at === undefined : r.kind))).toEqual([true, 'url', true])
    const answered = reviewRows({ items: list, found: { 'a.md': at('a.md') } })
    expect(answered.map(r => r.kind)).toEqual(['named', 'url'])
    expect(answered[0]).toMatchObject({ kind: 'named', at: { root: 'worktree', rel: 'a.md' } })
    // Nothing found: the block may end up empty.
    expect(reviewRows({ items: [named('a.md')], found: {} })).toEqual([])
    // An inherited key of the answer is not a file found.
    expect(reviewRows({ items: [named('constructor')], found: {} })).toEqual([])
  })

  it('lists a file once, whichever way it was written', () => {
    const list = [named('docs/plan.md'), named('/home/user/work/docs/plan.md', 'report'), named('notes.md', 'report')]
    const found = { 'docs/plan.md': at('docs/plan.md'), '/home/user/work/docs/plan.md': at('docs/plan.md'), 'notes.md': at('docs/plan.md', 'task') }
    const rows = reviewRows({ items: list, found })
    // The same path under the other root is another file.
    expect(keys(rows)).toEqual(['named:worktree:docs/plan.md', 'named:task:docs/plan.md'])
    expect(rows[0]).toMatchObject({ path: 'docs/plan.md', source: 'step' })
  })

  it('leaves out a named file that is one of the screenshots shown, which have their row', () => {
    const list = [shot(1), shot(2, 'before')]
    const files = [named(`out/${shot(1).file}`, 'report'), named('home.png', 'report')]
    const rows = reviewRows({ items: files, found: { 'home.png': at('home.png') }, shots: shots(list) })
    expect(keys(rows)).toEqual(['shots', 'named:worktree:home.png'])
    expect(namedPaths(files, shots(list))).toEqual(['home.png'])
    // The same while the server is asked, and when a gallery shows the screenshots beside the block.
    expect(reviewRows({ items: files, shots: shots(list) }).map(r => r.kind)).toEqual(['shots', 'named'])
    expect(reviewRows({ items: files, shots: shots(list), hide: { shots: true } }).map(r => r.kind)).toEqual(['named'])
    // A shot the mode does not show (a before shot of an after-only step) covers nothing.
    const early = [named(shot(2, 'before').file, 'report')]
    expect(namedPaths(early, shots(list))).toEqual([shot(2, 'before').file])
    expect(reviewRows({ items: early, found: { [shot(2, 'before').file]: at('p.png') }, shots: shots([shot(2, 'before')]) }).map(r => r.kind)).toEqual(['named'])
  })

  it('opens the screenshots on the set of the gallery: each row\'s before, then its after', () => {
    const list = [shot(1), shot(2, 'before'), shot(3), shot(4, 'before')]
    const [row] = reviewRows({ items: [], shots: shots(list, 'before-after') })
    expect(row).toMatchObject({ kind: 'shots', count: 4, icon: 'i-lucide-images', srcs: [src(list[1]!), src(list[0]!), src(list[3]!), src(list[2]!)] })
    expect(reviewRows({ items: [], shots: shots([]) })).toEqual([])
    expect(reviewRows({ items: [] })).toEqual([])
  })

  it('hides what the page already shows: the gallery\'s screenshots, the PR however it is written', () => {
    const rows = reviewRows({ items, shots: shots([shot(1)]), hide: { shots: true, url: `${PR}/#discussion` } })
    expect(labels(rows)).toEqual(['preview.example.test/page', 'docs.example.test/guide'])
    expect(reviewRows({ items: reviewItems({ links: [{ label: 'PR', url: PR }] }), hide: { url: PR } })).toEqual([])
  })

  it('tells two named files of one name apart by where they are', () => {
    const list = [named('a/plan.md'), named('b/plan.md', 'report'), named('notes.md', 'report')]
    const found = { 'a/plan.md': at('a/plan.md'), 'b/plan.md': at('b/plan.md'), 'notes.md': at('notes.md') }
    expect(labels(reviewRows({ items: list, found }))).toEqual(['a/plan.md', 'b/plan.md', 'notes.md'])
    // Alone, a file keeps its short name.
    expect(labels(reviewRows({ items: [named('a/plan.md')], found }))).toEqual(['plan.md'])
  })

  it('lists a file of the task folder once when a text names it too', () => {
    const list = [named('docs/guide.md'), named('plan.md', 'report')]
    const files = ['docs/guide.md', 'plan.md', 'notes.md']
    // Asking: the folder's row waits for the answer, so it does not show twice.
    expect(reviewRows({ items: list, files }).map(r => [r.kind, r.key])).toEqual([['named', 'named:docs/guide.md'], ['named', 'named:plan.md'], ['file', 'file:notes.md']])
    // Found in the folder: the named row opens it; found in the worktree: the folder's file is another one.
    const found = { 'docs/guide.md': at('docs/guide.md', 'task'), 'plan.md': at('plan.md') }
    expect(keys(reviewRows({ items: list, files, found }))).toEqual(['named:task:docs/guide.md', 'named:worktree:plan.md', 'file:plan.md', 'file:notes.md'])
    // Not found anywhere (or the ask failed): the folder lists it as it does any file.
    expect(keys(reviewRows({ items: list, files, found: {} }))).toEqual(['file:docs/guide.md', 'file:plan.md', 'file:notes.md'])
  })

  it('names the host of a link only when its label does not', () => {
    const rows = reviewRows({
      items: [
        url('https://www.git.example.test/acme/web/pull/43', 'PR #43'),
        url('https://docs.example.test/guide', 'docs.example.test/guide', 'report'),
        url('https://tracker.example.test/T-1', 'The ticket', 'step'),
      ],
    })
    expect(rows.map(r => r.kind === 'url' && [r.label, r.host, r.icon])).toEqual([
      ['The ticket', 'tracker.example.test', 'i-lucide-link'],
      ['docs.example.test/guide', '', 'i-lucide-link'],
      ['PR #43', 'git.example.test', 'i-lucide-git-pull-request'],
    ])
  })

  it('reads a pull request as PR #n, however the text wrote its address', () => {
    const rows = reviewRows({ items: reviewItems({ report: 'Opened https://git.example.test/acme/web/pull/43 for review' }) })
    expect(rows.map(r => r.kind === 'url' && [r.label, r.host])).toEqual([['PR #43', 'git.example.test']])
  })

  it('has an icon for the kind of file', () => {
    const names = ['a.md', 'notes.txt', 'doc.pdf', 'p.png', 'p.svg', 'v.mp4', 'v.webm', 'page.html', 'data.json', 'data.csv', 'Makefile']
    expect(names.map(fileIcon)).toEqual([
      'i-lucide-file-type', 'i-lucide-file-type', 'i-lucide-file-text', 'i-lucide-file-image', 'i-lucide-file-image',
      'i-lucide-video', 'i-lucide-video', 'i-lucide-file-code', 'i-lucide-file-json', 'i-lucide-file-json', 'i-lucide-file-type',
    ])
  })
})
