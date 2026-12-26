import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LEFTOVER_RESTORE_SCRIPT, LEFTOVER_SAVE_SCRIPT, REMOVING_SAVED } from '../server/utils/pmLeftover'
import { ARCHIVE, NO_SECRET, SECRET, archiveRef, leftoverRefusal } from '../shared/pm/leftover'
import type { Run, Task } from '../shared/pm/run'

// Real git: a clone, and the folder of WH-1 with a local commit, staged, changed, deleted, new and ignored files.
let top: string, repo: string, dir: string
const REF = `${ARCHIVE}WH-1`, NAMES = ['new file.txt', 'sub/é "q".txt', '-dash']
const run = (script: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync('sh', ['-c', script, 'sh', ...args], { cwd: top, encoding: 'utf8', env: { ...process.env, ...env } })
  return { code: r.status, out: r.stdout.trim(), last: r.stdout.trim().split('\n').pop()! }
}
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'protocol.file.allow=always', ...a], { cwd, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
  return r.stdout.trimEnd()
}
const put = (file: string, text: string, at = dir, mode = 0o644) => { fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true }); fs.writeFileSync(path.join(at, file), text, { mode }) }
const save = (env?: Record<string, string>, ref = REF) => run(LEFTOVER_SAVE_SCRIPT, [repo, dir, ref], env)
const restore = (ref = REF) => run(LEFTOVER_RESTORE_SCRIPT, [repo, dir, ref])
// All a folder holds but .git and what git ignores: modes, links, contents, and git's own view.
const state = () => [git(dir, 'status', '--porcelain', '-uall'), git(dir, 'ls-files', '-s'), git(dir, 'rev-parse', 'HEAD'),
  ...git(dir, 'ls-files', '-co', '-z', '--exclude-standard').split('\0').filter(f => f && fs.lstatSync(path.join(dir, f), { throwIfNoEntry: false })).sort().map((f) => {
    const s = fs.lstatSync(path.join(dir, f))
    return `${f} ${s.mode & 0o100} ${s.isSymbolicLink() ? fs.readlinkSync(path.join(dir, f)) : s.isDirectory() ? 'folder' : fs.readFileSync(path.join(dir, f), 'latin1')}`
  })]
const refs = () => git(repo, 'for-each-ref', '--format=%(refname)', ARCHIVE).split('\n').filter(Boolean)
// `name` in front of the PATH does `body` first, then what it always does ($real).
const wrap = (name: string, body: string) => {
  const real = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim()
  put(`bin/${name}`, `#!/bin/sh\nreal=${real}\n${body}\nexec $real "$@"\n`, top, 0o755)
  return { PATH: `${path.join(top, 'bin')}:${process.env.PATH}` }
}

beforeEach(() => {
  top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-leftover-')))
  repo = path.join(top, 'repo'); dir = path.join(top, 'wts/WH-1')
  git(top, 'init', '-q', '-b', 'main', 'repo')
  for (const f of ['staged', 'changed', 'both', 'gone', 'same']) put(`${f}.txt`, `${f}\n`, repo)
  put('.gitignore', 'node_modules/\n.env*\nbuild/\n', repo)
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init')
  git(repo, 'worktree', 'add', '-q', '-b', 'task/WH-1', dir)
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'local work')
  put('staged.txt', 'staged 2\n'); put('both.txt', 'both 2\n'); put('added.sh', '#!/bin/sh\n', dir, 0o755)
  git(dir, 'add', '.')
  put('both.txt', 'both 3\n'); put('changed.txt', 'changed 2\n')
  fs.rmSync(path.join(dir, 'gone.txt'))
  for (const f of NAMES) put(f, `${f}\r\n\0`)
  fs.symlinkSync('nowhere', path.join(dir, 'link'))
  put('node_modules/a/key.pem', 'x'); put('build/out.bin', 'x'.repeat(11 << 20))
})
afterEach(() => { spawnSync('chmod', ['-R', 'u+rwx', top]); fs.rmSync(top, { recursive: true, force: true }) })

describe('saving what is left, then removing the folder', () => {
  it('brings commits, staged, changed, deleted and new files back, after the branch is deleted and git gc', () => {
    // A mode git was told not to look at is saved too.
    git(repo, 'config', 'core.fileMode', 'false'); fs.chmodSync(path.join(dir, 'same.txt'), 0o755)
    const before = state(), tip = git(dir, 'rev-parse', 'HEAD'), r = save()
    expect([r.code, r.out.split('\n')[0]]).toEqual([0, `saved ${REF}`])
    if (run('command -v timeout || command -v gtimeout', []).code === 0) expect(r.out).toMatch(/^ignored \d+ build\/$[\s\S]*^freed \d+$/m)
    expect([fs.existsSync(dir), refs(), git(repo, 'rev-parse', 'task/WH-1')]).toEqual([false, [REF], tip])
    git(repo, 'branch', '-D', 'task/WH-1'); git(repo, 'reflog', 'expire', '--expire=now', '--all'); git(repo, 'gc', '-q', '--prune=now')
    expect(restore()).toMatchObject({ code: 0, last: 'branch task/WH-1' })
    expect([state(), fs.existsSync(path.join(dir, 'build'))]).toEqual([before, false])
    expect(restore()).toMatchObject({ code: 3, last: 'its folder is already there' })
    // The branch is not published with it: neither a push nor a clone takes the saved work.
    git(top, 'init', '-q', '--bare', 'origin.git'); git(repo, 'push', '-q', '--all', path.join(top, 'origin.git'))
    expect(git(path.join(top, 'origin.git'), 'for-each-ref', ARCHIVE)).toBe('')
  }, 30_000)

  it('restores on no branch when that one moved on, and work that was on none', () => {
    const before = state().slice(1)
    save()
    git(repo, 'branch', '-f', 'task/WH-1', 'main')
    expect(restore()).toMatchObject({ code: 0, last: 'detached' })
    expect([state().slice(1), git(repo, 'rev-parse', 'task/WH-1')]).toEqual([before, git(repo, 'rev-parse', 'main')])
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'on no branch')
    const alone = state()
    expect(save()).toMatchObject({ code: 0, out: expect.stringContaining(`saved ${REF}-2\n`) })
    expect([restore(`${REF}-2`).last, state()]).toEqual(['detached', alone])
    expect(restore(`${ARCHIVE}WH-9`)).toMatchObject({ code: 3 })
  }, 30_000)

  it('saves an attempt under its own name, and never over what is saved', () => {
    expect(['/w/WH-1', '/w/WH-1.b'].map(archiveRef)).toEqual([REF, `${REF}.b`])
    save()
    git(repo, 'worktree', 'add', '-q', '-b', 'task/WH-1.b', dir = path.join(top, 'wts/WH-1.b'), 'main')
    put('b.txt', 'b')
    expect([save({}, archiveRef(dir)).code, refs()]).toEqual([0, [REF, `${REF}.b`]])
  }, 30_000)

  it('a change made while it is saved keeps the folder; the next try uses the copy that fits', () => {
    // The lock is the last thing before the check.
    const r = save(wrap('git', `case "$*" in *"worktree lock"*) printf 'staged 3\\n' > "${dir}/staged.txt";; esac`))
    expect([r.code, r.last]).toEqual([3, `it changed since it was saved in ${REF}`])
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toMatch(/^locked/m)
    put('staged.txt', 'staged 2\n')
    expect([save().code, refs()]).toEqual([0, [REF]])
  }, 30_000)

  it('a lock put on it meanwhile stays, with a file made since', () => {
    const env = wrap('git', `case "$*" in *"worktree lock"*) $real -C "${repo}" worktree lock --reason mine "${dir}"; echo later > "${dir}/later.txt";; esac`)
    expect([save(env).code, fs.existsSync(path.join(dir, 'later.txt'))]).toEqual([3, true])
  }, 30_000)

  it('finishes a removal stopped halfway from the first copy; a change made since keeps the rest', () => {
    const before = state(), half = `case "$*" in *"worktree remove"*) rm -f "${dir}/same.txt" "${dir}/.git" "${dir}/link"; exit 1;; esac`
    expect(save(wrap('git', half)).code).toBe(1)
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`locked ${REMOVING_SAVED} ${REF}`)
    put('changed.txt', 'later\n')
    expect(save()).toMatchObject({ code: 3, last: expect.stringMatching(/^it changed since/) })
    put('changed.txt', 'changed 2\n')
    expect([save().code, fs.existsSync(dir), refs()]).toEqual([0, false, [REF]])
    expect([restore().code, state()]).toEqual([0, before])
  }, 30_000)
})

describe('what keeps the folder', () => {
  const pem = 'certs/my.pem', sh = (script: string) => { if (run(script, [repo, dir]).code !== 0) throw new Error(script) }
  it.each<[string, RegExp, () => void]>([
    ['an ignored secret the clone does not have', /^\.env\.local looks like a secret/, () => put('.env.local', 'A=1')],
    ['one the clone has otherwise', /^\.env\.local looks like a secret/, () => { put('.env.local', 'A=1'); put('.env.local', 'A=2', repo) }],
    ['a new one', /^certs\/my\.pem looks like a secret/, () => put(pem, 'key')],
    ['one whose name git quotes', /^"\.env\.x\\ty" looks like a secret/, () => put('.env.x\ty', 'key')],
    ['one the clone only links to', /^certs\/my\.pem looks like a secret/, () => { put(pem, 'key'); fs.symlinkSync(path.join(dir, 'certs'), path.join(repo, 'certs')) }],
    ['a staged one, though the clone has it', /^certs\/my\.pem looks like a secret, and it was changed/, () => { for (const at of [dir, repo]) put(pem, 'key', at); git(dir, 'add', pem) }],
    ['new files over 100 MB', /over 100 MB/, () => fs.truncateSync(path.join(dir, NAMES[0]!), 101 << 20)],
    ['staged ones too', /over 100 MB/, () => { fs.truncateSync(path.join(dir, NAMES[0]!), 101 << 20); git(dir, 'add', NAMES[0]!) }],
    ['another repository', /another git repository is in it/, () => git(dir, 'init', '-q', 'nested')],
    ['an ignored one', /another git repository is in it/, () => git(dir, 'init', '-q', 'build/nested')],
    ['an ignored bare one', /another git repository is in it/, () => git(dir, 'init', '-q', '--bare', 'build/bare')],
    ['a changed submodule', /another git repository is in it/, () => git(dir, 'submodule', '--quiet', 'add', repo, 'module')],
    ['a merge under way', /under way/, () => put('MERGE_HEAD', git(dir, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', '--absolute-git-dir'))],
    ['a rebase under way', /under way/, () => fs.mkdirSync(git(dir, 'rev-parse', '--git-path', 'rebase-merge'))],
    ['git at work', /git is at work/, () => put('index.lock', '', git(dir, 'rev-parse', '--absolute-git-dir'))],
    ['conflicts', /conflicts/, () => sh('b=$(git -C "$2" rev-parse HEAD:same.txt); for n in 1 2 3; do printf "100644 $b $n\\tclash.txt\\n"; done | git -C "$2" update-index --index-info')],
    ['a file hidden from git', /hidden from git/, () => git(dir, 'update-index', '--skip-worktree', 'same.txt')],
    ['a file added without its content', /git add -N/, () => { put('soon.txt', 'soon'); git(dir, 'add', '-N', 'soon.txt') }],
    ['line endings git would change', /would not keep a\.crlf as it is/, () => { put('.gitattributes', '*.crlf text\n'); put('a.crlf', 'a\r\n') }],
    ['line endings that would come back changed', /would not keep .* as it is/, () => git(repo, 'config', 'core.autocrlf', 'true')],
    ['a lock of the user', /^locked: mine/, () => git(repo, 'worktree', 'lock', '--reason', 'mine', dir)],
    ['one that names where it would be saved', /^locked: refs/, () => git(repo, 'worktree', 'lock', '--reason', REF, dir)],
  ])('%s', (_what, why, make) => {
    make()
    const before = state(), r = save()
    expect([r.code, r.last, refs(), state()]).toEqual([3, expect.stringMatching(why), [], before])
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toMatch(/^locked wherdr/m)
    // Not even a secret's content reached git.
    if (fs.existsSync(path.join(dir, pem)) && !/changed/.test(r.last)) expect(() => git(repo, 'cat-file', '-e', git(repo, 'hash-object', path.join(dir, pem)))).toThrow()
  })

  it('a secret the clone has too is thrown away, not saved; which names are secrets', () => {
    for (const at of [dir, repo]) for (const f of ['.env.local', pem]) put(f, 'key', at)
    expect(save().code).toBe(0)
    expect(git(repo, 'ls-tree', '-r', '--name-only', REF)).not.toMatch(/pem|\.env/)
    const is = (f: string) => new RegExp(SECRET).test(f.toLowerCase()) && !new RegExp(NO_SECRET).test(f)
    expect(['.env', 'a/.env.local', 'prod.env', '.dev.vars', 'x.PEM', 'a/id_rsa', 'credentials.json', '.npmrc', '"\\303.key"'].filter(f => !is(f))).toEqual([])
    expect(['.env.example', 'environment.ts', 'src/keys.ts', 'valid_id.ts', 'pem.md'].filter(is)).toEqual([])
  })

  it.skipIf(process.getuid?.() === 0)('a file that cannot be read, a clone that cannot be written', () => {
    for (const f of ['closed', 'build']) put(`${f}/a.txt`, 'a')
    for (const f of ['closed', 'closed/a.txt', 'build', 'build/a.txt']) {
      fs.chmodSync(path.join(dir, f), 0)
      expect(save()).toMatchObject({ code: 3, last: expect.stringMatching(/cannot be read|not everything in it can be read/) })
      fs.chmodSync(path.join(dir, f), 0o755)
    }
    spawnSync('chmod', ['-R', 'a-w', path.join(repo, '.git/objects')])
    expect([save().code, fs.existsSync(path.join(dir, 'closed/a.txt')), refs()]).toEqual([1, true, []])
  }, 30_000)

  it('a process in it or with a file of it open, which goes on; processes that cannot be listed', async () => {
    for (const [script, cwd] of [['echo; exec sleep 60', path.join(dir, 'sub')], [`exec 3< "${dir}/same.txt"; echo; exec sleep 60`, top], [`echo; while :; do sleep 1; done # ${dir}/server.js`, top]] as const) {
      const p = spawn('sh', ['-c', script], { cwd })
      await once(p.stdout, 'data')
      expect(save()).toMatchObject({ code: 3, last: expect.stringMatching(new RegExp(`a process works in it \\(pid .*${p.pid}`)) })
      expect(p.exitCode ?? p.signalCode).toBeNull()
      p.kill(); await once(p, 'close')
    }
    for (const f of ['find', 'lsof']) put(`bin/${f}`, '#!/bin/sh\nexit 1\n', top, 0o755)
    expect(save({ PATH: `${path.join(top, 'bin')}:${process.env.PATH}` })).toMatchObject({ code: 3, last: expect.stringMatching(/could not be listed/) })
  }, 30_000)

  it('a link, not a worktree of the project, the project itself', () => {
    fs.symlinkSync(dir, dir = path.join(top, 'wts/WH-2'))
    expect(save()).toMatchObject({ code: 3, last: 'its folder is a link' })
    for (dir of [repo, path.join(top, 'wts')]) expect(save()).toMatchObject({ code: 3, last: 'the folder is not a worktree of the project' })
    expect([fs.existsSync(path.join(top, 'wts/WH-1/sub')), refs()]).toEqual([true, []])
  })

  it('a task not done, one whose attempt still runs, a branch another open task uses, an open or unread pull request', () => {
    const task = (id: string, more: Partial<Task> = {}) => ({ id, project: 'WH', step: { at: 1, since: 0, started: true }, ...more }) as Task
    const worker = (id: string, more: Partial<Run> = {}) => ({ task: id, role: 'worker', state: 'ended', branch: `task/${id}`, worktree: `/w/${id}`, ...more }) as Run
    const done = task('WH-1', { step: { at: 1, since: 0, started: true, done: true } as Task['step'] }), mine = worker('WH-1')
    const why = (t = done, others: Task[] = [], runs: Run[] = []) => leftoverRefusal(t, [t, ...others], [mine, ...runs], mine, '/w', 'ended')
    expect(why()).toBeUndefined()
    for (const state of ['working', 'waiting', 'todo'] as const) expect(why(task('WH-1', { state }))).toMatch(/not done/)
    expect(why(done, [], [worker('WH-1', { state: 'running', worktree: '/w/WH-1.b' })])).toMatch(/agent still runs/)
    expect(why(done, [task('WH-2', { fromBranch: 'task/WH-1' })])).toBe('WH-2 works on its branch')
    expect(why(done, [task('WH-2')], [worker('WH-2', { branch: 'task/WH-1' })])).toBe('WH-2 works on its branch')
    expect(why(done, [{ ...done, id: 'WH-2', fromBranch: 'task/WH-1' }], [worker('WH-2', { worktree: '/w/WH-1' })])).toBeUndefined()
    expect(why(done, [{ ...done, id: 'WH-2' }], [worker('WH-2', { worktree: '/w/WH-1', state: 'running' })])).toBe('WH-2 works on its branch')
    expect(why({ ...done, branch: 'renamed' }, [task('OT-1', { project: 'OT', fromBranch: 'renamed' })])).toBe('OT-1 works on its branch')
    expect((['open', undefined] as const).map(pr => leftoverRefusal(done, [done], [mine], mine, '/w', pr))).toEqual(['its pull request is open', 'its pull request could not be read'])
  })
})
