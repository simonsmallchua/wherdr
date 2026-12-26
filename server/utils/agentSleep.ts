// Put to sleep: an agent at rest is ended, its memory given back, while its keeper
// (shared/sleepKeeper.ts) holds its terminal and starts the same conversation again with the next
// message. Only the user's click does it, never a rule. It sleeps only on proof, taken while it is frozen;
// whatever cannot be read, or is not known, refuses:
// - the keeper, through which all its input goes, says what it was last given, and holds the rest back;
// - its conversation file has that message, and its last turn ended by the program's own mark, with
//   nothing after it (turnEnd.ts);
// - it runs no program but the known helpers of its own (sleepScript.ts, which freezes and ends it too).
// Should wherdr stop halfway, the keeper lets it go on, or sleeps once the record is written.
import { asksIn } from '../../shared/questions'
import { typedText } from '../../shared/agentMessage'
import { answeredElsewhere, type Elsewhere } from '../../shared/pm/elsewhere'
import { programRuns, type CoreTerminal } from '../../shared/coreInventory'
import { quote } from '../../shared/codexLaunch'
import { HOLD, KEEP, KEEPER_LABEL, SESSION_LABEL, asleepOf, canSleep, sleepRecord } from '../../shared/sleepKeeper'
import { uploadNames, withoutImageTags, withoutUploads } from '../../shared/queuedMatch'
import type { Pane } from '../../shared/types'
import type { CoreAdminDeps } from './coreCreate'
import { failure } from './coreInput'
import { machineOfAddress } from './coreTranscripts'
import { HerdrError } from './herdr'
import { exec } from './pmLaunch'
import { SCRIPT } from './sleepScript'
import { inTurn, typingInto } from './terminalTurns'
import type { Rest, Said } from './turnEnd'

export type SleepDeps = Pick<CoreAdminDeps, 'call' | 'panes' | 'machines' | 'openJobs' | 'settle'> & {
  /** What a coordinator waits for outside its conversation, and what the user answered there; null: not known. */
  coordinator: (address: string) => Promise<{ open: boolean, elsewhere: readonly Elsewhere[] } | null>
  /** Its last turn, once its conversation proves that it is over; null: it does not. */
  rest: (pane: Pane) => Promise<Rest | null>
}

const REST = {
  gone: 'This agent has ended.',
  input: 'A message is on its way to it.',
  typed: 'Keys were pressed in it since its last message: send it a message first.',
  mute: 'What it was last given could not be told: try again in a moment.',
  unsure: 'Its conversation does not show the last message it was given: send it a message first.',
  moved: 'It is still doing something: try again in a moment.',
  late: 'It took too long: the agent goes on. Try again.',
  session: 'Its conversation is not known for certain, so it could not be started again.',
  record: 'Its sleep record could not be written on its computer.',
  child: 'A program it started is still running.',
  asks: 'Its last reply asks you something.',
  ended: 'Its conversation does not show that its last turn ended with a reply: send it a message first.',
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
// The words of the launch line of `program` after its name; `whole`: up to the command's end.
function launchWords(line: string, program: string): { words: string[], whole: boolean } | undefined {
  const at = line.lastIndexOf(`${KEEP} `)
  if (at < 0) return
  const words: string[] = []
  const word = /\s*((?:'[^']*'|\\'|[^\s;'"\\$|&()<>])+)/y
  let to = word.lastIndex = at + KEEP.length
  for (let m; (m = word.exec(line)); to = word.lastIndex) words.push(m[1]!.replace(/'([^']*)'|\\(')/g, '$1$2'))
  return words.shift() === program ? { words, whole: /^\s*(?:;|$)/.test(line.slice(to)) } : undefined
}
// The words that start `program` again in `session`, with the options of its launch line: not its first
// message, nor the conversation it took up then. undefined: no such line.
export function wakeArgv(line: string, program: string, session: string): string[] | undefined {
  const words = launchWords(line, program)?.words
  if (!words) return
  const argv = [program]
  for (let i = 0; i < words.length && words[i] !== '--'; i++) {
    const w = words[i]!
    if (VALUED.has(w) && !(program === 'claude' && w === '-c')) argv.push(w, words[++i] ?? '')
    else if (w.startsWith('-') && !/^(?:-c|--last|--continue|--resume(?:=.*)?)$/.test(w)) argv.push(w)
  }
  return [...argv, ...(program === 'claude' ? ['--resume', session] : program === 'codex' ? ['resume', session] : [`--resume=${session}`])]
}
// The message its launch line started it with, '' for none; undefined: not known.
export function launchMessage(line: string, program: string): string | undefined {
  const { words = [], whole = false } = launchWords(line, program) ?? {}
  if (!whole) return
  const end = words.indexOf('--')
  if (end >= 0) return words.length === end + 2 ? words[end + 1] : undefined
  if (program !== 'omp') return ''
  const said = words.filter((w, i) => !w.startsWith('-') && !VALUED.has(words[i - 1] ?? ''))
  return said.length > 1 ? undefined : said[0] ?? ''
}

// Is `last` the message it was given? Its photos show as images there, or as their paths.
const plain = (text: string) => withoutImageTags(withoutUploads(typedText(text))).replace(/\s+/g, ' ').trim()
export const confirms = (last: Rest['last'], given: Said) =>
  !!last && last.at >= given.at && plain(last.text) === plain(given.text) && last.images >= uploadNames(given.text).length

// Does a reply since the user's own last message ask them something?
export const asks = (said: Said[], elsewhere: readonly Elsewhere[] = []) => said.some((i) => {
  const { card, question } = asksIn(i.text)
  return question || (card && !answeredElsewhere(elsewhere, i))
})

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
  // Its state, from herdr-core now.
  const look = async () => {
    const t = await deps.call<Terminal>('terminal.get', { terminal }, 4000)
    if (!programRuns(t)) refuse(REST.gone)
    if (!canSleep(t) || asleepOf(t) || !['idle', 'done'].includes(t.status?.state ?? '')) refuse(REST.moved)
    return t
  }
  // Why it is not at rest, from its conversation and what it waits for outside it. `given`: its last message.
  const talks = async (of: Pane, since: number, given?: Said) => {
    const [aside, jobs, rest] = await Promise.all([
      p.coordinator ? deps.coordinator(terminal) : { open: false, elsewhere: [] }, deps.openJobs?.(of, since, true), deps.rest(of),
    ]).catch(() => [])
    if (!aside || jobs === undefined || jobs === null) return REST.session
    if (jobs) return 'It has a background job.'
    if (aside.open) return 'It waits for your answer, or a message is on its way to it.'
    if (!rest) return REST.ended
    if (given && !confirms(rest.last, given)) return REST.unsure
    if (asks(rest.said, aside.elsewhere)) return REST.asks
  }
  let args: string[] | undefined
  const script = async (what: string, input?: string) => {
    const r = await exec(deps, machine || undefined, `exec perl -e ${quote(SCRIPT)} "$@"`, [what, ...args!], input, HOLD)
    const [said, ...more] = r.code === 0 ? r.out.split('\t') : refuse(REST.late)
    return said === 'ok' || what === 'go' ? [said, ...more] : refuse(REST[said as keyof typeof REST] ?? REST.moved)
  }
  try {
    const t = await look(), since = t.created_ms ?? refuse(REST.session)
    const [open, others] = await Promise.all([talks(p, since), deps.call<{ terminals: CoreTerminal[] }>('terminal.list', {}, 4000)])
    if (open) refuse(open)
    if (others.terminals.some(x => machineOfAddress(x.address) === machine && programRuns(x) && x.parent && x.parent.split('/').pop() === terminal.split('/').pop())) refuse('An agent it started is still running.')
    args = [String(t.pid), t.labels![KEEPER_LABEL]!, program, t.labels![SESSION_LABEL] ?? '', t.cwd]
    const [, agent, token, when, session, hex = ''] = await script('hold')
    args.push(agent!, token!)
    const line = t.argv?.at(-1) ?? '', argv = wakeArgv(line, program, session!) ?? refuse(REST.session)
    // The last message it was given: sent into it, or the one it was started with.
    const at = Math.floor(Number(when) * 1000), text = at ? Buffer.from(hex, 'hex').toString('utf8') : launchMessage(line, program) ?? refuse(REST.unsure)
    // The conversation it is in, which may not be the one shown until now.
    const its = await talks({ ...p, agentSession: session!, asleep: 'asleep' }, since, text ? { text, at: at || since } : undefined)
    if (its) refuse(its)
    await look()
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
