// { pane_id }: Put to sleep, on the user's click only: a token is an agent's or a coordinator's (agentSleep.ts).
import { coreAdminDeps } from '../utils/coreAdminDeps'
import { corePaint } from '../utils/coreDraft'
import { sleepAgent } from '../utils/agentSleep'
import { auth, reqOf } from '../utils/http'

export default defineApi((event, body) => {
  const req = reqOf(event)
  return sleepAgent({ ...coreAdminDeps(), paint: address => corePaint(process.env.HC_SOCKET || '', address) }, body, !req.headers.authorization && auth.isUnlocked(req))
})
