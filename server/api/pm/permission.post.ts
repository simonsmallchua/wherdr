// { id, allow }: the user's answer to a task agent's permission request.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { HerdrError } from '../../utils/herdr'
import { answerPermission } from '../../utils/pmPermission'
import { pmStore } from '../../utils/pmStore'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (_event, body) => {
  if (body.attempt !== undefined || body.at !== undefined) throw new HerdrError('bad_input', 'Unsupported permission target')
  return { task: publicTask(await answerPermission({ ...coreAdminDeps(), store: pmStore() }, body.id, body.allow)) }
})
