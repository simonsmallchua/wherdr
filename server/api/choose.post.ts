// Choose an option of a blocking prompt (see coreChoose.ts): the screen is
// re-read just before, and a changed question is refused.
// The answer to a coordinator's question counts as the user's last message to it.
import { userAnswered } from '../utils/pmCoordinator'
import { pmStore } from '../utils/pmStore'

export default defineApi(async (_event, b) => {
  const terminal = findPane(typeof b.pane_id === 'string' ? b.pane_id : '')?.coreAddress
  const chosen = await coreChoose(coreChooseDeps(), b)
  await userAnswered(pmStore(), terminal).catch(() => {})
  return chosen
})
