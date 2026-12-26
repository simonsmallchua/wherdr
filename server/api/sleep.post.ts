// { pane_id }: Put to sleep, on the user's click only: a token is an agent's or a coordinator's (agentSleep.ts).
import { SHOT_TOKEN_HEADER } from '../../shared/pm/shots'
import { coreAdminDeps } from '../utils/coreAdminDeps'
import { sleepAgent } from '../utils/agentSleep'
import { auth, reqOf } from '../utils/http'
import { coordinatorOpen } from '../utils/pmCoordinatorRest'
import { pmStore } from '../utils/pmStore'
import { transcripts } from '../utils/state'

export default defineApi((event, body) => {
  const req = reqOf(event)
  const user = !req.headers.authorization && !req.headers[SHOT_TOKEN_HEADER] && auth.isUnlocked(req)
  return sleepAgent({
    ...coreAdminDeps(), coordinator: address => coordinatorOpen({ store: pmStore() }, address),
    rest: (pane, since) => transcripts.rest(pane, since),
  }, body, user)
})
