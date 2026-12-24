import { pmStore } from '../utils/pmStore'
import { coordinatorStopped } from '../utils/pmCoordinatorRest'

export default defineApi(async (_event, b) => coreKill({ ...coreInputDeps(), ended: terminal => coordinatorStopped(pmStore(), terminal) }, b))
