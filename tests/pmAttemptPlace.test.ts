import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { placeAttempt, startCommit } from '../server/utils/pmAttempts'
import { cleanTask } from '../server/utils/pmCleanup'
import type { PmLaunchDeps } from '../server/utils/pmLaunch'
import { createPmStore, type PmStore } from '../server/utils/pmStore'
import type { AttemptKey } from '../shared/pm/attempts'
import { github } from '../shared/pm/examples'
import { taskPaths, type Run, type Task } from '../shared/pm/run'

// Real git: an origin, the clone the attempts share, and another machine's clone.
// A machine per test: wherdr remembers a machine's home.
let home: string, repo: string, elsewhere: string, machine = '', n = 0, pathEnv = process.env.PATH
const who = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
const run = (cwd: string, env: Record<string, string>, ...a: string[]) => spawnSync('git', a, { cwd, env: { ...process.env, ...who, ...env }, encoding: 'utf8' })
const git = (cwd: string, ...a: string[]) => {
  const r = run(cwd, {}, ...a)
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const call = async (method: string, p: { argv: string[], input?: string }) => {
  if (method !== 'machine.exec') return {}
  const r = spawnSync(p.argv[0]!, p.argv.slice(1), { env: { ...process.env, ...who, HOME: home, PATH: pathEnv }, input: Buffer.from(p.input ?? '', 'base64') })
  return { code: r.status, stdout: r.stdout.toString('base64'), stderr: r.stderr.toString('base64') }
}
const deps = { call, machines: () => [machine, `${machine}-2`].map(m => ({ key: m, label: m, status: 'online' })) } as unknown as PmLaunchDeps
const at = (key: AttemptKey, id = 'CO-1') => taskPaths(home, id, `task/${id}`, undefined, key)
const place = async (key: AttemptKey, from: string, clone = repo) => {
  const r = await placeAttempt(deps, undefined, clone, at(key), from)
  if ('why' in r) throw new Error(r.why)
  return r.env
}
const base = async () => (await startCommit(deps, undefined, repo, 'main') as { commit: string }).commit
const moveBase = () => { git(elsewhere, 'commit', '-q', '--allow-empty', '-m', 'later'); git(elsewhere, 'push', '-q', 'origin', 'main') }

beforeEach(() => {
  machine = `m${++n}`; pathEnv = process.env.PATH
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-attempts-')))
  repo = path.join(home, 'src'); elsewhere = path.join(home, 'elsewhere')
  git(home, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  git(home, 'clone', '-q', 'origin.git', 'elsewhere')
  git(elsewhere, 'checkout', '-q', '-B', 'main')
  moveBase()
  git(home, 'clone', '-q', 'origin.git', 'src')
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

describe('a place per attempt', () => {
  it('each has its folder and branch, at the same commit after the base moved, in another clone too', async () => {
    moveBase() // the clone does not have this one yet
    const from = await base()
    expect(from).toBe(git(elsewhere, 'rev-parse', 'main'))
    await place('a', from)
    moveBase()
    expect(await base()).not.toBe(from)
    git(home, 'clone', '-q', '--depth', '1', `file://${home}/origin.git`, 'other')
    expect(run(path.join(home, 'other'), {}, 'cat-file', '-e', from).status).not.toBe(0)
    await place('b', from)
    await place('c', from, path.join(home, 'other'))
    expect([at('a').worktree, at('b').worktree, at('b').instructions].map(p => p.slice(home.length)))
      .toEqual(['/.wherdr/pm/worktrees/CO-1', '/.wherdr/pm/worktrees/CO-1.b', '/.wherdr/pm/tasks/CO-1.b/instructions.md'])
    for (const [key, branch] of [['a', 'task/CO-1'], ['b', 'task/CO-1.b'], ['c', 'task/CO-1.c']] as const) {
      const dir = at(key).worktree
      expect([git(dir, 'rev-parse', 'HEAD'), git(dir, 'branch', '--show-current'), git(dir, 'config', `branch.${branch}.wherdrstart`)]).toEqual([from, branch, from])
    }
  })

  it('a push is refused until its attempt is picked; the repository\'s own hooks still run', async () => {
    for (const h of ['pre-commit', 'pre-push']) fs.writeFileSync(path.join(repo, '.git/hooks', h), `#!/bin/sh\ncat > /dev/null\necho ${h} >> "${home}/ran"\n`, { mode: 0o755 })
    const from = await base(), a = await place('a', from), b = await place('b', from), dir = at('b').worktree
    expect(run(dir, b, 'commit', '-q', '--allow-empty', '-m', 'work').status).toBe(0)
    for (const args of [['HEAD'], ['HEAD:main'], ['--force', 'HEAD:other'], ['--delete', 'main']]) {
      const r = run(dir, b, 'push', 'origin', ...args)
      expect([r.status === 0, r.stderr]).toEqual([false, expect.stringContaining('nothing is pushed before the user picks one')])
    }
    expect(git(repo, 'ls-remote', '--heads', 'origin')).toBe(`${from}\trefs/heads/main`)
    // The user's own push, without the agent's env, is theirs.
    expect(run(repo, {}, 'push', '-q', 'origin', 'HEAD:mine').status).toBe(0)
    fs.writeFileSync(`${path.dirname(at('b').instructions)}/.attempt-hooks/picked`, '')
    expect(run(dir, b, 'push', '-q', 'origin', 'HEAD').status).toBe(0)
    expect(run(at('a').worktree, a, 'push', 'origin', 'HEAD').status).not.toBe(0)
    expect(fs.readFileSync(path.join(home, 'ran'), 'utf8')).toBe('pre-commit\npre-push\npre-push\n')
  })

  it('takes its own folder or branch again with its work, never one made from another commit', async () => {
    const from = await base(), dir = at('b').worktree
    await place('b', from); git(dir, 'commit', '-q', '--allow-empty', '-m', 'work')
    const work = git(dir, 'rev-parse', 'HEAD'); moveBase()
    await place('b', from)
    expect([git(dir, 'rev-parse', 'HEAD'), git(dir, 'branch', '--show-current')]).toEqual([work, 'task/CO-1.b'])
    run(dir, { GIT_SEQUENCE_EDITOR: 'echo break >' }, 'rebase', '-i', from) // stopped in a rebase
    await place('b', from); git(dir, 'rebase', '--abort')
    const later = await base()
    await expect(place('b', later)).rejects.toThrow('its folder was made from another commit')
    // The folder gone, its branch left.
    git(repo, 'worktree', 'remove', dir)
    await expect(place('b', later)).rejects.toThrow('branch task/CO-1.b was made from another commit')
    await place('b', from)
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(work)
  })

  it('never takes another checkout found in its folder for its own', async () => {
    const from = await base(), dir = at('b').worktree, refused = async (why: string) => expect(place('b', from)).rejects.toThrow(why)
    await place('b', from); git(repo, 'worktree', 'remove', dir) // its branch and that branch's start stay
    git(repo, 'worktree', 'add', '-q', '-b', 'unrelated', dir)
    await refused('its folder is on another branch; there: git switch task/CO-1.b')
    git(repo, 'worktree', 'remove', dir)
    git(home, 'clone', '-q', '-b', 'main', 'origin.git', dir)
    git(dir, 'checkout', '-q', '-b', 'task/CO-1.b')
    await refused('its folder is another repository\'s')
    fs.rmSync(dir, { recursive: true })
    // Its own, switched away from: to a branch from elsewhere, a copy, no branch, another attempt's.
    await place('b', from); moveBase(); git(dir, 'fetch', '-q'); git(dir, 'branch', '-c', 'copy')
    for (const to of [['-c', 'mine', 'origin/main'], ['-c', 'same', from], ['copy'], ['--detach'], ['-c', 'task/CO-1.c', from]]) { git(dir, 'switch', '-q', ...to); await refused('its folder is on another branch; there: git switch task/CO-1.b') }
    git(dir, 'switch', '-q', 'task/CO-1.b'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'Branch: copied from a book'); await place('b', from)
  })

  it('never takes its branch once renamed or copied, under its own name too; the way back it names works and deletes nothing', async () => {
    const from = await base(), dir = at('b').worktree, why = () => place('b', from).then(() => 'taken', (e: Error) => e.message)
    const back = (said: string) => spawnSync('sh', ['-c', said.split('or git has no log of it; to go on, with its work checked out: ')[1]!], { cwd: dir }).status
    await place('b', from); git(dir, 'branch', '-m', 'fix/mine'); expect([back(await why()), await why()]).toEqual([0, 'taken'])
    git(dir, 'switch', '-q', 'fix/mine'); git(dir, 'branch', '-C', 'task/CO-1.b'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'work') // the copy lacks it
    const work = git(dir, 'rev-parse', 'HEAD'); git(dir, 'switch', '-q', 'task/CO-1.b'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'another\'s')
    const said = await why(), kept = `task/CO-1.b-old-${git(dir, 'rev-parse', '--short', 'HEAD')}`; git(dir, 'switch', '-q', 'fix/mine')
    expect([back(said), await why(), git(dir, 'rev-parse', 'task/CO-1.b'), git(dir, 'log', '-g', '--format=%s', '-1', kept)]).toEqual([0, 'taken', work, 'another\'s'])
    expect([back(said) === 0, git(dir, 'rev-parse', 'task/CO-1.b')]).toEqual([false, work]) // the kept name is taken: it stops there
    git(dir, 'switch', '-q', 'task/CO-1.b'); fs.rmSync(path.join(repo, '.git/logs/refs/heads/task/CO-1.b')); expect(await why()).toContain('git has no log of it')
  })

  it('its pushes are refused before its worktree is made: a post-checkout hook that pushes gets nowhere', async () => {
    fs.writeFileSync(path.join(repo, '.git/hooks/post-checkout'), `#!/bin/sh\necho checkout >> "${home}/ran"\ngit push origin HEAD\nexit 0\n`, { mode: 0o755 })
    const from = await base()
    await place('b', from)
    expect(fs.readFileSync(path.join(home, 'ran'), 'utf8')).toBe('checkout\n')
    expect(git(repo, 'ls-remote', '--heads', 'origin')).toBe(`${from}\trefs/heads/main`)
  })

  it('does not start when its hook could not be made to run', async () => {
    const from = await base(), bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    for (const [code, why] of [[1, 'its git hooks could not be written'], [0, 'its pre-push hook cannot run']] as const) {
      fs.writeFileSync(path.join(bin, 'chmod'), `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 })
      pathEnv = `${bin}:${process.env.PATH}`
      await expect(place('b', from)).rejects.toThrow(`Could not hold its pushes: ${why}`)
      expect(fs.existsSync(at('b').worktree)).toBe(false)
    }
  })

  it('without its commit, base or origin it does not start, rather than from another commit', async () => {
    await expect(place('b', 'a'.repeat(40))).rejects.toThrow('commit aaaaaaa is not in this clone nor on origin')
    expect(fs.existsSync(at('b').worktree)).toBe(false)
    expect(await startCommit(deps, undefined, repo, 'nope')).toEqual({ why: 'Could not read the commit to start from: no branch nope' })
    git(repo, 'branch', 'local')
    expect(await startCommit(deps, undefined, repo, 'local')).toEqual({ commit: git(repo, 'rev-parse', 'local') })
    expect(await startCommit(deps, undefined, repo, '')).toEqual({ commit: git(repo, 'rev-parse', 'HEAD') })
    fs.renameSync(path.join(home, 'origin.git'), path.join(home, 'away.git'))
    expect(await startCommit(deps, undefined, repo, 'main')).toEqual({ why: expect.stringContaining('origin unreachable') })
  })
})

describe('cleaning a done task with attempts', () => {
  let store: PmStore, task: Task
  const worker = (key: AttemptKey, more: Partial<Run> = {}): Run => ({ id: `r${key}`, task: task.id, role: 'worker', program: 'claude', model: 'opus', machine, ...at(key, task.id), attempt: 1, state: 'ended', startedAt: 1, ...more })
  beforeEach(async () => {
    store = createPmStore(path.join(home, 'data'))
    await store.setEnabled(true)
    await store.saveTemplate(github)
    await store.addProject({ key: 'CO', machine, path: repo, base: 'main', template: 'github' }, async (_m, p) => p)
    task = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
    const from = await base()
    await place('a', from)
    await place('b', from)
    await store.saveTask({ ...task, run: 'ra', step: { at: 9, started: true, since: 1, done: true, proofs: {}, rounds: {} } })
  })
  const clean = async () => { await cleanTask({ ...deps, store }, task.id); return (await store.task(task.id))! }
  const there = () => (['a', 'b'] as const).map(k => fs.existsSync(at(k).worktree))

  it('leaves both while one still runs, then removes each folder and branch', async () => {
    for (const r of [worker('a'), worker('b', { state: 'running', startedAt: 2 })]) await store.saveRun(r)
    expect([(await clean()).cleanup, there()]).toEqual([{ skipped: expect.stringContaining('an agent still runs on it') }, [true, true]])
    await store.saveRun(worker('b', { startedAt: 2 }))
    const t = await clean()
    expect([t.cleanup, there(), git(repo, 'branch', '--list', 'task/*')]).toEqual([{ done: true }, [false, false], ''])
    expect(t.log!.at(-1)!.text).toMatch(/^attempt A: removed its worktree.* task\/CO-1; attempt B: removed its worktree.* task\/CO-1\.b$/)
  })

  it('cleans each on the machine it ran on', async () => {
    await store.updateProject('CO', { machines: [`${machine}-2`], clones: { [`${machine}-2`]: repo } })
    for (const r of [worker('a'), worker('b', { machine: `${machine}-2`, startedAt: 2 })]) await store.saveRun(r)
    const t = await clean()
    expect([t.cleanup, there()]).toEqual([{ done: true }, [false, false]])
    expect(t.log!.at(-1)!.text).toContain(`${machine}-2: attempt B: removed its worktree`)
  })

  it('keeps an attempt whose work is nowhere else', async () => {
    git(at('b').worktree, 'commit', '-q', '--allow-empty', '-m', 'work')
    for (const r of [worker('a'), worker('b', { startedAt: 2 })]) await store.saveRun(r)
    expect([(await clean()).cleanup, there()]).toEqual([{ skipped: 'attempt B: 1 commit neither pushed nor merged' }, [false, true]])
  })
})
