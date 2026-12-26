// { id, text?, terminal?, attempt?, at? }: the user's answer to a task agent's question
// (Tasks to review), or, without text, word that they answered it in the
// agent's conversation (Composer.vue): the task leaves Your turn at once.
// attempt, at: of a task with several attempts, the letter and time of the one that asked.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { answerQuestion } from '../../utils/pmAnswer'
import { pmStore } from '../../utils/pmStore'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (_event, body) => ({ task: publicTask(await answerQuestion({ ...coreAdminDeps(), store: pmStore() }, body.id, body.text, body.terminal, { key: body.attempt, at: body.at })) }))
