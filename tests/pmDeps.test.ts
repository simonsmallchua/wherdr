import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dropStores, prepareWorktree, storeDir } from '../server/utils/pmDeps'
import { validateTemplate, type Template, type WorktreeSetup } from '../shared/pm/workflow'

// The real scripts, on a clone and a git worktree of it, through a machine.exec run here.
let dir = '', repo = '', wt = ''
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-setup-'))
  repo = path.join(dir, 'repo'); wt = path.join(dir, 'wt')
  await fs.mkdir(path.join(repo, 'node_modules', 'left-pad'), { recursive: true })
  await fs.writeFile(path.join(repo, '.gitignore'), 'node_modules\n.env\n')
  await fs.writeFile(path.join(repo, 'package-lock.json'), '{"v":1}')
  await fs.writeFile(path.join(repo, 'tracked.json'), 'in git')
  git(repo, 'init', '-q'); git(repo, 'add', '.'); git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x')
  git(repo, 'worktree', 'add', '-q', wt)
  await fs.writeFile(path.join(repo, '.env'), 'KEY=1')
  await fs.writeFile(path.join(repo, 'node_modules', 'left-pad', 'index.js'), 'main')
  await fs.writeFile(path.join(repo, 'node_modules', '.package-lock.json'), '{}')
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const deps = {
  call: async (_m: string, p: Record<string, unknown>) => {
    const [cmd, ...args] = p.argv as string[]
    const r = spawnSync(cmd!, args, { timeout: (p.timeout as number) * 1000 })
    return { code: r.status, stdout: r.stdout.toString('base64'), timed_out: r.signal !== null }
  },
} as never
const t = (worktree?: WorktreeSetup): Template => ({ id: 'x', taskTypes: { a: { steps: [{ id: 'w' }] } }, ...(worktree ? { worktree } : {}) })
const prepare = (w?: WorktreeSetup) => prepareWorktree(deps, undefined, repo, wt, t(w))

describe('worktree setup', () => {
  it('copies ignored files from the clone, skips tracked and missing ones, and logs it', async () => {
    const r = await prepare({ copy: ['.env', 'tracked.json', 'config.local.json'] })
    expect(await fs.readFile(path.join(wt, '.env'), 'utf8')).toBe('KEY=1')
    expect(r.log).toBe('worktree setup: copied .env; not copied tracked.json (tracked by git), config.local.json (not in the clone); shared node_modules from the clone')
    expect(r.note).toMatch(/^Worktree setup done by wherdr: \.env copied from the clone; node_modules shared from the clone\. Do not reinstall/)
    // A second start: nothing new to log, the worker still told.
    expect((await prepare({ copy: ['.env'] })).log).toBe('')
  })

  it('never copies another git repository under the clone (a workspace member under its root\'s own) into the worktree', async () => {
    const nested = path.join(repo, 'services', 'api')
    await fs.mkdir(nested, { recursive: true })
    await fs.writeFile(path.join(nested, '.env'), 'API=1')
    git(nested, 'init', '-q')
    const r = await prepare({ share: ['services'], copy: ['services', 'services/api/.env', '.env'] })
    expect(r.log).toBe('worktree setup: copied .env; not copied services (another git repository), services/api/.env (another git repository); not shared services (another git repository)')
    await expect(fs.access(path.join(wt, 'services'))).rejects.toThrow()
  })

  it('shares a folder only while the lockfile matches the clone\'s, else runs the command once', async () => {
    const w = { command: 'mkdir node_modules && echo installed > node_modules/x', lockfile: 'package-lock.json' }
    expect((await prepare(w)).log).toBe('worktree setup: shared node_modules from the clone')
    // The copy is the worktree's own: writing into it leaves the clone's alone.
    await fs.writeFile(path.join(wt, 'node_modules', 'left-pad', 'index.js'), 'patched')
    expect(await fs.readFile(path.join(repo, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('main')

    await fs.rm(path.join(wt, 'node_modules'), { recursive: true })
    await fs.writeFile(path.join(wt, 'package-lock.json'), '{"v":2}') // the task changed it
    const r = await prepare(w)
    expect(r.log).toMatch(/^worktree setup: not shared node_modules \(package-lock\.json differs from the clone's\); ran mkdir node_modules .* \(\d+ s\)$/)
    expect(r.note).toContain('`mkdir node_modules && echo installed > node_modules/x` ran')
    expect(r.failed).toBeUndefined()
    expect(await fs.readFile(path.join(wt, 'node_modules', 'x'), 'utf8')).toBe('installed\n')
    expect((await prepare(w)).log).toBe('') // kept, not run again
  })

  it('a failing command: why, with its last output, and it runs again at the next start', async () => {
    const w = { share: [], command: 'echo resolving; echo "npm ERR! boom" >&2; exit 3' }
    const r = await prepare(w)
    expect(r.failed).toBe('The worktree setup command failed: `echo resolving; echo "npm ERR! boom" >&2; exit 3` exited with code 3. Last output:\nresolving\nnpm ERR! boom')
    expect(r.log).toBe(`worktree setup: ran ${w.command} (exit code 3)`)
    expect((await prepare(w)).failed).toBeDefined()
    expect((await prepare({ share: [], command: 'true' })).log).toMatch(/ran true/)
    expect((await prepare({ share: [], command: 'true' })).log).toBe('') // succeeded once: not again
  })

  it('no block in a project without package-lock.json: nothing said', async () => {
    await fs.rm(path.join(wt, 'package-lock.json'))
    expect(await prepare()).toEqual({ log: '', note: undefined })
  })

  it('checks the block in the workflow', () => {
    expect(validateTemplate(t({ copy: ['../x', '*.env', '/etc/passwd'], share: ['node_modules'], timeout: '2h', extra: 1 } as never)).map(e => e.path))
      .toEqual(['worktree.extra', 'worktree.copy', 'worktree.timeout'])
    expect(validateTemplate(t({ copy: ['.env', 'config/local.json'], lockfile: 'pnpm-lock.yaml', command: 'pnpm i', timeout: '5m' }))).toEqual([])
  })
})

// wherdr's own copy of the shared folders: origin's base branch, a clone left in any state, new tasks.
describe('worktree setup: wherdr\'s own copy', () => {
  let origin = '', bin = '', runs = '', n = 0
  const as = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
  const here = { call: (_m: string, p: Record<string, unknown>) => new Promise((resolve) => {
    const [cmd, ...args] = p.argv as string[]
    const c = spawn(cmd!, args, { env: { ...process.env, HOME: path.join(dir, 'home'), PATH: `${bin}:${process.env.PATH}` } })
    let out = ''
    c.stdout.on('data', (d) => { out += d })
    c.on('close', code => resolve({ code, stdout: Buffer.from(out).toString('base64'), timed_out: false }))
  }), machines: () => [{ key: '', label: 'host-a', local: true, status: 'online' }] } as never
  const store = () => storeDir(path.join(dir, 'home'), 'WEB')
  // Installs what the lockfile says, and counts its runs.
  const command = () => `sleep 0.2; echo run >> ${runs}; mkdir -p node_modules/a && cp package-lock.json node_modules/a/made-for`
  const push = async (lock: string) => {
    const w = path.join(dir, 'pusher')
    await fs.rm(w, { recursive: true, force: true })
    execFileSync('git', ['clone', '-q', '-b', 'main', origin, w], { stdio: 'pipe' })
    await fs.writeFile(path.join(w, 'package-lock.json'), lock)
    git(w, ...as, 'commit', '-qam', lock); git(w, 'push', '-q', 'origin', 'main')
  }
  // A new task: its worktree from origin's base as fetched now, then its setup.
  const start = async (w: WorktreeSetup = {}, { fresh = true, from = 'origin/main', edit = async (_wt: string) => {} } = {}) => {
    const at = path.join(dir, `task-${++n}`)
    git(repo, 'fetch', '-q', 'origin', 'main'); git(repo, 'worktree', 'add', '-q', '--detach', at, from)
    await edit(at)
    const r = await prepareWorktree(here, undefined, repo, at, t({ command: command(), ...w }), { dir: store(), base: 'main', fresh, projects: ['WEB'] })
    return { ...r, at, made: await fs.readFile(path.join(at, 'node_modules', 'a', 'made-for'), 'utf8').catch(() => '') }
  }
  const ran = async () => (await fs.readFile(runs, 'utf8').catch(() => '')).split('\n').filter(Boolean).length
  const stores = async () => (await fs.readdir(store()).catch(() => [] as string[]))
  const fake = (name: string, body: string) => fs.writeFile(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  beforeEach(async () => {
    n = 0; origin = path.join(dir, 'origin.git'); bin = path.join(dir, 'bin'); runs = path.join(dir, 'runs')
    await fs.mkdir(bin); await fs.mkdir(path.join(dir, 'home'))
    // The same room on any test machine.
    await fake('df', 'echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; echo "disk 99999999 1 90000000 1% /"')
    git(repo, 'branch', '-M', 'main'); execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
    git(repo, 'remote', 'add', 'origin', origin); git(repo, 'push', '-q', 'origin', 'main')
    await push('{"v":2}') // the clone stays on v1: behind
  })

  it('the base\'s lockfile changes: the first task installs once, the next ones share it; one copy is kept', async () => {
    const a = await start()
    expect(a.log).toMatch(/not shared node_modules \(package-lock\.json differs from the clone's\); ran .* \(\d+ s\); kept node_modules for the next tasks \(0\.0 GB\)$/)
    const b = await start()
    expect(b.log).toBe('worktree setup: shared node_modules from wherdr\'s copy')
    expect(b.note).toContain('node_modules shared from wherdr\'s copy. Do not reinstall')
    expect([b.made, await ran()]).toEqual(['{"v":2}', 1])
    // The task's own copy: writing into it reaches no other.
    await fs.writeFile(path.join(b.at, 'node_modules', 'a', 'made-for'), 'patched')
    expect((await start()).made).toBe('{"v":2}')
    const [old] = await stores()
    await push('{"v":3}')
    expect((await start()).log).toContain('kept node_modules')
    expect(await start()).toMatchObject({ made: '{"v":3}', log: 'worktree setup: shared node_modules from wherdr\'s copy' })
    expect(await ran()).toBe(2)
    expect(await stores()).toHaveLength(1)
    expect(await stores()).not.toContain(old)
    expect((await fs.stat(store())).mode & 0o077).toBe(0)
    // Another command: what the old one made is not used.
    expect((await start({ command: `${command()}; true` })).log).toContain('ran ')
  })

  it('a clone on another branch, dirty, behind, with a process in it: shared, and its files, HEAD and index stay as they are', async () => {
    git(repo, 'checkout', '-qb', 'preview')
    await fs.writeFile(path.join(repo, 'tracked.json'), 'edited'); await fs.writeFile(path.join(repo, 'staged.txt'), 'new'); git(repo, 'add', 'staged.txt')
    await fs.writeFile(path.join(repo, 'tracked.json'), 'edited again')
    const busy = spawn('sleep', ['60'], { cwd: repo })
    const state = async () => {
      const files = (await fs.readdir(repo, { recursive: true, withFileTypes: true })).filter(f => f.isFile() && !path.join(f.parentPath, '/').includes('/.git/')).map(f => path.join(f.parentPath, f.name)).sort()
      return JSON.stringify([await Promise.all(files.map(async f => [f, (await fs.stat(f)).mtimeMs, await fs.readFile(f, 'utf8')])),
        await fs.readFile(path.join(repo, '.git', 'HEAD'), 'utf8'), git(repo, 'rev-parse', 'HEAD').toString(), (await fs.readFile(path.join(repo, '.git', 'index'))).toString('hex')])
    }
    const before = await state()
    try {
      await start()
      expect((await start()).log).toBe('worktree setup: shared node_modules from wherdr\'s copy')
      expect(await state()).toBe(before)
      expect(busy.exitCode).toBeNull()
    } finally { busy.kill() }
  })

  it('two starts at once: one install, the other takes it', async () => {
    const [a, b, c] = await Promise.all([start(), start(), start()])
    expect(await ran()).toBe(1)
    expect([a!.made, b!.made, c!.made]).toEqual(['{"v":2}', '{"v":2}', '{"v":2}'])
    expect([a, b, c].filter(x => x!.log.endsWith('shared node_modules from wherdr\'s copy'))).toHaveLength(2)
  })

  it('a killed install keeps nothing, and the start that waited for it makes its own', async () => {
    const once = path.join(dir, 'once')
    const w = { command: `if mkdir ${once} 2>/dev/null; then mkdir node_modules; echo half > node_modules/x; sleep 0.3; kill -9 $$; fi; ${command()}` }
    const both = await Promise.all([start(w), start(w)])
    expect(both.filter(x => x.failed)).toHaveLength(1)
    expect(both.find(x => !x.failed)).toMatchObject({ made: '{"v":2}' })
    expect(await start(w)).toMatchObject({ made: '{"v":2}', log: 'worktree setup: shared node_modules from wherdr\'s copy' })
  })

  it('killed while it is kept: the half copy is never used, and goes with the next one', async () => {
    // The shell that copies into the store dies with half of it there.
    await fake('cp', `for last do :; done
case $last in */installs/*/files/*) mkdir -p "$last/a"; echo half > "$last/a/made-for"; kill -9 $(ps -o ppid= -p $PPID) $PPID;; esac
PATH=\${PATH#*:}; exec cp "$@"`)
    const a = await start()
    expect([a.made, a.failed]).toEqual(['{"v":2}', undefined])
    const half = await stores()
    expect(half).toHaveLength(1)
    expect(half[0]).not.toMatch(/\.ok$/)
    await fs.rm(path.join(bin, 'cp'))
    expect((await start()).log).toMatch(/ran .*kept node_modules/)
    expect(await stores()).toEqual([expect.stringMatching(/\.ok$/)])
    expect((await start()).made).toBe('{"v":2}')
    expect(await ran()).toBe(2)
  })

  it('keeps only what a new task on the base made: not after a worker, on another lockfile or commit, nor without room', async () => {
    const said = async (...a: Parameters<typeof start>) => (await start(...a)).log
    expect(await said({}, { fresh: false })).not.toContain('kept')
    expect(await said({}, { edit: at => fs.writeFile(path.join(at, 'package-lock.json'), '{"v":9}') })).not.toContain('kept')
    expect(await said({}, { edit: at => fs.writeFile(path.join(at, 'tracked.json'), 'a changed install script') })).not.toContain('kept')
    expect(await said({}, { edit: async (at) => { git(at, ...as, 'commit', '-q', '--allow-empty', '-m', 'its own') } })).not.toContain('kept')
    expect(await said({ share: [] })).not.toContain('kept')
    expect(await said({ copy: ['node_modules/.env'] })).not.toContain('kept')
    expect(await said({ command: `${command()}; ln -s "$PWD/tracked.json" node_modules/tied` })).toContain('did not keep node_modules for the next tasks (it only works in this worktree)')
    expect(await said({ command: `${command()}; echo '{}' > package-lock.json` })).toContain('(the command changed package-lock.json)')
    await fake('df', 'echo h; echo "disk 1 1 5242880 1% /"')
    expect(await said()).toMatch(/did not keep node_modules for the next tasks \(5\.0 GB of free disk needed, 5\.0 GB free\)$/)
    expect(await stores()).toEqual([])
  })

  it('no origin: as before', async () => {
    git(repo, 'remote', 'remove', 'origin')
    await fs.rm(path.join(repo, 'node_modules'), { recursive: true })
    const r = await prepareWorktree(here, undefined, repo, wt, t({ command: command() }), { dir: store(), base: 'main', fresh: true, projects: ['WEB'] })
    expect(r.log).toMatch(/^worktree setup: not shared node_modules \(not in the clone\); ran .* \(\d+ s\)$/)
  })

  it('goes with its project; another removed project\'s goes when one is kept', async () => {
    const old = path.join(path.dirname(store()), 'OLD', 'x.ok')
    await fs.mkdir(old, { recursive: true })
    await start()
    await expect(fs.access(path.dirname(old))).rejects.toThrow()
    expect(await stores()).toHaveLength(1)
    await dropStores(here, { key: 'WEB', machine: '' })
    await expect(fs.access(store())).rejects.toThrow()
  })
})
