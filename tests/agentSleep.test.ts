import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEEP, KEEPER_LABEL, SESSION_LABEL, SLEEP_DIR, asleepOf, keeperSetup } from '../shared/sleepKeeper'
import { sleepAgent, type SleepDeps } from '../server/utils/agentSleep'
import { inTurn, typingInto } from '../server/utils/terminalTurns'
import { restOf, type Rest } from '../server/utils/turnEnd'
import type { Pane } from '../shared/types'

// The route's own way in: what it reads of the request, and the rest of wherdr behind it.
const now = vi.hoisted(() => ({ deps: null as unknown, rest: null as null | ((p: Pane) => Promise<unknown>) }))
vi.mock('../server/utils/coreAdminDeps', () => ({ coreAdminDeps: () => now.deps }))
vi.mock('../server/utils/state', () => ({ transcripts: { rest: async (p: Pane) => now.rest!(p) } }))
vi.mock('../server/utils/http', () => ({ auth: { isUnlocked: () => true }, reqOf: (e: unknown) => e }))

// The real keeper and the real scripts around a fake Claude, in a real terminal.
let dir: string
const PYTHON = execFileSync('/bin/sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).trim()
const sessionOf = (id: string) => `01234567-89ab-cdef-0123-${id.slice(1).padStart(12, '0')}`
const SESSION = sessionOf('t1')

// Notes its conversation as Claude (or omp) does, takes what is typed (`<log>.slow` seconds later, nothing
// else meanwhile) and logs each message. `child` starts a
// program in its terminal, `piped` one it talks to, `server` the MCP server of its settings.
const AGENT = String.raw`#!${PYTHON}
import json, os, subprocess, sys, termios, time, tty
app = os.path.basename(sys.argv[0]); kids = []
def log(*a):
    with open(os.environ['ALOG'], 'a') as f: f.write(json.dumps(a) + '\n')
conv = next((a[9:] for a in sys.argv if a.startswith('--resume=')), os.environ['HOME'] + ('/.omp/agent/sessions/w/1.jsonl' if app == 'omp' else '/.claude/projects/w/' + os.environ['ASESSION'] + '.jsonl'))
def turn(text):
    at = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(time.time())) + '.%03dZ' % (time.time() % 1 * 1000); said = [{'type': 'text', 'text': 'Which one?' if 'ask' in text else 'Done.'}]
    r = [{'type': 'message', 'message': {'role': 'user', 'content': [{'type': 'text', 'text': text}]}}, {'type': 'message', 'message': {'role': 'assistant', 'stopReason': 'stop', 'content': said}}] if app == 'omp' else \
        [{'type': 'user', 'message': {'role': 'user', 'content': text}}, {'type': 'assistant', 'message': {'stop_reason': 'end_turn', 'content': said}}, {'type': 'system', 'subtype': 'turn_duration'}]
    with open(conv, 'a') as f: f.write(''.join(json.dumps({**x, 'timestamp': at}) + '\n' for x in r))
def say(s): os.write(1, f'\x1b]7501;state={s}:app={app}\x1b\\'.encode())
time.sleep(0.05); os.makedirs(os.environ['HOME'] + '/.claude/sessions', exist_ok=True)
with open(f"{os.environ['HOME']}/.claude/sessions/{os.getpid()}.json", 'w') as f: json.dump({'sessionId': os.environ['ASESSION']}, f)
tty.setraw(0, termios.TCSAFLUSH); os.write(1, b'\x1b[?2004h')
open(conv, 'a').close(); log('start', sys.argv[1:]); say('working'); turn(sys.argv[-1]); say('idle'); buf = b''
while True:
    b = os.read(0, 65536)
    if not b: break
    if os.path.exists(os.environ['ALOG'] + '.slow'): time.sleep(float(open(os.environ['ALOG'] + '.slow').read()))
    buf += b; os.write(1, b'typed ' + b.replace(b'\r', b'\n').replace(b'\x1b', b''))
    while b'\r' in buf:
        m, buf = buf.split(b'\r', 1); say('working')
        if b'child' in m: kids.append(subprocess.Popen(['sleep', '60']))
        for word, argv in ((b'piped', ['sleep', '60']), (b'server', [os.environ['HOME'] + '/bin/mcp-docs', '--root', os.environ['HOME']])):
            if word in m: kids.append(subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, start_new_session=True))
        turn(m.decode().replace('\x1b[A', '').replace('\x1b[200~', '').replace('\x1b[201~', '')); log('got', m.decode()); say('idle')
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
  program: string
  constructor(id: string, program = 'claude') {
    this.id = id
    this.program = program
    this.log = path.join(dir, `log-${id}`)
    this.labels = { [KEEPER_LABEL]: `y${id}` }
    this.line = `${keeperSetup(`y${id}`)}; exec ${KEEP} '${program}' '--model' 'opus' '--' 'first'`
    this.child = spawn(PYTHON, ['-c', DRIVER, this.line], { env: { PATH: `${dir}/bin:/usr/bin:/bin`, HOME: dir, ALOG: this.log, ASESSION: sessionOf(id) }, stdio: ['pipe', 'pipe', 'inherit'] })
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
  up(starts = 1) { return expect.poll(() => this.status?.state === 'idle' && !asleepOf(this.get()) && !fs.existsSync(`${this.record()}.wait`) && this.events().filter(e => e[0] === 'start').length, { timeout: 15_000 }).toBe(starts) }
  record() { return path.join(dir, SLEEP_DIR, `y${this.id}`) }
  get() { return { address: this.id, cwd: '/w', state: this.ended ? 'finished' : 'running', pid: this.pid, created_ms: 1, labels: this.labels, argv: ['sh', '-c', this.line], status: this.status, status_ms: this.status_ms, turn: 0 } }
}
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

let terminals: Terminal[]
let pane: Partial<Pane>
let jobs: number | null
let reads: Pane[]
let env: Record<string, string>
let beside: Awaited<ReturnType<SleepDeps['coordinator']>>
let onRest: ((p: Pane) => Rest | null | undefined) | undefined
const file = (program: string, id = 't1') => path.join(dir, program === 'omp' ? '.omp/agent/sessions/w/1.jsonl' : `.claude/projects/w/${sessionOf(id)}.jsonl`)
const readRest = async (p: Pane) => { reads.push(p); const r = onRest?.(p); return r !== undefined ? r : restOf(fs.readFileSync(file(p.agent!, p.coreAddress), 'utf8'), p.agent!, true) as Rest | null }
let onExec: ((what: string, t: Terminal) => unknown) | undefined
const deps = (t: Terminal): SleepDeps => ({
  coordinator: async () => beside, rest: readRest,
  panes: () => [{ id: 'p', coreAddress: t.id, agent: t.program, status: t.status?.state === 'error' ? 'blocked' : t.status?.state ?? null, sleeps: true, asleep: asleepOf(t.get()), ...pane } as Pane],
  machines: () => [{ key: 'b', label: 'host-b', local: false, status: 'offline', error: null }],
  openJobs: async () => jobs, settle: async () => {},
  call: async <T>(method: string, params: object) => {
    const p = params as { argv: string[], input?: string, labels: Record<string, string> }
    if (method === 'terminal.get') return t.get() as T
    if (method === 'terminal.list') return { terminals: [...terminals.map(x => x.get()), ...others] } as T
    if (method === 'terminal.label') return Object.assign(t.labels, p.labels) as T
    await onExec?.(p.argv[4]!, t)
    return new Promise<T>((resolve) => {
      const child = execFile(p.argv[0]!, p.argv.slice(1), { env: { PATH: '/usr/bin:/bin', HOME: dir, ...env }, encoding: 'utf8' }, (e, stdout, stderr) =>
        resolve({ code: e ? 1 : 0, stdout: btoa(stdout), stderr: btoa(stderr) } as T))
      child.stdin!.end(p.input ? atob(p.input) : '')
    })
  },
})
let others: object[]
const start = async (id = 't1', program = 'claude') => { const t = new Terminal(id, program); terminals.push(t); await t.up(); return t }
const toSleep = (t: Terminal, more: Partial<SleepDeps> = {}) => sleepAgent({ ...deps(t), ...more }, { pane_id: 'p' }, true)
const free = (t: Terminal) => vi.waitFor(() => expect(typingInto(t.id)).toBe(false))
const childOf = (pid: number) => Number(execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim())
// The scripts' own Perl with one of its functions replaced.
const perl = (code: string) => {
  fs.writeFileSync(path.join(dir, 'Spy.pm'), `package Spy; BEGIN { ${code} } 1;`)
  env = { PERL5LIB: dir, PERL5OPT: '-MSpy' }
}
// Notes the signals instead of sending them.
const noSignals = () => perl(`*CORE::GLOBAL::kill = sub { open my $f, ">>", "${dir}/signals"; print $f "@_\\n"; 1 }`)
const signals = () => fs.existsSync(path.join(dir, 'signals')) ? fs.readFileSync(path.join(dir, 'signals'), 'utf8') : ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-'))
  fs.mkdirSync(path.join(dir, 'bin')); fs.writeFileSync(path.join(dir, 'bin/mcp-docs'), '#!/bin/sh\nsleep 60 & wait\n', { mode: 0o755 }); for (const a of ['claude', 'omp']) fs.writeFileSync(path.join(dir, 'bin', a), AGENT, { mode: 0o755 })
  for (const p of ['claude', 'omp']) { fs.mkdirSync(path.dirname(file(p)), { recursive: true }); fs.writeFileSync(file(p), '{}\n') }
  terminals = []; pane = {}; jobs = 0; onExec = undefined; others = []; onRest = undefined; reads = []; now.rest = readRest; env = {}; beside = null
})
afterEach(() => {
  for (const t of terminals) if (!t.ended && t.pid) try { process.kill(t.pid, 'SIGKILL') } catch { /* ended */ }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})
const resumed = (text: string, id = 't1') => ['start', ['--model', 'opus', '--resume', sessionOf(id), '--', text]]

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

  // Sent outside wherdr's own turns, at any moment of it, and taken late by every other one: each
  // terminal's first attempt, not raced, says how long it lasts here.
  it('loses no message and doubles none over 200 races', async () => {
    let slept = 0
    await Promise.all(Array.from({ length: 40 }, async (_, k) => {
      const t = await start(`t${k}`)
      const from = performance.now()
      await toSleep(t)
      const lasts = performance.now() - from
      if (k % 2) fs.writeFileSync(`${t.log}.slow`, '0.4')
      await t.send('up'); await t.up(2)
      for (let n = 0; n < 5; n++) {
        const before = t.events().length
        const attempt = toSleep(t).then(() => true, () => false)
        await wait((n * 40 + k) / 200 * lasts * 1.3)
        await t.send(`m${n}`)
        const ok = await attempt
        await expect.poll(() => t.events().length, { timeout: 20_000 }).toBeGreaterThan(before)
        await wait(1500)
        const got = t.events().slice(before)
        expect(got).toEqual([got[0]![0] === 'start' ? resumed(`m${n}`, t.id) : ['got', `\x1b[200~m${n}\x1b[201~`]])
        if (ok) slept++
        // Taken, and done with, before its input was held back: then it slept.
        if (ok && got[0]![0] === 'got') { await t.send('up'); await expect.poll(() => t.events().length).toBe(before + 2) }
        else await t.up(t.events().filter(e => e[0] === 'start').length)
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

  it('lets it go on when its record does not read back', async () => {
    const t = await start()
    fs.mkdirSync(`${t.record()}.new`, { recursive: true })
    await expect(toSleep(t)).rejects.toThrow('sleep record')
    fs.rmdirSync(`${t.record()}.new`)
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
      await free(t)
      pane = {}; set()
      await expect(toSleep(t), why).rejects.toThrow(why)
      onRest = undefined; jobs = 0; others = []
    }
    for (const [why, p] of [
      ['cannot sleep', { sleeps: undefined }], ['restart it once', { sleeps: false }], ['not connected', { machine: 'b' }],
      ['waking up', { asleep: 'waking' }], ['still waits', { asleep: 'failed' }], ['updating', { installing: true }], ['updating', { restart: { phase: 'starting', agent: 'claude' } }],
      ['is working', { status: 'working' }], ['your answer', { status: 'blocked' }], ['your answer', { prompt: {} }], ['not known', { status: 'unknown' }],
      ['background job', { background: '1 shell' }], ['on its way', { queued: [{}] }], ['on its way', { sending: true }], ['on its way', { pendingPrompt: true }],
      ['own input field', { draft: {} }], ['usage limit', { usageLimit: {} }], ['last turn ended', { error: { kind: 'api' } as never }],
    ] as [string, Partial<Pane>][]) await refused(why, () => { pane = p })
    await refused('background job', () => { jobs = 1 })
    await refused('not known for certain', () => { jobs = null })
    await refused('last turn ended', () => { onRest = () => null })
    await refused('asks you something', () => { onRest = () => ({ last: null, said: [{ text: 'Which one do you want?', at: 1 }] }) })
    await refused('not known for certain', () => { pane = { coordinator: 'x' } as never })
    await refused('waits for your answer', () => { pane = { coordinator: 'x' } as never; beside = { open: true, elsewhere: [] } })
    await refused('An agent it started', () => { others = [{ address: 't9', state: 'running', cwd: '/w', parent: t.id }] })
    expect(exec).not.toHaveBeenCalled()
  })

  it('refuses what its keeper knows and its conversation does not show', async () => {
    const t = await start()
    t.type('\x1b[A')
    await wait(100); await expect(toSleep(t)).rejects.toThrow('Keys were pressed')
    // Its next message proves it at rest again.
    await free(t); await t.send('two'); await expect.poll(() => t.events().length).toBe(2)
    await toSleep(t); await t.send('three'); await t.up(2); await toSleep(t)
    await t.send('hi'); await t.up(3)
    // A message only the first conversation has: it is in another one by now.
    const its = fs.readFileSync(file('claude'), 'utf8')
    for (const gone of [its.replace('"hi"', '"other"'), its.replaceAll(/20\d\d-/g, '2001-')]) {
      await free(t); fs.writeFileSync(file('claude'), gone)
      await expect(toSleep(t)).rejects.toThrow('does not show the last message')
    }
    // Drawn, but never taken.
    fs.writeFileSync(file('claude'), its); await free(t); fs.writeFileSync(`${t.log}.slow`, '3')
    await t.send('late'); await expect(toSleep(t)).rejects.toThrow('does not show the last message')
    await expect.poll(() => t.events().at(-1), { timeout: 10_000 }).toEqual(['got', '\x1b[200~late\x1b[201~'])
  })

  it('sends no signal without its keeper and that keeper\'s own child', async () => {
    const t = await start(), real = t.pid, keeper = t.labels[KEEPER_LABEL]!
    noSignals()
    const none = async () => {
      await expect(toSleep(t)).rejects.toThrow('has ended')
      await free(t); expect(signals()).toBe('')
    }
    for (const pid of [undefined, 0, 1, 2 ** 22 + 1, childOf(real)]) {
      t.pid = pid!
      try { await none() } finally { t.pid = real }
    }
    t.labels[KEEPER_LABEL] = keeper.slice(0, -1); await none()
    t.labels[KEEPER_LABEL] = keeper
    // Gone once the agent is held: neither its end nor the clean-up signals anything.
    onExec = async (what) => {
      if (what !== 'end') return
      expect(signals()).toMatch(/^(?:WINCH \d+\n)+STOP -\d+\n$/)
      process.kill(real, 'SIGKILL'); await expect.poll(() => t.ended).toBe(true)
      fs.rmSync(path.join(dir, 'signals'))
    }
    perl(`*CORE::GLOBAL::kill = sub { open my $f, ">>", "${dir}/signals"; print $f "@_\\n"; CORE::kill(shift, @_) }`)
    await expect(toSleep(t)).rejects.toMatchObject({ code: 'awake' })
    expect(signals()).toBe('')
  })

  it('refuses while a program it started runs, but for the MCP servers of its settings', async () => {
    const t = await start()
    const settings = (at: object, more = {}) => fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ ...more, projects: at }))
    const docs = { docs: { command: 'mcp-docs', args: ['--root', '${HOME}'] } }
    await t.send('server'); await expect.poll(() => t.events().length).toBe(2)
    // Another project's, one that is off, one with something unknown in it, another program's.
    for (const set of [
      () => {}, () => settings({ '/other': { mcpServers: docs } }), () => settings({ '/w': { mcpServers: docs, disabledMcpServers: ['docs'] } }),
      () => settings({ '/w': { mcpServers: { docs: { command: 'mcp-docs', args: ['--root', '${WHERE}'] } } } }),
      () => { settings({}); fs.mkdirSync(path.join(dir, '.omp/agent'), { recursive: true }); fs.writeFileSync(path.join(dir, '.omp/agent/mcp.json'), JSON.stringify({ mcpServers: docs })) },
      () => { fs.mkdirSync(path.join(dir, '.claude/plugins/cache/m/p/1'), { recursive: true }); fs.writeFileSync(path.join(dir, '.claude/plugins/cache/m/p/1/.mcp.json'), JSON.stringify({ mcpServers: docs })) },
    ]) { set(); await expect(toSleep(t)).rejects.toThrow('program it started'); await free(t) }
    // One of a plugin that its organisation turned on.
    fs.writeFileSync(path.join(dir, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: { 'p@m': [{ scope: 'managed', installPath: path.join(dir, '.claude/plugins/cache/m/p/1') }] } }))
    fs.writeFileSync(path.join(dir, '.claude/remote-settings.json'), JSON.stringify({ enabledPlugins: { 'p@m': true } }))
    // One process for each: a second one is a job.
    await t.send('server'); await expect.poll(() => t.events().length).toBe(3)
    await expect(toSleep(t)).rejects.toThrow('program it started'); await free(t)
    execFileSync('sh', ['-c', `kill $(pgrep -n -f '${dir}/bin/[m]cp-docs')`]); await wait(200)
    const server = () => execFileSync('sh', ['-c', `pgrep -f '${dir}/bin/[m]cp-docs' || :`], { encoding: 'utf8' })
    expect(server()).not.toBe('')
    await toSleep(t); await expect.poll(server).toBe('')
    for (const [n, m] of ['piped', 'child'].entries()) {
      if (n) await toSleep(t)
      await t.send('hi'); await t.up(n + 2)
      const got = t.events().length
      await t.send(m); await expect.poll(() => t.events().length).toBe(got + 1); await t.up(n + 2)
      await expect(toSleep(t)).rejects.toThrow('program it started')
      await free(t)
      execFileSync('pkill', ['-P', String(childOf(t.pid))]); await wait(100)
      const child = childOf(t.pid)
      await expect.poll(() => execFileSync('ps', ['-A', '-o', 'ppid=', '-o', 'stat='], { encoding: 'utf8' }).split('\n').some(l => new RegExp(`^\\s*${child}\\s+[^Z]`).test(l))).toBe(false)
    }
  })

  it('reads the conversation of the frozen agent, whichever it is now', async () => {
    const t = await start()
    onRest = p => p.asleep ? { last: { text: 'first', at: Date.now(), images: 0 }, said: [{ text: 'Which one do you want?', at: 1 }] } : undefined
    await expect(toSleep(t)).rejects.toThrow('asks you something')
    expect(reads.at(-1)).toMatchObject({ agentSession: SESSION, asleep: 'asleep' })
    await t.send('hi'); await expect.poll(() => t.events().length).toBe(2)
  })

  it('sleeps once its record is written, though its script is killed right then', async () => {
    const t = await start()
    perl('*CORE::GLOBAL::rename = sub { CORE::rename($_[0], $_[1]); CORE::kill("KILL", $$) }')
    await toSleep(t)
    await expect.poll(() => asleepOf(t.get())).toBe('asleep')
    await t.send('hi'); await t.up(2)
    expect(t.events().slice(1)).toEqual([resumed('hi')])
  })

  it('never lets it go on under its end, however late that is', async () => {
    const t = await start()
    perl('*CORE::GLOBAL::rename = sub { sleep 13; CORE::rename($_[0], $_[1]) }')
    await toSleep(t)
    await expect.poll(() => asleepOf(t.get())).toBe('asleep')
    await t.send('hi'); await t.up(2)
    expect(t.events().slice(1)).toEqual([resumed('hi')])
  })

  it('is asleep when only the answer to its end was lost', async () => {
    const t = await start(), real = deps(t).call
    await toSleep(t, { call: async (method: string, p: object, ...rest: unknown[]) => {
      const done = await (real as (...a: unknown[]) => Promise<never>)(method, p, ...rest)
      if ((p as { argv?: string[] }).argv?.[4] === 'end') throw new Error('lost')
      return done
    } } as Partial<SleepDeps>)
    await expect.poll(() => asleepOf(t.get())).toBe('asleep')
    await t.send('hi'); await t.up(2)
  })

  describe('through its route', () => {
    beforeAll(() => { vi.stubGlobal('defineApi', (h: unknown) => h) })
    afterAll(() => { vi.unstubAllGlobals() })
    const post = async (t: Terminal, headers: Record<string, string> = {}) => {
      now.deps = deps(t)
      return ((await import('../server/api/sleep.post')).default as unknown as (e: unknown, b: object) => Promise<unknown>)({ headers }, { pane_id: 'p' })
    }

    it('never with a token', async () => {
      const t = await start(), exec = vi.fn()
      onExec = exec
      for (const h of ['authorization', 'x-wherdr-shot-token']) await expect(post(t, { [h]: 'x' })).rejects.toMatchObject({ code: 'forbidden' })
      expect(exec).not.toHaveBeenCalled()
    })

    it('puts an omp to sleep in the session it noted itself, not one noted before it', async () => {
      const t = await start('t1', 'omp'), born = fs.statSync(t.log).mtimeMs / 1000
      const session = path.join(dir, '.omp/agent/sessions/w/1.jsonl'), notes = path.join(dir, '.omp/agent/terminal-sessions')
      fs.mkdirSync(notes, { recursive: true })
      const note = path.join(notes, execFileSync('ps', ['-o', 'tty=', '-p', String(childOf(t.pid))], { encoding: 'utf8' }).trim().replaceAll('/', '-'))
      fs.writeFileSync(note, `/w\n${session}\n`)
      // Its start as the kernel counts it, and what clocks round.
      const started = process.platform === 'linux' && Number(execFileSync(PYTHON, ['-c', `import os,time;s=open('/proc/${childOf(t.pid)}/stat').read().rsplit(')',1)[1].split();print(time.time()-time.clock_gettime(7)+int(s[19])/os.sysconf('SC_CLK_TCK'))`], { encoding: 'utf8' }))
      for (const at of [born - 1, ...started ? [started - 0.015, started + 0.005] : []]) {
        fs.utimesSync(note, at, at)
        await expect(post(t)).rejects.toThrow('not known for certain')
        await free(t)
      }
      const later = Math.max(born, (started || 0) + 0.05)
      fs.utimesSync(note, later, later)
      expect(await post(t)).toEqual({ ok: true })
      await t.send('hi'); await t.up(2)
      expect(t.events().slice(1)).toEqual([['start', ['--model', 'opus', `--resume=${session}`, 'hi']]])
    })
  })

  it('refuses a conversation it is not certain of', async () => {
    const t = await start()
    fs.rmSync(path.join(dir, '.claude/sessions'), { recursive: true })
    await expect(toSleep(t)).rejects.toThrow('not known for certain')
    await t.send('hi')
    await expect.poll(() => t.events().length).toBe(2)
  })
})
