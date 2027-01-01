// Choose where the measures go: { dest, dsn?, endpoint?, key?, header? } (shared/perf.ts PerfChange).
import { perf } from '../utils/perfServer'

export default defineApi((_event, b) => perf.change(b))
