// { key }: forgets a project (its folder and repository stay as they are);
// wherdr's own copies of its shared folders go, on each of its machines.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { dropStores } from '../../utils/pmInstalls'
import { pmStore } from '../../utils/pmStore'

export default defineApi(async (_event, body) => {
  const p = await pmStore().project(body.key)
  await pmStore().removeProject(body.key)
  if (p) void dropStores(coreAdminDeps(), p)
  return { ok: true }
})
