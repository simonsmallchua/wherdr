// ?key=: the project's environment recipes on its base branch, each with its errors (pmEnvRecipe.ts).
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { HerdrError } from '../../utils/herdr'
import { envRecipes } from '../../utils/pmEnvRecipe'
import { pmStore } from '../../utils/pmStore'

export default defineApi(async (event) => {
  const store = pmStore(), p = await store.project(String(getQuery(event).key || ''))
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  return envRecipes(coreAdminDeps(), p, await store.workflow(p.key))
})
