import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CoreError } from '../server/utils/core'
import { cleanTask } from '../server/utils/pmCleanup'
import { shortTmp } from '../server/utils/pmHome'
import { startTask, type PmLaunchDeps } from '../server/utils/pmLaunch'
import { forgetMemory } from '../server/utils/pmMemory'
import { moveTask, recoverMoves } from '../server/utils/pmMove'
import { board } from '../server/utils/pmBoard'
import { reviveWorker } from '../server/utils/pmRelease'
import { createPmStore } from '../server/utils/pmStore'
import { resumeTask, stopTask } from '../server/utils/pmStop'
import { github } from '../shared/pm/examples'
import type { MachineInfo } from '../shared/types'

// Two machines, each a home folder with a clone of one bare origin: every git
// script really runs, only the terminals and the readiness check are fakes.
const ID = 'CO-1'
let root = ''
let store: ReturnType<typeof createPmStore>
let terms: Record<string, { state: string, on?: string, line: string }>
let ready = '', hold: Promise<void> | undefined, killFails = false, startFails = false, slowKill: (() => void) | undefined
const homes = { host: '', b: '' }
const machines = [{ key: '', local: true, label: 'host' }, { key: 'b', local: false, status: 'online', label: 'machine-b' }] as unknown as MachineInfo[]
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim()
let hostTree = ''
const wt = (home: string) => path.join(home, path.relative(homes.host, hostTree))

const call = async (method: string, p: Record<string, unknown>) => {
  const t = terms[String(p.terminal)]
  if (method === 'terminal.run') {
    if (startFails && p.on) throw new CoreError('spawn_failed', 'no shell')
    const address = `${p.on ? 'machine-b/' : ''}t${Object.keys(terms).length + 1}`
    terms[address] = { state: 'running', line: String(p.line), ...(p.on ? { on: String(p.on) } : {}) }
    return { address }
  }
  if (method === 'terminal.get') { if (!t) throw new CoreError('not_found', 'gone'); return { state: t.state } }
  if (method === 'terminal.kill') { slowKill?.(); await hold; if (killFails) throw new Error('refused'); t!.state = 'finished'; return {} }
  if (method === 'terminal.list') return { terminals: [] }
  if (method !== 'machine.exec') return {}
  const [cmd, ...args] = p.argv as string[], script = args[1]!
  const answer = (out: string) => ({ code: 0, stdout: Buffer.from(out).toString('base64') })
  if (script.includes('wherdr-ready-check')) return answer(ready.replace('ORIGIN', path.join(root, 'origin.git')))
  if (script.includes('command -v "$')) return answer('claude')
  if (script.includes('MemAvailable') || (script.includes('ps -') && !script.includes('worktree'))) return answer('')
  const r = spawnSync(cmd!, args, { env: { ...env, HOME: p.on ? homes.b : homes.host }, input: Buffer.from(String(p.input ?? ''), 'base64') })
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
  ready = 'clone ok ORIGIN\npush ok\nagent:claude ok\ndisk ok 9999999'
  hold = slowKill = undefined
  killFails = startFails = false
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
  await store.saveRun({ ...r, id: 'there', machine: 'b', terminal: 'machine-b/t9', state: 'running', startedAt: at + 1 })
  await store.saveTask({ ...await task(), machine: 'b', run: 'there', move: { ...m, at } })
  await recoverMoves(deps())
  expect((await task()).move).toBeUndefined()
  expect(await task()).toMatchObject({ machine: 'b', run: 'there' })
  expect(live()).toEqual(['t2'])
})
