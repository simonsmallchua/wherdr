import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEEP, KEEPER_LABEL, SESSION_LABEL, SLEEP_DIR, asleepOf, keeperSetup } from '../shared/sleepKeeper'
import { sleepAgent, wakeArgv, type SleepDeps } from '../server/utils/agentSleep'
import { ownInput } from '../server/utils/unqueue'
import { inTurn, typingInto } from '../server/utils/terminalTurns'
import type { ChatItem, Pane } from '../shared/types'

// The real keeper and the real scripts around a fake Claude, in a real terminal.
let dir: string
const PYTHON = execFileSync('/bin/sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).trim()
const SESSION = '01234567-89ab-cdef-0123-456789abcdef'

// Notes its conversation as Claude does, draws what is typed, and logs each message it takes.
const AGENT = String.raw`#!${PYTHON}
import json, os, sys, termios, tty
def log(*a):
    with open(os.environ['ALOG'], 'a') as f: f.write(json.dumps(a) + '\n')
def say(s): os.write(1, f'\x1b]7501;state={s}:app=claude\x1b\\'.encode())
os.makedirs(os.environ['HOME'] + '/.claude/sessions', exist_ok=True)
with open(f"{os.environ['HOME']}/.claude/sessions/{os.getpid()}.json", 'w') as f: json.dump({'sessionId': '${SESSION}'}, f)
tty.setraw(0, termios.TCSAFLUSH); os.write(1, b'\x1b[?2004h')
log('start', sys.argv[1:]); say('idle'); buf = b''
while True:
    b = os.read(0, 65536)
    if not b: break
    buf += b; os.write(1, b'typed ' + b.replace(b'\r', b'\n').replace(b'\x1b', b''))
    while b'\r' in buf:
        m, buf = buf.split(b'\r', 1); say('working'); log('got', m.decode()); say('idle')
`
const DRIVER = String.raw`
import json, os, pty, select, sys
pid, fd = pty.fork()
if pid == 0: os.execv('/bin/sh', ['sh', '-c', sys.argv[1]])
print(pid, flush=True); line = b''
while True:
    for f in select.select([0, fd], [], [])[0]:
        try: b = os.read(f, 65536)
        except OSError: b = b''
        if not b: sys.exit()
        if f == fd: os.write(1, b)
        else:
            line += b
            while b'\n' in line: m, line = line.split(b'\n', 1); os.write(fd, json.loads(m).encode())
`

class Terminal {
  id: string
  out = ''
  pid = 0
  status: { state: string, app: string, msg?: string } | null = null
  status_ms = 0
  ended = false
  labels: Record<string, string>
  line: string
  child: ChildProcess
  log: string
  constructor(id: string) {
    this.id = id
    this.log = path.join(dir, `log-${id}`)
    this.labels = { [KEEPER_LABEL]: `s${id}` }
    this.line = `${keeperSetup(`s${id}`)}; exec ${KEEP} 'claude' '--model' 'opus' '--' 'first'`
    this.child = spawn(PYTHON, ['-c', DRIVER, this.line], { env: { PATH: `${dir}/bin:/usr/bin:/bin`, HOME: dir, ALOG: this.log }, stdio: ['pipe', 'pipe', 'inherit'] })
    this.child.on('exit', () => { this.ended = true })
    this.child.stdout!.on('data', (b: Buffer) => {
      this.out += b.toString()
      this.pid ||= Number(/^\d+/.exec(this.out)?.[0])
      const said = [...this.out.matchAll(/\x1b\]7501;state=(\w+):app=(\w+)(?::msg=([\w=+/]*))?/g)].at(-1)
      const next = said && { state: said[1]!, app: said[2]!, ...(said[3] ? { msg: atob(said[3]) } : {}) }
      if (b.includes('7501')) { this.status = next ?? null; this.status_ms = performance.now() }
    })
  }
  type(text: string) { this.child.stdin!.write(`${JSON.stringify(text)}\n`) }
  // As herdr-core types a message: a paste, then Enter a moment later.
  async send(text: string) { this.type(`\x1b[200~${text}\x1b[201~`); await wait(40); this.type('\r') }
  events() { return fs.existsSync(this.log) ? fs.readFileSync(this.log, 'utf8').trim().split('\n').map(l => JSON.parse(l) as [string, string | string[]]) : [] }
  up(starts = 1) { return expect.poll(() => this.status?.state === 'idle' && !asleepOf(this.get()) && this.events().filter(e => e[0] === 'start').length, { timeout: 15_000 }).toBe(starts) }
  record() { return path.join(dir, SLEEP_DIR, `s${this.id}`) }
  get() { return { address: this.id, cwd: '/w', state: this.ended ? 'finished' : 'running', pid: this.pid, created_ms: 1, labels: this.labels, argv: ['sh', '-c', this.line], status: this.status, status_ms: this.status_ms, turn: 0 } }
}
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

let terminals: Terminal[]
let pane: Partial<Pane>
let items: ChatItem[] | null
let jobs: number | null
let field: string
let onExec: ((what: string, t: Terminal) => unknown) | undefined
const deps = (t: Terminal): SleepDeps => ({
  stillMs: 60,
  panes: () => [{ id: 'p', coreAddress: t.id, agent: 'claude', status: t.status?.state === 'error' ? 'blocked' : t.status?.state ?? null, sleeps: true, asleep: asleepOf(t.get()), ...pane } as Pane],
  machines: () => [{ key: 'b', label: 'host-b', local: false, status: 'offline', error: null }],
  chat: async () => items, openJobs: async () => jobs, paint: async () => field, settle: async () => {},
  call: async <T>(method: string, params: object) => {
    const p = params as { argv: string[], input?: string, labels: Record<string, string> }
    if (method === 'terminal.get') return t.get() as T
    if (method === 'terminal.read') return { text: t.out } as T
    if (method === 'terminal.list') return { terminals: [...terminals.map(x => x.get()), ...others] } as T
    if (method === 'terminal.label') return Object.assign(t.labels, p.labels) as T
    await onExec?.(p.argv[4]!, t)
    return new Promise<T>((resolve) => {
      const child = execFile(p.argv[0]!, p.argv.slice(1), { env: { PATH: '/usr/bin:/bin', HOME: dir }, encoding: 'utf8' }, (e, stdout, stderr) =>
        resolve({ code: e ? 1 : 0, stdout: btoa(stdout), stderr: btoa(stderr) } as T))
      child.stdin!.end(p.input ? atob(p.input) : '')
    })
  },
})
let others: object[]
const start = async (id = 't1') => { const t = new Terminal(id); terminals.push(t); await t.up(); return t }
const toSleep = (t: Terminal) => sleepAgent(deps(t), { pane_id: 'p' }, true)

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-'))
  fs.mkdirSync(path.join(dir, 'bin')); fs.writeFileSync(path.join(dir, 'bin', 'claude'), AGENT, { mode: 0o755 })
  fs.mkdirSync(path.join(dir, '.claude/projects/w'), { recursive: true }); fs.writeFileSync(path.join(dir, `.claude/projects/w/${SESSION}.jsonl`), '{}\n')
  terminals = []; pane = {}; jobs = 0; field = '❯\u00a0\n────'; onExec = undefined; others = []
  items = [{ role: 'user', text: 'first' }, { role: 'assistant', text: 'Done.' }] as ChatItem[]
})
afterEach(() => {
  for (const t of terminals) if (!t.ended && t.pid) try { process.kill(t.pid, 'SIGKILL') } catch { /* ended */ }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})
const resumed = (text: string) => ['start', ['--model', 'opus', '--resume', SESSION, '--', text]]

describe('put to sleep', { timeout: 120_000 }, () => {
  it('ends the agent, keeps its terminal, and the next message wakes it once in its conversation; again and again', async () => {
    const t = await start()
    for (const n of [1, 2, 3]) {
      await toSleep(t)
      await expect.poll(() => asleepOf(t.get())).toBe('asleep')
      expect(t.labels[SESSION_LABEL]).toBe(SESSION)
      expect(await toSleep(t)).toEqual({ ok: true })
      await t.send(`m${n}`); await t.up(n + 1)
      expect(t.events().slice(n)).toEqual([resumed(`m${n}`)])
    }
  })

  // Sent outside wherdr's own turns, at any moment of it: each terminal's first attempt, not raced, says how long it lasts here.
  it('loses no message and doubles none over 200 races', async () => {
    let slept = 0
    await Promise.all(Array.from({ length: 20 }, async (_, k) => {
      const t = await start(`t${k}`)
      const from = performance.now()
      await toSleep(t)
      const lasts = performance.now() - from
      await t.send('up'); await t.up(2)
      for (let n = 0; n < 10; n++) {
        const before = t.events().length
        const attempt = toSleep(t).then(() => true, () => false)
        await wait((n * 20 + k) / 200 * lasts * 1.3)
        await t.send(`m${n}`)
        const ok = await attempt
        await expect.poll(() => t.events().length, { timeout: 20_000 }).toBeGreaterThan(before)
        await wait(700)
        const got = t.events().slice(before)
        expect(got).toEqual([got[0]![0] === 'start' ? resumed(`m${n}`) : ['got', `\x1b[200~m${n}\x1b[201~`]])
        if (ok) { slept++; expect(got[0]![0]).toBe('start') }
        await t.up(t.events().filter(e => e[0] === 'start').length)
      }
    }))
    expect(slept).toBeGreaterThan(20)
    expect(slept).toBeLessThan(200)
  })

  it('is one attempt for two clicks, and one wake for two messages at once', async () => {
    const t = await start(), did: string[] = []
    onExec = (what) => { did.push(what) }
    await Promise.all([toSleep(t), toSleep(t)])
    expect(did).toEqual(['hold', 'end'])
    t.type('\x1b[200~one\x1b[201~\r\x1b[200~two\x1b[201~\r')
    await expect.poll(() => t.events().length, { timeout: 15_000 }).toBe(3)
    expect(t.events().slice(1)).toEqual([resumed('one'), ['got', '\x1b[200~two\x1b[201~']])
  })

  it('makes wherdr\'s own message wait, then wake it', async () => {
    const t = await start(), attempt = toSleep(t)
    await inTurn(t.id, () => t.send('hi'), 0)
    await attempt; await t.up(2)
    expect(t.events().slice(1)).toEqual([resumed('hi')])
  })

  it('lets it go on when its record does not read back, or its screen moved', async () => {
    const t = await start()
    fs.mkdirSync(`${t.record()}.new`, { recursive: true })
    await expect(toSleep(t)).rejects.toThrow('sleep record')
    fs.rmdirSync(`${t.record()}.new`)
    await vi.waitFor(() => expect(typingInto(t.id)).toBe(false))
    onExec = (what) => { if (what === 'hold') t.out += 'moved' }
    await expect(toSleep(t)).rejects.toThrow('still doing something')
    await t.send('hi')
    await expect.poll(() => t.events().length).toBe(2)
    expect(fs.readdirSync(path.join(dir, SLEEP_DIR))).toEqual([])
  })

  it('says so when the agent is killed while it is frozen', async () => {
    const t = await start()
    onExec = (what) => { if (what === 'end') execFileSync('pkill', ['-KILL', '-P', String(t.pid)]); return wait(what === 'end' ? 200 : 0) }
    await expect(toSleep(t)).rejects.toMatchObject({ code: 'awake' })
    await expect.poll(() => t.ended).toBe(true)
    expect(fs.existsSync(t.record())).toBe(false)
  })

  it('never without the user', async () => {
    await expect(sleepAgent(deps(await start()), { pane_id: 'p' }, false)).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('refuses whatever is not proven at rest, and touches nothing', async () => {
    const t = await start(), exec = vi.fn()
    onExec = exec
    const refused = async (why: string, set: () => void) => {
    await vi.waitFor(() => expect(typingInto(t.id)).toBe(false))
      pane = {}; set()
      await expect(toSleep(t), why).rejects.toThrow(why)
      items = [{ role: 'assistant', text: 'Done.' }] as ChatItem[]; jobs = 0; field = '❯\u00a0\n────'; others = []
    }
    for (const [why, p] of [
      ['cannot sleep', { sleeps: undefined }], ['restart it once', { sleeps: false }], ['not connected', { machine: 'b' }],
      ['waking up', { asleep: 'waking' }], ['still waits', { asleep: 'failed' }], ['updating', { installing: true }], ['updating', { restart: { phase: 'starting', agent: 'claude' } }],
      ['is working', { status: 'working' }], ['your answer', { status: 'blocked' }], ['your answer', { prompt: {} }], ['not known', { status: 'unknown' }],
      ['background job', { background: '1 shell' }], ['on its way', { queued: [{}] }], ['on its way', { sending: true }], ['on its way', { pendingPrompt: true }],
      ['own input field', { draft: {} }], ['usage limit', { usageLimit: {} }],
    ] as [string, Partial<Pane>][]) await refused(why, () => { pane = p })
    await refused('own input field', () => { field = '❯\u00a0half a thought\n────' })
    await refused('could not be read', () => { field = 'a menu' })
    await refused('background job', () => { jobs = 1 })
    await refused('not known for certain', () => { jobs = null })
    await refused('not known for certain', () => { items = null })
    await refused('tool of it', () => { items = [{ role: 'assistant', text: '', toolPending: true }] as unknown as ChatItem[] })
    await refused('An agent it started', () => { others = [{ address: 't9', state: 'running', cwd: '/w', parent: t.id }] })
    expect(exec).not.toHaveBeenCalled()
  })

  it('refuses a conversation it is not certain of', async () => {
    const t = await start()
    fs.renameSync(path.join(dir, '.claude/projects/w'), path.join(dir, 'gone'))
    await expect(toSleep(t)).rejects.toThrow('not known for certain')
    await t.send('hi')
    await expect.poll(() => t.events().length).toBe(2)
  })
})

it('takes a conversation up again with the options of its launch line, not its message nor its old conversation', () => {
  const line = (words: string) => `${keeperSetup('s1')}; exec ${KEEP} ${words}`
  expect(wakeArgv(line(`'claude' '--model' 'o'\\''p' '--add-dir' '/a b' -c '--dangerously-skip-permissions' '--' '-c me'`), 'claude', 'S')).toEqual(['claude', '--model', 'o\'p', '--add-dir', '/a b', '--dangerously-skip-permissions', '--resume', 'S'])
  expect(wakeArgv(`x; ${KEEP} codex -c check=false 'resume' '--last'; code=$?`, 'codex', 'S')).toEqual(['codex', '-c', 'check=false', 'resume', 'S'])
  expect(wakeArgv(line(`omp '--resume=/old' '--model' 'm' 'hello'`), 'omp', '/s.jsonl')).toEqual(['omp', '--model', 'm', '--resume=/s.jsonl'])
  expect(wakeArgv('claude -c', 'claude', 'S')).toBeUndefined()
})

it('tells typed text from a suggestion in the fields of Codex and omp', () => {
  const omp = (text: string, col: number) => `\x1b[38;2;1;2;3m╭ status\x1b[0m\r\n\x1b[38;2;9;9;9m╰─ ${text}\x1b[0m\r\n\x1b[7;${col}H`
  expect(ownInput(omp('\x1b[38;2;1;2;3mWhat next?', 4), 'omp')).toBe('')
  expect(ownInput(omp('', 4), 'omp')).toBe('')
  expect(ownInput(omp('\x1b[38;2;5;5;5mhalf', 8), 'omp')).toBe('half')
  expect(ownInput(omp('\x1b[38;2;5;5;5mhalf', 4), 'omp')).toBe('half')
  expect(ownInput('\x1b[1m›\x1b[0m \x1b[2mAsk Codex\x1b[0m', 'codex')).toBe('')
  expect(ownInput('\x1b[1m›\x1b[0m half', 'codex')).toBe('half')
  expect(ownInput('menu', 'codex')).toBeNull()
})
