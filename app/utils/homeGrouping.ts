interface MachineLike { key: string, baseKey?: string, status: 'online' | 'connecting' | 'offline' }

// Machines of State mode, filtered by the machine bar (its keys are base keys,
// so a named session follows its machine) and in the bar's selected order.
// Online machines feed the merged groups and the machine row at the top;
// offline or reconnecting ones only get the compact line at the bottom.
export function stateMachines<M extends MachineLike>(list: readonly M[], selected: readonly string[] | null) {
  const base = (m: M) => m.baseKey ?? m.key
  const shown = list.filter(m => selected === null || selected.includes(base(m)))
  if (selected) shown.sort((a, b) => selected.indexOf(base(a)) - selected.indexOf(base(b)))
  return { online: shown.filter(m => m.status === 'online'), away: shown.filter(m => m.status !== 'online') }
}

export type HomeGroupBy = 'status' | 'project'

// The rows of each project, in the given order; projects it does not list follow, rows of none come last.
export function byProject<R>(rows: readonly R[], projectOf: (r: R) => string | undefined, order: readonly string[]): { project: string | undefined, rows: R[] }[] {
  const groups = new Map<string | undefined, R[]>()
  for (const r of rows) {
    const p = projectOf(r), list = groups.get(p)
    if (list) list.push(r); else groups.set(p, [r])
  }
  const at = (p: string | undefined) => { const i = p === undefined ? Infinity : order.indexOf(p); return i < 0 ? order.length : i }
  return [...groups].map(([project, rows]) => ({ project, rows })).sort((a, b) => (at(a.project) === at(b.project) ? 0 : at(a.project) - at(b.project)))
}
