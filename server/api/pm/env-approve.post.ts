// { key, name, hash }: the user's yes to a recipe as it was shown, never with a token (pmEnvTrust.ts).
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { approveEnvRecipe } from '../../utils/pmEnvTrust'
import { pmStore } from '../../utils/pmStore'

export default defineApi((event, body) => approveEnvRecipe(coreAdminDeps(), pmStore(), body, getRequestHeader(event, 'authorization')))
