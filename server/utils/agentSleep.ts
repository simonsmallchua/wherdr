// Put to sleep: an agent at rest is ended, its memory given back, while its keeper
// (shared/sleepKeeper.ts) holds its terminal and starts the same conversation again with the next
// message, or with the Wake button (wake.ts). Only the user's click does it, never a rule. It sleeps only on
// proof, taken while it is frozen; whatever cannot be read, or is not known, refuses:
// - its conversation file has a message of its own for each one its keeper gave it, and its last turn ended
//   by the program's own mark, with nothing after it (turnEnd.ts);
// - it runs no program but the helpers in its own settings (sleepScript.ts).
// Should wherdr stop halfway, the keeper lets it go on, or sleeps once it has the record.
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
  rest: (pane: Pane, since: number) => Promise<Rest | null>
}

const REST = {
  gone: 'This agent has ended.',
  input: 'A message is on its way to it.',
  typed: 'Keys were pressed in it since its last message: send it a message first.',
  mute: 'What it was last given could not be told: try again in a moment.',
  unsure: 'Its conversation does not show every message it was given since it started: restart it once.',
  moved: 'It is still doing something: try again in a moment.',
  late: 'It took too long: the agent goes on. Try again.',
  session: 'Its conversation is not known for certain, so it could not be started again.',
  record: 'Its sleep record could not be written on its computer.',
  child: 'A program it started is still running.',
  settings: 'A program it started is running, and its settings, which would tell whether it is its own, could not be read for certain.',
  asks: 'Its last reply asks you something.',
  ended: 'Its conversation does not show that its last turn ended with a reply: send it a message first.',
}
const refuse = (text: string): never => { throw new HerdrError('awake', text) }

// Why an agent is not at rest, from what wherdr already shows of it; undefined: nothing against it.
export function notAtRest(p: Pane, machines: { key: string, status: string }[]): string | undefined {
  if (p.sleeps === undefined) return p.agent === 'codex' ? 'Codex cannot be put to sleep: only Claude and omp can.' : 'This one cannot sleep.'
  if (!p.sleeps) return 'It was started before agents could sleep: restart it once.'
  if (p.machine && machines.find(m => m.key === p.machine)?.status !== 'online') return 'Its computer is not connected.'
  if (p.asleep) return p.asleep === 'waking' ? 'It is waking up.' : 'It did not wake up: press Wake.'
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
  return [...argv, ...(program === 'claude' ? ['--resume', session] : [`--resume=${session}`])]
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

// Is there a message in its conversation for each one it was given, written down since, and never the same
// one twice? `alone`: that text without what was typed before it. Its photos show as images there, or as paths.
export type Sent = Said & { alone?: string }
const plain = (text: string) => withoutImageTags(withoutUploads(typedText(text))).replace(/\s+/g, ' ').trim()
export function allTaken(sent: Sent[], given: Rest['given']): boolean {
  const left = given.map(g => ({ ...g, text: plain(g.text) }))
  return [...sent].sort((a, b) => b.at - a.at).every(({ at, ...s }) => {
    // The "\\" after photos (coreInput.ts, holdEnter) is not part of the message.
    const texts = [s.text, s.alone].filter(x => x).map(x => x!.replace(/\n\\$/, ''))
    const i = left.findIndex(g => g.at >= at && texts.some(x => plain(x) === g.text && uploadNames(x).length <= g.images))
    return i >= 0 && !!left.splice(i, 1)
  })
}

// Does a reply since the user's own last message ask them something?
export const asks = (said: Said[], elsewhere: readonly Elsewhere[] = []) => said.some((i) => {
  const { card, question } = asksIn(i.text)
  return question || (card && !answeredElsewhere(elsewhere, i))
})

// A loaded computer may take this long to show that an agent sleeps.
const SHOWN = 60_000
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

type Terminal = CoreTerminal & { created_ms?: number }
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
  // Why it is not at rest, from its conversation and what it waits for outside it. `sent`: what it was given.
  const talks = async (of: Pane, since: number, sent: Sent[] = []) => {
    const [aside, jobs, rest] = await Promise.all([
      p.coordinator ? deps.coordinator(terminal) : { open: false, elsewhere: [] }, deps.openJobs?.(of, since, true), deps.rest(of, since),
    ]).catch(() => [])
    if (!aside || jobs === undefined || jobs === null) return REST.session
    if (jobs) return 'It has a background job.'
    if (aside.open) return 'It waits for your answer, or a message is on its way to it.'
    if (!rest) return REST.ended
    if (!allTaken(sent, rest.given)) return REST.unsure
    if (asks(rest.said, aside.elsewhere)) return REST.asks
  }
  const shown = async () => {
    for (const end = Date.now() + SHOWN; Date.now() < end; await new Promise(r => setTimeout(r, 50))) {
      if (asleepOf(await deps.call<Terminal>('terminal.get', { terminal }, 4000))) return true
    }
    return false
  }
  let args: string[] | undefined
  const script = async (what: string, input?: string) => {
    const r = await sleepScript(deps, machine, [what, ...args!], input)
    return r[0] === 'ok' || what === 'go' ? r : refuse(REST[r[0] as keyof typeof REST] ?? REST.moved)
  }
  try {
    const t = await look(), since = t.created_ms ?? refuse(REST.session)
    const [open, others] = await Promise.all([talks(p, since), deps.call<{ terminals: CoreTerminal[] }>('terminal.list', {}, 4000)])
    if (open) refuse(open)
    if (others.terminals.some(x => machineOfAddress(x.address) === machine && programRuns(x) && x.parent && x.parent.split('/').pop() === terminal.split('/').pop())) refuse('An agent it started is still running.')
    args = [t.labels![KEEPER_LABEL]!, program, t.labels![SESSION_LABEL] ?? '', t.cwd]
    const [, token, woken, session, ...said] = await script('hold')
    args.push(token!)
    const line = t.argv?.at(-1) ?? '', argv = wakeArgv(line, program, session!) ?? refuse(REST.session)
    // All it was given since this start of it: what was sent into it, and what its launch line had.
    const words = said.map(x => Buffer.from(x, 'hex').toString('utf8')), sent: Sent[] = []
    for (let i = 0; i < words.length; i += 3) sent.push({ at: Math.floor(Number(words[i]) * 1000), text: words[i + 1]!, alone: words[i + 2] })
    const first = woken === '1' ? '' : launchMessage(line, program) ?? refuse(REST.unsure)
    if (first) sent.push({ at: since, text: first })
    // The conversation it is in, which may not be the one shown until now.
    const its = await talks({ ...p, agentSession: session!, asleep: 'asleep' }, since, sent)
    if (its) refuse(its)
    await look()
    pane()
    // What its history is read from while it sleeps.
    await deps.call('terminal.label', { terminal, labels: { [SESSION_LABEL]: session! } }, 4000)
    await script('end', sleepRecord(argv))
    args = undefined
  } catch (e) {
    // Frozen, maybe: the keeper lets it go on when this cannot. Or ended, and only the answer was lost.
    const [now] = args ? await script('go').catch(() => []) : ['ok']
    if (now === 'ok' || !await shown().catch(() => false)) failure(e)
  }
  // Until herdr-core says so too, a message would be typed into it, and nothing typed there is kept.
  if (!await shown().catch(() => false)) refuse('It is asleep, but its terminal does not say so yet: write to it once it does.')
  await deps.settle().catch(() => {})
  return { ok: true }
}

/** Runs sleepScript.ts beside a terminal's keeper: what it prints; `late`: how it ended is not known. */
export async function sleepScript(deps: Pick<SleepDeps, 'call'>, machine: string, args: string[], input?: string): Promise<string[]> {
  const r = await exec(deps, machine || undefined, `exec perl -e ${quote(SCRIPT)} "$@"`, args, input, HOLD)
  return r.code === 0 ? r.out.split('\t') : ['late']
}
