// { id, machine }: the user moves a started task to another machine its project
// allows (machine: its key). Refused, its agent untouched, while that machine is
// not ready or its branch cannot be pushed; else it answers with the task,
// moving: its card and its log say how it ends.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { moveTask } from '../../utils/pmMove'
import { pmStore } from '../../utils/pmStore'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (event, body) => ({
  task: publicTask((await moveTask({ ...coreAdminDeps(), store: pmStore(), origin: getRequestURL(event).origin }, body.id, String(body.machine ?? ''))).task),
}))
