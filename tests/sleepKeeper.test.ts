import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { quote } from '../shared/codexLaunch'
import { KEEP, SLEEP_DIR, keeperSetup, kept, sleepRecord } from '../shared/sleepKeeper'

// The real keeper in a real terminal, around a fake agent.
let dir: string
const ID = 'k0123'
const PERL = execFileSync('/bin/sh', ['-c', 'command -v perl'], { env: { PATH: '/usr/bin:/bin:/usr/local/bin' }, encoding: 'utf8' }).trim()
const PYTHON = execFileSync('/bin/sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).trim()

// Logs its arguments, its window and each message; what is typed before it is ready is lost, as
// with the real ones. `exit7` and `boom` (SIGKILL) end it; `paint` sets a title and a colour, `cooked`
// lets Ctrl-C interrupt it as in a shell. A resumed one with SAYS reports that state 0.1 s before it
// drops its input, with ASKS shows a dialog, until Enter, and with QUIET never writes a message down in its conversation;
// with DIES it ends by itself so many seconds later.
const AGENT = String.raw`#!${PYTHON}
import glob, json, os, signal, sys, termios, time, tty
def log(*a):
    with open(os.environ['ALOG'], 'a') as f: f.write(json.dumps(a) + '\n')
conv = next((a[9:] for a in sys.argv if a.startswith('--resume=')), None) or next((f for f in glob.glob(os.environ['HOME'] + '/.c*/**/*.jsonl', recursive=True) if sys.argv[2:] and f.endswith(sys.argv[2] + '.jsonl')), None)
def took(text):
    if not conv or os.environ.get('QUIET'): return
    c = f'<command-name>{text}</command-name>\n<command-args></command-args>' if text.startswith('/') and '/.claude/' in conv else text
    m = {'role': 'user', 'content': c if '/.claude/' in conv else [{'type': 'text', 'text': c}]}
    with open(conv, 'a') as f: f.write(json.dumps({'type': 'user', 'message': m}) + '\n')
def size(*_): log('size', *os.get_terminal_size(0))
def hup(*_): log('hup'); os._exit(0)
signal.signal(signal.SIGHUP, hup); signal.signal(signal.SIGINT, signal.SIG_DFL); mode = termios.tcgetattr(0)
if len(sys.argv) > 1 and os.path.exists(os.environ['ALOG'] + '.gone'): log('refused', sys.argv[1:]); print('No conversation found'); sys.exit(1)
log('pid', os.getpid()); log('start', sys.argv[1:], sorted(k for k in os.environ if k.startswith('WHERDR')))
signal.signal(signal.SIGWINCH, size); size()
if os.tcgetpgrp(0) != os.getpgrp(): log('background')
time.sleep(float(os.environ.get('BOOT', '0')))
os.write(1, b'\x1b]7501;?\x1b\\')
if len(sys.argv) > 1 and os.environ.get('SAYS'): os.write(1, f"\x1b]7501;state={os.environ['SAYS']}:app=x\x1b\\".encode()); time.sleep(0.1)
if len(sys.argv) > 1 and os.environ.get('ASKS'):
    tty.setraw(0); os.write(1, b'\x1b]7501;kind=permission:state=blocked:app=x\x1b\\'); a = b''
    while not a.endswith(b'\r'): a += os.read(0, 65536); log('dialog', a.decode())
tty.setraw(0, termios.TCSAFLUSH)
if len(sys.argv) > 2: took(sys.argv[-1])
if len(sys.argv) > 1: os.write(1, b'\x1b]7501;state=working:app=x\x1b\\')
os.write(1, b'\x1b[?2004h\x1b]7501;state=idle:app=x\x1b\\'); log('ready')
if len(sys.argv) > 1 and os.environ.get('DIES'): time.sleep(float(os.environ['DIES'])); sys.exit(1)
buf = b''
while True:
    try: b = os.read(0, 65536)
    except OSError: b = b''
    if not b: time.sleep(5); break
    if b == b'\x03': log('ctrl-c'); continue
    buf += b
    if buf.endswith(b'\r'):
        log('got', buf.decode()); took(buf.decode().replace('\x1b[200~', '').replace('\x1b[201~', '').strip())
        if b'exit7' in buf: sys.exit(7)
        if b'boom' in buf: os.kill(os.getpid(), signal.SIGKILL)
        if b'paint' in buf: os.write(1, b'\x1b]0;My title\x07\x1b[38;2;1;2;3mred\x1b[0m\n')
        if b'cooked' in buf: termios.tcsetattr(0, termios.TCSANOW, mode); log('cooked')
        buf = b''
`

// Runs argv[1] in a terminal through argv[2]'s steps: [until, text, times] in the output or the
// log, [send, text], [size, rows, columns], [wait, seconds], [kill] (SIGKILL to the terminal's own
// process), [link, to, from], [put, file, text] (in one step), [gone, file] (until it is), [touch, file], [rm, file]. Prints the output and how it ended.
const DRIVER = String.raw`
import fcntl, json, os, pty, select, struct, sys, termios, time
pid, fd = pty.fork()
if pid == 0: os.execv('/bin/sh', ['sh', '-c', sys.argv[1]])
out = b''; st = None; closed = False
def size(r, c): fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', r, c, 0, 0))
def pump(t):
    global out, closed
    if closed: time.sleep(t); return
    if select.select([fd], [], [], t)[0]:
        try: b = os.read(fd, 65536)
        except OSError: b = b''
        if b: out += b
        else: closed = True
def log():
    try: return open(os.environ['ALOG'], 'rb').read()
    except FileNotFoundError: return b''
def fail(why): sys.exit(why + '\n' + repr(out) + '\n' + log().decode())
size(30, 100)
for s in json.loads(sys.stdin.read()):
    if s[0] == 'until':
        end = time.time() + 20
        while (out + log()).count(s[1].encode()) < (s[2] if len(s) > 2 else 1):
            if time.time() > end or closed: fail('never: ' + s[1])
            pump(0.02)
    elif s[0] == 'send':
        b = s[1].encode()
        while b:
            if select.select([], [fd], [], 0.02)[1]: b = b[os.write(fd, b[:512]):]
            pump(0)
    elif s[0] == 'size': size(s[1], s[2])
    elif s[0] == 'kill': os.kill(pid, 9)
    elif s[0] == 'put':
        with open(s[1] + '.t', 'w') as f: f.write(s[2])
        os.rename(s[1] + '.t', s[1])
    elif s[0] in ('gone', 'there'):
        end = time.time() + 20
        while os.path.exists(s[1]) != (s[0] == 'there'):
            if time.time() > end or closed: fail(s[0] + ': ' + s[1])
            pump(0.02)
    elif s[0] == 'link': os.symlink(s[1], s[2])
    elif s[0] == 'touch': open(s[1], 'w').close()
    elif s[0] == 'rm': os.unlink(s[1])
    else:
        end = time.time() + s[1]
        while time.time() < end: pump(0.02)
end = time.time() + 20
while True:
    p, st = os.waitpid(pid, os.WNOHANG)
    if p: break
    if time.time() > end: fail('never ended')
    pump(0.02)
print(json.dumps({'out': out.decode(errors='replace'), 'code': os.WEXITSTATUS(st) if os.WIFEXITED(st) else None, 'signal': os.WTERMSIG(st) if os.WIFSIGNALED(st) else None}))
`

type Step = ['until', string, number?] | ['send', string] | ['size', number, number] | ['wait', number] | ['kill'] | ['link' | 'put', string, string] | ['touch' | 'rm' | 'gone' | 'there', string]
const record = () => path.join(dir, SLEEP_DIR, ID)
const words = (argv: string[]) => argv.map(quote).join(' ')
const keptLine = (...argv: string[]) => `${keeperSetup(ID)}; exec ${KEEP} ${words(argv)}`
const paste = (text: string): Step[] => [['send', `\x1b[200~${text}\x1b[201~`], ['wait', 0.05], ['send', '\r']]

async function run(line: string, steps: Step[], env: Record<string, string> = {}) {
  const child = promisify(execFile)(PYTHON, ['-c', DRIVER, line], { env: { PATH: `${dir}/bin:/usr/bin:/bin`, HOME: dir, ALOG: path.join(dir, 'log'), ...env }, maxBuffer: 1 << 26 })
  child.child.stdin!.end(JSON.stringify(steps))
  const end = JSON.parse((await child).stdout) as { out: string, code: number | null, signal: number | null }
  const log = fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as [string, ...unknown[]])
  const of = (what: string) => log.filter(l => l[0] === what).map(l => l.slice(1))
  return { ...end, refused: of('refused').map(l => l[0]), starts: of('start').map(l => l[0]), env: of('start').map(l => l[1]), sizes: of('size'), got: of('got').map(l => l[0]), dialog: of('dialog').map(l => l[0]), background: of('background').length }
}
// Asleep: the agent's session is recorded, then it is ended.
const sleep = (argv: string[]) => { fs.mkdirSync(path.dirname(record()), { recursive: true }); fs.writeFileSync(record(), sleepRecord(argv)) }

// Where each program keeps the conversation it is started in again, and how.
const conv = (program: string) => path.join(dir, program === 'claude' ? '.claude/projects/w/id 1.jsonl' : 's.jsonl')
const back = (program: string) => program === 'omp' ? [`--resume=${conv(program)}`] : ['--resume', 'id 1']
const converse = (program: string, said = '') => { fs.mkdirSync(path.dirname(conv(program)), { recursive: true }); fs.writeFileSync(conv(program), `{}\n${said}`) }

// A Perl that runs another keeper than the one its check (-c) saw.
const otherPerl = (edit: string) => {
  fs.rmSync(path.join(dir, 'bin', 'perl'))
  fs.writeFileSync(path.join(dir, 'bin', 'perl'), `#!/bin/sh\n[ "$2" = -c ] && exec ${PERL} "$@"\ncode=$(printf %s "$3" | sed ${quote(edit)}); shift 3\nexec ${PERL} -C0 -e "$code" "$@"\n`, { mode: 0o755 })
}
// Title and colours as the agent wrote them, Ctrl-C as a key, then as an interrupt.
const surface: Step[] = [
  ...paste('paint'), ['until', '\x1b]0;My title\x07\x1b[38;2;1;2;3mred\x1b[0m\n'], ['send', '\x03'], ['until', '"ctrl-c"'],
  ...paste('cooked'), ['until', '["cooked"]'], ['send', '\x03'],
]

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-'))
  fs.mkdirSync(path.join(dir, 'bin'))
  for (const a of ['claude', 'omp']) fs.writeFileSync(path.join(dir, 'bin', a), AGENT, { mode: 0o755 })
  fs.symlinkSync(PERL, path.join(dir, 'bin', 'perl'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('an agent started through its keeper', { timeout: 40_000 }, () => {
  it('starts in the terminal\'s foreground with its own arguments, follows the window, and ends the terminal with its exit code', async () => {
    const r = await run(keptLine('claude', '--model', 'a b\'c'), [['until', 'ready'], ['size', 41, 87], ['until', '87, 41'], ...paste('exit7')])
    expect(r).toMatchObject({ code: 7, signal: null, starts: [['--model', 'a b\'c']], env: [[]], background: 0 })
    expect(r.sizes).toEqual([[100, 30], [87, 41]])
    expect(r.out).not.toContain('Asleep')
  })

  it('ends the terminal with the signal that killed the agent', async () => {
    expect(await run(keptLine('omp'), [['until', 'ready'], ...paste('boom')])).toMatchObject({ code: null, signal: 9 })
  })

  it('passes its title, its colours and Ctrl-C, and ends as interrupted when Ctrl-C ends it', async () => {
    expect(await run(keptLine('claude'), [['until', 'ready'], ...surface])).toMatchObject({ code: null, signal: 2 })
  })

  it('hangs the agent up when the keeper alone is killed', async () => {
    await run(keptLine('claude'), [['until', 'ready'], ['kill']])
    await expect.poll(() => fs.readFileSync(path.join(dir, 'log'), 'utf8')).toContain('"hup"')
  })

  it('says a program is not there as a shell would', async () => {
    fs.writeFileSync(path.join(dir, 'log'), '["none"]\n')
    expect(await run(keptLine('nowhere'), [])).toMatchObject({ code: 127, starts: [] })
  })

  it('runs the program as it is on a machine without Perl', async () => {
    fs.rmSync(path.join(dir, 'bin', 'perl'))
    fs.writeFileSync(path.join(dir, 'bin', 'perl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    expect(await run(keptLine('claude', '-c'), [['until', 'ready'], ...paste('exit7')])).toMatchObject({ code: 7, starts: [['-c']], env: [[]] })
  })

  it.each([
    ['cannot be compiled', () => otherPerl('')],
    ['fails at once', () => otherPerl('s/POSIX::Termios->new/die "none"/')],
  ])('runs the program as it is when the keeper %s', async (why, broken) => {
    broken()
    if (why === 'cannot be compiled') fs.writeFileSync(path.join(dir, 'bin', 'perl'), `#!/bin/sh\nexec ${PERL} -Mwherdr_none "$@"\n`)
    const r = await run(keptLine('claude', '-c'), [['until', 'ready'], ...paste('exit7')])
    expect(r).toMatchObject({ code: 7, starts: [['-c']], env: [[]], background: 0 })
  })
})

let bye: Step[]
beforeEach(() => { bye = [['gone', record()], ['until', '"ready"', 2], ['wait', 0.2], ...paste('exit7')] })

describe('an agent asleep', { timeout: 40_000 }, () => {
  let said = ''
  beforeEach(() => { said = '' })
  // Started, ended with its session recorded, then given what wherdr leaves for its keeper.
  const asleep = (program: string, steps: Step[], env = {}) => {
    converse(program, said)
    sleep([program, ...back(program)])
    return run(keptLine(program), [['until', 'ready'], ...paste('boom'), ['until', 'state=idle:app=' + program], ...steps], env)
  }
  const wake = (text = ''): Step => ['put', `${record()}.wake`, text]
  const waiting = () => fs.readFileSync(`${record()}.wait`, 'utf8')

  it('is started again once by a message, in a window of the same size, and its next end is an end', async () => {
    const r = await asleep('claude', [['size', 33, 77], wake('line one\nline "two"  $HOME'), ['until', '"ready"', 2], ['wait', 0.2], ['size', 44, 66], ['until', '66, 44'], ...bye])
    expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'line one\nline "two"  $HOME']], env: [[], []], background: 0 })
    expect(r.sizes).toEqual([[100, 30], [77, 33], [66, 44]])
    expect(r.out).toContain(`state=working:app=claude:msg=${btoa('Waking')}`)
    // Whether states are shown here is asked at each start: unanswered, Claude never says one.
    expect(r.out.split('\x1b]7501;?\x1b\\')).toHaveLength(3)
    expect(fs.readdirSync(path.dirname(record()))).toEqual([])
  })

  it.each(['claude', 'omp'])('is started again without a message (%s)', async (program) => {
    const r = await asleep(program, [wake(), ...bye])
    expect(r).toMatchObject({ code: 7, starts: [[], back(program)] })
    expect(fs.readdirSync(path.dirname(record()))).toEqual([])
  })

  it('ends with its agent though signals interrupted the removal of its record', async () => {
    otherPerl('1s/^/BEGIN { my $n = 0; *CORE::GLOBAL::unlink = sub { return CORE::unlink(@_) if ++$n % 3 == 0; $! = 4; 0 } } /')
    expect(await asleep('claude', [wake('hi'), ...bye])).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'hi']] })
    expect(fs.readdirSync(path.dirname(record()))).toEqual([])
  })

  it('passes title, colours and Ctrl-C once woken, as before', async () => {
    expect(await asleep('claude', [wake('hi'), ['until', '"ready"', 2], ['wait', 0.8], ...surface])).toMatchObject({ code: null, signal: 2 })
  })

  it('is hung up when the keeper alone is killed once it is woken', async () => {
    await asleep('claude', [wake('hi'), ['until', '"ready"', 2], ['wait', 0.3], ['kill']])
    await expect.poll(() => fs.readFileSync(path.join(dir, 'log'), 'utf8')).toContain('"hup"')
  })

  it('keeps nothing typed or pasted into its terminal, says so in one line, and is not woken by it', async () => {
    const r = await asleep('omp', [...paste('lost'), ['until', 'is not kept'], ['send', 'more\r\x1b[A\x03'], ['wait', 1.2], wake('hi'), ...bye])
    expect(r).toMatchObject({ code: 7, starts: [[], [...back('omp'), 'hi']] })
    expect(r.got.slice(1)).toEqual(['\x1b[200~exit7\x1b[201~\r'])
    expect(r.out.split('is not kept')).toHaveLength(2)
    expect(r.out).not.toContain('lost')
  })

  it('says nothing to a viewer: focus, mouse and answers to queries', async () => {
    const r = await asleep('omp', [['send', '\x1b[I\x1b[O\x1b[<0;3;4m\x1b[?62;22c\x1b]11;rgb:0000/0000/0000\x1b\\\x1bP1+r\x1b\\'], ['wait', 0.8], wake('hi'), ...bye])
    expect(r.out).not.toContain('is not kept')
  })

  it('waits with its message while the machine has no terminal to give', async () => {
    const ptmx = path.join(dir, 'ptmx')
    otherPerl(`s:/dev/ptmx:${ptmx}:`)
    fs.symlinkSync('/dev/ptmx', ptmx)
    const r = await asleep('claude', [['rm', ptmx], wake('one'), ['wait', 1.5], ['there', `${record()}.wake`], ['link', '/dev/ptmx', ptmx], ...bye])
    expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'one']], background: 0 })
  })

  it.each([
    ['claude', '-rf', ['--', ' -rf']],
    ['omp', '-p', [' -p']],
    ['omp', '@notes.md read it', [' @notes.md read it']],
    ['claude', '/compact', ['--', '/compact']],
  ])('gives %s the message %s as text, not as an option or a file', async (program, text, last) => {
    expect((await asleep(program, [wake(text), ...bye])).starts[1]).toEqual([...back(program), ...last])
  })

  it('is given a message too long for a command line as a file', async () => {
    const long = 'é0123456789\n'.repeat(12_000)
    const r = await asleep('omp', [wake(long), ['there', `${record()}.txt`], ['until', '"start"', 2], ...bye], { BOOT: '0.5' })
    expect((r.starts[1] as string[]).at(-1)).toContain(`${record()}.txt`)
    expect(r.code).toBe(7)
  })

  it('shows a dialog it starts with, takes the keys that answer it, and is awake after it', async () => {
    const r = await asleep('claude', [wake('one'), ['until', `state=blocked:app=claude:msg=${btoa('Waking')}`], ['send', 'y'], ['wait', 0.1], ['send', '\r'], ...bye], { ASKS: '1' })
    expect(r.dialog.at(-1)).toBe('y\r')
    expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'one']] })
  })

  it('keeps the message that could not wake it, shows it, never sends it again, and wakes without it once the user has it', async () => {
    const gone = path.join(dir, 'log.gone')
    const r = await asleep('claude', [['touch', gone], wake('one\ntwo'), ['until', 'state=error'], ['until', 'one\r\ntwo'], ['rm', gone], ...paste('no'), ['wait', 1], ['there', `${record()}.wait`],
      ['rm', `${record()}.wait`], wake(), ...bye])
    expect(r.refused).toEqual([['--resume', 'id 1', '--', 'one\ntwo']])
    expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1']] })
    expect(fs.readdirSync(path.dirname(record()))).toEqual([])
  })

  it('leaves its message and its record on disk when its terminal is closed, or its keeper killed while it starts', async () => {
    await asleep('claude', [wake('one'), ['until', '"start"', 2], ['wait', 0.3], ['kill']], { BOOT: '3' })
    expect(waiting()).toBe('one')
    expect(fs.readFileSync(record(), 'utf8')).toBe(sleepRecord(['claude', '--resume', 'id 1']))
  })

  it('keeps a message the agent did not write down before it was gone', async () => {
    const early = await asleep('claude', [wake('one'), ['until', 'state=error'], ['kill']], { QUIET: '1', DIES: '1' })
    expect(early.starts).toEqual([[], ['--resume', 'id 1', '--', 'one']])
    expect(waiting()).toBe('one')
  })

  it('asks for a look at one that never writes the message down, and takes it for awake once the user has the message back', async () => {
    otherPerl('s/time() + 15);$/time() + 2);/')
    // The same words from before it woke prove nothing.
    said = '{"type":"user","message":{"role":"user","content":"one"}}\n'
    const late = await asleep('claude', [wake('one'), ['until', `state=blocked:app=claude:msg=${btoa('Waking')}`], ['there', record()], ['rm', `${record()}.wait`], ...bye], { QUIET: '1' })
    expect(late).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'one']] })
  })
})

// What wherdr leaves beside the record to have the agent looked at, and ended.
const hold = (word = 'T1'): Step[] => [['put', `${record()}.hold`, word], ['there', `${record()}.fed`]]
const fed = () => fs.readFileSync(`${record()}.fed`, 'utf8').split('\0')
const end = (word = 'T1'): Step => ['put', `${record()}.end`, `${word}\0${sleepRecord(['claude', '--resume', 'id 1'])}`]

describe('looked at', { timeout: 40_000 }, () => {
  beforeEach(() => { fs.mkdirSync(path.dirname(record()), { recursive: true }); converse('claude') })

  // The keeper alone knows what the agent was given: every message, each with its time.
  it.each([
    ['nothing', [], '0', []],
    ['a message', paste('two\nlines'), '0', ['two\nlines', '']],
    ['the same message twice, in one write', [['send', '\x1b[200~go\x1b[201~\r\x1b[200~go\x1b[201~\r']], '0', ['go', '', 'go', '']],
    ['keys, then a message', [['send', '1'], ...paste('one')], '0', ['1one', 'one']],
    ['what a terminal sends by itself after it', [...paste('one'), ['send', '\x1b[I\x1b[O\x1b[<35;3;4M\x1b[<64;3;4M\x1b[<0;3;4m\x1b[?62;22c\x1b[12;4R\x1b]11;rgb:0/0/0\x1b\\\x1b[?2026;2$y\x1b[8;0$y\x1b[?5u']], '0', ['one', '']],
    ['text without its Enter', [...paste('one'), ['send', 'x']], '1', ['one', '']],
    ['text erased, then a message', [['send', 'abc\x15dé\x7f\x7f'], ...paste('one')], '0', ['one', '']],
    ['a key', [...paste('one'), ['send', '\x1b[A']], '1', ['one', '']],
    ['a press of the mouse', [...paste('one'), ['send', '\x1b[<0;3;4M']], '1', ['one', '']],
    ['Enter alone', [...paste('one'), ['send', '\r']], '0', ['one', '']],
  ] as [string, Step[], string, string[]][])('says what the agent was given: %s', async (_, steps, loose, says) => {
    await run(keptLine('claude'), [['until', 'ready'], ...steps, ['wait', 0.3], ...hold(), ['kill']])
    const [word, given, pid, woken, open, ...sent] = fed()
    expect([word, given, woken, open]).toEqual(['T1', 'given', '0', loose])
    expect(Number(pid)).toBeGreaterThan(1)
    expect(sent.filter((_, i) => i % 3)).toEqual(says)
    for (const at of sent.filter((_, i) => i % 3 === 0)) expect(Math.abs(Number(at) * 1000 - Date.now())).toBeLessThan(10_000)
  })

  it('is ended on its own word only, and then sleeps', async () => {
    const r = await run(keptLine('claude'), [['until', 'ready'], ...hold(), end('T0'), ['wait', 0.5], end(), ['until', 'Asleep'], ['gone', `${record()}.hold`], ['put', `${record()}.wake`, 'hi'], ['gone', record()], ['until', '"ready"', 2], ['wait', 0.2], ...paste('exit7')])
    expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'hi']] })
    expect(fs.readdirSync(path.dirname(record()))).toEqual([])
  })

  it('goes on with what was typed meanwhile, whatever wherdr says then', async () => {
    const r = await run(keptLine('claude'), [['until', 'ready'], ...hold(), ...paste('hi'), ['wait', 0.2], end(), ['until', '"got"'], ['wait', 0.3], ...paste('exit7')])
    expect(r).toMatchObject({ code: 7, starts: [[]], got: ['\x1b[200~hi\x1b[201~\r', '\x1b[200~exit7\x1b[201~\r'] })
    expect(fed()).toEqual(['T1', 'input'])
    expect(fs.existsSync(record())).toBe(false)
  })

  it.each([['wherdr is gone', []], ['wherdr lets it', [['rm', 'hold']]]])('goes on when %s, and takes no word for its end after that', async (_, steps) => {
    if (!steps.length) otherPerl('s/ > 15;/ > 1;/')
    const r = await run(keptLine('claude'), [['until', 'ready'], ...hold(), ...paste('hi'), ...steps.map(() => ['rm', `${record()}.hold`] as Step), ['until', '"got"'], end(), ['wait', 0.5], ...paste('exit7')])
    expect(r).toMatchObject({ code: 7, starts: [[]] })
    expect(fs.existsSync(record())).toBe(false)
  })

  // On macOS a stopped program does not end with its terminal: it stays stopped, and says no more.
  it.runIf(process.platform === 'linux')('leaves no agent behind when it is killed while it looks', async () => {
    await run(keptLine('claude'), [['until', 'ready'], ...hold(), ['kill']])
    const pid = Number(fed()[2])
    await expect.poll(() => { try { process.kill(pid, 0); return true } catch { return false } }).toBe(false)
  })
})

it('keeps the agents that can take a conversation up again with a message, no other program', () => {
  expect(['claude', 'codex', 'omp', 'agy', 'shell'].filter(kept)).toEqual(['claude', 'omp'])
})
