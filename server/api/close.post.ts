import { pmStore } from '../utils/pmStore'
import { stopTerminal } from '../utils/pmCoordinatorRest'

export default defineApi(async (_event, b) => coreKill({ ...coreInputDeps(), stop: (terminal, kill) => stopTerminal(pmStore(), terminal, kill) }, b))
