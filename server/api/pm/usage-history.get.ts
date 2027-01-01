// ?range=24h|7d|30d[&id=&machine=]: what coordinators and tasks took over the
// period, and the asked one's points (shared/pm/usageHistory.ts).
import { USAGE_RANGES, type UsageRange } from '../../../shared/pm/usageHistory'
import { usageHistoryDays } from '../../../shared/pm/usageView'
import { HerdrError } from '../../utils/herdr'
import { pmStore } from '../../utils/pmStore'
import { usageHistory } from '../../utils/pmUsageHistory'
import { readSettings } from '../../utils/settings'

export default defineApi(async (event) => {
  const q = getQuery(event)
  const range = String(q.range ?? '24h')
  if (!Object.hasOwn(USAGE_RANGES, range)) throw new HerdrError('bad_input', 'Unknown range')
  // The setting as it is now, not as of the last pass: off shows nothing at once.
  usageHistory().tick(Date.now(), usageHistoryDays(await readSettings()))
  const history = await usageHistory().read(range as UsageRange, q.id === undefined ? undefined : String(q.id), q.machine === undefined ? undefined : String(q.machine))
  // Titles are the task store's, never saved with the history.
  const titles = new Map((await pmStore().tasks()).map(t => [t.id, t.title]))
  return { ...history, top: history.top.map(x => (x.task && titles.has(x.id) ? { ...x, title: titles.get(x.id) } : x)) }
})
