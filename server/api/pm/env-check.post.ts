// { key, name, hash }: Check recipe, on the user's click, never with a token (pmEnvironment.ts).
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { checkRecipe } from '../../utils/pmEnvironment'
import { pmStore } from '../../utils/pmStore'

export default defineApi((event, body) => checkRecipe({ ...coreAdminDeps(), store: pmStore() }, body, getRequestHeader(event, 'authorization')))
