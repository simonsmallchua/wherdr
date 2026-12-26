// { pane_id, kept? }: the Wake button of a sleeping agent, on the user's click only (wake.ts).
import { SHOT_TOKEN_HEADER } from '../../shared/pm/shots'
import { coreAdminDeps } from '../utils/coreAdminDeps'
import { coreInputDeps } from '../utils/coreInput'
import { auth, reqOf } from '../utils/http'
import { wakeAgent } from '../utils/wake'

export default defineApi((event, body) => {
  const req = reqOf(event)
  const user = !req.headers.authorization && !req.headers[SHOT_TOKEN_HEADER] && auth.isUnlocked(req)
  return wakeAgent({ ...coreAdminDeps(), delivered: coreInputDeps().delivered }, body, user)
})
