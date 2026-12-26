import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { codexLine, quote } from '../shared/codexLaunch'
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
// with DIES it ends by itself so many seconds later. `leave` ends it before the Enter that follows it.
const AGENT = String.raw`#!${PYTHON}
import glob, json, os, signal, sys, termios, time, tty
def log(*a):
    with open(os.environ['ALOG'], 'a') as f: f.write(json.dumps(a) + '\n')
conv = next((a[9:] for a in sys.argv if a.startswith('--resume=')), None) or next((f for f in glob.glob(os.environ['HOME'] + '/.c*/**/*.jsonl', recursive=True) if sys.argv[2:] and f.endswith(sys.argv[2] + '.jsonl')), None)
def took(text):
    if not conv or os.environ.get('QUIET'): return
    c = f'<command-name>{text}</command-name>\n<command-args></command-args>' if text.startswith('/') and '/.claude/' in conv else text
    m = {'role': 'user', 'content': c if '/.claude/' in conv else [{'type': 'text', 'text': c}]}
    with open(conv, 'a') as f: f.write(json.dumps({'type': 'response_item', 'payload': m} if '/.codex/' in conv else {'type': 'user', 'message': m}) + '\n')
def size(*_): log('size', *os.get_terminal_size(0))
def hup(*_): log('hup'); os._exit(0)
signal.signal(signal.SIGHUP, hup); signal.signal(signal.SIGINT, signal.SIG_DFL); mode = termios.tcgetattr(0)
if sys.argv[1:] == ['--version']: print(open(os.environ['ALOG'] + '.v').read()); sys.exit()
if len(sys.argv) > 1 and os.path.exists(os.environ['ALOG'] + '.gone'): log('refused', sys.argv[1:]); print('No conversation found'); sys.exit(1)
log('pid', os.getpid()); log('start', sys.argv[1:], sorted(k for k in os.environ if k.startswith('WHERDR')))
signal.signal(signal.SIGWINCH, size); size()
if os.tcgetpgrp(0) != os.getpgrp(): log('background')
time.sleep(float(os.environ.get('BOOT', '0')))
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
    if b'leave' in b: log('left'); sys.exit(1)
    if not b: time.sleep(5); break
    if b == b'\x03': log('ctrl-c'); continue
    buf += b
    if buf.endswith(b'\r'):
        log('got', buf.decode()); os.environ.get('ONCE') or took(buf.decode().replace('\x1b[200~', '').replace('\x1b[201~', '').strip())
        if b'update' in buf: open(os.environ['ALOG'] + '.v', 'w').write('2')
        if b'exit7' in buf or b'update' in buf: sys.exit(7)
        if b'boom' in buf: os.kill(os.getpid(), signal.SIGKILL)
        if b'paint' in buf: os.write(1, b'\x1b]0;My title\x07\x1b[38;2;1;2;3mred\x1b[0m\n')
        if b'cooked' in buf: termios.tcsetattr(0, termios.TCSANOW, mode); log('cooked')
        buf = b''
`

// Runs argv[1] in a terminal through argv[2]'s steps: [until, text, times] in the output or the
// log, [send, text], [size, rows, columns], [wait, seconds], [kill] (SIGKILL to the terminal's own
// process), [link, to, from], [mv, from, to], [touch, file], [rm, file], [freeze] (the agent). Prints the output and how it ended.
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
    elif s[0] == 'mv': os.rename(s[1], s[2])
    elif s[0] == 'link': os.symlink(s[1], s[2])
    elif s[0] == 'touch': open(s[1], 'w').close()
    elif s[0] == 'rm': os.unlink(s[1])
    elif s[0] == 'freeze': os.killpg([json.loads(l)[1] for l in log().splitlines() if l.startswith(b'["pid"')][-1], 19 if sys.platform == 'linux' else 17)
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

type Step = ['until', string, number?] | ['send', string] | ['size', number, number] | ['wait', number] | ['kill'] | ['link' | 'mv', string, string] | ['touch' | 'rm', string] | ['freeze']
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
const conv = (program: string) => path.join(dir, { claude: '.claude/projects/w/id 1.jsonl', codex: '.codex/sessions/2026/01/02/rollout-id 1.jsonl' }[program] ?? 's.jsonl')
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
  for (const a of ['claude', 'codex', 'omp']) fs.writeFileSync(path.join(dir, 'bin', a), AGENT, { mode: 0o755 })
  fs.symlinkSync(PERL, path.join(dir, 'bin', 'perl'))
  fs.writeFileSync(path.join(dir, 'log.v'), '1')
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

  it('keeps the terminal as a shell after a Codex update, from which Codex starts through the keeper again', async () => {
    fs.writeFileSync(path.join(dir, 'bin', 'hc'), '#!/bin/sh\necho "[\\"hc\\", \\"$*\\"]" >> "$ALOG"\n', { mode: 0o755 })
    const line = `${keeperSetup(ID)}; ${codexLine([], KEEP)}`
    converse('codex'); sleep(['codex', 'resume', 'id 1'])
    fs.renameSync(record(), `${record()}.later`)
    const r = await run(line, [
      ['until', 'ready'], ...paste('update'), ['until', 'wherdr.codex-updated=1'], ['wait', 0.3],
      ['send', `mv ${record()}.later ${record()}; exec sh -c ${quote(codexLine(['resume', '--last'], KEEP))}\r`],
      ['until', '"ready"', 2], ...paste('boom'), ['until', 'Asleep'], ...paste('hello'), ['until', '"ready"', 3], ['wait', 1], ...paste('exit7'),
    ], { HC_TERMINAL_ID: 't7' })
    const off = ['-c', 'check_for_update_on_startup=false']
    expect(r).toMatchObject({ code: 7, starts: [off, [...off, 'resume', '--last'], ['resume', 'id 1', '--', 'hello']] })
  })
})

describe('an agent asleep', { timeout: 40_000 }, () => {
  let said = ''
  beforeEach(() => { said = '' })
  // Started, put to sleep with its session recorded, then written to.
  const asleep = (program: string, steps: Step[], env = {}) => {
    converse(program, said)
    sleep([program, ...back(program)])
    return run(keptLine(program), [['until', 'ready'], ...paste('boom'), ['until', 'state=idle:app=' + program], ...steps], env)
  }
  const bye: Step[] = [['until', '"ready"', 2], ['wait', 0.8], ...paste('exit7')]

  it('is started again once by a message, in a window of the same size, and its next end is an end', async () => {
    const r = await asleep('claude', [['size', 33, 77], ...paste('line one\nline "two"  $HOME'), ['until', '"ready"', 2], ['wait', 0.2], ['size', 44, 66], ['until', '66, 44'], ['wait', 0.8], ...paste('exit7')])
    expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'line one\nline "two"  $HOME']], env: [[], []], background: 0 })
    expect(r.sizes).toEqual([[100, 30], [77, 33], [66, 44]])
    expect(r.out).toContain('state=working:app=claude')
    expect(fs.existsSync(record())).toBe(false)
  })

  it('ends with its agent though signals interrupted the removal of its record', async () => {
    otherPerl('1s/^/BEGIN { my $n = 0; *CORE::GLOBAL::unlink = sub { return CORE::unlink(@_) if ++$n % 3 == 0; $! = 4; 0 } } /')
    expect(await asleep('claude', [...paste('hi'), ...bye])).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'hi']] })
    expect(fs.readdirSync(path.dirname(record()))).toEqual([])
  })

  it('passes title, colours and Ctrl-C once woken, as before', async () => {
    expect(await asleep('claude', [...paste('hi'), ['until', '"ready"', 2], ['wait', 0.8], ...surface])).toMatchObject({ code: null, signal: 2 })
  })

  it('is hung up when the keeper alone is killed once it is woken', async () => {
    await asleep('claude', [...paste('hi'), ['until', '"ready"', 2], ['wait', 0.3], ['kill']])
    await expect.poll(() => fs.readFileSync(path.join(dir, 'log'), 'utf8')).toContain('"hup"')
  })

  it('stays asleep while the machine has no terminal to give, and loses none of its messages', async () => {
    const ptmx = path.join(dir, 'ptmx')
    otherPerl(`s:/dev/ptmx:${ptmx}:`)
    fs.symlinkSync('/dev/ptmx', ptmx)
    const r = await asleep('claude', [['rm', ptmx], ...paste('one'), ['until', 'the message waits'], ...paste('two'), ['wait', 0.3], ['link', '/dev/ptmx', ptmx],
      ['until', '"start"', 2], ...paste('three'), ['until', 'three'], ['wait', 0.3], ...paste('exit7')], { BOOT: '0.7' })
    expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'one']], background: 0 })
    expect(r.got.slice(1).join('')).toBe('\x1b[200~two\x1b[201~\r\x1b[200~three\x1b[201~\r\x1b[200~exit7\x1b[201~\r')
  })

  it('is started with the first message only, the next one sent right behind it', async () => {
    const r = await asleep('omp', [['send', '\x1b[200~one\x1b[201~\r\x1b[200~two\x1b[201~\r'], ['until', 'two'], ['wait', 0.5], ...paste('exit7')])
    expect(r.starts[1]).toEqual([...back('omp'), 'one'])
    expect(r.got.slice(1)).toEqual(['\x1b[200~two\x1b[201~\r', '\x1b[200~exit7\x1b[201~\r'])
  })

  it('is given a draft begun right after the message as a draft: only its own Enter sends it', async () => {
    const r = await asleep('claude', [...paste('one'), ['wait', 0.03], ['send', 'dra'], ['wait', 0.1], ['send', 'f'], ['until', '"ready"', 2], ['wait', 2.5], ['send', 't'], ['wait', 0.1], ['send', '\r'], ['until', 'draft'], ...paste('exit7')])
    expect(r.starts[1]).toEqual(['--resume', 'id 1', '--', 'one'])
    expect(r.got.slice(1)).toEqual(['draft\r', '\x1b[200~exit7\x1b[201~\r'])
  })

  it('keeps messages out of a dialog it shows as it starts, and lets keys answer it', async () => {
    const r = await asleep('claude', [...paste('one'), ['until', 'state=blocked'], ...paste('two'), ['send', 'three'], ['wait', 0.05], ['send', '\r'], ['wait', 1],
      ['send', '\x1b[B'], ['wait', 0.1], ['send', 'y'], ['wait', 0.1], ['send', '\r'], ['until', 'three'], ['wait', 0.5], ...paste('exit7')], { ASKS: '1' })
    expect(r.dialog.at(-1)).toBe('\x1b[By\r')
    expect(r.got.slice(1).join('')).toBe('\x1b[200~two\x1b[201~\rthree\r\x1b[200~exit7\x1b[201~\r')
  })

  it('waits a moment from when the agent says it is ready, however long that took', async () => {
    const r = await asleep('claude', [...paste('one'), ...paste('two'), ['until', '"ready"', 2], ['until', 'two'], ['wait', 0.3], ...paste('exit7')], { BOOT: '0.7', SAYS: 'working' })
    expect(r.got.slice(1).join('')).toBe('\x1b[200~two\x1b[201~\r\x1b[200~exit7\x1b[201~\r')
  })

  it('keeps messages out of a dialog that follows right after it said it is ready', async () => {
    const r = await asleep('claude', [...paste('one'), ...paste('two'), ['until', 'state=blocked'], ['wait', 1], ['send', 'y'], ['wait', 0.1], ['send', '\r'], ['until', 'two'], ['wait', 0.3], ...paste('exit7')], { BOOT: '0.7', SAYS: 'idle', ASKS: '1' })
    expect(r.dialog.at(-1)).toBe('y\r')
    expect(r.got.slice(1).join('')).toBe('\x1b[200~two\x1b[201~\r\x1b[200~exit7\x1b[201~\r')
  })

  it('keeps the Enter of a held message with it, however late it comes', async () => {
    const r = await asleep('claude', [...paste('one'), ['until', 'state=blocked'], ['send', '\x1b[200~two\x1b[201~'], ['wait', 2.3], ['send', '\r'], ['wait', 0.3], ['send', 'y'], ['wait', 0.1], ['send', '\r'], ['until', 'two'], ['wait', 0.3], ...paste('exit7')], { ASKS: '1' })
    expect(r.dialog.at(-1)).toBe('y\r')
    expect(r.got.slice(1).join('')).toBe('\x1b[200~two\x1b[201~\r\x1b[200~exit7\x1b[201~\r')
  })

  it('keeps messages for an agent that says nothing for long, asking for a look, until it is ready', async () => {
    otherPerl('s/^  my $max = $cut + 15;/  my $max = $cut + 1;/')
    const r = await asleep('omp', [...paste('one'), ['until', '"start"', 2], ...paste('two'), ['until', 'state=blocked:app=omp'], ['until', 'two'], ['wait', 0.3], ...paste('exit7')], { BOOT: '2.5' })
    expect(r.got.slice(1)).toEqual(['\x1b[200~two\x1b[201~\r', '\x1b[200~exit7\x1b[201~\r'])
  })

  it.each([
    ['claude', '-rf', ['--', ' -rf']],
    ['omp', '-p', [' -p']],
    ['omp', '@notes.md read it', [' @notes.md read it']],
    ['codex', '/status', ['--', '/status']],
    ['claude', '/compact', ['--', '/compact']],
  ])('gives %s the message %s as text, not as an option or a file', async (program, text, last) => {
    expect((await asleep(program, [...paste(text), ...bye])).starts[1]).toEqual([...back(program), ...last])
  })

  it('takes a message typed by hand, with its corrections', async () => {
    expect((await asleep('omp', [['send', 'helli\x7fo é'], ['wait', 0.1], ['send', '\r'], ...bye])).starts[1]).toEqual([...back('omp'), 'hello é'])
  })

  it('is not woken by a viewer: focus, mouse, keys and answers to queries', async () => {
    const r = await asleep('omp', [['send', '\x1b[I\x1b[O\x1b[<0;3;4M\x1b[A\x1b[?62;22c\x1b]11;rgb:0000/0000/0000\x1b\\\x1bP1+r\x1b\\'], ['wait', 1], ['send', 'x\x7f'], ['until', '\b \b'], ...paste('hi'), ...bye])
    expect(r.starts).toEqual([[], [...back('omp'), 'hi']])
  })

  it('is given further messages once it is ready, in order, none lost while it starts', async () => {
    const r = await asleep('claude', [...paste('one'), ['until', '"start"', 2], ...paste('two'), ['wait', 0.4], ...paste('three'), ['until', 'three'], ['wait', 0.3], ...paste('exit7')], { BOOT: '1' })
    expect(r.starts[1]).toEqual(['--resume', 'id 1', '--', 'one'])
    expect(r.got.slice(1).join('')).toBe('\x1b[200~two\x1b[201~\r\x1b[200~three\x1b[201~\r\x1b[200~exit7\x1b[201~\r')
  })

  it('is not woken by Enter alone', async () => {
    expect((await asleep('omp', [['send', '\r'], ['wait', 0.1], ['send', ' \r'], ['wait', 1], ...paste('hi'), ...bye])).starts).toEqual([[], [...back('omp'), 'hi']])
  })

  it('keeps the message that could not wake it: only Enter alone tries again, and others wait behind it, each its own', async () => {
    const gone = path.join(dir, 'log.gone')
    const r = await asleep('claude', [['touch', gone], ['send', '\x1b[200~one\x1b[201~\r\x1b[200~two\x1b[201~\r'], ['until', 'Another message'], ['send', '\x1b[I'], ['wait', 0.5], ...paste('three'), ['until', 'Another message', 2],
      ['wait', 0.5], ['send', '\r'], ['until', 'state=error', 2], ['rm', gone], ['wait', 0.3], ['send', '\r'], ['until', 'three'], ['wait', 6], ...paste('exit7')])
    expect(r.refused).toEqual(Array(2).fill(['--resume', 'id 1', '--', 'one']))
    expect(r.starts).toEqual([[], ['--resume', 'id 1', '--', 'one']])
    expect(r.got.slice(1).join('')).toBe('\x1b[200~two\x1b[201~\r\x1b[200~three\x1b[201~\r\x1b[200~exit7\x1b[201~\r')
    expect(r).toMatchObject({ code: 7 })
    expect(fs.readdirSync(path.dirname(record()))).toEqual([])
  })

  const waiting = () => fs.readFileSync(`${record()}.wait`, 'utf8')
  it('leaves the messages that could not wake it on disk when its terminal is closed', async () => {
    fs.writeFileSync(path.join(dir, 'log.gone'), '')
    await asleep('claude', [...paste('one'), ['until', 'state=error'], ...paste('two'), ['until', 'Another message'], ['kill']])
    expect(waiting()).toBe('one\n\ntwo')
  })

  it('leaves its messages and its record on disk when its keeper is killed while it starts', async () => {
    await asleep('claude', [...paste('one'), ['until', '"start"', 2], ...paste('two'), ['wait', 0.3], ['kill']], { BOOT: '3' })
    expect(waiting().trim()).toBe('one\n\ntwo')
    expect(fs.readFileSync(record(), 'utf8')).toBe(sleepRecord(['claude', '--resume', 'id 1']))
  })

  it('keeps a message the agent did not write down before it was gone', async () => {
    const early = await asleep('claude', [...paste('one'), ['until', 'state=error'], ['kill']], { QUIET: '1', DIES: '1' })
    expect(early.starts).toEqual([[], ['--resume', 'id 1', '--', 'one']])
    expect(waiting()).toBe('one')
  })

  it('keeps a second message whole when the agent is gone between its text and its Enter', async () => {
    const r = await asleep('claude', [...paste('one'), ['until', '"ready"', 2], ['wait', 0.8], ['send', '\x1b[200~two\x1b[201~'], ['until', 'state=error'], ['send', '\r'], ['until', 'Another message'], ['kill']], { QUIET: '1', DIES: '1.5' })
    expect(r.starts).toEqual([[], ['--resume', 'id 1', '--', 'one']])
    expect(waiting()).toBe('one\n\ntwo')
  })

  it('leaves on disk what the agent was given and ended on, before its Enter', async () => {
    const r = await asleep('claude', [...paste('one'), ['until', '"ready"', 2], ['send', '\x1b[200~leave\x1b[201~'], ['until', '"left"']], { SAYS: 'idle' })
    expect(r).toMatchObject({ code: 1, starts: [[], ['--resume', 'id 1', '--', 'one']] })
    expect(waiting()).toBe('leave')
  })

  it('says a message could not be saved, and starts nothing before it is', async () => {
    const r = await asleep('claude', [['link', '/none/there', `${record()}.wait~`], ...paste('one'), ['until', 'could not be saved'], ['until', 'state=error'], ['wait', 1], ['send', '\r'], ['until', 'could not be saved', 2],
      ['rm', `${record()}.wait~`], ['send', '\r'], ...bye])
    expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'one']] })
    expect(r.out.indexOf(btoa('Waking'))).toBeGreaterThan(r.out.lastIndexOf('could not be saved'))
  })

  it('keeps message and record of an agent that never writes it down, asks for a look, and gives it as it is on Enter alone', async () => {
    otherPerl('s/^  my $max = $cut + 15;/  my $max = $cut + 2;/')
    // The same words from before it woke prove nothing.
    said = '{"type":"user","message":{"role":"user","content":"one"}}\n'
    const late = await asleep('claude', [...paste('one'), ['until', '"ready"', 2], ...paste('two'), ['until', 'state=blocked'], ['wait', 0.5], ['send', '\r'], ['until', 'two'], ['wait', 0.3], ...paste('exit7'), ['until', 'state=error'], ['kill']], { QUIET: '1' })
    expect(late.starts).toHaveLength(2)
    expect(waiting().trim().split(/\s+/)).toEqual(['one', 'two'])
    expect(fs.existsSync(record())).toBe(true)
  })

  it('keeps a later message until it is written down', async () => {
    await asleep('claude', [...paste('one'), ...paste('boom')], { ONCE: '1' })
    expect(waiting().trim()).toBe('boom')
  })

  it('is given a message too long for a command line as a file', async () => {
    const long = 'é0123456789\n'.repeat(12_000)
    const r = await asleep('omp', [...paste(long), ...bye])
    expect((r.starts[1] as string[]).at(-1)).toContain(`${record()}.txt`)
    expect(fs.readFileSync(`${record()}.txt`, 'utf8').trim()).toBe(long.trim())
  })
})

// Frozen, and wherdr gone: before its record was written, then after, its end still missing.
it.each([['goes on, awake,', false], ['sleeps, its record kept,', true]])('%s when wherdr stops while putting it to sleep', { timeout: 40_000 }, async (_, written) => {
  otherPerl('s/ < 10;/ < 2;/')
  converse('claude'); sleep(['claude', '--resume', 'id 1']); fs.renameSync(record(), `${record()}.later`)
  const r = await run(keptLine('claude'), [['until', 'ready'], ['touch', `${record()}.hold`], ['size', 31, 99], ['until', '99, 31'], ['wait', 0.2], ...(written ? [['mv', `${record()}.later`, record()]] as Step[] : []), ['freeze'], ...paste('hi'),
    ...(written ? [['until', 'Asleep'], ['until', '"ready"', 2], ['kill']] as Step[] : [['until', '"got"'], ...paste('exit7')] as Step[])])
  expect(r.starts).toEqual(written ? [[], ['--resume', 'id 1', '--', 'hi']] : [[]])
  expect(r.got.join('').includes('hi')).toBe(!written)
  expect(fs.existsSync(record())).toBe(written)
})

// The keeper alone knows what the agent was given.
it.each([
  ['nothing', [], ['0', '0', '']],
  ['a message', paste('two\nlines'), ['1', '0', 'two\nlines']],
  ['what a terminal sends by itself after it', [...paste('one'), ['send', '\x1b[I\x1b[O\x1b[<35;3;4M\x1b[<64;3;4M\x1b[<0;3;4m\x1b[?62;22c\x1b[12;4R\x1b]11;rgb:0/0/0\x1b\\\x1b[?2026;2$y\x1b[8;0$y\x1b[?5u']], ['1', '0', 'one']],
  ['text without its Enter', [...paste('one'), ['send', 'x']], ['1', '1', 'one']],
  ['text erased, then a message', [['send', 'abc\x15dé\x7f\x7f'], ...paste('one')], ['1', '0', 'one']],
  ['a key', [...paste('one'), ['send', '\x1b[A']], ['1', '1', 'one']],
  ['a press of the mouse', [...paste('one'), ['send', '\x1b[<0;3;4M']], ['1', '1', 'one']],
  ['Enter alone', [...paste('one'), ['send', '\r']], ['1', '1', 'one']],
] as [string, Step[], string[]][])('says what the agent was given: %s', { timeout: 40_000 }, async (_, steps, says) => {
  fs.mkdirSync(path.dirname(record()), { recursive: true })
  await run(keptLine('claude'), [['until', 'ready'], ...steps, ['wait', 0.3], ['touch', `${record()}.hold`], ['size', 31, 99], ['until', '99, 31'], ['wait', 0.3], ['kill']])
  const [ino, , at, ...rest] = fs.readFileSync(`${record()}.fed`, 'utf8').split('\0')
  expect(ino).toBe(String(fs.statSync(`${record()}.hold`).ino))
  expect([at === '0' ? '0' : '1', ...rest]).toEqual(says)
  if (at !== '0') expect(Math.abs(Number(at) * 1000 - Date.now())).toBeLessThan(10_000)
})

// Its script has the lock: it is ending the agent, however long that takes.
it('stays frozen past the time while the script that ends it is at work, and goes on once it is gone', { timeout: 40_000 }, async () => {
  otherPerl('s/ < 10;/ < 1;/')
  fs.mkdirSync(path.dirname(record()), { recursive: true })
  const hold = `${record()}.hold`, log = () => fs.readFileSync(path.join(dir, 'log'), 'utf8')
  fs.writeFileSync(hold, '')
  const lock = execFile(PERL, ['-e', 'use Fcntl ":flock"; open my $f, "+<", shift; flock $f, LOCK_EX; $| = 1; print "ok"; sleep 60', hold])
  await new Promise(r => lock.stdout!.once('data', r))
  const r = run(keptLine('claude'), [['until', 'ready'], ['freeze'], ...paste('hi'), ['until', '"got"'], ...paste('exit7')])
  await new Promise(r => setTimeout(r, 4000))
  expect(log()).toContain('ready')
  expect(log()).not.toContain('got')
  lock.kill('SIGKILL')
  expect((await r).got.join('')).toContain('hi')
})

// Its script was killed right after it ended the agent, its hold long past its time.
it('sleeps when the agent was ended, though nobody was left to say so', { timeout: 40_000 }, async () => {
  otherPerl('s/ < 10;/ < 1;/')
  converse('claude'); sleep(['claude', '--resume', 'id 1'])
  const hold = `${record()}.hold`, log = path.join(dir, 'log')
  fs.writeFileSync(hold, '')
  const end = execFile(PERL, ['-e', 'use Fcntl ":flock"; open my $f, "+<", shift; flock $f, LOCK_EX; $| = 1; print "ok"; sleep 5; open my $l, "<", shift; my ($p) = map { /^\\["pid", (\\d+)/ } <$l>; kill "KILL", -$p; kill "KILL", $$', hold, log])
  await new Promise(r => end.stdout!.once('data', r))
  const r = await run(keptLine('claude'), [['until', 'ready'], ['freeze'], ['until', 'Asleep'], ...paste('hi'), ['until', '"ready"', 2], ['wait', 0.8], ...paste('exit7')])
  expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'hi']] })
})

it('keeps the agents that can take a conversation up again with a message, no other program', () => {
  expect(['claude', 'codex', 'omp', 'agy', 'shell'].filter(kept)).toEqual(['claude', 'codex', 'omp'])
})
