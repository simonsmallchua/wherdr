// { id }: the user marks the task done where it stands (the task sheet's and the session pill's Mark done): no step's action runs.
// Refused while its PR is open (server/utils/pmGhCheck.ts markDone).
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { markDone } from '../../utils/pmGhCheck'
import { pmStore } from '../../utils/pmStore'
import { publicTask } from '../../../shared/pm/run'
import { userActedOn } from '../../utils/pmReply'

export default defineApi(async (_event, body) => {
  const task = await markDone({ ...coreAdminDeps(), store: pmStore() }, body.id)
  await userActedOn(pmStore(), task.id, 'done').catch(() => {})
  return { task: publicTask(task) }
})
