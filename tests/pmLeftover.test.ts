import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LEFTOVER_RESTORE_SCRIPT, LEFTOVER_SAVE_SCRIPT, REMOVING_SAVED } from '../server/utils/pmLeftover'
import { ARCHIVE, NO_SECRET, SECRET, archiveRef, leftoverRefusal } from '../shared/pm/leftover'
import { TMP_DIR, type Run, type Task } from '../shared/pm/run'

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
  put('node_modules/a/id_start.js', 'x'); put('build/out.bin', 'x'.repeat(11 << 20))
})
afterEach(() => { spawnSync('chmod', ['-R', 'u+rwx', top]); fs.rmSync(top, { recursive: true, force: true }) })

describe('the rules', () => {
  it('which names look like a secret', () => {
    const is = (f: string) => new RegExp(SECRET).test(f.toLowerCase()) && !new RegExp(NO_SECRET).test(f)
    expect(['.env', 'a/.env.local', 'prod.env', '.dev.vars', 'x.PEM', 'a/id_rsa', 'credentials.json', '.npmrc'].filter(f => !is(f))).toEqual([])
    expect(['.env.example', 'environment.ts', 'src/keys.ts', 'valid_id.ts', 'pem.md', 'a/id_start.js'].filter(is)).toEqual([])
  })

  it('what keeps a folder before any git: a task not done, one whose attempt still runs, a branch another open task uses, an open or unread pull request', () => {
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

describe('bringing saved work back', () => {
  // Saved by hand, as git stash does: the files, on the folder's commit and on the staged ones.
  const byHand = (more: string) => {
    const head = git(dir, 'rev-parse', 'HEAD'), index = git(dir, 'write-tree'), before = state()
    git(dir, 'add', '-A')
    const files = git(dir, 'write-tree'), staged = git(dir, 'commit-tree', index, '-p', head, '-m', 'staged')
    git(repo, 'update-ref', REF, git(dir, 'commit-tree', files, '-p', head, '-p', staged, '-m', `left${more}`))
    git(repo, 'worktree', 'remove', '--force', dir)
    return before
  }

  it('on its branch, staged files staged; on none when that one is in use', () => {
    const before = byHand('\n\nBranch: task/WH-1')
    expect([restore().last, state()]).toEqual(['branch task/WH-1', before])
    expect(restore()).toMatchObject({ code: 3, last: 'its folder is already there' })
    git(repo, 'worktree', 'move', dir, path.join(top, 'other'))
    expect([restore().last, state().slice(1)]).toEqual(['detached', before.slice(1)])
  }, 30_000)

  it('makes its branch again when it is gone; nothing saved: nothing done', () => {
    const before = byHand('\n\nBranch: task/WH-1')
    git(repo, 'branch', '-D', 'task/WH-1')
    expect([restore().last, state()]).toEqual(['branch task/WH-1', before])
    dir = path.join(top, 'wts/WH-9')
    expect([restore(`${ARCHIVE}WH-9`).code, fs.existsSync(dir)]).toEqual([3, false])
  }, 30_000)
})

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

  it('brings back all of it to a clone that shows a part of itself, each file by the attributes saved with it', () => {
    put('.gitattributes', 'same.txt text eol=crlf\n'); fs.rmSync(path.join(dir, 'same.txt')); git(dir, 'checkout', '--', 'same.txt')
    const before = state()
    expect(fs.readFileSync(path.join(dir, 'same.txt'), 'utf8')).toBe('same\r\n')
    git(repo, 'sparse-checkout', 'set', '--no-cone', '/same.txt')
    expect([save().code, restore().code, state()]).toEqual([0, 0, before])
  }, 30_000)

  it('goes through a submodule nobody opened there, where git looks into them', () => {
    git(repo, 'submodule', '--quiet', 'add', repo, 'module'); git(repo, 'commit', '-qm', 'module')
    git(repo, 'worktree', 'add', '-q', '-b', 'task/WH-2', dir = path.join(top, 'wts/WH-2'))
    put('new.txt', 'new'); git(repo, 'config', 'submodule.recurse', 'true'); git(dir, 'update-index', '--split-index')
    expect([save().code, restore().code, fs.readFileSync(path.join(dir, 'new.txt'), 'utf8')]).toEqual([0, 0, 'new'])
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
    for (const [meanwhile, why] of [[`$real -C "${dir}" add changed.txt`, /^it changed/], [`$real -C "${dir}" -c user.name=t -c user.email=t@example.com commit -q --allow-empty --only -m more`, /^it changed/],
      [`(cd "${dir}" && exec sleep 4) > "${top}/log" 2>&1 < /dev/null &`, /^a process works in it/]] as const) {
      expect(save(wrap('git', `case "$*" in *"worktree lock"*) ${meanwhile}\n;; esac`))).toMatchObject({ code: 3, last: expect.stringMatching(why) })
      fs.rmSync(path.join(top, 'bin/git'))
    }
    spawnSync('sleep', ['4']); git(dir, 'reset', '-q', '--soft', 'HEAD^'); git(dir, 'reset', '-q', 'changed.txt')
    const r2 = save()
    expect([r2.code, r2.out.split('\n')[0]]).toEqual([0, `saved ${REF}`])
  }, 30_000)

  it('nothing written while it is looked at the last time is lost', () => {
    // From the lock on, a write by its path at every look at the ignored files; `landed` when it worked.
    const r = save(wrap('git', `case "$*" in *"worktree lock"*) touch "${top}/locked";; *"-o -i"*) [ ! -e "${top}/locked" ] || { { echo after > "${dir}/same.txt"; } 2>/dev/null && touch "${top}/landed"; };; esac`))
    expect([fs.existsSync(path.join(top, 'locked')), fs.existsSync(path.join(top, 'landed')) && r.code === 0]).toEqual([true, false])
  }, 30_000)

  it('gives the folder its name back when a try was killed, and never over another one', () => {
    const away = path.join(top, 'wts/.removing-WH-1'), before = state()
    // Before it is renamed, then after: a file deleted since stays deleted.
    save(wrap('mv', 'case "$*" in *.removing-WH-1) kill -9 $PPID; exit;; esac'))
    expect([git(repo, 'worktree', 'list', '--porcelain'), fs.existsSync(away)]).toEqual([expect.stringMatching(/^locked wherdr: checking/m), false])
    fs.rmSync(path.join(dir, NAMES[0]!)); before.splice(0, before.length, ...state())
    const killed = wrap('mv', `case "$*" in *.removing-WH-1) $real "$@"; kill -9 $PPID; exit;; esac`)
    save(killed)
    expect([fs.existsSync(dir), fs.existsSync(away)]).toEqual([false, true])
    put('mine.txt', 'mine')
    expect(save()).toMatchObject({ code: 3, last: `${away} is in the way` })
    fs.rmSync(dir, { recursive: true })
    expect([save().code, fs.existsSync(dir), fs.existsSync(away)]).toEqual([0, false, false])
    expect([restore(`${REF}-2`).code, state()]).toEqual([0, before])
  }, 30_000)

  it('removes only what it checked, and nothing when something was written since', () => {
    const away = path.join(top, 'wts/.removing-WH-1'), before = state()
    // At the last thing git is asked, then once the removal has begun: a folder of old files moved in, too.
    const last = save(wrap('git', `case "$*" in *"--verify ${REF}") [ ! -d "${away}" ] || echo late > "${away}/build/late";; esac`))
    expect([last.code, state(), fs.readFileSync(path.join(dir, 'build/late'), 'utf8')]).toEqual([3, before, 'late\n'])
    fs.rmSync(path.join(top, 'bin/git')); put('old.txt', 'old', path.join(top, 'aside'))
    wrap('xargs', `case "$*" in *-prune*) echo late > "${away}/changed.txt";; esac`)
    const r = save(wrap('rm', `case "$*" in "-f -- "*) echo late > "${away}/sub/late"; mv "${top}/aside" "${away}/in";; esac`))
    expect([r.code, r.last]).toEqual([1, expect.stringContaining(`saved in ${REF}`)])
    expect(['changed.txt', 'sub/late', 'in/old.txt'].map(f => fs.readFileSync(path.join(dir, f), 'utf8'))).toEqual(['late\n', 'late\n', 'old'])
    expect(save().last).toMatch(/^it changed since/)
  }, 30_000)

  it('never touches a folder put at its path meanwhile', () => {
    const env = wrap('git', `case "$*" in *"--verify ${REF}") [ ! -d "${top}/wts/.removing-WH-1" ] || { mkdir -p "${dir}"; echo "gitdir: ${repo}/.git/worktrees/WH-1" > "${dir}/.git"; echo new > "${dir}/new"; };; esac`)
    expect(save(env)).toMatchObject({ code: 3, last: expect.stringMatching(/another folder was put in its place/) })
    expect([fs.readFileSync(path.join(dir, 'new'), 'utf8'), refs()]).toEqual(['new\n', [REF]])
  }, 30_000)

  it('what it is saved in was replaced meanwhile: the folder stays', () => {
    const swap = `c=$($real -C "${repo}" rev-parse ${REF}); $real -C "${repo}" update-ref ${REF} $($real -C "${repo}" -c user.name=t -c user.email=t@example.com commit-tree -m x -p $c^1 -p $c^2 $c^1^{tree})`
    expect(save(wrap('git', `case "$*" in *"worktree lock"*) ${swap};; esac`))).toMatchObject({ code: 3, last: expect.stringMatching(/no longer what was saved/) })
    expect(fs.readFileSync(path.join(dir, 'changed.txt'), 'utf8')).toBe('changed 2\n')
    // Once the removal has begun: what was checked gets another name.
    fs.rmSync(path.join(top, 'bin/git')); git(repo, 'update-ref', '-d', REF)
    const before = state(), r = save(wrap('rm', `case "$*" in "-f .git") ${swap.replaceAll('$real', 'git')};; esac`))
    expect([r.code, r.out.includes(`saved ${REF}-2`), restore(`${REF}-2`).code, state()]).toEqual([0, true, 0, before])
  }, 30_000)

  it('stopped once .gitignore is gone, it is finished by the next try', () => {
    const each = 'case "$*" in "-f -- "*) shift 2; for f; do $real -f "$f"; case $f in *.gitignore) exit 1;; esac; done; exit;; esac'
    expect(save(wrap('rm', `${each}\ncase "$*" in "-f .git") exit 1;; esac`)).code).toBe(1)
    expect([fs.existsSync(path.join(dir, '.gitignore')), save().code]).toEqual([false, 0])
  }, 30_000)

  it('files with several names go too', () => {
    for (let n = 0; n < 3; n++) fs.linkSync(path.join(dir, 'build/out.bin'), path.join(dir, `build/${n}`))
    expect([save().code, fs.existsSync(dir), git(repo, 'worktree', 'list').split('\n').length]).toEqual([0, false, 1])
  })

  it('a lock put on it meanwhile stays, with a file made since', () => {
    const env = wrap('git', `case "$*" in *"worktree lock"*) $real -C "${repo}" worktree lock --reason mine "${dir}"; echo later > "${dir}/later.txt";; esac`)
    expect([save(env).code, fs.existsSync(path.join(dir, 'later.txt'))]).toEqual([3, true])
  }, 30_000)

  it('finishes a removal stopped halfway from the first copy; a change made since keeps the rest', () => {
    const before = state(), half = `case "$*" in "-f -- "*) $real same.txt link; exit 1;; esac`
    expect(save(wrap('rm', half)).code).toBe(1)
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`locked ${REMOVING_SAVED} ${REF}`)
    put('changed.txt', 'later\n')
    expect(save()).toMatchObject({ code: 3, last: expect.stringMatching(/^it changed since/) })
    put('changed.txt', 'changed 2\n')
    const saved = git(repo, 'rev-parse', REF)
    git(repo, 'update-ref', REF, 'main')
    expect(save().last).toMatch(/no longer what was saved/)
    git(repo, 'update-ref', REF, saved)
    // Stopped again when only the empty folder is left.
    expect([save(wrap('rm', 'case "$*" in "-f .git") $real .git; kill -9 $PPID;; esac')).code, fs.readdirSync(dir)]).toEqual([1, []])
    git(repo, 'update-ref', REF, 'main')
    expect([save().last, fs.existsSync(dir)]).toEqual([expect.stringMatching(/no longer what was saved/), true])
    git(repo, 'update-ref', REF, saved)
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
    ['one in node_modules', /^node_modules\/local\/\.env\.local looks like a secret/, () => put('node_modules/local/.env.local', 'A=1')],
    ['a repository in the agents\' temporary files', /another repository is in it/, () => git(dir, 'init', '-q', `${TMP_DIR}/repo`)],
    ['one of another kind', /another repository is in it/, () => put('build/.hg/store', 'x')],
    ['its own .git made a repository', /leads elsewhere/, () => { fs.rmSync(path.join(dir, '.git')); git(top, 'init', '-q', dir); git(dir, 'commit', '-q', '--allow-empty', '-m', 'here only') }],
    ['a line a filter leaves out', /would not keep same\.txt as it is/, () => { git(repo, 'config', 'filter.d.clean', 'sed /^draft/d'); put('.gitattributes', 'same.txt filter=d\n'); put('same.txt', 'same\ndraft\n') }],
    ['line endings alone', /would not keep same\.txt as it is/, () => { put('.gitattributes', 'same.txt text eol=lf\n'); put('same.txt', 'same\r\n') }],
    ['links git would bring back as files', /would not keep link as it is/, () => git(repo, 'config', 'core.symlinks', 'false')],
    ['a big file staged, then deleted', /over 100 MB/, () => { fs.truncateSync(path.join(dir, NAMES[0]!), 101 << 20); git(dir, 'add', NAMES[0]!); fs.rmSync(path.join(dir, NAMES[0]!)) }],
    ['a big ignored one added by force', /over 100 MB/, () => { fs.truncateSync(path.join(dir, 'build/out.bin'), 101 << 20); git(dir, 'add', '-f', 'build/out.bin') }],
    ['a name with a line break', /control character/, () => put('two\nlines', 'x')],
    ['one that ends in a carriage return, ignored', /control character/, () => put('build/Icon\r', 'x')],
    ['references of its own', /references of its own/, () => git(dir, 'update-ref', 'refs/worktree/mine', 'HEAD')],
    ['one the clone only links to', /^certs\/my\.pem looks like a secret/, () => { put(pem, 'key'); fs.symlinkSync(path.join(dir, 'certs'), path.join(repo, 'certs')) }],
    ['a staged one, though the clone has it', /^certs\/my\.pem looks like a secret, and it was changed/, () => { for (const at of [dir, repo]) put(pem, 'key', at); git(dir, 'add', pem) }],
    ['one staged, then deleted', /^certs\/my\.pem looks like a secret, and it was changed/, () => { put(pem, 'key'); git(dir, 'add', pem); fs.rmSync(path.join(dir, pem)) }],
    ['a file a filter keeps in another form', /would not keep same\.txt as it is/, () => { git(repo, 'config', 'filter.d.clean', 'sed s/^/x/'); git(repo, 'config', 'filter.d.smudge', 'sed s/^x//'); put('.gitattributes', 'same.txt filter=d\n'); put('same.txt', 'other\n') }],
    ['a clone that borrows from another', /borrows from another/, () => { git(top, 'clone', '-q', 'repo', 'other'); put('.git/objects/info/alternates', `${top}/other/.git/objects\n`, repo) }],
    ['new files over 100 MB', /over 100 MB/, () => fs.truncateSync(path.join(dir, NAMES[0]!), 101 << 20)],
    ['staged ones too', /over 100 MB/, () => { fs.truncateSync(path.join(dir, NAMES[0]!), 101 << 20); git(dir, 'add', NAMES[0]!) }],
    ['another repository', /another repository is in it/, () => git(dir, 'init', '-q', 'nested')],
    ['an ignored one', /another repository is in it/, () => git(dir, 'init', '-q', 'build/nested')],
    ['a HEAD that cannot be read', /HEAD cannot be read/, () => put('node_modules/other/HEAD', 'x', dir, 0)],
    ['another worktree at its path', /leads elsewhere/, () => { git(top, 'clone', '-q', 'repo', 'other'); fs.renameSync(dir, path.join(top, 'aside')); git(path.join(top, 'other'), 'worktree', 'add', '-q', dir); put('same.txt', 'draft') }],
    ...([['core.autocrlf', 'true'], ['core.symlinks', 'true'], ['filter.d.clean', 'sed /^draft/d']] as const).map(([k, v]): [string, RegExp, () => void] =>
      [`${k} of its own`, /other settings/, () => { git(repo, 'config', 'extensions.worktreeConfig', 'true'); git(dir, 'config', '--worktree', k, v) }]),
    ['an ignored bare one', /another repository is in it/, () => git(dir, 'init', '-q', '--bare', 'build/bare')],
    ['a changed submodule', /a submodule, or/, () => git(dir, 'submodule', '--quiet', 'add', repo, 'module')],
    ['a merge under way', /under way/, () => put('MERGE_HEAD', git(dir, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', '--absolute-git-dir'))],
    ['a rebase under way', /under way/, () => fs.mkdirSync(git(dir, 'rev-parse', '--git-path', 'rebase-merge'))],
    ['a message kept for a commit to come', /under way in it \(SQUASH_MSG\)/, () => put('SQUASH_MSG', 'x', git(dir, 'rev-parse', '--absolute-git-dir'))],
    ['a pipe', /is no file, folder or link/, () => sh('mkfifo "$2/build/pipe"')],
    ['a commit that is on something else than a branch', /not on a branch/, () => { git(dir, 'update-ref', 'refs/other/a', 'HEAD'); git(dir, 'symbolic-ref', 'HEAD', 'refs/other/a') }],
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

  it('a secret the clone has too is thrown away, not saved', () => {
    for (const at of [dir, repo]) for (const f of ['.env.local', pem]) put(f, 'key', at)
    expect(save().code).toBe(0)
    expect(git(repo, 'ls-tree', '-r', '--name-only', REF)).not.toMatch(/pem|\.env/)
  })

  it('a file whose name differs from a tracked one only in its case, where git ignores case', ({ skip }) => {
    put('SAME.txt', 'another')
    if (fs.readFileSync(path.join(dir, 'same.txt'), 'utf8') === 'another') return skip()
    git(repo, 'config', 'core.ignoreCase', 'true')
    expect(save()).toMatchObject({ code: 3, last: expect.stringMatching(/git does not see SAME\.txt/) })
    expect([fs.readFileSync(path.join(dir, 'SAME.txt'), 'utf8'), refs()]).toEqual(['another', []])
  })

  it('the size of what is staged cannot be read', () => {
    expect(save(wrap('git', 'case "$*" in *"%(objectsize)") exit 1;; esac')).code).toBe(1)
    expect([save(wrap('git', 'case "$*" in *"%(objectsize)") exit 0;; esac')).last, refs()]).toEqual(['its new and changed files could not be measured', []])
  })

  it('any tool that fails, each time', () => {
    for (const tool of ['awk', 'cat', 'cksum', 'cp', 'find', 'id', 'ls', 'mount', 'mv', 'ps', 'readlink', 'sed', 'sleep', 'tr', 'xargs']) {
      const { code } = save(wrap(tool, 'exit 1'))
      fs.rmSync(path.join(top, 'bin', tool))
      expect([tool, code !== 0, fs.existsSync(dir)]).toEqual([tool, true, true])
    }
    expect(save().code).toBe(0)
  }, 60_000)

  it('it is a mount, something is mounted in it, or that cannot be known', () => {
    for (const [said, why] of [[`echo "disk on ${dir} type x"; exit`, /is a mount/], [`echo "disk on ${dir}/sub (x)"; exit`, /is a mount/], ['exit 1', /could not be listed/], ['exit 0', /could not be listed/]] as const)
      expect(save(wrap('mount', said))).toMatchObject({ code: 3, last: expect.stringMatching(why) })
    expect(refs()).toEqual([])
  }, 30_000)

  it.skipIf(process.getuid?.() === 0)('a file that cannot be read, a clone that cannot be written', () => {
    for (const f of ['closed', 'build']) put(`${f}/a.txt`, 'a')
    put('node_modules/a/shut', 'x')
    for (const f of ['closed', 'closed/a.txt', 'build', 'build/a.txt', 'node_modules/a/shut']) {
      fs.chmodSync(path.join(dir, f), 0)
      expect(save()).toMatchObject({ code: 3, last: expect.stringMatching(/cannot be read or removed|not everything in it can be read/) })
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
    // The one that started it, at work in the folder.
    const parent = spawnSync('sh', ['-c', 'cd "$0" && (cd / && sh -c "$1" sh "$2" "$0" "$3"); echo "$?"', dir, LEFTOVER_SAVE_SCRIPT, repo, REF], { cwd: top, encoding: 'utf8' })
    expect([parent.stdout.trim().split('\n').pop(), parent.stdout]).toEqual(['3', expect.stringMatching(/a process works in it/)])
    for (const f of ['find', 'lsof']) put(`bin/${f}`, '#!/bin/sh\nexit 1\n', top, 0o755)
    expect(save({ PATH: `${path.join(top, 'bin')}:${process.env.PATH}` })).toMatchObject({ code: 3, last: expect.stringMatching(/could not be listed/) })
  }, 30_000)

  it('its .git file or its index gone', () => {
    const at = git(dir, 'rev-parse', '--absolute-git-dir')
    for (const [f, why] of [[path.join(dir, '.git'), 'its .git file is missing'], [path.join(at, 'index'), 'its git index is missing']] as const) {
      fs.renameSync(f, path.join(top, 'kept'))
      expect([save().last, refs()]).toEqual([why, []])
      fs.renameSync(path.join(top, 'kept'), f)
    }
  })

  it('a link, not a worktree of the project, the project itself', () => {
    fs.symlinkSync(dir, dir = path.join(top, 'wts/WH-2'))
    expect(save()).toMatchObject({ code: 3, last: 'its folder is a link' })
    for (dir of [repo, path.join(top, 'wts')]) expect(save()).toMatchObject({ code: 3, last: 'the folder is not a worktree of the project' })
    expect([fs.existsSync(path.join(top, 'wts/WH-1/sub')), refs()]).toEqual([true, []])
  })
})
