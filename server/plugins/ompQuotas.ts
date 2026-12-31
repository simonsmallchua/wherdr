// Quotas read from the local omp (server/utils/ompQuotas.ts): opt-in with
// WHERDR_OMP_QUOTAS=1, as it runs `omp usage` on this machine.
import { startOmpQuotas } from '../utils/ompQuotas'

export default defineNitroPlugin((nitroApp) => {
  if (process.env.WHERDR_OMP_QUOTAS !== '1') return
  nitroApp.hooks.hook('close', startOmpQuotas())
})
