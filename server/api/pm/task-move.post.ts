// { id, machine, talk? }: the user moves a started task to another machine its project
// allows (machine: its key). talk: the form said that its conversation goes across
// (refused with the code conversation_stays when it cannot). Refused too, its
// agent untouched, while that machine is not ready or its branch cannot be
// pushed; else it answers with the task, moving: its card and its log say how it ends.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { moveTask } from '../../utils/pmMove'
import { pmStore } from '../../utils/pmStore'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (event, body) => ({
  task: publicTask((await moveTask({ ...coreAdminDeps(), store: pmStore(), origin: getRequestURL(event).origin }, body.id, String(body.machine ?? ''), { by: 'user', talk: body.talk === true })).task),
}))
