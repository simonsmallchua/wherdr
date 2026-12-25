import { userMessageTo } from '../utils/pmCoordinator'
import { pmStore } from '../utils/pmStore'
import { userWroteTo } from '../utils/pmFinish'
import { userWrote } from '../utils/pmTalk'
import { replyTarget, sendThenLog, userRepliedTo, type ReplyTarget } from '../utils/pmReply'

// The user's message. To a project coordinator, it also starts a user turn
// (what --user-said and template edit need), noted before it is sent; to
// Alfred, with the home tab open (tab: a note scope, all for every machine).
// Codex installing or updating itself: the message waits on the server and is
// typed once Codex is ready (coreHeld.ts). Codex stopped by its update: refused
// ("Not sent"), the conversation offers to restart it first.
export default defineApi(async (_event, b) => {
  // A supplied malformed ID is refused first, whatever the pane's state (coreSend does the same).
  suppliedClientId(b.client_id)
  const deps = coreInputDeps(heldMessages)
  const p = deps.pane(String(b.pane_id))
  const text = typeof b.text === 'string' ? b.text : ''
  if (p?.stopped && text.trim()) throw new HerdrError('agent_stopped', 'Codex exited after updating itself: restart it, then send again.')
  // Typed by this request (not held, not a retry) to a task's agent: its task and coordinators learn it (pmReply.ts).
  // Its run and the agent's response noted before the send: a report accepted meanwhile keeps the mark off.
  let target: ReplyTarget | undefined
  return sendThenLog(
    beforeSend => coreSend(deps, b, { holdWhileInstalling: true, beforeSend, typed: () => userWroteTo(pmStore(), p?.coreAddress) }),
    async () => {
      userWrote(p?.coreAddress)
      target = await replyTarget(pmStore(), p?.coreAddress, text).catch(() => undefined)
      await userMessageTo(pmStore(), p?.coreAddress, text, b.tab).catch(() => {})
    },
    () => userRepliedTo(pmStore(), p?.coreAddress, text, Date.now(), target ?? null),
  )
})
