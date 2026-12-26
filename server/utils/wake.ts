// Wakes a sleeping agent (shared/sleepKeeper.ts): with a message sent through wherdr, which its keeper gives
// to one start only, or with the Wake button, with none. While it wakes, and while a message that did not
// wake it waits for the user, any other message is refused, and nothing is typed.
// Agents that an earlier version put to sleep wake with a message typed into their terminal, as before.
import type { CoreTerminal } from '../../shared/coreInventory'
import { KEEPER_LABEL, asleepOf, canSleep } from '../../shared/sleepKeeper'
import { sleepScript, type SleepDeps } from './agentSleep'
import { machineOfAddress } from './coreTranscripts'
import { failure } from './coreInput'
import type { DeliveredMemory } from './delivered'
import { HerdrError } from './herdr'
import { inTurn } from './terminalTurns'

type Call = SleepDeps['call']
const WHY: Record<string, string> = {
  awake: 'It has just woken up: send this again.',
  waking: 'It is waking up: send this once it is awake.',
  kept: 'It did not wake up, and a message still waits for it: press Wake first.',
  mute: 'Its terminal did not answer, and nothing was sent: try again.',
  record: 'The message could not be left on its computer, and nothing was sent.',
}
const refuse = (why: string): never => { throw new HerdrError('asleep', WHY[why] ?? WHY.mute!) }

async function look(call: Call, terminal: string) {
  const t = await call<CoreTerminal>('terminal.get', { terminal }, 4000)
  return { id: t.labels?.[KEEPER_LABEL] ?? '', asleep: canSleep(t) ? asleepOf(t) : undefined }
}
/** A message for `terminal`: true when it woke its agent, false when that is awake and takes it as usual. In the terminal's turn. */
export async function wakeWith(call: Call, terminal: string, text: string, before?: () => void): Promise<boolean> {
  const { id, asleep } = await look(call, terminal)
  if (!asleep) return false
  if (asleep === 'waking') refuse('waking')
  before?.()
  const [said] = await sleepScript({ call }, machineOfAddress(terminal), ['wake', id], text)
  if (said === 'late') throw Object.assign(new HerdrError('timeout', 'Its computer did not confirm in time: check the conversation before sending again'), { unconfirmed: true })
  return said === 'ok' || refuse(said!)
}
/** A core call whose terminal.send wakes a sleeping agent. */
export const waking = (call: Call): Call => async <T>(method: string, params: object, timeout: number) => {
  const { terminal, text } = params as { terminal?: unknown, text?: unknown }
  if (method === 'terminal.send' && typeof terminal === 'string' && typeof text === 'string' && await wakeWith(call, terminal, text)) return { started: null } as T
  return call<T>(method, params, timeout)
}

export type WakingDeps = Pick<SleepDeps, 'call' | 'panes' | 'settle'> & { delivered?: Pick<DeliveredMemory, 'forget'> }
// { pane_id, kept? }: the Wake button, from the user only. A message that did not wake it is given back first
// (`kept` in the answer), never sent again: `kept` in the request says that the user has it now.
export async function wakeAgent(deps: WakingDeps, body: { pane_id?: unknown, kept?: unknown }, user: boolean): Promise<{ ok: true, kept?: string }> {
  if (!user) throw new HerdrError('forbidden', 'Only you can wake an agent this way')
  const terminal = deps.panes().find(x => x.id === body.pane_id)?.coreAddress
  if (!terminal) throw new HerdrError('bad_pane', 'Pane not found')
  try {
    return await inTurn(terminal, async () => {
      const { id, asleep } = await look(deps.call, terminal)
      if (!asleep) return { ok: true as const }
      const has = typeof body.kept === 'string' ? body.kept : ''
      const [said, hex = ''] = await sleepScript(deps, machineOfAddress(terminal), ['back', id], has)
      if (said === 'kept') return { ok: true as const, kept: Buffer.from(hex, 'hex').toString('utf8') }
      if (said === 'ok') deps.delivered?.forget(terminal, has)
      else if (said !== 'none') refuse(said!)
      // Still waking: without its message it counts as awake once it is ready.
      if (asleep !== 'waking') await wakeWith(deps.call, terminal, '')
      return { ok: true as const }
    }, 0)
  } catch (e) { return failure(e) } finally { await deps.settle().catch(() => {}) }
}
