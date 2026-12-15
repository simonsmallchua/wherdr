// The rows of a task's To review block: its addresses and the files its text names
// (reviewItems), its step's screenshots and the files of its folder (taskFiles), most
// relevant first. A named file is a row only if the task's machine has it. hide: what the
// page already shows beside the block (a gallery of the screenshots, the task's PR), never
// repeated. Pure: the component asks the server (POST /api/pm/task-files, for namedPaths)
// and draws what reviewRows returns.
import { attachmentIcon, extensionOf } from '../attachments'
import { isPrUrl, linkLabel } from './board'
import { urlKey, type ReviewItem } from './reviewLinks'
import { shotSet, shotsShown, type Shot } from './shots'
import type { FoundFile } from './taskFiles'
import type { ShotMode } from './workflow'

export type ReviewRow =
  | { kind: 'url', key: string, url: string, label: string, host: string, icon: string }
  | { kind: 'shots', key: string, count: number, srcs: string[], icon: string }
  // A file of the task's folder: opened in wherdr's own file viewer.
  | { kind: 'file', key: string, path: string, label: string, dir: string, icon: string }
  // A file the step or the report names, opened by the OS or downloaded. at: where the task's
  // machine has it; none while that is being looked for.
  | { kind: 'named', key: string, path: string, label: string, source: 'step' | 'report', icon: string, at?: FoundFile }

export interface ReviewShots { task: string, shots: Shot[], mode: ShotMode }
export interface ReviewHide { shots?: boolean, url?: string }

// What the step names comes first, then its screenshots, then what the report
// and the task's links add (the worker's own pointers), then the folder's files.
const RANK = { step: 0, report: 2, task: 3 } as const
const SHOTS_RANK = 1
const FILE_RANK = 4

const KIND: Record<string, 'image' | 'video'> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', avif: 'image', svg: 'image',
  mp4: 'video', m4v: 'video', webm: 'video', mov: 'video',
}

export function fileIcon(path: string): string {
  const kind = KIND[extensionOf(path)]
  return kind === 'video' ? 'i-lucide-video' : attachmentIcon(path, kind)
}

// A named file that is one of the shown screenshots (named by the stored file the upload
// answered with): the Screenshots row is its row.
const isShown = (path: string, shown: Shot[]) => shown.some(s => s.file.toLowerCase() === path.split('/').at(-1)!.toLowerCase())

// The paths to ask the server about: the files the items name, without the screenshots the
// task already has.
export function namedPaths(items: ReviewItem[], shots?: ReviewShots): string[] {
  const shown = shots ? shotsShown(shots.shots, shots.mode) : []
  return items.flatMap(it => (it.kind === 'named' && !isShown(it.path, shown) ? [it.path] : []))
}

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./i, '') } catch { return '' } }

// found: what the server answered (a path as written → where it is); undefined while it is
// asked, when every named file shows as a row still to resolve.
export function reviewRows(i: { items: ReviewItem[], shots?: ReviewShots, files?: string[], found?: Record<string, FoundFile>, hide?: ReviewHide }): ReviewRow[] {
  const shown = i.shots ? shotsShown(i.shots.shots, i.shots.mode) : []
  const ranked: { rank: number, row: ReviewRow }[] = []
  const hidden = i.hide?.url ? urlKey(i.hide.url) : undefined
  const seen = new Set<string>()
  // The task folder's files a named row opens already, which its own row would repeat.
  const covered = new Set<string>()
  for (const it of i.items) {
    if (it.kind === 'url') {
      if (hidden && urlKey(it.url) === hidden) continue
      // A pull request reads PR #12 whichever way the text wrote its address.
      const label = linkLabel(it)
      const host = hostOf(it.url)
      ranked.push({ rank: RANK[it.source], row: { kind: 'url', key: `url:${it.url}`, url: it.url, label, host: label.includes(host) ? '' : host, icon: isPrUrl(it.url) ? 'i-lucide-git-pull-request' : 'i-lucide-link' } })
      continue
    }
    if (isShown(it.path, shown)) continue
    const at = i.found && Object.hasOwn(i.found, it.path) ? i.found[it.path] : undefined
    if (i.found && !at) continue
    // Two written paths for one file are one row, the more relevant first.
    const key = at ? `named:${at.root}:${at.rel}` : `named:${it.path}`
    if (seen.has(key)) continue
    seen.add(key)
    if (!i.found || at?.root === 'task') covered.add(at?.rel ?? it.path)
    ranked.push({ rank: RANK[it.source], row: { kind: 'named', key, path: it.path, label: it.label, source: it.source, icon: fileIcon(it.path), ...(at ? { at } : {}) } })
  }
  const srcs = i.shots && !i.hide?.shots ? shotSet(i.shots.task, i.shots.shots, i.shots.mode) : []
  if (srcs.length) ranked.push({ rank: SHOTS_RANK, row: { kind: 'shots', key: 'shots', count: srcs.length, srcs, icon: 'i-lucide-images' } })
  for (const path of i.files ?? []) {
    if (covered.has(path)) continue
    const cut = path.lastIndexOf('/')
    ranked.push({ rank: FILE_RANK, row: { kind: 'file', key: `file:${path}`, path, label: path.slice(cut + 1), dir: path.slice(0, Math.max(cut, 0)), icon: fileIcon(path) } })
  }
  const rows = ranked.sort((a, b) => a.rank - b.rank).map(r => r.row)
  // Two named files with one name are told apart by the path they are at.
  const names = new Map<string, number>()
  for (const r of rows) if (r.kind === 'named') names.set(r.label, (names.get(r.label) ?? 0) + 1)
  return rows.map(r => (r.kind === 'named' && names.get(r.label)! > 1 ? { ...r, label: r.at?.rel ?? r.path } : r))
}
