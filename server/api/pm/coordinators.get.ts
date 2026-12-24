// Each project's coordinator: its default agent, the agent of its kept
// conversation, its terminal and the template change waiting for the user.
import { coordinatorsView } from '../../utils/pmCoordinator'
import { hearsWakes } from '../../utils/pmCoordinatorRest'
import { pmStore } from '../../utils/pmStore'

export default defineApi(async () => Promise.all((await coordinatorsView(pmStore())).map(async c =>
  (!c.main && !c.terminal && await hearsWakes(pmStore(), c.project) ? { ...c, startable: true } : c))))
