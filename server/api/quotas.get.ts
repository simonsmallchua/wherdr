import { ompReadings } from '../utils/ompQuotas'
import { homeQuotaSnapshot } from '../utils/quotas'

export default defineApi(() => homeQuotaSnapshot(ompReadings()))
