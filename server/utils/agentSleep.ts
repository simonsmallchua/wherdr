// Put to sleep: an agent at rest is ended, its memory given back, while its keeper
// (shared/sleepKeeper.ts) holds its terminal and starts the same conversation again with the next
// message. Only the user's click does it, never a rule. Whatever cannot be read counts as not at rest.
// Its input is what could lose a message. The keeper first holds back what comes: it stays unread in
// the terminal, and goes to the agent after, or wakes it. Then the agent must draw its screen again, asked
// by a change of its size: by then it has dealt with all it read before, and its screen shows it. Only then
// is it looked at, and frozen if it read nothing since. Its conversation is read once it is frozen, the very
// one it is in. Should wherdr stop halfway, the keeper lets it go on (HOLD). What runs there: sleepScript.ts.
import { asksIn } from '../../shared/questions'
import { isAgentMessage } from '../../shared/agentMessage'
import { answeredElsewhere, type Elsewhere } from '../../shared/pm/elsewhere'
import { programRuns, type CoreTerminal } from '../../shared/coreInventory'
import { quote } from '../../shared/codexLaunch'
import { HOLD, KEEP, KEEPER_LABEL, SESSION_LABEL, asleepOf, canSleep, sleepRecord } from '../../shared/sleepKeeper'
import type { ChatItem, Pane } from '../../shared/types'
import type { CoreAdminDeps } from './coreCreate'
import { pasting } from './coreDraft'
import { failure } from './coreInput'
import { machineOfAddress } from './coreTranscripts'
import { HerdrError } from './herdr'
import { exec } from './pmLaunch'
import { SCRIPT } from './sleepScript'
import { inTurn, typingInto } from './terminalTurns'
import { ownInput } from './unqueue'

export type SleepDeps = Pick<CoreAdminDeps, 'call' | 'panes' | 'machines' | 'chat' | 'openJobs' | 'settle'> & {
  /** The colored screen of a terminal (corePaint). */
  paint: (address: string) => Promise<string>
  /** What a coordinator waits for outside its conversation, and what the user answered there; null: not known. */
  coordinator: (address: string) => Promise<{ open: boolean, elsewhere: readonly Elsewhere[] } | null>
  /** Did its last turn end by itself, with a reply (turnEnd.ts)? null: not known. */
  over: (pane: Pane) => Promise<boolean | null>
}

const REST = {
  gone: 'This agent has ended.',
  input: 'A message is on its way to it.',
  typed: 'Something was just typed into it: try again.',
  mute: 'It did not answer when asked to draw its screen: it may be busy. Try again in a moment.',
  moved: 'It is still doing something: try again in a moment.',
  late: 'It took too long: the agent goes on. Try again.',
  session: 'Its conversation is not known for certain, so it could not be started again.',
  record: 'Its sleep record could not be written on its computer.',
  child: 'A program it started is still running.',
  asks: 'Its last reply asks you something.',
  tool: 'A tool of it is still running.',
  ended: 'Its last turn did not end with a reply: send it a message first.',
}
const refuse = (text: string): never => { throw new HerdrError('awake', text) }

// Why an agent is not at rest, from what wherdr already shows of it; undefined: nothing against it.
export function notAtRest(p: Pane, machines: { key: string, status: string }[]): string | undefined {
  if (p.sleeps === undefined) return 'This one cannot sleep.'
  if (!p.sleeps) return 'It was started before agents could sleep: restart it once.'
  if (p.machine && machines.find(m => m.key === p.machine)?.status !== 'online') return 'Its computer is not connected.'
  if (p.asleep) return p.asleep === 'waking' ? 'It is waking up.' : 'A message still waits for it: open its terminal.'
  if (p.installing || p.restart || p.stopped || p.lostToRestart) return 'It is updating or starting again.'
  if (p.status === 'working') return 'It is working.'
  if (p.prompt || p.menu || p.wait || p.status === 'blocked') return 'It waits for your answer.'
  if (p.status !== 'idle' && p.status !== 'done') return 'Its state is not known.'
  if (p.background) return 'It has a background job.'
  if (p.queued?.length || p.pendingPrompt || p.sending) return REST.input
  if (p.draft) return FIELD
  if (p.error) return REST.ended
  if (p.usageLimit) return 'It waits for its usage limit.'
}
const FIELD = 'There is text in its own input field: send it or clear it first.'

// Options of the launch lines that take the next word as their value (coreCreate.ts, coordinatorArgs).
const VALUED = new Set(['--model', '--add-dir', '--tools', '--append-system-prompt', '-C', '-c'])
// The words that start `program` again in `session`, with the options of its launch line: not its first
// message, nor the conversation it took up then. undefined: no such line.
export function wakeArgv(line: string, program: string, session: string): string[] | undefined {
  const at = line.lastIndexOf(`${KEEP} `)
  if (at < 0) return
  const words: string[] = []
  const word = /\s*((?:'[^']*'|\\'|[^\s;'"\\$|&()<>])+)/y
  word.lastIndex = at + KEEP.length
  for (let m; (m = word.exec(line));) words.push(m[1]!.replace(/'([^']*)'|\\(')/g, '$1$2'))
  if (words[0] !== program) return
  const argv = [program]
  for (let i = 1; i < words.length && words[i] !== '--'; i++) {
    const w = words[i]!
    if (VALUED.has(w) && !(program === 'claude' && w === '-c')) argv.push(w, words[++i] ?? '')
    else if (w.startsWith('-') && !/^(?:-c|--last|--continue|--resume(?:=.*)?)$/.test(w)) argv.push(w)
  }
  return [...argv, ...(program === 'claude' ? ['--resume', session] : program === 'codex' ? ['resume', session] : [`--resume=${session}`])]
}

// Why its conversation, since the user's last message, is not at rest: another agent's message answers
// nothing they were asked.
export function notOver(items: ChatItem[], elsewhere: readonly Elsewhere[] = []): string | undefined {
  const turn = items.slice(items.findLastIndex(i => i.role === 'user') + 1)
  if (turn.some(i => i.toolPending)) return REST.tool
  const end = turn.findLast(i => ['assistant', 'thinking', 'tool', 'bash'].includes(i.role) || i.error || isAgentMessage(i) || (i.role === 'system' && i.text === 'Interrupted'))
  if (end?.role !== 'assistant' || end.error || !end.text.trim() || /^API Error\b/.test(end.text)) return REST.ended
  for (const i of turn) {
    if (i.role !== 'assistant') continue
    const { card, question } = asksIn(i.text)
    if (question || (card && !answeredElsewhere(elsewhere, { text: i.text, at: Date.parse(i.ts ?? '') }))) return REST.asks
  }
}
// How far its conversation is read back for the user's last message, when its last page does not have it.
const BACK = [3_600_000, 86_400_000, Infinity]

const attempts = new Map<string, Promise<{ ok: true }>>()
// { pane_id }: from the user only (a token is an agent's). A second click shares the first one's attempt.
export async function sleepAgent(deps: SleepDeps, body: { pane_id?: unknown }, user: boolean): Promise<{ ok: true }> {
  if (!user) throw new HerdrError('forbidden', 'Only you can put an agent to sleep')
  const p = deps.panes().find(x => x.id === body.pane_id), terminal = p?.coreAddress
  if (!p || !terminal) throw new HerdrError('bad_pane', 'Pane not found')
  const running = attempts.get(terminal)
  if (running) return running
  if (p.asleep === 'asleep') return { ok: true }
  if (typingInto(terminal)) refuse(REST.input)
  // wherdr's own messages to it wait until this is over, then go to the agent or wake it.
  const run = inTurn(terminal, () => putToSleep(deps, p.id, terminal), 0).finally(() => attempts.delete(terminal))
  attempts.set(terminal, run)
  return run
}

type Terminal = CoreTerminal & { pid?: number, created_ms?: number }
async function putToSleep(deps: SleepDeps, id: string, terminal: string): Promise<{ ok: true }> {
  const machine = machineOfAddress(terminal)
  const pane = () => {
    const p = deps.panes().find(x => x.id === id) ?? refuse(REST.gone)
    const why = notAtRest(p, deps.machines())
    return why ? refuse(why) : p
  }
  const p = pane(), program = p.agent!
  // Its state and its screen, from herdr-core now.
  const look = async () => {
    const [t, screen] = await Promise.all([
      deps.call<Terminal>('terminal.get', { terminal }, 4000), deps.call<{ text?: string }>('terminal.read', { terminal, lines: 0 }, 4000),
    ])
    if (!programRuns(t)) refuse(REST.gone)
    if (program === 'claude' && pasting(screen.text ?? '')) refuse(REST.input)
    if (!canSleep(t) || asleepOf(t) || !['idle', 'done'].includes(t.status?.state ?? '')) refuse(REST.moved)
    return { t, seen: JSON.stringify([t.status, t.status_ms, t.turn, screen.text]) }
  }
  // Why it is not at rest, from its conversation and what it waits for outside it.
  const talks = async (of: Pane, since: number) => {
    const [aside, jobs, over, found] = await Promise.all([
      p.coordinator ? deps.coordinator(terminal) : { open: false, elsewhere: [] },
      deps.openJobs?.(of, since),
      deps.over(of),
      (async () => {
        let items = await deps.chat?.(of)
        for (const back of BACK) {
          if (!items || items.some(i => i.role === 'user')) break
          items = await deps.chat?.(of, Math.max(0, Date.now() - back))
        }
        return items
      })(),
    ]).catch(() => [])
    if (!aside || jobs === undefined || jobs === null || !found?.length) return REST.session
    if (jobs) return 'It has a background job.'
    return aside.open ? 'It waits for your answer, or a message is on its way to it.' : notOver(found, aside.elsewhere) ?? (over ? undefined : REST.ended)
  }
  let args: string[] | undefined
  const script = async (what: string, input?: string) => {
    const r = await exec(deps, machine || undefined, `exec perl -e ${quote(SCRIPT)} "$@"`, [what, ...args!], input, HOLD)
    const [said, ...more] = r.code === 0 ? r.out.split('\t') : refuse(REST.late)
    return said === 'ok' || what === 'go' ? [said, ...more] : refuse(REST[said as keyof typeof REST] ?? REST.moved)
  }
  try {
    const { t } = await look(), since = t.created_ms ?? 0
    const [open, others] = await Promise.all([talks(p, since), deps.call<{ terminals: CoreTerminal[] }>('terminal.list', {}, 4000)])
    if (open) refuse(open)
    if (others.terminals.some(x => machineOfAddress(x.address) === machine && programRuns(x) && x.parent && x.parent.split('/').pop() === terminal.split('/').pop())) refuse('An agent it started is still running.')
    args = [String(t.pid), t.labels![KEEPER_LABEL]!, program, t.labels![SESSION_LABEL] ?? '', t.cwd]
    const [, agent, token] = await script('gate')
    args.push(agent!, token!)
    // What it read before is on its screen now, and nothing more reaches it.
    const [before, field] = await Promise.all([look(), deps.paint(terminal).then(s => ownInput(s, program))])
    if (field === null) refuse('Its input field could not be read: is something open on its screen?')
    if (field) refuse(FIELD)
    const [, session] = await script('hold')
    const argv = wakeArgv(t.argv?.at(-1) ?? '', program, session!) ?? refuse(REST.session)
    // The conversation it is in, which may not be the one shown until now.
    const its = await talks({ ...p, agentSession: session!, asleep: 'asleep' }, since)
    if (its) refuse(its)
    if ((await look()).seen !== before.seen) refuse(REST.moved)
    pane()
    // What its history is read from while it sleeps.
    await deps.call('terminal.label', { terminal, labels: { [SESSION_LABEL]: session! } }, 4000)
    await script('end', sleepRecord(argv))
    args = undefined
  } catch (e) {
    // Held back or frozen, maybe: the keeper does it when this cannot. Or ended, and only the answer was lost.
    const [now] = args ? await script('go').catch(() => []) : []
    if (now !== 'asleep') failure(e)
  }
  await deps.settle().catch(() => {})
  return { ok: true }
}
