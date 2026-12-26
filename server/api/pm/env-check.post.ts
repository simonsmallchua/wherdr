// { key, name, hash, machine }: Check recipe, on a signed-in user's click (pmEnvironment.ts).
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { auth, reqOf } from '../../utils/http'
import { checkRecipe } from '../../utils/pmEnvironment'
import { pmStore } from '../../utils/pmStore'

export default defineApi((event, body) => checkRecipe({ ...coreAdminDeps(), store: pmStore() }, body, auth.signedIn(reqOf(event))))
