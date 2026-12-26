// ?key=: the last check of each of the project's environment recipes (pmEnvironment.ts).
import { envChecks } from '../../utils/pmEnvironment'
import { pmStore } from '../../utils/pmStore'

export default defineApi(event => envChecks(pmStore(), getQuery(event).key))
