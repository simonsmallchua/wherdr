// Raw input: text + Enter is a message, named keys go to the terminal. Keys
// with a question identity (a "Your turn" card's keyboard) are refused once
// that question has left the screen (see coreNav).
// Keys from the key bar: the agent's screen is read again at the next polls, so a
// "Not sent" draft follows the key at once (and its Clear matches Claude's field).
import { userAnswered } from '../utils/pmCoordinator'
import { userWrote } from '../utils/pmTalk'
import { pmStore } from '../utils/pmStore'
import { replyTarget, sendThenLog, userRepliedTo, type ReplyTarget } from '../utils/pmReply'

export default defineApi(async (_event, b) => {
  if (typeof b.identity === 'string' && !(typeof b.text === 'string' && b.text)) return coreNav(coreChooseDeps(), b)
  const base = coreInputDeps(heldMessages)
  const id = typeof b.pane_id === 'string' ? b.pane_id : ''
  const terminal = findPane(id)?.coreAddress, text = typeof b.text === 'string' ? b.text : ''
  if (text.trim()) {
    // Only text with a single Enter is a message (coreInput): a malformed ID is refused before this
    // note, as coreSend would. Other keys stay 'unsupported', and key-only input ignores the ID.
    if (Array.isArray(b.keys) && b.keys.length === 1 && b.keys[0] === 'enter') suppliedClientId(b.client_id)
    userWrote(terminal)
  }
  // Typed by this request (not a retry) to a task's agent: its task and coordinators learn it (pmReply.ts),
  // as for a message from the conversation (prompt.post.ts); its run and the agent's response noted before the send.
  let target: ReplyTarget | undefined
  const sent = await sendThenLog(
    beforeSend => coreInput({ ...base, refresh: () => { if (id) coreScreens().keyed(id); base.refresh() } }, b, { beforeSend }),
    async () => { target = await replyTarget(pmStore(), terminal, text).catch(() => undefined) },
    () => userRepliedTo(pmStore(), terminal, text, Date.now(), target ?? null),
  )
  await userAnswered(pmStore(), text.trim() ? terminal : undefined).catch(() => {})
  return sent
})
