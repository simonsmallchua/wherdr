// What the coordinators' and tasks' processes take on one machine (pure): the
// look (the peaks script and a few line letters more), its parser, whose each
// process is, and the totals. server/utils/pmUsage.ts runs one look per machine
// and minute.
import { PEAK_SCRIPT } from './peaks'
import { groupTargets, seconds, type Proc } from './procs'
import { TMP_DIR } from './run'
import type { UsageLine, UsageTotal } from './usageView'

// PEAK_SCRIPT, then per `p<pid>`: `P<ppid>`, `g<pgid>`, `c<command>`,
// `m<fair KB>` (Linux: Pss, not there when unreadable; macOS: top's MEM) and
// the marks `i<HC_TERMINAL_ID>`, `s<HC_SESSION>`, `e<CLAUDE_CODE_TMPDIR>`,
// the only values of an environment ever printed; `S<start>` (which process a pid
// is), `u<its processor time>` and `k<that of the children it reaped>` (Linux:
// seconds from /proc/<pid>/stat; macOS: ps's time, no children's). No `r` nor
// `n` line is added, so parsePeaks reads the same from it.
export const USAGE_SCRIPT = String.raw`${PEAK_SCRIPT}
if [ "$(uname -s)" = Darwin ]; then
  ps -axo pid=,ppid=,pgid=,comm= | awk '{c=$4; for(i=5;i<=NF;i++) c=c" "$i; print "p"$1; print "P"$2; print "g"$3; print "c"c}'
  top -l 1 -stats pid,mem 2>/dev/null | awk '$1=="PID" {on=1; next} on && $1+0 > 0 {v=$2; sub(/[+-]$/,"",v); u=substr(v,length(v)); k=v+0; if (u=="G") k*=1048576; else if (u=="M") k*=1024; else if (u=="B") k/=1024; print "p"($1+0); printf "m%d\n", k}'
  ps -A -wwE -o pid=,command= 2>/dev/null | awk '{i=""; s=""; e=""; for(f=2;f<=NF;f++) {v=$f; if (sub(/^HC_TERMINAL_ID=/,"",v)) i=v; else if (sub(/^HC_SESSION=/,"",v)) s=v; else if (sub(/^CLAUDE_CODE_TMPDIR=/,"",v)) e=v}
    if (i s e == "") next; print "p"$1; if (i!="") print "i"i; if (s!="") print "s"s; if (e!="") print "e"e}'
  LC_ALL=C ps -axo pid=,lstart=,time= | awk '{print "p"$1; print "S"$2$3$4$5$6; print "u"$NF}'
else
  ps -eo pid=,ppid=,pgid=,comm= | awk '{c=$4; for(i=5;i<=NF;i++) c=c" "$i; print "p"$1; print "P"$2; print "g"$3; print "c"c}'
  grep -s -H '^Pss:' /proc/[0-9]*/smaps_rollup | awk -F: '{split($1,a,"/"); print "p"a[3]; print "m"($3+0)}'
  grep -s -a -z -H -E '^(HC_TERMINAL_ID|HC_SESSION|CLAUDE_CODE_TMPDIR)=' /proc/[0-9]*/environ | tr '\n\0' ' \n' | awk 'match($0,/^\/proc\/[0-9]+\/environ:(HC_TERMINAL_ID|HC_SESSION|CLAUDE_CODE_TMPDIR)=/) {
    h=substr($0,1,RLENGTH); split(h,a,"/"); print "p"a[3]; print (h ~ /ID=$/ ? "i" : h ~ /SESSION=$/ ? "s" : "e") substr($0,RLENGTH+1)}'
  cat /proc/[0-9]*/stat 2>/dev/null | awk -v h="$(getconf CLK_TCK 2>/dev/null || echo 100)" '/^[0-9]+ \(.*\) / {p=$1; sub(/.*\) /,""); print "p"p; print "S"$20; printf "u%.2f\nk%.2f\n", ($12+$13)/h, ($14+$15)/h}'
fi
exit 0`

// own, reaped: processor seconds since it started, its own and its reaped children's.
export interface LookProc extends Proc { kb: number, term?: string, session?: string, start?: string, own?: number, reaped?: number }

export function parseLook(text: string): LookProc[] {
  const out = new Map<number, LookProc & { rss?: number, fair?: number }>()
  let cur: (LookProc & { rss?: number, fair?: number }) | undefined
  for (const line of text.split('\n')) {
    const k = line[0], v = line.slice(1).trim()
    if (k === 'p') {
      const pid = Number(v)
      cur = out.get(pid) ?? { pid, ppid: 0, pgid: 0, age: 0, comm: '', kb: 0 }
      out.set(pid, cur)
    }
    else if (!cur) continue
    else if (k === 'r') cur.rss = Number(v) || 0
    else if (k === 'm') cur.fair = Number(v) || 0
    else if (k === 'n') cur.cwd = v.replace(/ \(deleted\)$/, '')
    else if (k === 'P') cur.ppid = Number(v)
    else if (k === 'g') cur.pgid = Number(v)
    else if (k === 'c') cur.comm = v
    else if (k === 'i') cur.term = v
    else if (k === 's') cur.session = v
    else if (k === 'e') cur.tmp = v
    else if (k === 'S') cur.start = v
    else if (k === 'u') cur.own = seconds(v) || 0
    else if (k === 'k') cur.reaped = Number(v) || 0
  }
  return [...out.values()].filter(p => p.pid > 1 && p.comm).map(({ rss, fair, ...p }) => ({ ...p, kb: fair ?? rss ?? 0 }))
}

// An agent's terminal: its root process, its id (the address without the
// machine), and the folder it works in (the worktree, or the coordinator's).
export interface LookAgent { pid: number, term: string, folder: string }

const under = (dir: string | undefined, root: string) => !!dir && !!root && (dir === root || dir.startsWith(`${root.replace(/\/+$/, '')}/`))

// Each process once, by the first rule that takes it:
// 1. under an agent's terminal or in its process groups;
// 2. marked with that terminal's id and the session its root is in (ids are
//    unique in one session only): the agent's when it works in its folder,
//    else `apart`;
// 3. marked with a worktree's temp folder, or working in it: `left` there.
export function attribute(procs: LookProc[], agents: LookAgent[], worktrees: string[]) {
  const by = new Map(procs.map(p => [p.pid, p])), owner = new Map<number, number>()
  agents.forEach((a, i) => { for (const pid of groupTargets(procs, a.pid)) if (!owner.has(pid)) owner.set(pid, i) })
  const mine: LookProc[][] = agents.map(() => []), left: LookProc[][] = worktrees.map(() => [])
  const apart: { agent: number, proc: LookProc }[] = []
  for (const p of procs) {
    let i = owner.get(p.pid)
    if (i === undefined && p.term && p.session) {
      const at = agents.findIndex(a => a.term === p.term && by.get(a.pid)?.session === p.session)
      if (at >= 0) {
        if (!under(p.cwd, agents[at]!.folder)) {
          apart.push({ agent: at, proc: p })
          continue
        }
        i = at
      }
    }
    if (i !== undefined) {
      mine[i]!.push(p)
      continue
    }
    let w = worktrees.findIndex(x => p.tmp === `${x}/${TMP_DIR}`)
    if (w < 0) w = worktrees.findIndex(x => under(p.cwd, x))
    if (w >= 0) left[w]!.push(p)
  }
  return { mine, left, apart }
}

// What a machine's look keeps for the next one: every process's times.
export type LookTimes = Map<number, { start: string, ppid: number, own: number, reaped: number }>
export const lookTimes = (procs: LookProc[]): LookTimes =>
  new Map(procs.flatMap(p => (p.start === undefined ? [] : [[p.pid, { start: p.start, ppid: p.ppid, own: p.own ?? 0, reaped: p.reaped ?? 0 }]])))

// Processor seconds each process adds since the last look: its own time's
// growth (all of it when new), and its reaped children's, less what the last
// look had already seen of those gone since (their parent's, or the nearest one
// still there). So a short command counts once, when reaped.
export function cpuSince(last: LookTimes, procs: LookProc[]) {
  const now = lookTimes(procs), stays = (pid: number) => !!last.get(pid) && now.get(pid)?.start === last.get(pid)!.start
  const counted = new Map<number, number>()
  for (const [pid, t] of last) {
    if (stays(pid)) continue
    let up = t.ppid
    const passed = new Set([pid])
    while (last.has(up) && !stays(up) && !passed.has(up)) passed.add(up), up = last.get(up)!.ppid
    counted.set(up, (counted.get(up) ?? 0) + t.own + t.reaped)
  }
  return new Map([...now].map(([pid, t]) => {
    const was = stays(pid) ? last.get(pid)! : { own: 0, reaped: 0 }
    return [pid, Math.max(0, t.own - was.own) + Math.max(0, t.reaped - was.reaped - (counted.get(pid) ?? 0))]
  }))
}

// A line's processor time over its latest looks: cores = the seconds used over
// the seconds passed, of the intervals ending in the last CPU_WINDOW_MS.
export interface CpuSpan { from: number, to: number, secs: number }
export const CPU_WINDOW_MS = 5 * 60_000
export const addSpan = (ring: CpuSpan[], span: CpuSpan) => [...ring.filter(x => x.to > span.to - CPU_WINDOW_MS), span]
export const coresOf = (ring: CpuSpan[]) => {
  const ms = ring.reduce((s, x) => s + x.to - x.from, 0)
  return ms > 0 ? ring.reduce((s, x) => s + x.secs, 0) / (ms / 1000) : undefined
}

const RANK = { worker: 0, reviewer: 1 }
// The coordinator, then tasks by id: worker, reviewer, what they left.
export const byLine = (a: UsageLine, b: UsageLine) =>
  Number(!!a.task) - Number(!!b.task) || (a.task ?? '').localeCompare(b.task ?? '', 'en', { numeric: true })
  || (a.role ? RANK[a.role] : 2) - (b.role ? RANK[b.role] : 2)

// The row's figure: the readable lines added up, the machines left out by name.
export function usageTotal(lines: UsageLine[]): UsageTotal | undefined {
  if (!lines.length) return undefined
  const sum = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) : undefined)
  const mb = sum(lines.flatMap(l => l.mb ?? [])), cores = sum(lines.flatMap(l => l.cores ?? []))
  const offline = [...new Set(lines.filter(l => l.offline).map(l => l.machine))]
  return { ...(mb === undefined ? {} : { mb }), ...(cores === undefined ? {} : { cores }), ...(offline.length ? { offline } : {}) }
}
