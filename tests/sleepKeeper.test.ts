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
// drops its input, and with ASKS shows a dialog, until Enter.
const AGENT = String.raw`#!${PYTHON}
import json, os, signal, sys, termios, time, tty
def log(*a):
    with open(os.environ['ALOG'], 'a') as f: f.write(json.dumps(a) + '\n')
def size(*_): log('size', *os.get_terminal_size(0))
def hup(*_): log('hup'); os._exit(0)
signal.signal(signal.SIGHUP, hup); signal.signal(signal.SIGINT, signal.SIG_DFL); mode = termios.tcgetattr(0)
if sys.argv[1:] == ['--version']: print(open(os.environ['ALOG'] + '.v').read()); sys.exit()
if len(sys.argv) > 1 and os.path.exists(os.environ['ALOG'] + '.gone'): log('refused', sys.argv[1:]); print('No conversation found'); sys.exit(1)
log('start', sys.argv[1:], sorted(k for k in os.environ if k.startswith('WHERDR')))
signal.signal(signal.SIGWINCH, size); size()
if os.tcgetpgrp(0) != os.getpgrp(): log('background')
time.sleep(float(os.environ.get('BOOT', '0')))
if len(sys.argv) > 1 and os.environ.get('SAYS'): os.write(1, f"\x1b]7501;state={os.environ['SAYS']}:app=x\x1b\\".encode()); time.sleep(0.1)
if len(sys.argv) > 1 and os.environ.get('ASKS'):
    tty.setraw(0); os.write(1, b'\x1b]7501;kind=permission:state=blocked:app=x\x1b\\'); a = b''
    while not a.endswith(b'\r'): a += os.read(0, 65536); log('dialog', a.decode())
tty.setraw(0, termios.TCSAFLUSH)
os.write(1, b'\x1b[?2004h\x1b]7501;state=idle:app=x\x1b\\'); log('ready')
buf = b''
while True:
    b = os.read(0, 65536)
    if not b: break
    if b == b'\x03': log('ctrl-c'); continue
    buf += b
    if buf.endswith(b'\r'):
        log('got', buf.decode())
        if b'update' in buf: open(os.environ['ALOG'] + '.v', 'w').write('2')
        if b'exit7' in buf or b'update' in buf: sys.exit(7)
        if b'boom' in buf: os.kill(os.getpid(), signal.SIGKILL)
        if b'paint' in buf: os.write(1, b'\x1b]0;My title\x07\x1b[38;2;1;2;3mred\x1b[0m\n')
        if b'cooked' in buf: termios.tcsetattr(0, termios.TCSANOW, mode); log('cooked')
        buf = b''
`

// Runs argv[1] in a terminal through argv[2]'s steps: [until, text, times] in the output or the
// log, [send, text], [size, rows, columns], [wait, seconds], [kill] (SIGKILL to the terminal's own
// process), [link, to, from], [touch, file], [rm, file], [freeze] (the agent). Prints the output and how it ended.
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
    elif s[0] == 'link': os.symlink(s[1], s[2])
    elif s[0] == 'touch': open(s[1], 'w').close()
    elif s[0] == 'rm': os.unlink(s[1])
    elif s[0] == 'freeze': os.killpg(os.tcgetpgrp(fd), 19 if sys.platform == 'linux' else 17)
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

type Step = ['until', string, number?] | ['send', string] | ['size', number, number] | ['wait', number] | ['kill'] | ['link', string, string] | ['touch' | 'rm', string] | ['freeze']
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
    sleep(['codex', 'resume', 'id1'])
    fs.renameSync(record(), `${record()}.later`)
    const r = await run(line, [
      ['until', 'ready'], ...paste('update'), ['until', 'wherdr.codex-updated=1'], ['wait', 0.3],
      ['send', `mv ${record()}.later ${record()}; exec sh -c ${quote(codexLine(['resume', '--last'], KEEP))}\r`],
      ['until', '"ready"', 2], ...paste('boom'), ['until', 'Asleep'], ...paste('hello'), ['until', '"ready"', 3], ['wait', 1], ...paste('exit7'),
    ], { HC_TERMINAL_ID: 't7' })
    const off = ['-c', 'check_for_update_on_startup=false']
    expect(r).toMatchObject({ code: 7, starts: [off, [...off, 'resume', '--last'], ['resume', 'id1', '--', 'hello']] })
  })
})

describe('an agent asleep', { timeout: 40_000 }, () => {
  // Started, put to sleep with its session recorded, then written to.
  const asleep = (program: string, steps: Step[], env = {}) => {
    sleep([program, '--resume', 'id 1'])
    return run(keptLine(program), [['until', 'ready'], ...paste('boom'), ['until', 'state=idle:app=' + program], ...steps], env)
  }
  const bye: Step[] = [['until', '"ready"', 2], ['wait', 0.8], ...paste('exit7')]

  it('is started again once by a message, in a window of the same size, and its next end is an end', async () => {
    const r = await asleep('claude', [['size', 33, 77], ...paste('line one\nline "two"  $HOME'), ['until', '"ready"', 2], ['size', 44, 66], ['until', '66, 44'], ['wait', 0.8], ...paste('exit7')])
    expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'line one\nline "two"  $HOME']], env: [[], []], background: 0 })
    expect(r.sizes).toEqual([[100, 30], [77, 33], [66, 44]])
    expect(r.out).toContain('state=working:app=claude')
    expect(fs.existsSync(record())).toBe(false)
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
    const r = await asleep('claude', [...paste('one'), ['until', 'the message waits'], ...paste('two'), ['wait', 0.3], ['link', '/dev/ptmx', ptmx],
      ['until', '"start"', 2], ...paste('three'), ['until', 'three'], ['wait', 0.3], ...paste('exit7')], { BOOT: '0.7' })
    expect(r).toMatchObject({ code: 7, starts: [[], ['--resume', 'id 1', '--', 'one']], background: 0 })
    expect(r.got.slice(1).join('')).toBe('\x1b[200~two\x1b[201~\r\x1b[200~three\x1b[201~\r\x1b[200~exit7\x1b[201~\r')
  })

  it('is started with the first message only, the next one sent right behind it', async () => {
    const r = await asleep('omp', [['send', '\x1b[200~one\x1b[201~\r\x1b[200~two\x1b[201~\r'], ['until', 'two'], ['wait', 0.5], ...paste('exit7')])
    expect(r.starts[1]).toEqual(['--resume', 'id 1', 'one'])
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
  ])('gives %s the message %s as text, not as an option or a file', async (program, text, last) => {
    expect((await asleep(program, [...paste(text), ...bye])).starts[1]).toEqual(['--resume', 'id 1', ...last])
  })

  it('takes a message typed by hand, with its corrections', async () => {
    expect((await asleep('omp', [['send', 'helli\x7fo é'], ['wait', 0.1], ['send', '\r'], ...bye])).starts[1]).toEqual(['--resume', 'id 1', 'hello é'])
  })

  it('is not woken by a viewer: focus, mouse, keys and answers to queries', async () => {
    const r = await asleep('omp', [['send', '\x1b[I\x1b[O\x1b[<0;3;4M\x1b[A\x1b[?62;22c\x1b]11;rgb:0000/0000/0000\x1b\\\x1bP1+r\x1b\\'], ['wait', 1], ['send', 'x\x7f'], ['until', '\b \b'], ...paste('hi'), ...bye])
    expect(r.starts).toEqual([[], ['--resume', 'id 1', 'hi']])
  })

  it('is given further messages once it is ready, in order, none lost while it starts', async () => {
    const r = await asleep('claude', [...paste('one'), ['until', '"start"', 2], ...paste('two'), ['wait', 0.4], ...paste('three'), ['until', 'three'], ['wait', 0.3], ...paste('exit7')], { BOOT: '1' })
    expect(r.starts[1]).toEqual(['--resume', 'id 1', '--', 'one'])
    expect(r.got.slice(1).join('')).toBe('\x1b[200~two\x1b[201~\r\x1b[200~three\x1b[201~\r\x1b[200~exit7\x1b[201~\r')
  })

  it('is not woken by Enter alone', async () => {
    expect((await asleep('omp', [['send', '\r'], ['wait', 0.1], ['send', ' \r'], ['wait', 1], ...paste('hi'), ...bye])).starts).toEqual([[], ['--resume', 'id 1', 'hi']])
  })

  it('keeps the message that could not wake it: Enter tries again, a new message goes with it', async () => {
    const gone = path.join(dir, 'log.gone')
    const r = await asleep('claude', [['touch', gone], ...paste('one'), ['until', 'state=error'], ['send', '\x1b[I'], ['wait', 0.5], ['send', '\r'], ['until', 'state=error', 2],
      ['rm', gone], ...paste('two'), ...bye])
    expect(r.refused).toEqual(Array(2).fill(['--resume', 'id 1', '--', 'one']))
    expect(r.starts).toEqual([[], ['--resume', 'id 1', '--', 'one\n\ntwo']])
    expect(r).toMatchObject({ code: 7 })
    expect(fs.readdirSync(path.dirname(record()))).toEqual([])
  })

  it('leaves the message that could not wake it on disk when its terminal is closed', async () => {
    fs.writeFileSync(path.join(dir, 'log.gone'), '')
    await asleep('claude', [...paste('one'), ['until', 'state=error'], ['kill']])
    expect(fs.readFileSync(`${record()}.txt`, 'utf8')).toBe('one')
  })

  it('is given a message too long for a command line as a file', async () => {
    const long = 'é0123456789\n'.repeat(12_000)
    const r = await asleep('omp', [...paste(long), ...bye])
    expect((r.starts[1] as string[])[2]).toContain(`${record()}.txt`)
    expect(fs.readFileSync(`${record()}.txt`, 'utf8').trim()).toBe(long.trim())
  })
})

// Frozen, its record written, and wherdr gone before it ended it.
it('goes on, awake, when wherdr stops while putting it to sleep', { timeout: 40_000 }, async () => {
  otherPerl('s/ < 10;/ < 1;/')
  sleep(['claude', '--resume', 'id 1'])
  const r = await run(keptLine('claude'), [['until', 'ready'], ['touch', `${record()}.hold`], ['freeze'], ...paste('hi'), ['until', '"got"'], ...paste('exit7')])
  expect(r).toMatchObject({ code: 7, starts: [[]] })
  expect(r.got.join('')).toContain('hi')
  expect(fs.readdirSync(path.dirname(record()))).toEqual([])
})

it('keeps the agents that can take a conversation up again with a message, no other program', () => {
  expect(['claude', 'codex', 'omp', 'agy', 'shell'].filter(kept)).toEqual(['claude', 'codex', 'omp'])
})
