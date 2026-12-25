// ?key=: the project's environment recipes on its base branch, with their errors and approval (pmEnvTrust.ts).
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { envRecipesView } from '../../utils/pmEnvTrust'
import { pmStore } from '../../utils/pmStore'

export default defineApi(event => envRecipesView(coreAdminDeps(), pmStore(), getQuery(event).key))
