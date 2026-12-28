// wherdr's own copy of the shared folders (pmInstalls.ts): the real scripts, on
// an origin, a clone left in any state and new worktrees. A fake `df` gives the same room on any machine.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CoreError } from '../server/utils/core'
import { SETUP_SCRIPT, prepareWorktree } from '../server/utils/pmDeps'
import { KEEP_SCRIPT, dropStores, storeDir, sweepStores } from '../server/utils/pmInstalls'
import type { Template, WorktreeSetup } from '../shared/pm/workflow'

let dir = '', repo = '', origin = '', bin = '', runs = '', home = '', n = 0
// Called before and after each command on the machine: a test's barrier, or its fault.
let before: (script: string, args: string[]) => unknown = () => {}
let after: (script: string) => unknown = () => {}
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' }).toString().trim()
const deps = {
  call: async (_m: string, p: { argv: string[], timeout: number }) => {
    const [cmd, ...args] = p.argv
    await before(args[1]!, args.slice(3))
    const r = await new Promise((resolve) => {
      const c = spawn(cmd!, args, { detached: true, env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } })
      let out = '', late = false
      const timer = setTimeout(() => { late = true; process.kill(-c.pid!, 'SIGKILL') }, p.timeout * 1000)
      c.stdout.on('data', (d) => { out += d })
      c.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout: Buffer.from(out).toString('base64'), timed_out: late }) })
    })
    await after(args[1]!)
    return r
  }, machines: () => [{ key: '', label: 'host-a', local: true, status: 'online' }],
} as never
const web = { key: 'WEB', addedAt: 1 }
const store = (p = web) => storeDir(home, p)
// Installs what the lockfile says, and counts its runs.
const command = () => `echo run >> ${runs}; mkdir -p node_modules/a && cp package-lock.json node_modules/a/made-for`
const own = 'worktree setup: shared node_modules from wherdr\'s copy'
const push = async (lock: string) => {
  const w = path.join(dir, 'pusher')
  await fs.rm(w, { recursive: true, force: true })
  execFileSync('git', ['clone', '-q', '-b', 'main', origin, w], { stdio: 'pipe' })
  await fs.writeFile(path.join(w, 'package-lock.json'), lock)
  git(w, 'commit', '-qam', lock); git(w, 'push', '-q', 'origin', 'main')
}
interface Start { fresh?: boolean, edit?: (wt: string) => unknown, project?: typeof web, known?: (typeof web)[], on?: string }
// A new task: its worktree from origin's base as fetched now, then its setup.
const start = async (w: WorktreeSetup = {}, { fresh = true, edit, project = web, known = [project], on }: Start = {}) => {
  const at = path.join(dir, `task-${++n}`)
  git(repo, 'fetch', '-q', 'origin', 'main'); git(repo, 'worktree', 'add', '-q', '--detach', at, 'origin/main')
  await edit?.(at)
  const t: Template = { id: 'x', taskTypes: { a: { steps: [{ id: 'w' }] } }, worktree: { command: command(), ...w } }
  const r = await prepareWorktree(deps, on, repo, at, t, { dir: store(project), base: 'main', fresh, projects: async () => known })
  return { ...r, at, made: await fs.readFile(path.join(at, 'node_modules', 'a', 'made-for'), 'utf8').catch(() => '') }
}
const ran = async () => (await fs.readFile(runs, 'utf8').catch(() => '')).split('\n').filter(Boolean).length
const stores = (p = web) => fs.readdir(store(p)).catch(() => [] as string[])
const fake = (name: string, body: string) => fs.writeFile(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
const room = (kb: number) => fake('df', `echo h; echo "disk 1 1 ${kb} 1% /"`)
const exists = (f: string) => fs.access(f).then(() => true, () => false)
// Holds the first command that runs `script` until `count` starts have looked in vain, then lets it go.
const gate = (count: number) => {
  let looked = 0
  const { promise: all, resolve: open } = Promise.withResolvers<void>()
  after = (script) => { if (script === SETUP_SCRIPT && ++looked === count + 1) open() } // the maker looks twice
  let held = false
  before = async (script) => { if (!held && script.includes('sh -c "$cmd"')) { held = true; await all } }
}

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pm-installs-')))
  n = 0; before = after = () => {}
  repo = path.join(dir, 'repo'); origin = path.join(dir, 'origin.git'); bin = path.join(dir, 'bin'); runs = path.join(dir, 'runs'); home = path.join(dir, 'home')
  for (const d of [repo, bin, home]) await fs.mkdir(d)
  await room(90_000_000)
  await fs.writeFile(path.join(repo, '.gitignore'), 'node_modules\ngenerated\n.env\n')
  await fs.writeFile(path.join(repo, 'package-lock.json'), '{"v":1}')
  await fs.writeFile(path.join(repo, 'tracked.json'), 'in git')
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'x')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  git(repo, 'remote', 'add', 'origin', origin); git(repo, 'push', '-q', 'origin', 'main')
  await push('{"v":2}') // the clone stays on v1: behind
})
afterEach(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

it('the base\'s lockfile changes: the first task installs once, the next ones share it; one copy is kept', async () => {
  const a = await start()
  expect(a.log).toMatch(/not shared node_modules \(package-lock\.json differs from the clone's\); ran .* \(\d+ s\); kept node_modules for the next tasks \(0\.0 GB\)$/)
  const b = await start()
  expect(b.log).toBe(own)
  expect([a.outcome, b.outcome]).toEqual(['lockfile', 'shared'])
  expect(b.note).toContain('node_modules shared from wherdr\'s copy. Do not reinstall')
  expect([b.made, await ran()]).toEqual(['{"v":2}', 1])
  // The task's own copy: writing into it reaches no other.
  await fs.writeFile(path.join(b.at, 'node_modules', 'a', 'made-for'), 'patched')
  expect((await start()).made).toBe('{"v":2}')
  const [old] = await stores()
  await push('{"v":3}')
  expect((await start()).log).toContain('kept node_modules')
  expect(await start()).toMatchObject({ made: '{"v":3}', log: own })
  expect(await ran()).toBe(2)
  expect(await stores()).toHaveLength(1)
  expect(await stores()).not.toContain(old)
  expect((await fs.stat(store())).mode & 0o077).toBe(0)
})

it('a clone on another branch, dirty, behind, with a process in it: shared, and its files, HEAD and index stay as they are', async () => {
  git(repo, 'checkout', '-qb', 'preview')
  await fs.writeFile(path.join(repo, 'staged.txt'), 'new'); git(repo, 'add', 'staged.txt')
  await fs.writeFile(path.join(repo, 'tracked.json'), 'edited')
  const busy = spawn('sleep', ['60'], { cwd: repo })
  const state = async () => {
    const files = (await fs.readdir(repo, { recursive: true, withFileTypes: true })).filter(f => f.isFile() && !path.join(f.parentPath, '/').includes('/.git/')).map(f => path.join(f.parentPath, f.name)).sort()
    return JSON.stringify([await Promise.all(files.map(async f => [f, (await fs.stat(f)).mtimeMs, await fs.readFile(f, 'utf8')])),
      await fs.readFile(path.join(repo, '.git', 'HEAD'), 'utf8'), git(repo, 'rev-parse', 'HEAD'), (await fs.readFile(path.join(repo, '.git', 'index'))).toString('hex')])
  }
  const was = await state()
  try {
    await start()
    expect((await start()).log).toBe(own)
    expect(await state()).toBe(was)
    expect(busy.exitCode).toBeNull()
  } finally { busy.kill() }
})

it('three starts at once: one install, the others take it', async () => {
  gate(3)
  const all = await Promise.all([start(), start(), start()])
  expect(await ran()).toBe(1)
  expect(all.map(x => x.made)).toEqual(Array(3).fill('{"v":2}'))
  expect(all.filter(x => x.log.endsWith(own.slice('worktree setup: '.length)))).toHaveLength(2)
})

it('the install two starts wait for is killed: one of them makes it, the other takes that one', async () => {
  gate(3)
  const once = path.join(dir, 'once')
  const w = { command: `echo run >> ${runs}; if mkdir ${once} 2>/dev/null; then mkdir node_modules; echo half > node_modules/x; kill -9 $$; fi; mkdir -p node_modules/a && cp package-lock.json node_modules/a/made-for` }
  const all = await Promise.all([start(w), start(w), start(w)])
  expect(all.filter(x => x.failed)).toHaveLength(1)
  expect(all.filter(x => !x.failed).map(x => x.made)).toEqual(['{"v":2}', '{"v":2}'])
  expect(await ran()).toBe(2)
  expect(await start(w)).toMatchObject({ made: '{"v":2}', log: own })
})

it('the base moves on while the old lockfile installs: the new one is made once and kept, never replaced by the old', async () => {
  const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>()
  before = async (script) => { if (script.includes('sh -c "$cmd"')) { before = () => {}; reached.resolve(); await go.promise } }
  const old = start()
  await reached.promise
  await push('{"v":3}')
  gate(2)
  const news = await Promise.all([start(), start()])
  expect(news.map(x => x.made)).toEqual(['{"v":3}', '{"v":3}'])
  go.resolve()
  expect((await old).log).toContain('did not keep node_modules for the next tasks (the base branch has moved on)')
  expect(await start()).toMatchObject({ made: '{"v":3}', log: own })
  expect(await ran()).toBe(2)
})

it('one time limit for the wait and the install after it', async () => {
  // A real limit on a real process: no fake clock reaches it.
  const reached = Promise.withResolvers<void>()
  before = (script) => { if (script.includes('sh -c "$cmd"')) reached.resolve() }
  const w = { command: 'exec sleep 30', timeout: '2s' }
  const first = start(w)
  await reached.promise
  const from = Date.now(), second = await start(w)
  expect(second.failed).toMatch(/2s limit|limit: it waited \d+ s for another task's install of the same lockfile/)
  expect(Date.now() - from).toBeLessThan(3900) // not 2 s, then 2 s more
  expect((await first).failed).toContain('ran past its 2s limit')
}, 15_000)

it('killed while it is kept: the half copy is never used, and goes with the next one', async () => {
  // The shell that copies into the store dies with half of it there.
  await fake('cp', `for last do :; done
case $last in */installs/*/files/*) mkdir -p "$last/a"; echo half > "$last/a/made-for"; kill -9 $(ps -o ppid= -p $PPID) $PPID;; esac
PATH=\${PATH#*:}; exec cp "$@"`)
  const a = await start()
  expect([a.made, a.failed]).toEqual(['{"v":2}', undefined])
  expect(await stores()).toEqual([expect.not.stringMatching(/\.ok$/)])
  await fs.rm(path.join(bin, 'cp'))
  expect((await start()).log).toMatch(/ran .*kept node_modules/)
  expect(await stores()).toEqual([expect.stringMatching(/\.ok$/)])
  expect((await start()).made).toBe('{"v":2}')
  expect(await ran()).toBe(2)
})

it('an answer cut short says nothing: read again, else the start stops before the command', async () => {
  const cutFrom = (first: number, last: number) => {
    let looks = 0
    before = (script) => { if (script === SETUP_SCRIPT && ++looks >= first && looks <= last) throw new CoreError('timeout', 'no answer') }
  }
  cutFrom(1, 2)
  expect(await start()).toMatchObject({ made: '', failed: 'The worktree setup did not finish: its folders could not be read to the end. Try again' })
  expect(await ran()).toBe(0)
  cutFrom(2, 2)
  expect(await start()).toMatchObject({ made: '{"v":2}', log: expect.stringContaining('kept node_modules') })
  // Its machine out of reach: said by the start itself, as elsewhere.
  before = () => { throw new CoreError('unreachable', 'machine unreachable') }
  await expect(start()).rejects.toThrow('machine unreachable')
})

it('distinguishes a task lockfile edit from an older base, and ignores sharing switched off', async () => {
  const edited = await start({}, { edit: at => fs.writeFile(path.join(at, 'package-lock.json'), '{"v":9}') })
  expect(edited.outcome).toBe('branch-lockfile')
  await push('{"v":3}')
  const old = (at: string) => git(at, 'checkout', '-q', 'HEAD~1')
  expect((await start({}, { edit: old })).outcome).toBe('old-base')
  expect((await start({}, { edit: (at) => { old(at); git(at, 'commit', '-q', '--allow-empty', '-m', 'work') } })).outcome).toBe('old-base')
  // Its own lockfile change stays its own when the base moved too.
  expect((await start({}, { edit: async (at) => { old(at); await fs.writeFile(path.join(at, 'package-lock.json'), '{"v":9}') } })).outcome).toBe('branch-lockfile')
  expect((await start({ share: [] }, { edit: old })).outcome).toBeUndefined()
})

// A task as pmLaunch.ts starts it: on its branch, at `from`, with its recorded start.
const branch = async (w: WorktreeSetup = {}, { from = 'HEAD', base = '', continues = false, start = from, edit }: { from?: string, base?: string, continues?: boolean, start?: string, edit?: (wt: string) => unknown } = {}) => {
  const at = path.join(dir, `task-${++n}`), name = `task/${n}`
  git(repo, 'fetch', '-q', 'origin', 'main'); git(repo, 'remote', 'set-head', 'origin', 'main')
  git(repo, 'worktree', 'add', '-q', '-b', name, at, from)
  git(repo, 'config', `branch.${name}.wherdrstart`, git(repo, 'rev-parse', start))
  await edit?.(at)
  return prepareWorktree(deps, undefined, repo, at, { id: 'x', taskTypes: {}, worktree: { command: command(), ...w } }, { dir: store(), base, fresh: true, continues, projects: async () => [web] })
}
const lock = (text: string) => (at: string) => fs.writeFile(path.join(at, 'package-lock.json'), text)
const noLock = (at: string) => fs.rm(path.join(at, 'package-lock.json'))

it('a lockfile the task started with is not its own change, whichever commit that was; one it continues is', async () => {
  // The clone's checkout has a lockfile of its own, and no install.
  await lock('{"v":"clone"}')(repo); git(repo, 'commit', '-qam', 'clone')
  const outcome = async (...a: Parameters<typeof branch>) => (await branch(...a)).outcome
  expect(await outcome()).toBe('start-lockfile')
  expect(await outcome({}, { from: 'HEAD~1' })).toBe('old-base')
  expect(await outcome({}, { edit: lock('{"v":9}') })).toBe('branch-lockfile')
  expect(await outcome({}, { edit: noLock })).toBe('branch-lockfile')
  // The task took that branch over: with no base its start is its tip, with one its fork.
  expect(await outcome({}, { continues: true })).toBe('branch-lockfile')
  expect(await outcome({}, { continues: true, base: 'main', start: 'HEAD~1' })).toBe('branch-lockfile')
  // Its start is still on the old base once it brought in a newer one.
  await push('{"v":3}')
  expect(await outcome({}, { from: 'origin/main~1', start: 'origin/main~2' })).toBe('old-base')
})

it('a lockfile added or removed counts as changed, with or without wherdr\'s own copy', async () => {
  const overlap = { copy: ['node_modules/.env'] }
  for (const w of [{}, overlap]) {
    // The clone's checkout has the task's very lockfile, and no install.
    await lock('{"v":9}')(repo)
    expect((await branch(w, { from: 'origin/main', base: 'main', edit: lock('{"v":9}') })).outcome).toBe('branch-lockfile')
    git(repo, 'checkout', '-q', 'package-lock.json')
    expect((await branch(w, { from: 'origin/main', base: 'main', edit: noLock })).outcome).toBe('branch-lockfile')
    expect((await branch(w, { from: 'origin/main', base: 'main', edit: lock('{"v":9}') })).outcome).toBe('branch-lockfile')
    expect((await branch(w, { from: 'origin/main~1', base: 'main' })).outcome).toBe('old-base')
  }
  const w = path.join(dir, 'pusher')
  git(w, 'rm', '-q', 'package-lock.json'); git(w, 'commit', '-qm', 'no lock'); git(w, 'push', '-q', 'origin', 'main')
  for (const s of [{}, overlap]) {
    expect((await branch(s, { from: 'origin/main', base: 'main', edit: lock('{"v":9}') })).outcome).toBe('branch-lockfile')
    // The base has none either: the setting is wrong, not the task.
    expect((await branch({ ...s, command: 'mkdir node_modules' }, { from: 'origin/main', base: 'main' })).outcome).toBe('lockfile')
  }
})

it('a failed command run again on folders already there is no new miss; on a whole new share, it is a share', async () => {
  const w = { command: `mkdir -p node_modules; ${command()}; exit 1` }, t: Template = { id: 'x', taskTypes: {}, worktree: w }
  const first = await start(w)
  expect([first.outcome, first.failed]).toEqual(['lockfile', expect.stringContaining('exited with code 1')])
  const retry = () => prepareWorktree(deps, undefined, repo, first.at, t, { dir: store(), base: 'main', fresh: true, projects: async () => [web] })
  const kept = await retry()
  expect([kept.outcome, kept.failed, await ran()]).toEqual([undefined, expect.stringContaining('exited with code 1'), 2])
  // The clone has it by now: taken from there, yet the command still has to succeed once.
  git(repo, 'pull', '-q', '--ff-only', 'origin', 'main'); await fs.mkdir(path.join(repo, 'node_modules'))
  await fs.rm(path.join(first.at, 'node_modules'), { recursive: true })
  const whole = await retry()
  expect([whole.outcome, whole.failed, await ran()]).toEqual(['shared', expect.stringContaining('exited with code 1'), 3])
})

it('numbers an outcome when it is decided, not when its command ends', async () => {
  const held = Promise.withResolvers<void>(), running = Promise.withResolvers<void>()
  before = (script) => {
    if (!script.includes('sh -c "$cmd"')) return
    before = () => {}; running.resolve()
    return held.promise
  }
  const late = start({ command: `: slow; ${command()}` })
  await running.promise
  await start()
  const share = await start()
  held.resolve()
  const miss = await late
  expect([share.outcome, miss.outcome]).toEqual(['shared', 'lockfile'])
  expect(miss.decided!).toBeLessThan(share.decided!)
})

it('a start that waited is numbered when it goes on to its own install, not when it began to wait', async () => {
  await start()
  await push('{"v":3}'); await room(5_242_880)
  const held = Promise.withResolvers<void>(), running = Promise.withResolvers<void>(), waiting = Promise.withResolvers<void>()
  let looks = 0
  before = (script) => {
    if (!script.includes('sh -c "$cmd"') || looks) return
    looks = 1; running.resolve()
    return held.promise
  }
  const maker = start()
  await running.promise
  after = (script) => { if (script === SETUP_SCRIPT) waiting.resolve() }
  const waiter = start()
  await waiting.promise
  after = () => {}
  // Meanwhile a task on the lockfile kept before shares it.
  const share = await start({}, { edit: at => git(at, 'checkout', '-q', 'HEAD~1') })
  held.resolve()
  const [made, waited] = await Promise.all([maker, waiter])
  expect([made.outcome, share.outcome, waited.outcome]).toEqual(['space', 'shared', 'space'])
  expect(made.decided!).toBeLessThan(share.decided!)
  expect(waited.decided!).toBeGreaterThan(share.decided!)
})

it('says why a shared install could not be kept, so that the next task has none', async () => {
  await room(5_242_880)
  gate(2)
  // The one that waited for the other's install says so too.
  expect((await Promise.all([start(), start()])).map(x => x.outcome)).toEqual(['space', 'space'])
  await room(90_000_000)
  before = after = () => {}
  expect((await start({ command: `${command()}; echo '{}' > package-lock.json` })).outcome).toBe('setup-lockfile')
  expect((await start({ command: `${command()}; echo x > node_modules/.npmrc` })).outcome).toBe('unshareable')
  expect((await start({ share: ['member/node_modules'], command: 'git init -q member && mkdir -p member/node_modules' })).outcome).toBe('unshareable')
})

it('says when the clone\'s install is older than its lockfile', async () => {
  git(repo, 'pull', '-q', '--ff-only', 'origin', 'main'); await fs.mkdir(path.join(repo, 'node_modules'))
  await fs.utimes(path.join(repo, 'node_modules'), 1, 1)
  const r = await start()
  expect([r.outcome, r.log]).toEqual(['stale', expect.stringContaining('not installed for its package-lock.json in the clone')])
})

it('an old base whose install the clone can still give is shared, not a fallback', async () => {
  await fs.mkdir(path.join(repo, 'node_modules'))
  expect((await start({}, { edit: at => git(at, 'checkout', '-q', 'HEAD~1') })).outcome).toBe('shared')
  expect(await ran()).toBe(0)
})

it('blames neither the base nor the task when their history does not settle it', async () => {
  const head = () => { git(repo, 'fetch', '-q', 'origin', 'main'); return git(repo, 'rev-parse', 'origin/main') }
  const commit = (tree: string, ...parents: string[]) => git(repo, 'commit-tree', `${tree}^{tree}`, '-m', 'x', ...parents.flatMap(p => ['-p', p]))
  const v2 = head()
  await push('{"v":3}')
  const v3 = head()
  await push('{"v":4}')
  const v4 = head(), side = commit(v2, v2)
  // Two common ancestors: one has the task's lockfile, the other does not.
  git(repo, 'push', '-qf', 'origin', `${commit(v4, v3, side)}:refs/heads/main`)
  const crossed = commit(v3, side, v3), unrelated = commit(v3)
  for (const from of [crossed, unrelated]) {
    expect((await start({}, { edit: at => git(at, 'checkout', '-q', from) })).outcome).toBe('lockfile')
  }
})

it('keeps only what a new task on the base made: not after a worker, on another lockfile or commit', async () => {
  const said = async (...a: Parameters<typeof start>) => (await start(...a)).log
  expect(await said({}, { fresh: false })).not.toContain('kept')
  expect(await said({}, { edit: at => fs.writeFile(path.join(at, 'package-lock.json'), '{"v":9}') })).not.toContain('kept')
  expect(await said({}, { edit: at => fs.writeFile(path.join(at, 'tracked.json'), 'a changed install script') })).not.toContain('kept')
  expect(await said({}, { edit: at => git(at, 'commit', '-q', '--allow-empty', '-m', 'its own') })).not.toContain('kept')
  expect(await said({ share: [] })).not.toContain('kept')
  expect(await said({ copy: ['node_modules/.env'] })).not.toContain('kept')
  expect(await said({ command: `${command()}; ln -s "$PWD/tracked.json" node_modules/tied` })).toContain('did not keep node_modules for the next tasks (it only works in this worktree)')
  expect(await said({ command: `${command()}; echo '{}' > package-lock.json` })).toContain('(the command changed package-lock.json)')
  expect(await stores()).toEqual([])
})

it('no login is kept: an environment or login file, a copied file under another name, nor the command itself', async () => {
  await fs.writeFile(path.join(repo, '.env'), 'KEY=hunter2')
  const said = async (more: string) => (await start({ copy: ['.env'], command: `${command()}; ${more}` })).log
  expect(await said('cp .env node_modules/.env')).toContain('(node_modules/.env may hold a login)')
  expect(await said('echo //r/:_authToken=x > node_modules/a/.npmrc')).toContain('(node_modules/a/.npmrc may hold a login)')
  expect(await said('cp .env node_modules/a/settings')).toContain('(node_modules/a/settings may hold a login)')
  // Moved there, and gone from the clone too; or reached through a link.
  expect(await said(`mv .env node_modules/a/settings; rm ${repo}/.env`)).toContain('(node_modules/a/settings may hold a login)')
  await fs.writeFile(path.join(dir, 'shared-env'), 'KEY=hunter2'); await fs.symlink(path.join(dir, 'shared-env'), path.join(repo, '.env'))
  expect(await said('cat .env > node_modules/a/settings')).toContain('(node_modules/a/settings may hold a login)')
  // The link itself moved there, or another one to a copied file, or out of the worktree; links between packages are fine.
  for (const [more, at] of [['mv .env node_modules/settings', 'settings'], ['ln -s ../.env node_modules/env', 'env'], ['ln -s ../../../.. node_modules/up', 'up']])
    expect(await said(more!)).toContain(`(node_modules/${at} is a link out of the worktree or to a copied file)`)
  // Neither partial output naming a real package nor a successful empty read proves where the moved link goes.
  for (const body of ['echo a; exit 1', 'exit 0']) {
    await fake('readlink', body)
    expect(await said('mv .env node_modules/settings')).toContain('(node_modules/settings is a link out of the worktree or to a copied file)')
    expect(await stores()).toEqual([])
  }
  await fs.rm(path.join(bin, 'readlink'))
  await fs.rm(path.join(repo, '.env')); await fs.writeFile(path.join(repo, '.env'), 'KEY=hunter2')
  expect(await said('mv .env secret; ln -s ../secret node_modules/env')).toContain('(node_modules/env is a link')
  expect(await stores()).toEqual([])
  expect(await said('ln -s ../../tracked.json node_modules/a/ok; ln -s a node_modules/b; echo KEY= > node_modules/.env.example; : token-in-the-command')).toContain('kept node_modules')
  expect(execFileSync('sh', ['-c', `grep -rlE 'hunter2|token-in' ${store()} || true`]).toString()).toBe('')
})

it('another command, folder list or origin: what the old one made is not used', async () => {
  await start({ command: `mkdir -p false node_modules; ${command()}`, share: ['false', 'node_modules'] })
  expect(await stores()).toHaveLength(1)
  expect((await start({ command: `mkdir -p false node_modules; ${command()}\nfalse`, share: ['node_modules'] })).failed).toContain('exited with code 1')
  await start()
  git(repo, 'remote', 'set-url', 'origin', `${origin}/`)
  expect((await start()).log).toContain('ran ')
})

it('no origin: nothing kept, and a copy kept before is not used', async () => {
  await start()
  git(repo, 'checkout', '-q', '--detach', 'origin/main')
  const at = path.join(dir, 'late')
  git(repo, 'worktree', 'add', '-q', '--detach', at, 'HEAD'); git(repo, 'remote', 'remove', 'origin')
  const r = await prepareWorktree(deps, undefined, repo, at, { id: 'x', taskTypes: {}, worktree: { command: command() } }, { dir: store(), base: 'main', fresh: true, projects: async () => [web] })
  expect(r.log).toMatch(/^worktree setup: not shared node_modules \(not in the clone\); ran .* \(\d+ s\)$/)
})

it('a folder in another repository, or behind a link, is neither kept nor restored', async () => {
  const w = { share: ['member/node_modules'], command: 'git init -q member && mkdir -p member/node_modules' }
  expect((await start(w)).log).toContain('did not keep member/node_modules for the next tasks (another git repository)')
  expect(await stores()).toEqual([])
  const plain = { share: ['pkg/node_modules'], command: 'mkdir -p pkg/node_modules && echo x > pkg/node_modules/x' }
  expect((await start(plain)).log).toContain('kept pkg/node_modules')
  await fs.mkdir(path.join(repo, 'pkg'))
  const r = await start(plain, { edit: at => fs.symlink(path.join(repo, 'pkg'), path.join(at, 'pkg')) })
  expect(r.log).toContain('not shared pkg/node_modules (behind a link in the worktree)')
  // Only the command itself wrote there.
  expect(await fs.readdir(path.join(repo, 'pkg'))).toEqual(['node_modules'])
  expect(await stores()).toHaveLength(1)
})

it('the time limit counts the copy from the store too', async () => {
  const w = { command: command(), timeout: '2s' }
  await start(w)
  // A real limit on a real process: no fake clock reaches it.
  await fake('cp', 'sleep 1.25; exit 1')
  const from = Date.now(), r = await start(w)
  expect(r.failed).toBe('The worktree setup did not finish in its 2s limit: the time ran out while the folders were copied. Try again')
  expect(Date.now() - from).toBeLessThan(3200)
  // Nothing half copied stays in the way of the next try.
  await fs.rm(path.join(bin, 'cp'))
  const again = await prepareWorktree(deps, undefined, repo, r.at, { id: 'x', taskTypes: {}, worktree: w }, { dir: store(), base: 'main', fresh: false, projects: async () => [web] })
  expect(again.log).toBe(own)
  expect(git(r.at, 'status', '--short')).toBe('')
}, 15_000)

// The clone, on the base's lockfile, has node_modules but not `generated`.
const partial = async () => {
  git(repo, 'pull', '-q', '--ff-only', 'origin', 'main')
  await fs.mkdir(path.join(repo, 'node_modules', 'a'), { recursive: true })
  await fs.writeFile(path.join(repo, 'node_modules', 'a', 'made-for'), 'the clone')
  return { share: ['generated', 'node_modules'], command: `${command()}; mkdir -p generated` }
}
const generated = (r: { at: string }) => fs.readdir(path.join(r.at, 'generated')).catch(() => undefined)

it('the clone has some of the folders only: the whole set is made once and kept; a command that needs the clone\'s gets them back', async () => {
  const w = await partial()
  expect(await start(w)).toMatchObject({ made: '{"v":2}', log: expect.stringMatching(/^worktree setup: not shared generated \(not in the clone\), node_modules \(the clone has only some of the folders\); ran .*; kept generated, node_modules/) })
  expect(await start(w)).toMatchObject({ made: '{"v":2}', log: 'worktree setup: shared generated, node_modules from wherdr\'s copy' })
  expect(await ran()).toBe(1)
  const needs = { ...w, command: `echo run >> ${runs}; cp node_modules/a/made-for generated.tmp && mkdir generated` }
  for (const runsNow of [3, 5, 6]) { // tried without the clone twice
    const r = await start(needs)
    expect(r.outcome).toBe('missing')
    expect([r.failed, r.made, await generated(r), await ran()]).toEqual([undefined, 'the clone', [], runsNow])
    expect(r.log).toMatch(/shared node_modules from the clone; not shared generated \(not in the clone\); ran .* \(0 s\)$/)
  }
})

it('what the command does not make comes from the clone, whether the rest can be kept or not', async () => {
  const w = await partial()
  const r = await start({ ...w, command: 'mkdir generated && touch generated/.env' })
  expect([r.failed, r.made, await generated(r)]).toEqual([undefined, 'the clone', ['.env']])
  expect(r.log).toContain('shared node_modules from the clone')
  expect(await stores()).toEqual([])
})

it('that last copy cut short: the start fails, and the next try has every folder', async () => {
  const w = { ...await partial(), command: 'mkdir generated' }
  let looks = 0
  before = (script) => { if (script === SETUP_SCRIPT && ++looks > 2) throw new CoreError('timeout', 'no answer') }
  const r = await start(w)
  expect(r.failed).toBe('The worktree setup did not finish: its folders could not be read to the end. Try again')
  expect(r.log).not.toContain('shared node_modules from')
  before = () => {}
  const t: Template = { id: 'x', taskTypes: {}, worktree: w }
  // `mkdir generated` would fail if it ran again.
  const next = await prepareWorktree(deps, undefined, repo, r.at, t, { dir: store(), base: 'main', fresh: true, projects: async () => [web] })
  expect(next.failed).toBeUndefined()
  expect(next.log).toBe('worktree setup: shared node_modules from the clone')
  expect(await fs.readFile(path.join(r.at, 'node_modules', 'a', 'made-for'), 'utf8')).toBe('the clone')
})

it('a restore cut between two folders is undone by the next try, never completed from the clone', async () => {
  const w = await partial()
  await start(w)
  await fs.mkdir(path.join(repo, 'generated')); await fs.writeFile(path.join(repo, 'generated', 'x'), 'the clone')
  // The shell that moves them dies at the second one.
  await fake('mv', `case $2 in */task-*/node_modules) kill -9 $PPID; exit 1;; esac; PATH=\${PATH#*:}; exec mv "$@"`)
  const r = await start(w)
  expect([r.failed, r.made]).toEqual([expect.stringContaining('could not be read to the end'), ''])
  expect(await generated(r)).toEqual([])
  await fs.rm(path.join(bin, 'mv'))
  const retry = () => prepareWorktree(deps, undefined, repo, r.at, { id: 'x', taskTypes: {}, worktree: w }, { dir: store(), base: 'main', fresh: true, projects: async () => [web] })
  // Permission denied, then a removal that claims success but leaves the folder behind.
  for (const code of [1, 0]) {
    await fake('rm', `case $2 in */task-*/generated) exit ${code};; esac; PATH=\${PATH#*:}; exec rm "$@"`)
    expect((await retry()).failed).toBeDefined()
    expect(await exists(path.join(r.at, 'node_modules'))).toBe(false)
  }
  await fs.rm(path.join(bin, 'rm'))
  // A dangling link is not evidence that the journalled path is gone either.
  await fs.rmdir(path.join(r.at, 'generated'))
  await fs.symlink('gone', path.join(r.at, 'generated'))
  expect((await retry()).failed).toBeDefined()
  await fs.unlink(path.join(r.at, 'generated'))
  const next = await retry()
  expect(next.log).toBe('worktree setup: shared generated, node_modules from wherdr\'s copy')
  expect(await fs.readFile(path.join(r.at, 'node_modules', 'a', 'made-for'), 'utf8')).toBe('{"v":2}')
})

it.each([
  ['cut off before the command', '', false],
  ['timed out in the command', 'started', true],
  ['cut off before the folder checks', 'run 0 0', false],
  ['timed out after the checks', 'run 0 0\ndone', true],
  ['timed out before the checks', 'run 0 0', true],
] as const)('a successful command header is not enough: %s', async (_why, output, timedOut) => {
  const machine = { call: async (_m: string, { argv }: { argv: string[] }) => {
    const script = argv[2]!, run = script.includes('sh -c "$cmd"')
    const out = run ? output : script === SETUP_SCRIPT ? 'share no generated absent\nneed\ndone' : ''
    return { code: 0, timed_out: run && timedOut, stdout: Buffer.from(out).toString('base64') }
  } } as never
  const r = await prepareWorktree(machine, undefined, repo, dir, { id: 'x', taskTypes: {}, worktree: { command: 'true', share: ['generated'] } })
  expect(r.failed).toBeDefined()
  expect(r.note ?? '').not.toContain('`true` ran')
  expect(r.outcome).toBe(output ? 'missing' : undefined)
})

it.each(['generated', 'clone'])('a pending retry with the %s folder gone waits for it without repeating Setup', async (lost) => {
  const w = { ...await partial(), command: `echo run >> ${runs}; mkdir -p generated` }
  await fake('cp', `case $* in *${repo}/node_modules*) exit 1;; esac; PATH=\${PATH#*:}; exec cp "$@"`)
  const r = await start(w)
  expect(r.failed).toContain('node_modules could not be copied')
  await fs.rm(path.join(bin, 'cp'))
  const folder = lost === 'clone' ? path.join(repo, 'node_modules') : path.join(r.at, 'generated')
  await fs.rename(folder, path.join(dir, 'saved'))
  const retry = () => prepareWorktree(deps, undefined, repo, r.at, { id: 'x', taskTypes: {}, worktree: w }, { dir: store(), base: 'main', fresh: true, projects: async () => [web] })
  const blocked = await retry()
  expect([blocked.failed, await ran()]).toEqual([expect.stringContaining(lost === 'clone' ? 'node_modules' : 'generated'), 1])
  if (lost === 'generated') {
    // The clone cannot stand in for the command's vanished output.
    await fs.mkdir(path.join(repo, 'generated'))
    expect((await retry()).failed).toContain('generated')
  }
  await fs.rename(path.join(dir, 'saved'), folder)
  expect([(await retry()).failed, await ran()]).toEqual([undefined, 1])
  expect(await fs.readFile(path.join(r.at, 'node_modules', 'a', 'made-for'), 'utf8')).toBe('the clone')
})

it('a listed folder that neither the command nor the clone gives: the start fails', async () => {
  const r = await start({ share: ['generated', 'node_modules'] })
  expect(r.failed).toMatch(/did not make generated, and the clone cannot give it\. Have the command make it, or take it off the folders to share$/)
  expect(await stores()).toEqual([])
  expect((await start({ command: 'true' })).failed).toBeUndefined() // no list: nothing asked for
})

it('the copy from the clone fails once it is known to be needed: the start fails, and the next try only copies', async () => {
  const w = { ...await partial(), command: `echo run >> ${runs}; mkdir generated` }
  expect((await start(w)).failed).toBeUndefined()
  await fake('cp', `case $* in *${repo}/node_modules*) exit 1;; esac; PATH=\${PATH#*:}; exec cp "$@"`)
  const r = await start(w)
  expect(r.failed).toBe('The worktree setup did not finish: node_modules could not be copied from the clone. Try again')
  await fs.rm(path.join(bin, 'cp'))
  const next = await prepareWorktree(deps, undefined, repo, r.at, { id: 'x', taskTypes: {}, worktree: w }, { dir: store(), base: 'main', fresh: true, projects: async () => [web] })
  expect([next.failed, next.log, await ran()]).toEqual([undefined, 'worktree setup: shared node_modules from the clone', 2])
})

it('nothing more is run on the machine once the limit is over', async () => {
  const w = { ...await partial(), timeout: '2s', command: `echo run >> ${runs}; sleep 0.6; exit 1` }
  await fake('cp', `case $* in *${repo}/node_modules*) sleep 1.6;; esac; PATH=\${PATH#*:}; exec cp "$@"`)
  const from = Date.now(), late: number[] = []
  before = () => { if (Date.now() - from > 2000) late.push(Date.now() - from) }
  expect((await start(w)).failed).toBeDefined()
  expect([late, await ran()]).toEqual([[], 1])
  // Its output is read within the limit too.
  await fs.rm(path.join(bin, 'cp')); await fake('tail', 'sleep 5')
  const again = Date.now()
  expect((await start({ ...w, command: 'exec sleep 30', timeout: '1s' })).failed).toContain('ran past its 1s limit')
  expect(Date.now() - again).toBeLessThan(2000)
}, 15_000)

it('two starts at once with a part in the clone: the second takes the first one\'s whole set, nothing of the clone\'s', async () => {
  const w = await partial()
  gate(2)
  const both = await Promise.all([start(w), start(w)])
  expect(both.map(x => x.made)).toEqual(['{"v":2}', '{"v":2}'])
  expect(await ran()).toBe(1)
})

it('three starts, a part in the clone, a command that fails once: another start makes the set, the third and the next take it', async () => {
  const w = await partial(), once = path.join(dir, 'once')
  gate(3)
  const flaky = { ...w, command: `if mkdir ${once} 2>/dev/null; then echo run >> ${runs}; exit 1; fi; ${w.command}` }
  const all = await Promise.all([start(flaky), start(flaky), start(flaky)])
  expect(all.map(x => x.failed)).toEqual([undefined, undefined, undefined])
  expect(all.filter(x => x.log.includes('from wherdr\'s copy'))).toHaveLength(1)
  expect(await ran()).toBe(3) // the failed one, its second try with the clone's part, the kept one
  expect((await start(flaky)).log).toBe('worktree setup: shared generated, node_modules from wherdr\'s copy')
  expect(await ran()).toBe(3)
})

it('5 GB stay free: checked before the copy and again after it, one copy at a time on a machine', async () => {
  await room(5_242_880)
  expect((await start()).log).toMatch(/did not keep node_modules for the next tasks \(5\.0 GB of free disk needed, 5\.0 GB free\)$/)
  // Something else fills the disk during the copy.
  await fake('df', `for d in "$2"/*/files; do [ -d "$d" ] && kb=1000 || kb=90000000; done; echo h; echo "disk 1 1 $kb 1% /"`)
  expect((await start()).log).toContain('GB of free disk needed, 0.0 GB free)')
  expect(await stores()).toEqual([])
  await room(90_000_000)
  let now = 0, most = 0
  before = (script) => { if (script === KEEP_SCRIPT) most = Math.max(most, ++now) }
  after = (script) => { if (script === KEEP_SCRIPT) now-- }
  const two = { key: 'TWO', addedAt: 1 }
  await Promise.all([start({}, { known: [web, two] }), start({}, { project: two, known: [web, two] })])
  expect([most, (await stores()).length, (await stores(two)).length]).toEqual([1, 1, 1])
})

it('goes with its project: a key used again starts anew, and only stores of projects gone by now are swept', async () => {
  const later = { key: 'WEB', addedAt: 2 }, all = [web, later, { key: 'NEW', addedAt: 3 }] // each start sweeps too, in its own time
  await start({}, { known: all })
  expect((await start({}, { project: later, known: all })).log).toContain('ran ')
  // Added while another project's install ran.
  const added = { key: 'NEW', addedAt: 3 }, known = [later]
  await start({}, { project: added, known: all })
  known.push(added)
  await sweepStores(deps, undefined, { dir: store(later), base: 'main', fresh: true, projects: async () => known })
  expect([await stores(), (await stores(later)).length, (await stores(added)).length]).toEqual([[], 1, 1])
  await dropStores(deps, { ...later, machine: '' })
  expect([await exists(store(later)), (await stores(added)).length]).toEqual([false, 1])
})
