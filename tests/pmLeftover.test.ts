import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LEFTOVER_DELETE_SCRIPT, LEFTOVER_RESTORE_SCRIPT, LEFTOVER_SAVE_SCRIPT, MOVED_LOCK } from '../server/utils/pmLeftover'
import { ARCHIVE, ARCHIVE_COPY, LEFTOVER_DAY, NO_SECRET, SECRET, archiveRef, leftoverRefusal } from '../shared/pm/leftover'
import { TMP_DIR, type Run, type Task } from '../shared/pm/run'

// Real git: a clone, and the folder of WH-1 with a local commit, staged, changed, deleted, new and ignored files.
let top: string, repo: string, dir: string, aside: string
const REF = `${ARCHIVE}WH-1`, NAMES = ['new file.txt', 'sub/é "q".txt', '-dash']
const run = (script: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync('sh', ['-c', script, 'sh', ...args], { cwd: top, encoding: 'utf8', env: { ...process.env, ...env } })
  return { code: r.status, out: r.stdout.trim(), last: r.stdout.trim().split('\n').pop()!, stderr: r.stderr }
}
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'protocol.file.allow=always', ...a], { cwd, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
  return r.stdout.trimEnd()
}
const put = (file: string, text: string, at = dir, mode = 0o644) => { fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true }); fs.writeFileSync(path.join(at, file), text, { mode }) }
const save = (env?: Record<string, string>, ref = REF) => run(LEFTOVER_SAVE_SCRIPT, [repo, dir, ref, aside], env)
const restore = (ref = REF, env?: Record<string, string>) => run(LEFTOVER_RESTORE_SCRIPT, [repo, dir, ref, aside], env)
const remove = (env?: Record<string, string>, name = 'WH-1') => run(LEFTOVER_DELETE_SCRIPT, [aside, name], env)
const at = (file = 'folder', name = 'WH-1') => path.join(aside, name, file)
// It was moved $days days ago.
const later = (days = 1, name = 'WH-1') => fs.writeFileSync(at('moved', name), `${Math.floor(Date.now() / 1000) - days * LEFTOVER_DAY}\n`)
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
  repo = path.join(top, 'repo'); dir = path.join(top, 'wts/WH-1'); aside = path.join(top, 'aside')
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

  it('what keeps a folder before any git: a task not done, one whose agent still runs, a branch another open task uses, an open or unread pull request', () => {
    const task = (id: string, more: Partial<Task> = {}) => ({ id, project: 'WH', step: { at: 1, since: 0, started: true }, ...more }) as Task
    const worker = (id: string, more: Partial<Run> = {}) => ({ task: id, role: 'worker', state: 'ended', branch: `task/${id}`, worktree: `/w/${id}`, ...more }) as Run
    const done = task('WH-1', { step: { at: 1, since: 0, started: true, done: true } as Task['step'] }), mine = worker('WH-1')
    const why = (t = done, others: Task[] = [], runs: Run[] = []) => leftoverRefusal(t, [t, ...others], [mine, ...runs], mine, '/w', 'ended')
    expect(why()).toBeUndefined()
    for (const state of ['working', 'waiting', 'todo'] as const) expect(why(task('WH-1', { state }))).toMatch(/not done/)
    expect(why(done, [], [worker('WH-1', { state: 'running', worktree: '/other/WH-1' })])).toMatch(/agent still runs/)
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
    git(repo, 'update-ref', REF, git(dir, 'commit-tree', files, '-p', head, '-p', staged, '-m', `wherdr: left in WH-1${more}`))
    git(repo, 'worktree', 'remove', '--force', dir)
    return before
  }

  it.each(['moved', 'deleted', 'making'])('preserves a missing locked checkout at the %s restore path', (mode) => {
    if (mode === 'moved') expect(save().code).toBe(0)
    else byHand('')
    const target = mode === 'making' ? at('making') : dir
    git(repo, '-c', 'worktree.useRelativePaths=true', 'worktree', 'add', '-q', '--lock', '--reason', 'offline', '--detach', target)
    const admin = git(target, 'rev-parse', '--absolute-git-dir')
    fs.renameSync(target, path.join(top, 'offline'))
    const before = git(repo, 'worktree', 'list', '--porcelain')
    expect([restore().code, fs.existsSync(dir), git(repo, 'worktree', 'list', '--porcelain')]).toEqual([3, false, before])
    expect(fs.readFileSync(path.join(admin, 'locked'), 'utf8').trim()).toBe('offline')
  })

  it('refuses a record for a different clone, folder or archive', () => {
    expect(save().code).toBe(0)
    const record = fs.readFileSync(at('record'), 'utf8')
    for (const field of ['repo', 'dir', 'ref']) {
      fs.writeFileSync(at('record'), record.replace(`${field} `, `${field} other-`))
      expect([field, restore().code, fs.existsSync(at()), fs.existsSync(dir)]).toEqual([field, 3, true, false])
    }
  })

  const otherSave = () => git(repo, 'commit-tree', 'main^{tree}', '-p', `${REF}^1`, '-p', `${REF}^2`, '-m', 'wherdr: left in WH-1')
  it('refuses conflicting saves without a record but skips an incomplete save', () => {
    const before = byHand(''), copy = `${ARCHIVE_COPY}WH-1`
    git(repo, 'update-ref', copy, REF)
    git(repo, 'update-ref', REF, otherSave())
    expect([restore().code, fs.existsSync(dir)]).toEqual([3, false])
    git(repo, 'update-ref', REF, git(repo, 'commit-tree', 'main^{tree}', '-m', 'wherdr: left in WH-1'))
    expect([restore().code, state()]).toEqual([0, before])
  })

  it('after interrupted deletion restores only a save matching the record', () => {
    const before = state(), copy = `${ARCHIVE_COPY}WH-1`
    expect(save().code).toBe(0)
    const original = git(repo, 'rev-parse', REF)
    fs.renameSync(at(), at('deleting'))
    git(repo, 'update-ref', REF, otherSave())
    git(repo, 'update-ref', copy, REF)
    const list = git(repo, 'worktree', 'list', '--porcelain')
    expect([restore().code, fs.existsSync(dir), git(repo, 'worktree', 'list', '--porcelain')]).toEqual([3, false, list])
    git(repo, 'update-ref', copy, original)
    expect([restore().code, state()]).toEqual([0, before])
  })

  it('does not create the private folder on delete or restore through a link', () => {
    byHand('')
    expect([remove().code, fs.existsSync(aside)]).toEqual([3, false])
    fs.symlinkSync(top, aside)
    expect([restore().code, fs.existsSync(dir), fs.existsSync(path.join(top, 'WH-1'))]).toEqual([3, false, false])
  })

  it('refuses concurrent restore, delete and save while making the folder', async () => {
    const before = byHand('\n\nBranch: task/WH-1')
    const env = wrap('git', 'case "$*" in *"read-tree -u --reset"*) echo ready; read -r resume || exit 1;; esac')
    const p = spawn('sh', ['-c', LEFTOVER_RESTORE_SCRIPT, 'sh', repo, dir, REF, aside], { cwd: top, env: { ...process.env, ...env } })
    const closed = once(p, 'close')
    try {
      const [ready] = await Promise.race([once(p.stdout, 'data'), closed])
      expect(String(ready).trim()).toBe('ready')
      const busy = { code: 3, last: 'the private folder is busy' }
      expect(restore()).toMatchObject(busy)
      expect(remove()).toMatchObject(busy)
      expect(save()).toMatchObject(busy)
    } finally {
      p.stdin.end('resume\n')
      await closed
    }
    expect([p.exitCode, state(), fs.readdirSync(aside)]).toEqual([0, before, []])
  })

  it.each([
    ['read-tree -u --reset', false],
    ['read-tree --reset', false],
    ['read-tree --reset', true],
  ] as const)('keeps work written before %s (staged: %s) when retried', (command, staged) => {
    byHand('\n\nBranch: task/WH-1')
    const making = at('making')
    restore(REF, wrap('git', `case "$*" in *"${command}"*) kill -9 $PPID; exit 1;; esac`))
    put('changed.txt', 'late\n', making)
    if (staged) {
      git(making, 'add', 'changed.txt')
      put('changed.txt', 'later\n', making)
    }
    expect(restore().code).toBe(3)
    expect(fs.existsSync(dir)).toBe(false)
    expect(fs.readFileSync(path.join(making, 'changed.txt'), 'utf8')).toBe(staged ? 'later\n' : 'late\n')
    if (staged) expect(git(making, 'show', ':changed.txt')).toBe('late')
  })

  it('on its branch, staged files staged; on none when that one is in use', () => {
    const before = byHand('\n\nBranch: task/WH-1')
    expect([restore().last, state()]).toEqual(['branch task/WH-1', before])
    expect(restore()).toMatchObject({ code: 3, last: 'its folder is already there' })
    git(repo, 'worktree', 'move', dir, path.join(top, 'other'))
    expect([restore().last, state().slice(1)]).toEqual(['detached', before.slice(1)])
    // So it is while another folder rebases it.
    git(repo, 'worktree', 'remove', '--force', dir)
    git(path.join(top, 'other'), 'stash', '-qu')
    const editor = `sh -c 'echo break > "$1.new" && cat "$1" >> "$1.new" && mv "$1.new" "$1"' sh`
    const rebase = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'rebase', '-i', '--root'], {
      cwd: path.join(top, 'other'), env: { ...process.env, GIT_SEQUENCE_EDITOR: editor },
    })
    expect(rebase.status).toBe(0)
    expect([git(path.join(top, 'other'), 'branch', '--show-current'), restore().last, state().slice(1)]).toEqual(['', 'detached', before.slice(1)])
  }, 30_000)

  it('makes its branch again when it is gone; nothing saved: nothing done', () => {
    const before = byHand('\n\nBranch: task/WH-1')
    git(repo, 'branch', '-D', 'task/WH-1')
    expect([restore().last, state()]).toEqual(['branch task/WH-1', before])
    dir = path.join(top, 'wts/WH-9')
    expect([restore(`${ARCHIVE}WH-9`).code, fs.existsSync(dir)]).toEqual([3, false])
  }, 30_000)
})

describe('saving what is left, then moving the folder aside', () => {
  it('moves it as a whole, and back as it was, its index and its ignored files too', () => {
    const before = state(), at_ = fs.statSync(dir).ino, tip = git(dir, 'rev-parse', 'HEAD'), r = save()
    expect([r.code, r.out.split('\n')[0], r.last]).toEqual([0, `saved ${REF}`, `moved ${path.join(aside, 'WH-1')}`])
    if (run('command -v timeout || command -v gtimeout', []).code === 0) expect(r.out).toMatch(/^ignored \d+ build\/$/m)
    expect([fs.existsSync(dir), fs.statSync(at()).ino, fs.existsSync(at('folder/build/out.bin')), fs.statSync(aside).mode & 0o777]).toEqual([false, at_, true, 0o700])
    expect([refs(), git(repo, 'rev-parse', `${ARCHIVE_COPY}WH-1`), git(repo, 'rev-parse', 'task/WH-1')]).toEqual([[REF], git(repo, 'rev-parse', REF), tip])
    expect([save().last, git(repo, 'worktree', 'list', '--porcelain')]).toEqual([r.last, expect.stringContaining(`locked ${MOVED_LOCK}`)])
    expect([restore().last, state(), fs.statSync(dir).ino, fs.existsSync(path.join(dir, 'build/out.bin'))]).toEqual(['branch task/WH-1', before, at_, true])
    expect([fs.readdirSync(aside), git(repo, 'worktree', 'list', '--porcelain').includes('locked')]).toEqual([[], false])
  }, 30_000)

  it('deletes it a day later, not before; all of it comes back from what was saved, after the branch is deleted and git gc', () => {
    // A mode git was told not to look at is saved too.
    git(repo, 'config', 'core.fileMode', 'false'); fs.chmodSync(path.join(dir, 'same.txt'), 0o755)
    const before = state()
    save()
    expect([remove().last, fs.existsSync(at())]).toEqual([expect.stringMatching(/less than a day ago/), true])
    later(0.99); expect(remove().code).toBe(3)
    later(); expect(remove()).toMatchObject({ code: 0, stderr: '' })
    expect([fs.readdirSync(aside), git(repo, 'worktree', 'list').split('\n').length, refs()]).toEqual([[], 1, [REF]])
    git(repo, 'branch', '-D', 'task/WH-1'); git(repo, 'symbolic-ref', REF, 'refs/heads/main')
    git(repo, 'reflog', 'expire', '--expire=now', '--all'); git(repo, 'gc', '-q', '--prune=now')
    // One of its two names is enough; one that leads to a branch is not read.
    expect([restore().last, state(), fs.existsSync(path.join(dir, 'build'))]).toEqual(['branch task/WH-1', before, false])
    // The branch is not published with it: neither a push nor a clone takes the saved work.
    git(top, 'init', '-q', '--bare', 'origin.git'); git(repo, 'push', '-q', '--all', path.join(top, 'origin.git'))
    expect(git(path.join(top, 'origin.git'), 'for-each-ref', 'refs/wherdr*')).toBe('')
  }, 30_000)

  it('all of it comes back to a clone that shows a part of itself, each file by the attributes saved with it, past a submodule nobody opened', () => {
    git(repo, 'submodule', '--quiet', 'add', repo, 'module'); git(repo, 'commit', '-qm', 'module')
    git(repo, 'worktree', 'add', '-q', '-b', 'task/WH-2', dir = path.join(top, 'wts/WH-2'))
    put('new.txt', 'new'); git(repo, 'config', 'submodule.recurse', 'true'); git(dir, 'update-index', '--split-index')
    put('.gitattributes', 'same.txt text eol=crlf\n'); fs.rmSync(path.join(dir, 'same.txt')); git(dir, 'checkout', '--', 'same.txt')
    const before = state().slice(1), ref = archiveRef(dir)
    expect(fs.readFileSync(path.join(dir, 'same.txt'), 'utf8')).toBe('same\r\n')
    git(repo, 'sparse-checkout', 'set', '--no-cone', '/same.txt')
    expect(save({}, ref).code).toBe(0); later(1, 'WH-2')
    expect([remove({}, 'WH-2').code, restore(ref).code, state().slice(1)]).toEqual([0, 0, before])
  }, 30_000)

  it('saves each work under a name of its own, never over another one, never through a name that leads to a branch', () => {
    expect(['/w/WH-1', '/w/WH-2'].map(archiveRef)).toEqual([REF, `${ARCHIVE}WH-2`])
    git(repo, 'symbolic-ref', `${ARCHIVE_COPY}WH-1`, 'refs/heads/export')
    expect(save().out).toContain(`saved ${REF}-2\n`)
    expect([git(repo, 'branch', '--list', 'export'), git(repo, 'rev-parse', `${ARCHIVE_COPY}WH-1-2`)]).toEqual(['', git(repo, 'rev-parse', `${REF}-2`)])
    restore(`${REF}-2`); put('later.txt', 'later')
    const before = state()
    expect(save().out).toContain(`saved ${REF}-3\n`)
    // Another folder at its path since: neither is touched.
    git(repo, 'worktree', 'add', '-q', '--detach', dir); put('other.txt', 'other')
    expect([restore(`${REF}-3`).last, save().out.split('\n')[0], fs.readdirSync(aside).sort()]).toEqual(['its folder is already there', `saved ${REF}-4`, ['WH-1-3', 'WH-1-4']])
    expect([restore(`${REF}-3`).code, state()]).toEqual([0, before])
  }, 30_000)

  it('it cannot be renamed, or was written to meanwhile: it stays where it is', () => {
    const before = state()
    const cases: [string, string, RegExp][] = [['git', 'case "$*" in *"worktree move"*) exit 1;; esac', /could not be moved/], ['stat', `case "$*" in *"${aside}") echo "1 1"; exit;; esac`, /on another disk/],
      ['git', `case "$*" in *rev-list*) echo late > "${dir}/build/late";; esac`, /build was written while/]]
    for (const [tool, body, why] of cases) {
      expect(save(wrap(tool, body))).toMatchObject({ code: 3, last: expect.stringMatching(why) })
      fs.rmSync(path.join(top, 'bin', tool))
      expect([state(), fs.readdirSync(aside), git(repo, 'worktree', 'list', '--porcelain').includes('locked')]).toEqual([before, [], false])
    }
    fs.rmSync(aside, { recursive: true }); fs.symlinkSync(top, aside)
    expect([save().last, state()]).toEqual(['the private folder cannot be used', before])
  }, 30_000)

  it('git is cut short after its rename, before it notes where to: the folder is noted there', () => {
    const before = state(), half = 'case "$*" in *"worktree move"*) for to; do from=$last last=$to; done; mv "$from" "$last"; exit 1;; esac'
    expect(save(wrap('git', half))).toMatchObject({ code: 0, last: `moved ${path.join(aside, 'WH-1')}` })
    expect([restore(REF, wrap('git', half)).last, state(), fs.readdirSync(aside)]).toEqual(['branch task/WH-1', before, []])
    fs.rmSync(path.join(top, 'bin/git')); save(); later(); remove()
    expect([restore(REF, wrap('git', half)).last, state(), fs.readdirSync(aside)]).toEqual(['branch task/WH-1', before, []])
    // The same, and killed right there; the next deletion finds nothing there.
    fs.rmSync(path.join(top, 'bin/git')); save(); later(); remove()
    git(repo, 'config', 'worktree.useRelativePaths', 'true')
    restore(REF, wrap('git', half.replace('exit 1', 'kill $PPID; exit 1'))); fs.rmSync(path.join(top, 'bin/git'))
    remove(); restore()
    expect([state(), git(repo, 'worktree', 'list', '--porcelain')]).toEqual([before, expect.stringContaining(`worktree ${dir}\n`)])
    git(repo, 'config', '--unset', 'worktree.useRelativePaths')
    // And after a deletion that was too.
    save(); later()
    remove(wrap('mv', 'case "$*" in *deleting) kill $PPID; exit 1;; esac')); fs.rmSync(path.join(top, 'bin/mv'))
    restore(REF, wrap('git', half.replace('exit 1', 'kill $PPID; exit 1'))); fs.rmSync(path.join(top, 'bin/git'))
    expect([fs.existsSync(at('checked')), fs.existsSync(dir)]).toEqual([true, true])
    expect([remove().last, state(), fs.readdirSync(aside)]).toEqual(['it was moved back', before, []])
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`worktree ${dir}\n`)
  }, 30_000)

  it('leaves the other folders of the clone alone, and does not mind relative paths', () => {
    const before = state(), other = path.join(top, 'wts/WH-2')
    // A folder of another clone, where this one had a folder too.
    git(repo, 'worktree', 'add', '-q', '--detach', other); fs.rmSync(other, { recursive: true })
    git(top, 'clone', '-q', 'repo', 'other'); git(path.join(top, 'other'), 'worktree', 'add', '-q', '-b', 'theirs', other)
    git(repo, 'config', 'worktree.useRelativePaths', 'true')
    const theirs = fs.readFileSync(path.join(other, '.git'), 'utf8')
    expect([save().code, restore().code, state(), fs.readFileSync(path.join(other, '.git'), 'utf8')]).toEqual([0, 0, before, theirs])
  })

  it('a first name moved to other work by mistake: the second one is brought back', () => {
    const before = state()
    save(); later(); remove()
    git(repo, 'checkout', '-q', '-b', 'side'); git(repo, 'commit', '-q', '--allow-empty', '-m', 'side'); git(repo, 'checkout', '-q', 'main'); git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'side')
    git(repo, 'update-ref', REF, 'main')
    expect([restore().code, state()]).toEqual([0, before])
  })

  const moved = (f: string) => fs.writeFileSync(at(`folder/${f}`), 'late\n')
  const admin = () => fs.readFileSync(at('record'), 'utf8').match(/^admin (.*)$/m)![1]!
  it.each<[string, RegExp, () => unknown]>([
    ['a file changed', /changed\.txt was written/, () => moved('changed.txt')],
    ['an ignored one written', /build\/late was written|build was written/, () => moved('build/late')],
    ['an ignored one overwritten with an old date', /files changed since/, () => { moved('build/out.bin'); fs.utimesSync(at('folder/build/out.bin'), 1, 1) }],
    ['one changed, its date put back', /changed\.txt is not what was saved/, () => { const s = fs.statSync(at('folder/changed.txt')); moved('changed.txt'); fs.utimesSync(at('folder/changed.txt'), s.atime, s.mtime) }],
    ['a new one, its dates put back', /extra is not in what was saved/, () => { const s = fs.statSync(at()); moved('extra'); fs.utimesSync(at('folder/extra'), 1, 1); fs.utimesSync(at(), s.atime, s.mtime) }],
    ['a folder replaced by a link', /was written|is not what was saved/, () => { fs.renameSync(at('folder/sub'), path.join(top, 'sub')); fs.symlinkSync(path.join(top, 'sub'), at('folder/sub')) }],
    ['something staged', /staged files changed/, () => git(at(), 'update-index', '--add', '--cacheinfo', `100644,${git(at(), 'rev-parse', 'HEAD:same.txt')},base.txt`)],
    ['an ignored file marked for addition', /git add -N/, () => git(at(), 'add', '-Nf', 'build/out.bin')],
    ['one hidden from git', /hidden from git/, () => git(at(), 'update-index', '--assume-unchanged', 'same.txt')],
    ['a commit', /its commit or its staged/, () => git(at(), 'commit', '-q', '--allow-empty', '--only', '-m', 'more')],
    ['a merge under way', /under way/, () => fs.writeFileSync(path.join(admin(), 'MERGE_HEAD'), '')],
    ['its .git file leading elsewhere', /leads elsewhere/, () => fs.writeFileSync(at('folder/.git'), `gitdir: ${repo}/.git\n`)],
    ['git at work in it', /git is at work/, () => fs.writeFileSync(path.join(admin(), 'index.lock'), '')],
    ['another folder in its place', /is not the folder that was moved/, () => { fs.renameSync(at(), path.join(top, 'was')); spawnSync('cp', ['-Rp', path.join(top, 'was'), at()]) }],
    ['a different device', /is not the folder that was moved/, () => fs.writeFileSync(at('record'), fs.readFileSync(at('record'), 'utf8').replace(/^device .+$/m, 'device -1'))],
    ['its first name on another commit', /WH-1 is no longer what was saved/, () => git(repo, 'update-ref', REF, 'main')],
    ['its second name gone', /copy\/WH-1 is no longer what was saved/, () => git(repo, 'update-ref', '-d', `${ARCHIVE_COPY}WH-1`)],
    ['a name that leads to a branch', /WH-1 is no longer what was saved/, () => { git(repo, 'branch', 'export', REF); git(repo, 'symbolic-ref', REF, 'refs/heads/export') }],
    ['settings that changed', /for some folders or branches only/, () => { git(repo, 'config', '--file', path.join(top, 'some'), 'core.eol', 'crlf'); git(repo, 'config', 'includeIf.onbranch:x.path', path.join(top, 'some')) }],
    ['a clock put back', /less than a day ago/, () => later(-2)],
  ])('a day later, %s: never deleted', (_what, why, make) => {
    save(); later(); make()
    expect(remove()).toMatchObject({ code: 3, last: expect.stringMatching(why) })
    expect([fs.existsSync(at('folder/changed.txt')), fs.existsSync(at('record')), git(repo, 'worktree', 'list').split('\n').length]).toEqual([true, true, 2])
  }, 30_000)

  it('a day later, a process in it: never deleted, and the process goes on', async () => {
    save(); later()
    const p = spawn('sh', ['-c', 'echo; exec sleep 60'], { cwd: at('folder/sub') })
    await once(p.stdout, 'data')
    const refused = [expect.stringMatching(new RegExp(`a process works in it \\(pid .*${p.pid}`)), null]
    expect([remove().last, p.exitCode ?? p.signalCode, fs.existsSync(at())]).toEqual([...refused, true])
    // Nor once a deletion was cut short.
    fs.writeFileSync(at('checked'), ''); fs.renameSync(at(), at('deleting'))
    expect([remove().last, p.exitCode ?? p.signalCode]).toEqual(refused)
    fs.renameSync(at('deleting'), at())
    p.kill(); await once(p, 'close')
    fs.symlinkSync(path.join(aside, 'WH-1'), path.join(aside, 'WH-8'))
    for (const name of ['', '..', 'WH-1/folder', 'WH-8', 'WH-9']) expect([name, remove({}, name).code]).toEqual([name, 3])
    // Git can write no index for it while it is compared.
    const held = wrap('git', `case "$*" in *hash-object*) [ -f "${admin()}/index.lock" ] || : > "${top}/open";; esac`)
    expect([remove(held).code, fs.existsSync(path.join(top, 'open'))]).toEqual([0, false])
  }, 30_000)

  it.each(['on isolation', 'during the last inventory'] as const)('keeps a backdated edit %s', (when) => {
    save(); later()
    const file = at('deleting/build/out.bin')
    const edit = `echo late > "${file}"; touch -t 200001010000 "${file}"; exit 0`
    const env = when === 'on isolation'
      ? wrap('mv', `case "$*" in *deleting) "$real" "$@" || exit 1; ${edit};; esac`)
      : wrap('perl', `case "$*" in *Digest::SHA*) if [ -f "${file}" ]; then "$real" "$@" || exit 1; ${edit}; fi;; esac`)
    expect(remove(env).code).toBe(3)
    expect(fs.readFileSync(file, 'utf8')).toBe('late\n')
    expect(fs.existsSync(path.join(admin(), 'index.lock'))).toBe(false)
  })

  it.each(['partial', 'gone'] as const)('preserves newly staged work on retry when the tree is %s', (tree) => {
    save(); later()
    const stop = tree === 'gone' ? '"$real" "$@"' : '"$real" "$2/changed.txt"'
    expect(remove(wrap('rm', `case "$*" in *deleting) ${stop}; exit 1;; esac`)).code).toBe(1)
    fs.rmSync(path.join(top, 'bin/rm'))
    const index = path.join(admin(), 'index'), oid = git(repo, 'rev-parse', 'HEAD:same.txt')
    expect(fs.existsSync(`${index}.lock`)).toBe(false)
    const args = [`--git-dir=${admin()}`, `--work-tree=${repo}`]
    git(repo, ...args, 'update-index', '--add', '--cacheinfo', `100644,${oid},later.txt`)
    expect(remove().code).toBe(3)
    expect(git(repo, ...args, 'rev-parse', ':later.txt')).toBe(oid)
    expect(fs.existsSync(`${index}.lock`)).toBe(false)
    expect(fs.existsSync(at('record'))).toBe(true)
  })

  it('finishes an interrupted registration removal only after the index and registration are gone', () => {
    const before = state()
    save(); later()
    const a = admin()
    // Git unlinks admin files one at a time; gitdir can disappear before index.
    expect(remove(wrap('git', `case "$*" in *"worktree remove"*) rm "${a}/gitdir"; kill -9 $PPID; exit 1;; esac`)).code).toBeNull()
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(at())
    const index = fs.readFileSync(path.join(a, 'index'))
    expect(remove().code).toBe(3)
    expect(fs.readFileSync(path.join(a, 'index'))).toEqual(index)
    for (const name of fs.readdirSync(a)) {
      if (!['locked', 'index.lock', 'HEAD'].includes(name)) fs.rmSync(path.join(a, name), { recursive: true })
    }
    expect(remove().code).toBe(3)
    fs.rmSync(path.join(a, 'HEAD'))
    fs.renameSync(at('removing'), at('missing'))
    expect([remove().code, fs.existsSync(at('record'))]).toEqual([3, true])
    fs.renameSync(at('missing'), at('removing'))
    fs.mkdirSync(at('making'))
    expect([remove().code, fs.existsSync(at('record'))]).toEqual([3, true])
    fs.rmdirSync(at('making'))
    fs.writeFileSync(at('unknown'), 'late')
    expect([remove().code, fs.existsSync(at('record'))]).toEqual([3, true])
    fs.rmSync(at('unknown'))
    git(repo, 'update-ref', REF, 'main')
    expect([remove().code, fs.existsSync(at('record'))]).toEqual([3, true])
    git(repo, 'update-ref', REF, `${ARCHIVE_COPY}WH-1`)
    expect(remove(wrap('git', 'case "$*" in *"worktree list"*) exit 1;; esac')).code).toBe(3)
    const checked = fs.readFileSync(at('checked'))
    fs.writeFileSync(at('checked'), '1 2\n')
    expect([remove().code, fs.existsSync(at('record'))]).toEqual([3, true])
    fs.writeFileSync(at('checked'), checked)
    git(repo, 'worktree', 'add', '-q', '--detach', at())
    fs.renameSync(at(), path.join(top, 'other'))
    expect([remove().code, fs.existsSync(at('record'))]).toEqual([3, true])
    fs.renameSync(path.join(top, 'other'), at())
    git(repo, 'worktree', 'move', at(), path.join(top, 'other'))
    expect([remove().code, fs.readdirSync(aside), fs.readdirSync(a).sort()]).toEqual([0, [], ['index.lock', 'locked']])
    expect([restore().code, state()]).toEqual([0, before])
  })

  it('a deletion cut short goes on, unless something was written to it since', () => {
    save(); later()
    expect(remove(wrap('rm', 'case "$*" in *deleting) $real "$2/changed.txt"; exit 1;; esac')).code).toBe(1)
    fs.rmSync(path.join(top, 'bin/rm')); spawnSync('sleep', ['0.1']); fs.writeFileSync(at('deleting/late.txt'), 'late')
    expect([remove().last, fs.existsSync(at('deleting/late.txt'))]).toEqual([expect.stringMatching(/was written to while/), true])
    fs.utimesSync(at('deleting/late.txt'), 1, 1)
    expect([remove().last, fs.readFileSync(at('deleting/late.txt'), 'utf8')]).toEqual([expect.stringMatching(/was written to while/), 'late'])
    git(repo, 'update-ref', REF, 'main')
    expect([remove().last, git(repo, 'update-ref', REF, `${ARCHIVE_COPY}WH-1`)]).toEqual([expect.stringMatching(/is no longer what was saved/), ''])
    // What was saved comes back all the same.
    expect([restore().code, fs.readFileSync(path.join(dir, 'changed.txt'), 'utf8')]).toEqual([0, 'changed 2\n'])
    fs.rmSync(at('deleting/late.txt'))
    expect([remove().code, fs.readdirSync(aside), fs.existsSync(dir), git(repo, 'worktree', 'list').split('\n').length]).toEqual([0, [], true, 2])
  }, 30_000)

  // Everything is killed before, then after, each command that changes something.
  const crash = async (script: string, args: string[], when: string, nth: number) => {
    fs.rmSync(path.join(top, 'count'), { force: true })
    for (const tool of ['git', 'mkdir', 'mv', 'rm', 'rmdir', 'touch', 'date', 'sync']) {
      const which = tool === 'git' ? 'case "$*" in *"worktree list"*) exec $real "$@";; *update-ref*|*worktree*|*read-tree*|*"checkout -q"*) ;; *) exec $real "$@";; esac\n' : ''
      wrap(tool, `${which}echo >> "${top}/count"; [ "$(wc -l < "${top}/count")" -eq ${nth} ] || exec $real "$@"\n${when === 'after' ? '$real "$@"' : ''}\nkill -9 0`)
    }
    const p = spawn('sh', ['-c', script, 'sh', ...args], { cwd: top, detached: true, stdio: 'ignore', env: { ...process.env, PATH: `${path.join(top, 'bin')}:${process.env.PATH}` } })
    await once(p, 'close')
    fs.rmSync(path.join(top, 'bin'), { recursive: true })
    return p.signalCode === 'SIGKILL'
  }
  const steps: [string, string, (before: unknown) => void][] = [
    ['the move', LEFTOVER_SAVE_SCRIPT, () => expect([save().last, fs.existsSync(dir)]).toEqual([`moved ${path.join(aside, 'WH-1')}`, false])],
    ['the deletion', LEFTOVER_DELETE_SCRIPT, () => { if (fs.existsSync(path.join(aside, 'WH-1'))) expect(remove().code).toBe(0) }],
    ['the move back', LEFTOVER_RESTORE_SCRIPT, () => {}],
    ['the restore from what was saved', LEFTOVER_RESTORE_SCRIPT, () => {}],
  ]
  it.each(steps.flatMap(([what, script, go]) => ['before', 'after'].map(when => [what, when, script, go] as const)))('%s, killed %s each command that changes something: the next try finishes, nothing is lost', async (what, when, script, go) => {
    const before = state()
    let nth = 1
    for (; ; nth++) {
      if (script !== LEFTOVER_SAVE_SCRIPT) save()
      if (script === LEFTOVER_DELETE_SCRIPT || what.includes('saved')) later()
      if (what.includes('saved')) remove()
      const killed = await crash(script, script === LEFTOVER_DELETE_SCRIPT ? [aside, 'WH-1'] : [repo, dir, REF, aside], when, nth)
      go(before)
      if (fs.existsSync(path.join(aside, 'WH-1')) || !fs.existsSync(dir)) {
        // Cut short at its very end, the folder is back and only its record was left.
        const there = fs.existsSync(dir), r = restore()
        expect([nth, r.code === 0 || (there && r.last === 'its folder is already there')]).toEqual([nth, true])
      }
      expect([nth, state(), fs.readdirSync(aside), refs(), git(repo, 'worktree', 'list', '--porcelain').includes('locked')]).toEqual([nth, before, [], [REF], false])
      if (!killed) break
      for (const name of [REF, `${ARCHIVE_COPY}WH-1`]) git(repo, 'update-ref', '-d', name)
    }
    expect(nth).toBeGreaterThan(5)
  }, 360_000) // Each case walks every interruption point; macOS deletion can exceed three minutes.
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
    ['another worktree at its path', /leads elsewhere/, () => { git(top, 'clone', '-q', 'repo', 'other'); fs.renameSync(dir, path.join(top, 'elsewhere')); git(path.join(top, 'other'), 'worktree', 'add', '-q', dir); put('same.txt', 'draft') }],
    ...([['core.autocrlf', 'true'], ['core.symlinks', 'true'], ['filter.d.clean', 'sed /^draft/d']] as const).map(([k, v]): [string, RegExp, () => void] =>
      [`${k} of its own`, /other settings/, () => { git(repo, 'config', 'extensions.worktreeConfig', 'true'); git(dir, 'config', '--worktree', k, v) }]),
    ...([['core.autocrlf', 'true'], ['core.symlinks', 'true']] as const).map(([k, v]): [string, RegExp, () => void] =>
      [`${k} on some branches only`, /for some folders or branches only/, () => { git(repo, 'config', '--file', path.join(top, 'some'), k, v); git(repo, 'config', 'includeIf.onbranch:**.path', path.join(top, 'some')) }]),
    ...([['tab', '\t'], ['line break', '\n']] as const).map(([name, separator]): [string, RegExp, () => void] =>
      [`a conditional settings path with a ${name}`, /for some folders or branches only/, () => {
        const file = path.join(top, `some${separator}settings`)
        git(repo, 'config', '--file', file, 'core.eol', 'crlf')
        git(repo, 'config', 'includeIf.onbranch:other.path', file)
      }]),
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
    expect([git(repo, 'worktree', 'list', '--porcelain').includes(MOVED_LOCK), fs.existsSync(at())]).toEqual([false, false])
    // Not even a secret's content reached git.
    if (fs.existsSync(path.join(dir, pem)) && !/changed/.test(r.last)) expect(() => git(repo, 'cat-file', '-e', git(repo, 'hash-object', path.join(dir, pem)))).toThrow()
  })

  it('a name of a person in settings for some folders is no reason', () => {
    git(repo, 'config', '--file', path.join(top, 'some'), 'user.name', 'me'); git(repo, 'config', 'includeIf.gitdir:**.path', path.join(top, 'some'))
    expect(save().code).toBe(0)
  })

  it('a secret the clone has too is not saved', () => {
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
    const before = state()
    for (const tool of ['awk', 'cat', 'cksum', 'cp', 'date', 'find', 'id', 'ls', 'mkdir', 'mount', 'mv', 'perl', 'ps', 'readlink', 'sed', 'stat', 'touch', 'tr', 'xargs']) {
      const { code } = save(wrap(tool, 'exit 1'))
      fs.rmSync(path.join(top, 'bin', tool))
      expect([tool, code !== 0]).toEqual([tool, true])
      if (!fs.existsSync(dir)) expect([tool, restore().code]).toEqual(['date', 0])
      expect([tool, state(), fs.existsSync(at())]).toEqual([tool, before, false])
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
    const parent = spawnSync('sh', ['-c', 'cd "$0" && (cd / && sh -c "$1" sh "$2" "$0" "$3" "$4"); echo "$?"', dir, LEFTOVER_SAVE_SCRIPT, repo, REF, aside], { cwd: top, encoding: 'utf8' })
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
