import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CoreError } from '../server/utils/core'
import { cleanTask } from '../server/utils/pmCleanup'
import { shortTmp } from '../server/utils/pmHome'
import { startTask, type PmLaunchDeps } from '../server/utils/pmLaunch'
import { forgetMemory } from '../server/utils/pmMemory'
import { issueToken, runCommand } from '../server/utils/pmCoordinator'
import { moveTask, recoverMoves } from '../server/utils/pmMove'
import { board } from '../server/utils/pmBoard'
import { reviveWorker } from '../server/utils/pmRelease'
import { createPmStore } from '../server/utils/pmStore'
import { resumeTask, stopTask } from '../server/utils/pmStop'
import { DEFAULT_AUTOPILOT } from '../shared/pm/autopilot'
import { PRIVATE_FILES_SCRIPT, PRIVATE_TEXT, carried, conversationFile, movedLine } from '../shared/pm/carry'
import { github } from '../shared/pm/examples'
import { readyRows } from './helpers/readyRows'
import type { MachineInfo } from '../shared/types'

// Two machines, each a home folder with a clone of one bare origin: every git
// script really runs, only the terminals and the readiness check are fakes.
const ID = 'CO-1'
let root = ''
let store: ReturnType<typeof createPmStore>
let terms: Record<string, { state: string, on?: string, line: string, labels: Record<string, string>, pid?: number, reason?: string, foreground?: { argv: string[] } }>
let ready = '', memory = '', hold: Promise<void> | undefined, killFails = false, startFails = false, slowKill: (() => void) | undefined
let status: string | undefined, unlisted: boolean // herdr-core has lost machine-b, wherdr not yet
// What a call does instead of answering: thrown, or run first.
let meet: Record<string, ((p: Record<string, unknown>) => void) | undefined>
const exits = new Set<string>() // terminals whose program stops at once
let exitCode: number // of a finished one
const homes = { host: '', b: '' }
const machines = [{ key: '', local: true, label: 'host' }, { key: 'b', local: false, status: 'online', label: 'machine-b' }] as unknown as MachineInfo[]
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim()
let hostTree = ''
const wt = (home: string) => path.join(home, path.relative(homes.host, hostTree))

// Claude keeps the conversation of each of its processes in ~/.claude/sessions/<pid>.json while it runs.
const record = (t: { pid?: number, on?: string }) => path.join(t.on ? homes.b : homes.host, `.claude/sessions/${t.pid}.json`)
const nowIn = (t: { pid?: number, on?: string }, sessionId: string) => { fs.mkdirSync(path.dirname(record(t)), { recursive: true }); fs.writeFileSync(record(t), JSON.stringify({ pid: t.pid, sessionId })) }

const call = async (method: string, p: Record<string, unknown>) => {
  meet[method]?.(p)
  const t = terms[String(p.terminal)]
  if (method === 'terminal.run') {
    if (startFails && p.on) throw new CoreError('spawn_failed', 'no shell')
    const address = `${p.on ? 'machine-b/' : ''}t${Object.keys(terms).length + 1}`
    terms[address] = { state: exits.has(address) ? 'finished' : 'running', line: String(p.line), labels: p.labels as Record<string, string>, ...(p.on ? { on: String(p.on) } : {}) }
    const t = terms[address]!, id = /'--(?:session-id|resume)' '([0-9a-f-]{36})'/.exec(t.line)?.[1]
    t.pid = 90_000_000 + Object.keys(terms).length
    if (id && t.state === 'running') nowIn(t, id)
    return { address }
  }
  if (method === 'terminal.get') { if (!t) throw new CoreError('not_found', 'gone'); return { ...t, status, exit_code: exitCode } }
  if (method === 'terminal.kill') { slowKill?.(); await hold; if (killFails) throw new Error('refused'); t!.state = 'finished'; fs.rmSync(record(t!), { force: true }); return {} }
  if (method === 'terminal.list') return { terminals: Object.entries(terms).filter(([, t]) => !unlisted || !t.on).map(([address, t]) => ({ address, ...t })), machines: [{ name: 'machine-b', state: unlisted ? 'disconnected' : 'connected' }] }
  if (method !== 'machine.exec') return {}
  const [cmd, ...args] = p.argv as string[], script = args[1]!
  const answer = (out: string) => ({ code: 0, stdout: Buffer.from(out).toString('base64') })
  if (script.includes('wherdr-ready-check')) return answer(ready === 'clone missing' ? ready : readyRows(p.argv as string[], ready.replace('ORIGIN', path.join(root, 'origin.git'))))
  if (script.includes('command -v "$')) return answer('claude\nomp\ncodex')
  if (script.includes('cat /proc/meminfo')) return answer(memory)
  if (script.includes('MemAvailable') || (script.includes('ps -') && !/worktree|claude\/sessions/.test(script))) return answer('')
  const r = spawnSync(cmd!, args, { env: { ...env, HOME: p.on ? homes.b : homes.host }, maxBuffer: 8e6, input: Buffer.from(String(p.input ?? ''), 'base64') })
  return { code: r.status, stdout: r.stdout.toString('base64'), stderr: r.stderr.toString('base64') }
}
const deps = () => ({ store, call, machines: () => machines, launchWatchMs: 0 }) as unknown as PmLaunchDeps
const task = async () => (await store.task(ID))!
const log = async () => (await task()).log!.map(e => `${e.by}: ${e.text}`).join('\n')
const live = () => Object.entries(terms).filter(([, t]) => t.state === 'running').map(([a]) => a)
const move = async (to = 'b') => { await (await moveTask(deps(), ID, to)).done }

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-move-')))
  Object.assign(homes, { host: path.join(root, 'host'), b: path.join(root, 'b') })
  terms = {}
  meet = {}
  exits.clear()
  exitCode = 1
  ready = 'clone ok ORIGIN\npush ok\nagent:claude ok\ndisk ok 9999999\nend'
  memory = ''
  hold = slowKill = status = undefined
  killFails = startFails = unlisted = false
  const origin = path.join(root, 'origin.git')
  git(root, 'init', '-q', '--bare', '-b', 'main', origin)
  for (const home of [homes.host, homes.b]) {
    fs.mkdirSync(home)
    git(home, 'clone', '-q', origin, 'src')
    if (home === homes.b) continue
    fs.writeFileSync(path.join(home, 'src/.gitignore'), '.env\n')
    fs.writeFileSync(path.join(home, 'src/a.txt'), 'one\n')
    git(path.join(home, 'src'), 'add', '.')
    git(path.join(home, 'src'), 'commit', '-q', '-m', 'init')
    git(path.join(home, 'src'), 'push', '-q', 'origin', 'HEAD:main')
  }
  store = createPmStore(path.join(root, 'data'))
  await store.setEnabled(true)
  await store.saveTemplate(github)
  await store.addProject({ key: 'CO', machine: '', path: path.join(homes.host, 'src'), base: 'main', template: 'github' }, async (_m, p) => p)
  await store.updateProject('CO', { machines: ['b'], clones: { b: '~/src' } })
  await store.setVisibility('CO', { value: 'private', at: 1, by: 'user' })
  await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
  await startTask(deps(), ID, { by: 'user' })
  hostTree = (await store.runs())[0]!.worktree
  // Work not committed: a change, a new file; and one git ignores.
  fs.writeFileSync(path.join(hostTree, 'a.txt'), 'two\n')
  fs.writeFileSync(path.join(hostTree, 'new.txt'), 'new\n')
  fs.writeFileSync(path.join(hostTree, '.env'), 'secret\n')
})
afterEach(() => {
  forgetMemory('b')
  for (const home of [homes.host, homes.b]) fs.rmSync(shortTmp(wt(home)), { force: true })
  fs.rmSync(root, { recursive: true, force: true })
})

it('goes on there from its work not committed, the ignored file left and named, then comes back', async () => {
  const branch = (await task()).branch!
  await move()
  const there = wt(homes.b)
  expect(await task()).toMatchObject({ state: 'working', machine: 'b', branch })
  expect((await task()).move).toBeUndefined()
  expect((await task()).parked).toBeUndefined()
  expect(live()).toEqual(['machine-b/t2'])
  expect(fs.readFileSync(path.join(there, 'a.txt'), 'utf8') + fs.readFileSync(path.join(there, 'new.txt'), 'utf8')).toBe('two\nnew\n')
  expect(fs.existsSync(path.join(there, '.env'))).toBe(false)
  expect(fs.existsSync(path.join(hostTree, '.env'))).toBe(true)
  expect(git(there, 'config', `branch.${branch}.wherdrstart`)).toBe(git(hostTree, 'rev-parse', 'origin/main'))
  const instructions = fs.readFileSync((await store.runs()).find(r => r.machine === 'b')!.instructions, 'utf8')
  expect(instructions).toContain('moved from host to machine-b')
  expect(instructions).toContain('(WIP), already pushed')
  expect(await log()).toMatch(/user: moved it from host to machine-b: .*\(WIP\); .*ignored files left behind on it: \.env/)
  // Back again: the worktree it left is moved forward.
  fs.writeFileSync(path.join(there, 'b.txt'), 'from b\n')
  await move('')
  expect(await task()).toMatchObject({ state: 'working', machine: '' })
  expect(live()).toEqual(['t3'])
  expect(fs.readFileSync(path.join(hostTree, 'b.txt'), 'utf8')).toBe('from b\n')
  // Done: both worktrees go.
  await stopTask(deps(), ID, { who: 'user' }, 'enough', 'user')
  await resumeTask(deps(), ID, 'archive', { who: 'user' }, 'user')
  await cleanTask(deps(), ID)
  await expect.poll(async () => (await task()).cleanup?.done).toBe(true)
  expect([fs.existsSync(hostTree), fs.existsSync(there)]).toEqual([false, false])
})

const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const talks = async () => { const r = (await store.runs())[0]!; write(conversationFile('claude', homes.host, r.worktree, r.session!), `${JSON.stringify({ cwd: r.worktree })}\n`) }
const lines = (file: string) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(l => JSON.parse(l))
// What keys and logins look like in a file (made up, and cut in two so that no leak check takes them for real).
const KEY = `x\n-----BEGIN OPENSSH ${'PRIVATE'} KEY-----\nabc\n`
const LOGINS: Record<string, string> = { env: `export AWS_SECRET_ACCESS${'_KEY'}="${'a1B2'.repeat(10)}"`, json: JSON.stringify(JSON.stringify({ [`refresh${'_token'}`]: 'r1'.repeat(10) })), token: `see gh${'p_'}${'a'.repeat(36)}` }

it('Claude: its conversation goes across, only its own folder fields changed, and comes back longer', async () => {
  const id = (await store.runs())[0]!.session!
  const here = conversationFile('claude', homes.host, hostTree, id), there = conversationFile('claude', homes.b, wt(homes.b), id)
  const said = { type: 'user', cwd: hostTree, message: { content: `the word is plum, in ${hostTree}/a.txt` }, tool: { cwd: hostTree } }
  const big = { type: 'assistant', cwd: `${hostTree}/sub`, text: 'é'.repeat(4_000_000) } // longer than one piece
  write(here, `${JSON.stringify(said)}\n${JSON.stringify(big)}\n{"type":"summary",  "n":1}\n`)
  write(here.replace('.jsonl', '/subagents/agent-1.jsonl'), `${JSON.stringify({ cwd: hostTree })}\n`)
  write(here.replace('.jsonl', '/subagents/agent-1.meta.json'), '')
  for (const f of ['tool-results/toolu_01.json', 'tool-results/b12345678.txt', 'tool-results/mcp-docs-1700000000000.pdf']) write(here.replace('.jsonl', `/${f}`), hostTree)
  const held = { 'tool-results/toolu_02.txt': KEY, 'tool-results/mcp-docs-1700000000001.txt': LOGINS.env!, 'subagents/agent-2.jsonl': LOGINS.json! }
  const named = ['mcp-export-1700000000000.key', 'webfetch-1700000000000-test.pem', 'mcp-export-1700000000000.zip', 'mcp-aws-get_credentials-1700000000000.json', 'mcp-host.key-1700000000000.txt'].map(f => `tool-results/${f}`)
  for (const [f, text] of Object.entries(held)) write(here.replace('.jsonl', `/${f}`), text)
  for (const f of named) write(here.replace('.jsonl', `/${f}`), 'secret')
  for (const f of ['tool-results/oauth.json', 'tool-results/api-keys.json', 'tool-results/a b.txt', 'x.key', 'settings.json', 'accounts.json', 'local/settings.local.json', 'local/id_rsa', 'tool-results/auth.json', 'subagents/id_rsa']) write(here.replace('.jsonl', `/${f}`), 'secret')
  expect((await board(store, machines)).cards[0]!.move?.fresh).toBeUndefined()
  await move()
  expect(terms['machine-b/t2']!.line).toContain(`--resume' '${id}'`)
  expect(terms['machine-b/t2']!.line).toContain(`it is now ${wt(homes.b)}`)
  expect(await log()).toContain('it goes on there in its conversation')
  for (const f of [...Object.keys(held), ...named, 'tool-results/oauth.json']) expect(await log()).toContain(f)
  expect(terms['machine-b/t2']!.line).toContain('Not carried from your session folder')
  expect(lines(there).slice(0, 2)).toEqual([{ ...said, cwd: wt(homes.b) }, { ...big, cwd: `${wt(homes.b)}/sub` }])
  expect(fs.readFileSync(there, 'utf8')).toContain('\n{"type":"summary",  "n":1}\n')
  expect(lines(there.replace('.jsonl', '/subagents/agent-1.jsonl'))).toEqual([{ cwd: wt(homes.b) }])
  expect(fs.readFileSync(there.replace('.jsonl', '/subagents/agent-1.meta.json'), 'utf8')).toBe('')
  expect(fs.readFileSync(there.replace('.jsonl', '/tool-results/toolu_01.json'), 'utf8')).toBe(hostTree)
  expect((fs.readdirSync(there.replace('.jsonl', ''), { recursive: true }) as string[]).sort()).toEqual(['subagents', 'subagents/agent-1.jsonl', 'subagents/agent-1.meta.json', 'tool-results', 'tool-results/b12345678.txt', 'tool-results/mcp-docs-1700000000000.pdf', 'tool-results/toolu_01.json'])
  expect(fs.statSync(there).mode & 0o077).toBe(0)
  fs.appendFileSync(there, `${JSON.stringify({ cwd: wt(homes.b), n: 2 })}\n`)
  await move('')
  expect(lines(here).at(-1)).toEqual({ cwd: hostTree, n: 2 })
  expect(lines(here)[0]).toEqual(said)
  expect(live()).toEqual(['t3'])
})

it('omp: its session, what is beside it and its images go across; a start that fails there leaves none', async () => {
  const name = '2026-01-01T00-00-00-000Z_0a.jsonl', image = 'ab'.repeat(32)
  const here = conversationFile('omp', homes.host, hostTree, name), there = conversationFile('omp', homes.b, wt(homes.b), name)
  const context = path.join(path.dirname(path.dirname(hostTree)), 'context')
  const head = { type: 'session', id: '0a', cwd: hostTree, additionalDirectories: [context, '/srv/x'] }
  const keyed = 'cd'.repeat(32) // an "image" that is a key
  const said = { type: 'message', message: { content: [{ type: 'image', data: `blob:sha256:${image}` }, { type: 'image', data: `blob:sha256:${keyed}` }] } }
  write(here, `{"type":"title","title":"x"}\n${JSON.stringify(head)}\n${JSON.stringify(said)}\n`)
  write(here.replace('.jsonl', '/local/plan.md'), 'plan')
  // A sub-agent's own conversation, its answers and its folder.
  write(here.replace('.jsonl', '/Look.jsonl'), `{"type":"title"}\n${JSON.stringify(head)}\n`)
  const own = ['12.bash.log', 'Look.json', 'Look.jsonl', 'Look.md', 'Look/3.read.log', 'Look/blobs/ab1-cd2ef3gh', 'changes.jsonl', 'local/4.log', 'local/auth-plan.md', 'local/plan.md']
  for (const f of own) if (!['Look.jsonl', 'local/plan.md'].includes(f)) write(here.replace('.jsonl', `/${f}`), 'x')
  const held = { 'local/notes.md': LOGINS.env!, 'Look/9.bash.log': KEY, '13.bash.log': LOGINS.token! }
  const named = ['local/aws-credentials.md', 'local/production-api-keys.md', 'Look/local/AwsCredentials.md', 'Look/local/SSHKeys.md', 'local/service-account.md', 'local/prod.env.md', 'local/accounts-2026.md']
  for (const [f, text] of Object.entries(held)) write(here.replace('.jsonl', `/${f}`), text)
  for (const f of named) write(here.replace('.jsonl', `/${f}`), 'secret')
  write(path.join(homes.host, '.omp/agent/blobs', keyed), KEY)
  write(path.join(homes.host, '.omp/agent/blobs', `${image}.key`), 'secret')
  for (const f of ['local/service-account.json', 'service-account.json', 'local/api-keys.md', 'rows.jsonl', 'rows.json', 'Other/1.bash.log', '.a.jsonl.lock.os', 'settings.json', 'local/accounts.json', 'local/id_rsa', 'local/.env']) write(here.replace('.jsonl', `/${f}`), 'secret')
  write(path.join(homes.host, '.omp/agent/blobs', image), 'png')
  write(path.join(homes.host, '.omp/agent/blobs', `${image}.png`), 'png')
  write(path.join(homes.host, '.omp/agent/agent.db'), 'logins')
  ready = ready.replace('end', 'agent:omp ok\nend')
  await store.saveTask({ ...await task(), prefs: { agent: 'omp', model: 'anthropic/x' } })
  await store.saveRun({ ...(await store.runs())[0]!, program: 'omp', agent: undefined, model: 'anthropic/x', session: here })
  startFails = true
  await move()
  expect((await task()).move?.failed).toContain('starting its agent')
  expect([fs.existsSync(there), fs.existsSync(there.replace('.jsonl', ''))]).toEqual([false, false])
  expect(terms.t2!.line).toContain(here)
  startFails = false
  await move()
  expect(await log()).toContain('it goes on there in its conversation')
  for (const f of [...Object.keys(held), ...named, 'local/service-account.json', `blobs/${keyed}`, `blobs/${image}.key`]) expect(await log()).toContain(f)
  expect(terms['machine-b/t3']!.line).toContain(there)
  expect((await store.runs()).find(r => r.terminal === 'machine-b/t3')).toMatchObject({ session: there, machine: 'b' })
  expect(lines(there)).toEqual([{ type: 'title', title: 'x' }, { ...head, cwd: wt(homes.b), additionalDirectories: [context.replace(homes.host, homes.b), '/srv/x'] }, said])
  expect(fs.readFileSync(there.replace('.jsonl', '/local/plan.md'), 'utf8')).toBe('plan')
  expect((fs.readdirSync(there.replace('.jsonl', ''), { recursive: true }) as string[]).filter(f => path.extname(f) || f.includes('blobs/')).sort()).toEqual(own)
  expect(fs.readdirSync(path.join(homes.b, '.omp/agent')).sort()).toEqual(['blobs', 'sessions'])
  expect(fs.readdirSync(path.join(homes.b, '.omp/agent/blobs')).sort()).toEqual([image, `${image}.png`])
})

it('a note about a subject is no key: only a name that says it holds one stays', () => {
  const go = (name: string) => carried('omp', `local/${name}.md`)
  expect(['auth-plan', 'accounts-page-plan', 'monkey', 'server-side', 'NATIVE-BLOOM-4E', 'environment'].filter(n => !go(n))).toEqual([])
  expect(['deploy-key', 'my_secrets', 'github-pat', 'id_rsa', 'clientSecret', 'APIKeys', 'db-passwords-old', 'login', 'aws.config-backup-2'].filter(go)).toEqual([])
})

it.each([['Darwin', 'perl'], ['Linux', 'grep']] as const)('keys and logins found by what a file holds, on %s with %s', (system, tool) => {
  const bin = path.join(root, 'bin'), at = (f: string) => path.join(root, 'some files', f)
  fs.mkdirSync(bin)
  for (const t of tool === 'perl' ? ['perl'] : ['grep', 'tr', 'xargs']) fs.symlinkSync(execFileSync('sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).trim(), path.join(bin, t))
  fs.writeFileSync(path.join(bin, 'uname'), `#!/bin/sh\necho ${system}\n`, { mode: 0o755 })
  const holds = { 'a.log': KEY, 'b.md': LOGINS.env!, 'c.jsonl': LOGINS.json!, 'd.txt': LOGINS.token! }
  const not = { 'e.md': 'the token and the password of task-a-very-long-name-indeed', 'f.ts': 'const apiKey = process.env.API_KEY, password: string', 'g.log': 'API_KEY=<yours>' }
  for (const [f, text] of Object.entries({ ...holds, ...not })) write(at(f), text)
  const r = spawnSync('/bin/sh', ['-c', PRIVATE_FILES_SCRIPT, 'sh', PRIVATE_TEXT], { env: { PATH: bin }, encoding: 'utf8', input: Object.keys({ ...not, ...holds }).map(f => `${at(f)}\n`).join('') })
  expect([r.status, r.stdout.trim().split('\n').sort()]).toEqual([0, Object.keys(holds).map(at)])
})

it('a folder that only starts like the worktree is another one', () => {
  const at = (cwd: string) => JSON.parse(movedLine(JSON.stringify({ cwd }), [['/h/w/A-1', '/m/w/A-1']])).cwd
  expect([at('/h/w/A-1'), at('/h/w/A-1/x'), at('/h/w/A-12')]).toEqual(['/m/w/A-1', '/m/w/A-1/x', '/h/w/A-12'])
})

describe('wherdr pm task move', () => {
  let token = ''
  const cli = (to: string) => runCommand(deps(), token, { argv: ['task', 'move', ID, '--to', to, '--reason', 'the host goes offline'] }) as Promise<{ moving: string, conversation: string }>
  const turn = async (kind: 'user' | 'wake', on = false) => store.saveCoordinator({ ...(await store.coordinator('CO'))!, autopilot: { ...DEFAULT_AUTOPILOT, on }, turn: { kind, at: Date.now() } })
  const moved = () => expect.poll(async () => !!(await task()).move && !(await task()).move!.failed).toBe(false)
  beforeEach(async () => { token = await issueToken(store, 'CO') })

  it('in a turn of the user: the same move, logged with who and why; the answer says a new agent reads a note', async () => {
    await turn('user')
    const r = await cli('Machine-B')
    expect(r.moving).toContain('Moving to machine-b')
    expect(r.conversation).toMatch(/stays on host \(its session file is gone\).*handover note/)
    await moved()
    expect(await task()).toMatchObject({ state: 'working', machine: 'b' })
    expect(await log()).toContain('coordinator CO: asked to move it from host to machine-b: the host goes offline')
    expect(await log()).toContain('coordinator CO: moved it from host to machine-b (the host goes offline)')
    expect((await task()).moves).toBeUndefined()
  })

  it('a machine not allowed, or not ready: refused, its agent untouched', async () => {
    await turn('user')
    await expect(cli('elsewhere')).rejects.toThrow('No machine named elsewhere')
    ready = 'clone missing'
    await expect(cli('machine-b')).rejects.toThrow('not ready')
    expect(live()).toEqual(['t1'])
  })

  it('in a wake: only with the autopilot on, twice per step, the user\'s own move still free', async () => {
    await talks()
    await turn('wake')
    await expect(cli('machine-b')).rejects.toThrow('only with the autopilot on')
    expect(live()).toEqual(['t1'])
    await turn('wake', true)
    await cli('machine-b')
    await moved()
    await cli('host')
    await moved()
    expect((await task()).moves?.n).toBe(2)
    await expect(cli('machine-b')).rejects.toThrow('Already moved 2 times in this step')
    await turn('user', true)
    await cli('machine-b')
    await moved()
    expect((await task()).machine).toBe('b')
  })

  it('in a wake, never a task that waits for the user, on a permission or stopped', async () => {
    await turn('wake', true)
    status = 'blocked'
    await expect(cli('machine-b')).rejects.toThrow('waits for the user')
    status = undefined
    await store.saveTask({ ...await task(), state: 'waiting', waiting: 'Which one?', waitKind: 'question' })
    await expect(cli('machine-b')).rejects.toThrow('waits for you')
    await store.saveTask({ ...await task(), state: 'working', waiting: undefined, waitKind: undefined })
    await stopTask(deps(), ID, { who: 'user' }, 'later', 'user')
    await expect(cli('machine-b')).rejects.toThrow('is stopped')
    expect((await task()).move).toBeUndefined()
  })

  it('in a wake, never a task with an approval open, or whose agent began to wait during the checks', async () => {
    await talks()
    await turn('wake', true)
    const t = await task()
    await store.saveTask({ ...t, needsHuman: { kind: 'login', at: 1, pushed: 0, step: t.step!.at } })
    await expect(cli('machine-b')).rejects.toThrow('waits for the user')
    await store.saveTask({ ...t, needsHuman: undefined })
    meet['machine.exec'] = (p) => { if (String((p.argv as string[])[2]).includes('wherdr-ready-check')) status = 'blocked' }
    await expect(cli('machine-b')).rejects.toThrow('waits for the user')
    expect((await task()).move).toBeUndefined()
    expect(live()).toEqual(['t1'])
  })

  it('in a wake, never a worker whose conversation stays', async () => {
    await turn('wake', true)
    await expect(cli('machine-b')).rejects.toThrow('without its conversation')
    ready = ready.replace('end', 'agent:codex ok\nend')
    await store.saveTask({ ...await task(), prefs: { agent: 'codex', model: 'gpt-x' } })
    await store.saveRun({ ...(await store.runs())[0]!, program: 'codex', agent: undefined, model: 'gpt-x' })
    await expect(cli('machine-b')).rejects.toThrow('codex cannot take its conversation up')
    expect(live()).toEqual(['t1'])
  })
})

const hook = (dir: string, name: string) => fs.writeFileSync(path.join(dir, name), '#!/bin/sh\necho "no thanks" >&2\nexit 1\n', { mode: 0o755 })
it.each([
  ['stopping its agent', () => { killFails = true }],
  ['committing its work', () => hook(path.join(homes.host, 'src/.git/hooks'), 'pre-commit')],
  ['pushing its branch', () => hook(path.join(root, 'origin.git/hooks'), 'pre-receive')],
  ['making its worktree', () => { git(path.join(homes.b, 'src'), 'remote', 'set-url', 'origin', path.join(root, 'gone.git')) }],
  ['starting its agent', () => { startFails = true }],
] as const)('fails at %s: goes on at the source in its conversation, one agent, nothing lost', async (step, breaks) => {
  breaks()
  await move()
  const t = await task()
  expect(t).toMatchObject({ state: 'working', machine: '', move: { failed: expect.stringContaining(step) } })
  expect(t.parked).toBeUndefined()
  expect(await log()).toContain(`engine: could not move to machine-b, at ${step}`)
  expect(fs.existsSync(wt(homes.b))).toBe(false)
  expect(fs.readFileSync(path.join(hostTree, 'a.txt'), 'utf8')).toBe('two\n')
  const first = (await store.runs()).find(r => r.terminal === 't1')!
  if (step === 'stopping its agent') {
    expect(live()).toEqual(['t1'])
    expect(first.state).toBe('running')
  } else {
    expect(live()).toEqual(['t2'])
    expect(terms.t2!.line).toContain(`--resume' '${first.session}'`)
    expect(terms.t2!.line).toContain('it goes on here, where you left it')
  }
  // Pushed, the commit stays; else its changes are uncommitted again.
  const pushed = step === 'making its worktree' || step === 'starting its agent'
  expect(git(hostTree, 'status', '--porcelain')).toBe(pushed ? '' : 'M a.txt\n?? new.txt')
  expect((await board(store, machines)).cards[0]!.move).toMatchObject({ from: 'host', to: [{ key: 'b' }], failed: expect.stringContaining(step) })
})

it.each([
  ['a machine that is not ready', () => { ready = 'clone missing' }, /not ready/],
  ['no remote', () => { git(hostTree, 'remote', 'remove', 'origin') }, /no origin/],
  ['a push the remote cannot take', () => { git(hostTree, 'config', 'remote.origin.pushurl', path.join(root, 'gone.git')) }, /would be refused/],
  ['a protected branch', () => { git(path.join(root, 'origin.git'), 'branch', hostBranch(), 'main'); git(path.join(root, 'origin.git'), 'symbolic-ref', 'HEAD', `refs/heads/${hostBranch()}`) }, /protected branch/],
  ['a merge under way', () => { fs.writeFileSync(git(hostTree, 'rev-parse', '--absolute-git-dir') + '/MERGE_HEAD', '') }, /merge is under way/],
  ['its machine offline', () => { machines[1]!.status = 'offline' }, /unreachable/],
] as const)('refused for %s: its agent and its work untouched', async (_what, breaks, why) => {
  try {
    breaks()
    await expect(moveTask(deps(), ID, 'b')).rejects.toThrow(why)
  } finally { machines[1]!.status = 'online' }
  expect(live()).toEqual(['t1'])
  expect(git(hostTree, 'status', '--porcelain')).toBe('M a.txt\n?? new.txt')
  expect((await task()).move).toBeUndefined()
  await move('b').catch(() => {}) // the refusal released its hold
})
const hostBranch = () => git(hostTree, 'symbolic-ref', '--short', 'HEAD')

it('beside an attempt on a machine too small for two: a coordinator\'s move comes back, and waits there for one too; the user\'s goes', async () => {
  await store.addTask({ project: 'CO', title: 'Other', type: 'simple' })
  await store.updateTask('CO-2', t => ({ ...t, state: 'working', step: (t.step ?? { at: 1, started: true, rounds: {}, proofs: {}, since: 1 }) as typeof t.step, attempts: { from: 'x', at: 1, by: 'user', list: [{ key: 'a', state: 'working', run: 'other-b' }, { key: 'b', state: 'working', run: 'other-' }] } }))
  const attempt = (machine: string, variant: 'a' | 'b') => ({ id: `other-${machine}`, task: 'CO-2', role: 'worker' as const, program: 'claude', model: 'opus', machine, worktree: '/x', branch: 'x', instructions: '/x/i.md', attempt: 1, state: 'running' as const, startedAt: 1, variant })
  for (const run of [attempt('b', 'a'), attempt('', 'b')]) await store.saveRun(run)
  memory = `MemTotal: ${2 * 1024 * 1024} kB\nMemAvailable: ${2 * 1024 * 1024} kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n`
  forgetMemory(''); forgetMemory('b')
  await (await moveTask(deps(), ID, 'b', { by: 'coordinator CO', why: 'x' })).done
  expect([live(), (await task()).move?.waits]).toEqual([[], 'Waits for room: an attempt at another task took its place'])
  await recoverMoves(deps())
  expect(live()).toEqual([])
  await store.saveRun({ ...attempt('', 'b'), state: 'ended', endedBy: 'released' })
  await recoverMoves(deps())
  expect([live(), (await task()).machine, (await task()).state]).toEqual([['t2'], '', 'working'])
  await move()
  expect([live(), (await task()).machine]).toEqual([['machine-b/t3'], 'b'])
})

it('refused where it already is, on a machine not allowed, and while it waits for the user', async () => {
  await expect(moveTask(deps(), ID, '')).rejects.toThrow('already there')
  await expect(moveTask(deps(), ID, 'c')).rejects.toThrow('not allowed')
  await store.saveTask({ ...await task(), state: 'waiting', waiting: 'Which one?', waitKind: 'question' })
  await expect(moveTask(deps(), ID, 'b')).rejects.toThrow('waits for you')
  expect((await board(store, machines)).cards[0]!.move?.refused).toContain('waits for you')
})

it('a public project\'s work that looks private is never pushed', async () => {
  await store.setVisibility('CO', { value: 'public', at: 1, by: 'user' })
  fs.writeFileSync(path.join(hostTree, 'new.txt'), `key ghp_${'a'.repeat(36)}\n`)
  await move()
  expect((await task()).move?.failed).toContain('token in new.txt')
  expect(git(path.join(root, 'origin.git'), 'branch', '--list')).toBe('* main')
  expect(git(hostTree, 'status', '--porcelain')).toContain('?? new.txt')
})

it.each([
  ['in an earlier commit, removed since', () => {
    fs.writeFileSync(path.join(hostTree, 'old.txt'), `ghp_${'a'.repeat(36)}\n`)
    git(hostTree, 'add', 'old.txt'); git(hostTree, 'commit', '-q', '-m', 'one'); git(hostTree, 'rm', '-q', 'old.txt'); git(hostTree, 'commit', '-q', '-m', 'two')
  }, 'token in old.txt'],
  ['in a commit\'s message', () => { git(hostTree, 'commit', '-q', '--allow-empty', '-m', 'x', '-m', `see ghp_${'a'.repeat(36)}`) }, 'token in a commit message'],
  ['after 4 MB of changes', () => { fs.writeFileSync(path.join(hostTree, 'zz.txt'), `${'x'.repeat(5_000_000)}\nghp_${'a'.repeat(36)}\n`) }, 'token in zz.txt'],
  ['on a line that looks like a header', () => { fs.writeFileSync(path.join(hostTree, 'zz.txt'), `++ ghp_${'a'.repeat(36)}\n`) }, 'token in zz.txt'],
  ['of an address, on a line of a message that looks like a header', () => { git(hostTree, 'commit', '-q', '--allow-empty', '-m', 'x', '-m', '++ jane.roe@corp.io') }, 'e-mail address in a commit message'],
  ['in a binary file', () => { fs.writeFileSync(path.join(hostTree, 'z.bin'), Buffer.concat([Buffer.from([0, 1, 255]), Buffer.from(` ghp_${'a'.repeat(36)} `)])) }, 'token in z.bin'],
  ['too large to check', () => { fs.writeFileSync(path.join(hostTree, 'zz.txt'), 'x'.repeat(61_000_000)) }, 'too large to be checked'],
] as const)('a public project: a token %s is never pushed', async (_what, leak, why) => {
  await store.setVisibility('CO', { value: 'public', at: 1, by: 'user' })
  leak()
  await move()
  expect((await task()).move?.failed).toContain(why)
  expect(git(path.join(root, 'origin.git'), 'branch', '--list')).toBe('* main')
  expect(live()).toEqual(['t2'])
})

it('a second worker beside it as it moves: when that fails, still the one that moved goes on', async () => {
  const own = (await store.runs())[0]!
  await store.saveRun({ ...own, id: 'second', startedAt: own.startedAt + 1, session: undefined, terminal: 't9' })
  terms.t9 = { state: 'running', line: '', labels: { ...terms.t1!.labels, 'wherdr.run': 'second' } }
  startFails = true
  await move()
  expect((await store.runs()).find(r => r.id === 'second')).toMatchObject({ state: 'ended', spare: true })
  expect(terms[live()[0]!]!.line).toContain(`'--resume' '${own.session}'`)
  expect(live()).toHaveLength(1)
})

it('a stopped task starts there; when that fails it stays stopped here', async () => {
  await stopTask(deps(), ID, { who: 'user' }, 'later', 'user')
  startFails = true
  await move()
  expect(await task()).toMatchObject({ state: 'waiting', machine: '', stopped: { why: 'later' }, move: { failed: expect.any(String) } })
  expect(live()).toEqual([])
  startFails = false
  await move()
  expect(await task()).toMatchObject({ state: 'working', machine: 'b' })
  expect((await task()).stopped).toBeUndefined()
  expect(live()).toEqual(['machine-b/t2'])
})

it('while it moves, nothing else starts, stops or moves it', async () => {
  const { promise, resolve: go } = Promise.withResolvers<void>()
  hold = promise
  const { promise: reached, resolve } = Promise.withResolvers<void>()
  slowKill = resolve
  const { done } = await moveTask(deps(), ID, 'b')
  await reached
  await expect(startTask(deps(), ID, { revive: true })).rejects.toThrow('is moving to machine-b')
  await expect(stopTask(deps(), ID, { who: 'user' }, '', 'user')).rejects.toThrow('is moving to machine-b')
  await expect(moveTask(deps(), ID, 'b')).rejects.toThrow('already moving')
  let why = ''
  expect(await reviveWorker(deps(), ID, 'needed', undefined, (h) => { why = h })).toBeUndefined()
  expect(why).toBe('Moving to machine-b')
  const card = (await board(store, machines)).cards[0]!
  expect(card).toMatchObject({ held: 'Moving to machine-b', move: { refused: expect.stringContaining('is moving') } })
  expect(card.yourTurn).toBeUndefined()
  go()
  await done
  expect(live()).toEqual(['machine-b/t2'])
})

it('cut by a restart: back to the source, or ended there when its agent runs there', async () => {
  const r = (await store.runs())[0]!
  const m = { to: 'b', toLabel: 'machine-b', from: '', fromLabel: 'host', by: 'user', at: Date.now(), run: r.id }
  terms.t1!.state = 'finished'
  await store.saveRun({ ...r, state: 'ended', endedBy: 'stopped' })
  await store.saveTask({ ...await task(), move: m, parked: { on: 'machine-b', need: '', at: m.at, before: [] } })
  await recoverMoves(deps())
  expect(live()).toEqual(['t2'])
  expect(await task()).toMatchObject({ state: 'working', machine: '', move: { failed: 'wherdr restarted during the move' } })
  const at = Date.now()
  terms['machine-b/t9'] = { state: 'running', line: '', labels: { 'wherdr.run': 'there' } }
  await store.saveRun({ ...r, id: 'there', machine: 'b', terminal: 'machine-b/t9', state: 'running', startedAt: at + 1 })
  await store.saveTask({ ...await task(), machine: 'b', run: 'there', move: { ...m, at } })
  await recoverMoves(deps())
  expect((await task()).move).toBeUndefined()
  expect(await task()).toMatchObject({ machine: 'b', run: 'there' })
})

const settled = async () => { await recoverMoves(deps()); return task() }

it('stopped, its agent still alive: ended for certain before anything else, else it does not move', async () => {
  killFails = true
  await stopTask(deps(), ID, { who: 'user' }, 'later', 'user')
  expect(live()).toEqual(['t1'])
  await move()
  expect((await task()).move?.failed).toContain('stopping its agent')
  expect(live()).toEqual(['t1'])
  expect(git(hostTree, 'status', '--porcelain')).toContain('?? new.txt')
  killFails = false
  await stopTask(deps(), ID, { who: 'user' }, 'later', 'user').catch(() => {})
  await move()
  expect(live()).toEqual(['machine-b/t2'])
})

it('a failed write once its agent runs there never starts the source beside it', async () => {
  const real = store.updateTask
  let failures = 0
  store.updateTask = ((id, change, log) => (log?.text.startsWith('moved it from') && failures++ < 4 ? Promise.reject(new Error('disk full')) : real(id, change, log))) as typeof real
  await move()
  expect(live()).toEqual(['machine-b/t2'])
  expect((await task()).move).toBeDefined()
  await settled()
  expect(live()).toEqual(['machine-b/t2'])
  expect((await settled()).move).toBeUndefined()
  expect(await task()).toMatchObject({ machine: 'b', state: 'working' })
}, 15_000)

it('a start there never confirmed: moving until its terminal is found by its label, or known not to be', async () => {
  const lost = () => { throw new CoreError('timeout', 'timeout') }
  meet['terminal.run'] = (p) => { if (p.on) lost() }
  await move()
  expect(live()).toEqual([])
  expect((await task()).move?.waits).toContain('not known yet')
  expect(await log()).not.toContain('moved it from')
  // None after a minute: back.
  const r = (await store.runs()).find(r => r.machine === 'b')!
  const aged = (id: string, at: number) => store.saveRun({ ...r, id, startedAt: at })
  const t = await task(), at = Date.now() - 200_000
  await store.saveTask({ ...t, move: { ...t.move!, at }, parked: { ...t.parked!, at } })
  await aged(r.id, Date.now() - 100_000)
  expect(await settled()).toMatchObject({ machine: '', state: 'working', move: { failed: expect.stringContaining('starting its agent') } })
  expect(live()).toEqual(['t2'])
  // The same, but its terminal was made: found, and the move ends there.
  meet['terminal.run'] = (p) => { if (p.on) { terms['machine-b/t9'] = { state: 'running', line: '', labels: p.labels as Record<string, string> }; lost() } }
  await move()
  expect(await task()).toMatchObject({ machine: 'b', state: 'working' })
  expect((await task()).move).toBeUndefined()
  expect((await store.runs()).find(r => r.terminal === 'machine-b/t9')?.state).toBe('running')
}, 20_000)

it('its end at the source not confirmed: looked at again, then its conversation is taken up, never called alive', async () => {
  let asked = 0
  // The kill went through; the answers after it are lost for a while.
  meet['terminal.get'] = (p) => { if (p.terminal === 't1' && terms.t1!.state === 'finished' && asked++ < 8) throw new CoreError('timeout', 'timeout') }
  await move()
  expect(live()).toEqual([])
  expect((await task()).move).toMatchObject({ back: expect.stringContaining('could not be ended'), waits: expect.any(String) })
  expect(await log()).not.toContain('its agent goes on')
  expect((await settled()).move?.failed).toContain('stopping its agent')
  expect(live()).toEqual(['t2'])
}, 20_000)

it('the source gone during the push: the failed step kept, the task back once it is there again', async () => {
  await move()
  const push = (p: Record<string, unknown>) => { if (p.on && String((p.argv as string[])[2]).includes('git push was refused')) { machines[1]!.status = 'offline'; throw new CoreError('disconnected', 'gone') } }
  meet['machine.exec'] = push
  try {
    fs.writeFileSync(path.join(wt(homes.b), 'b.txt'), 'from b\n')
    await move('')
    expect((await task()).move).toMatchObject({ back: expect.stringContaining('pushing its branch'), waits: expect.stringContaining('unreachable') })
    expect(await log()).toContain('could not move to host, at pushing its branch')
    const said = (await task()).log!.length
    expect((await settled()).log).toHaveLength(said)
    expect(live()).toEqual([])
  } finally { machines[1]!.status = 'online' }
  expect(await settled()).toMatchObject({ machine: 'b', state: 'working', move: { failed: expect.stringContaining('pushing its branch') } })
  expect(live()).toEqual(['machine-b/t3'])
  expect(git(wt(homes.b), 'status', '--porcelain')).toBe('?? b.txt')
}, 20_000)

it('an agent that changed branch as it ended: nothing committed nor pushed', async () => {
  const branch = hostBranch(), head = git(hostTree, 'rev-parse', 'HEAD')
  slowKill = () => { slowKill = undefined; git(hostTree, 'switch', '-q', '-c', 'elsewhere') }
  await move()
  expect((await task()).move?.failed).toContain(`is on elsewhere, not on the task's branch ${branch}`)
  expect(git(hostTree, 'rev-parse', 'elsewhere')).toBe(head)
  expect(git(path.join(root, 'origin.git'), 'branch', '--list')).toBe('* main')
})

it('an idle worktree there with a commit of its own: refused, never started on it', async () => {
  await move()
  git(hostTree, 'commit', '-q', '--allow-empty', '-m', 'extra')
  await move('')
  expect((await task()).move?.failed).toContain('commits of its own')
  expect(live()).toEqual(['machine-b/t3'])
})

it('a conversation refused there: back to the source in it, no new agent there', async () => {
  await talks()
  const { session } = (await store.runs())[0]!
  exits.add('machine-b/t2')
  await move()
  expect((await task()).move?.failed).toContain('stopped right after starting')
  expect(Object.keys(terms)).toEqual(['t1', 'machine-b/t2', 't3'])
  expect(terms.t3!.line).toContain(`--resume' '${session}'`)
  expect(await task()).toMatchObject({ machine: '', state: 'working' })
})

it('Claude after /clear: the conversation it is in goes across, not the one it was launched with', async () => {
  const r = (await store.runs())[0]!, now = '11111111-2222-3333-4444-555555555555'
  await talks()
  write(conversationFile('claude', homes.host, hostTree, now), `${JSON.stringify({ cwd: hostTree })}\n`)
  nowIn(terms.t1!, now) // what a real /clear does
  await move()
  expect(terms['machine-b/t2']!.line).toContain(`--resume' '${now}'`)
  expect((await store.runs()).find(x => x.id === r.id)!.session).toBe(now)
  expect(fs.existsSync(conversationFile('claude', homes.b, wt(homes.b), now))).toBe(true)
})

it('a file changed inside a submodule: refused before its agent stops', async () => {
  const lib = path.join(root, 'lib')
  git(root, 'init', '-q', '-b', 'main', lib)
  write(path.join(lib, 'l.txt'), 'l\n')
  git(lib, 'add', '.'); git(lib, 'commit', '-q', '-m', 'lib')
  git(hostTree, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'sub')
  git(hostTree, 'add', '-A'); git(hostTree, 'commit', '-q', '-m', 'sub')
  write(path.join(hostTree, 'sub/l.txt'), 'changed\n')
  await expect(moveTask(deps(), ID, 'b')).rejects.toThrow('inside the submodule sub')
  expect(live()).toEqual(['t1'])
  // Changed as its agent ended: back, nothing pushed.
  git(path.join(hostTree, 'sub'), 'checkout', '-q', '.')
  slowKill = () => write(path.join(hostTree, 'sub/l.txt'), 'late\n')
  await move()
  expect((await task()).move?.failed).toContain('inside the submodule sub')
  expect(git(path.join(root, 'origin.git'), 'branch', '--list')).toBe('* main')
})

it('a conversation too large, or gone though the user was told it goes across: refused, its agent untouched', async () => {
  await expect(moveTask(deps(), ID, 'b', { by: 'user', talk: true })).rejects.toMatchObject({ code: 'conversation_stays', message: expect.stringContaining('its session file is gone') })
  await talks()
  fs.truncateSync(conversationFile('claude', homes.host, hostTree, (await store.runs())[0]!.session!), 400_000_001)
  await expect(moveTask(deps(), ID, 'b')).rejects.toThrow('larger than 400 MB')
  expect(live()).toEqual(['t1'])
  expect((await task()).move).toBeUndefined()
})

it('its machine no longer allowed: the one left is still offered', async () => {
  await move()
  await store.updateProject('CO', { machines: [] })
  const b = await board(store, machines)
  expect(b.cards[0]!.move).toMatchObject({ from: 'machine-b', to: [{ key: '' }] })
  await move('')
  expect((await task()).machine).toBe('')
})

it('every ignored path is in the log, the message showing the first ones', async () => {
  fs.appendFileSync(path.join(hostTree, '.gitignore'), '*.ign\n')
  for (let i = 0; i < 201; i++) fs.writeFileSync(path.join(hostTree, `f${i}.ign`), '')
  await move()
  const said = await log()
  expect(said).toContain('and 182 more')
  for (let i = 0; i < 201; i++) expect(said).toMatch(new RegExp(`\\bf${i}\\.ign\\b`))
})

it('Claude after /clear then stopped: that conversation; one it does not say: never the older one', async () => {
  const now = '11111111-2222-3333-4444-555555555555'
  await talks()
  write(conversationFile('claude', homes.host, hostTree, now), `${JSON.stringify({ cwd: hostTree })}\n`)
  nowIn(terms.t1!, now)
  await stopTask(deps(), ID, { who: 'user' }, 'later', 'user')
  await move()
  expect(terms['machine-b/t2']!.line).toContain(`--resume' '${now}'`)
  fs.rmSync(record(terms['machine-b/t2']!))
  await expect(moveTask(deps(), ID, '', { by: 'user', talk: true })).rejects.toMatchObject({ code: 'conversation_stays', message: expect.stringContaining('not known for certain') })
  await move('')
  expect(await log()).toContain('which conversation it was in is not known for certain')
  expect(terms.t3!.line).not.toContain('--resume')
})

it('a public remote set since: what only the former one had is checked too', async () => {
  await store.setVisibility('CO', { value: 'public', at: 1, by: 'user' })
  fs.writeFileSync(path.join(hostTree, 'old.txt'), `ghp_${'a'.repeat(36)}\n`)
  git(hostTree, 'add', 'old.txt'); git(hostTree, 'commit', '-q', '-m', 'one')
  git(hostTree, 'push', '-q', 'origin', 'HEAD:topic')
  const now = path.join(root, 'public.git'), temp = path.join(root, 'tmp')
  fs.mkdirSync(temp)
  meet['machine.exec'] = (p) => { const argv = p.argv as string[]; argv[2] = `export TMPDIR='${temp}'\n${argv[2]}` }
  git(root, 'clone', '-q', '--bare', '--single-branch', '-b', 'main', path.join(root, 'origin.git'), now)
  for (const home of [homes.host, homes.b]) git(path.join(home, 'src'), 'remote', 'set-url', 'origin', now)
  ready = ready.replace('ORIGIN', now)
  await move()
  expect((await task()).move?.failed).toContain('token in old.txt')
  expect(git(now, 'branch', '--list')).toBe('* main')
  expect(fs.readdirSync(temp)).toEqual([])
})

it('a public remote ahead of the clone: only the task\'s commits are checked', async () => {
  const other = path.join(root, 'other')
  git(root, 'clone', '-q', path.join(root, 'origin.git'), other)
  fs.writeFileSync(path.join(other, 'old.txt'), `ghp_${'a'.repeat(36)}\n`)
  git(other, 'add', '.'); git(other, 'commit', '-q', '-m', 'published'); git(other, 'push', '-q', 'origin', 'HEAD:main')
  git(hostTree, 'fetch', '-q', 'origin'); git(hostTree, 'merge', '-q', 'origin/main')
  git(other, 'commit', '-q', '--allow-empty', '-m', 'later'); git(other, 'push', '-q', 'origin', 'HEAD:main')
  await store.setVisibility('CO', { value: 'public', at: 1, by: 'user' })
  await move()
  expect(await task()).toMatchObject({ machine: 'b', state: 'working' })
})

const lostAnswer = () => { throw new CoreError('timeout', 'timeout') }
// Every start of the task (and its move) taken back by 200 s: past the minute a start may still show up in.
const later = async () => {
  for (const r of await store.runs()) await store.saveRun({ ...r, startedAt: r.startedAt - 200_000 })
  await store.updateTask(ID, t => ({ ...t, ...(t.move ? { move: { ...t.move, at: t.move.at - 200_000 }, ...(t.parked ? { parked: { ...t.parked, at: t.move.at - 200_000 } } : {}) } : {}) }))
}

it('stopped while its start was not confirmed: it does not move until that start is known', async () => {
  await stopTask(deps(), ID, { who: 'user' }, 'x', 'user')
  let made: Record<string, string> = {}
  meet['terminal.run'] = (p) => { made = p.labels as typeof made; lostAnswer() }
  await resumeTask(deps(), ID, 'continue', { who: 'user' }, 'user')
  await stopTask(deps(), ID, { who: 'user' }, 'x', 'user')
  await expect(moveTask(deps(), ID, 'b')).rejects.toThrow('not known yet')
  meet = {}
  terms.t9 = { state: 'running', line: '', labels: made } // it arrives after all
  await move()
  expect(live()).toEqual([expect.stringMatching(/^machine-b/)])
}, 20_000)

it('the target missing from herdr-core\'s list: nothing starts at the source until it is back', async () => {
  meet['terminal.run'] = (p) => { if (p.on) { terms['machine-b/t9'] = { state: 'running', on: 'machine-b', line: '', labels: p.labels as Record<string, string> }; unlisted = true; lostAnswer() } }
  await move()
  await later()
  expect((await settled()).move?.waits).toContain('not known yet')
  expect(live()).toEqual(['machine-b/t9'])
  unlisted = false
  expect(await settled()).toMatchObject({ machine: 'b', state: 'working' })
  expect(live()).toEqual(['machine-b/t9'])
}, 20_000)

it('back on a remote source, its start taken for lost by a restart: found again, no second one', async () => {
  await move()
  ready = 'clone ok ORIGIN\npush ok\nagent:claude ok\ndisk ok 9999999\nend'
  meet['terminal.run'] = (p) => {
    if (!p.on) throw new CoreError('spawn_failed', 'no shell')
    terms['machine-b/t9'] = { state: 'running', on: 'machine-b', line: '', labels: p.labels as Record<string, string> }
    unlisted = true
    lostAnswer()
  }
  await move('')
  expect((await task()).move).toMatchObject({ back: expect.stringContaining('starting its agent'), waits: expect.any(String) })
  await store.saveRun({ ...(await store.runs()).find(r => r.id === terms['machine-b/t9']!.labels['wherdr.run'])!, state: 'ended', endedBy: 'lost' })
  await later()
  expect((await settled()).move?.failed).toBeUndefined()
  unlisted = false
  expect(await settled()).toMatchObject({ machine: 'b', state: 'working', move: { failed: expect.any(String) } })
  expect(live()).toEqual(['machine-b/t9'])
}, 30_000)

it('a shell that herdr-core kept over a restart is no arrival: back once it stays one', async () => {
  meet['terminal.run'] = (p) => { if (p.on) { terms['machine-b/t9'] = { state: 'running', on: 'machine-b', line: '', labels: p.labels as Record<string, string>, reason: 'stopped_by_restart', foreground: { argv: ['sh'] } }; lostAnswer() } }
  await move()
  expect((await task()).move?.waits).toContain('only a shell')
  expect(await log()).not.toContain('moved it from')
  expect(await settled()).toMatchObject({ machine: '', state: 'working', move: { failed: expect.stringContaining('only a shell') } })
  expect(live()).toEqual(['t3'])
}, 20_000)

it('the source gone, or its answer lost, as its agent starts again: still going back, then one agent', async () => {
  await move()
  meet['terminal.run'] = (p) => { if (!p.on) throw new CoreError('spawn_failed', 'no shell') }
  meet['machine.exec'] = (p) => { if (String((p.argv as string[])[2]).includes('echo undone')) setTimeout(() => { machines[1]!.status = 'offline' }) }
  try {
    await move('')
    expect(await task()).toMatchObject({ state: 'working', move: { waits: expect.any(String) } })
    expect((await task()).move?.failed).toBeUndefined()
    expect(live()).toEqual([])
  } finally { machines[1]!.status = 'online' }
  meet = { 'terminal.run': lostAnswer }
  expect((await settled()).move?.waits).toContain('not known yet')
  expect(await log()).not.toContain('goes on on machine-b')
  meet = {}
  expect((await settled()).move?.failed).toBeUndefined() // it may still show up
  await later()
  expect(await settled()).toMatchObject({ machine: 'b', state: 'working', move: { failed: expect.any(String) } })
  expect(live()).toHaveLength(1)
}, 40_000)

it('an earlier move\'s WIP that another branch points at is never undone', async () => {
  await move()
  await move('')
  const wip = git(hostTree, 'rev-parse', 'HEAD')
  git(hostTree, 'branch', 'elsewhere')
  git(hostTree, 'commit', '-q', '--allow-empty', '-m', 'more')
  git(hostTree, 'push', '-q', 'origin', `HEAD:${hostBranch()}`)
  slowKill = () => { slowKill = undefined; git(hostTree, 'switch', '-q', 'elsewhere') }
  await move()
  expect((await task()).move?.failed).toContain('is on elsewhere')
  expect(git(hostTree, 'rev-parse', 'elsewhere')).toBe(wip)
})

it('a wake: an approval asked, or a conversation no longer known, during the checks: its agent stays', async () => {
  await talks()
  const wake = { by: 'coordinator CO', wake: { autopilot: { ...DEFAULT_AUTOPILOT, on: true } } }
  const labels = terms.t1!.labels
  meet['machine.exec'] = (p) => { if (String((p.argv as string[])[2]).includes('wherdr-ready-check')) terms.t1!.labels = { ...labels, 'wherdr.report': 'needs-human: approval' } }
  await expect(moveTask(deps(), ID, 'b', wake)).rejects.toThrow('waits for the user')
  terms.t1!.labels = { ...labels, 'wherdr.report': 'needs-human: clear' }
  // Known until the move is marked, no more at the last look.
  meet['machine.exec'] = () => { if (fs.existsSync(record(terms.t1!)) && moving) fs.rmSync(record(terms.t1!)) }
  let moving = false
  const real = store.updateTask
  store.updateTask = ((id, change, said) => { moving = true; return real(id, change, said) }) as typeof real
  await (await moveTask(deps(), ID, 'b', wake)).done
  expect((await task()).move?.failed).toContain('not known for certain')
  expect(live()).toEqual(['t1'])
  expect(git(path.join(root, 'origin.git'), 'branch', '--list')).toBe('* main')
})

it.each([
  ['as its run is recorded ended', false],
  ['as its processes are listed, right before the kill', true],
] as const)('a wake: an approval asked %s: that agent goes on', async (_when, late) => {
  await talks()
  const { labels } = terms.t1!, ask = () => { terms.t1!.labels = { ...labels, 'wherdr.report': 'needs-human: approval' } }
  const real = store.saveRun
  let ending = false
  store.saveRun = (async (r) => { await real(r); if (r.state === 'ended') { ending = true; if (!late) ask() } }) as typeof real
  meet['machine.exec'] = (p) => { if (ending && late && String((p.argv as string[])[2]).includes('ps -')) ask() }
  await (await moveTask(deps(), ID, 'b', { by: 'coordinator CO', wake: { autopilot: { ...DEFAULT_AUTOPILOT, on: true } } })).done
  expect((await task()).move?.failed).toContain('waits for the user')
  expect(live()).toEqual(['t1'])
  expect((await store.runs()).map(r => r.state)).toEqual(['running'])
  expect(git(path.join(root, 'origin.git'), 'branch', '--list')).toBe('* main')
})

it('back at the source, its agent ends at once without an error: still going back, until one stays', async () => {
  startFails = true
  exitCode = 0
  exits.add('t2')
  await move()
  expect((await task()).move).toMatchObject({ back: expect.stringContaining('starting its agent'), waits: expect.stringContaining('stopped right after starting') })
  expect(await log()).not.toContain('it goes on on host')
  expect(await settled()).toMatchObject({ machine: '', state: 'working', move: { failed: expect.stringContaining('starting its agent') } })
  expect(live()).toEqual(['t3'])
}, 20_000)

it('back at the source, its agent ends at once every time: the user is asked, not told that it goes on', async () => {
  startFails = true
  exitCode = 0
  for (let i = 2; i < 12; i++) exits.add(`t${i}`)
  await move()
  for (let i = 0; i < 3; i++) expect((await settled()).move?.failed).toBeUndefined()
  expect(await settled()).toMatchObject({ state: 'waiting', waiting: expect.stringContaining('5 times'), move: { failed: expect.any(String) } })
  expect(await log()).not.toContain('it goes on on host')
  expect(Object.keys(terms)).toHaveLength(6)
}, 20_000)

it('back at the source, only a shell that herdr-core kept over a restart: not back yet, then a new start', async () => {
  startFails = true
  meet['terminal.get'] = (p) => { if (p.terminal === 't2') Object.assign(terms.t2!, { reason: 'stopped_by_restart', foreground: { argv: ['sh'] } }) }
  await move()
  expect((await task()).move).toMatchObject({ back: expect.any(String), waits: expect.stringContaining('only a shell') })
  expect(await settled()).toMatchObject({ machine: '', state: 'working', move: { failed: expect.any(String) } })
  expect(live()).toEqual(['t3'])
}, 20_000)

it('a start there found by its label that stops at once: back to the source', async () => {
  meet['terminal.run'] = (p) => { if (p.on) { terms['machine-b/t9'] = { state: 'running', on: 'machine-b', line: '', labels: p.labels as Record<string, string> }; lostAnswer() } }
  let looks = 0
  meet['terminal.get'] = (p) => { if (p.terminal === 'machine-b/t9' && looks++) terms['machine-b/t9']!.state = 'finished' }
  await move()
  expect(await task()).toMatchObject({ machine: '', state: 'working', move: { failed: expect.stringContaining('stopped right after starting') } })
  expect(live()).toEqual(['t3'])
}, 20_000)

it('Claude stopped but still alive, then in another conversation: that one goes across', async () => {
  const now = '11111111-2222-3333-4444-555555555555'
  await talks()
  write(conversationFile('claude', homes.host, hostTree, now), `${JSON.stringify({ cwd: hostTree })}\n`)
  killFails = true
  await stopTask(deps(), ID, { who: 'user' }, 'later', 'user')
  killFails = false
  nowIn(terms.t1!, now)
  await move()
  expect(terms['machine-b/t2']!.line).toContain(`--resume' '${now}'`)
})

it('Claude in a conversation too large since the checks began: its agent stays', async () => {
  const now = '11111111-2222-3333-4444-555555555555'
  await talks()
  meet['machine.exec'] = (p) => {
    if (!String((p.argv as string[])[2]).includes('wherdr-ready-check')) return
    write(conversationFile('claude', homes.host, hostTree, now), '')
    fs.truncateSync(conversationFile('claude', homes.host, hostTree, now), 400_000_001)
    nowIn(terms.t1!, now)
  }
  await expect(moveTask(deps(), ID, 'b')).rejects.toThrow('larger than 400 MB')
  expect(live()).toEqual(['t1'])
  // The same after the move was marked: it fails, the agent untouched, nothing pushed.
  meet = {}
  nowIn(terms.t1!, (await store.runs())[0]!.session!.replace(now, '22222222-2222-3333-4444-555555555555'))
  write(conversationFile('claude', homes.host, hostTree, '22222222-2222-3333-4444-555555555555'), '{}\n')
  const real = store.updateTask
  store.updateTask = ((id, change, said) => { nowIn(terms.t1!, now); return real(id, change, said) }) as typeof real
  await move()
  expect((await task()).move?.failed).toContain('larger than 400 MB')
  expect(live()).toEqual(['t1'])
  expect(git(path.join(root, 'origin.git'), 'branch', '--list')).toBe('* main')
})
