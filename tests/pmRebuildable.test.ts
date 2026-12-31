import { execFileSync, spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SETUP_SCRIPT, prepareWorktree } from '../server/utils/pmDeps'
import { REBUILDABLE_REMOVE_SCRIPT, REBUILDABLE_REMOVING } from '../server/utils/pmRebuildable'

interface Fixture {
  root: string
  repo: string
  tree: string
  marker: string
  git: (cwd: string, ...args: string[]) => string
  put: (relative: string, contents?: string, base?: string) => string
  cleanup: (folders: string[], from?: string, at?: string, env?: NodeJS.ProcessEnv, head?: string) => SpawnSyncReturns<string>
}

function fixture(visit: (f: Fixture) => void | Promise<void>) {
  return async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-rebuildable-')))
    try { await visit(setup(root)) } finally { fs.rmSync(root, { force: true, recursive: true }) }
  }
}

function setup(root: string): Fixture {
  const repo = path.join(root, 'clone'), tree = path.join(root, 'task')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()
  git(root, 'init', '-q', repo)
  fs.writeFileSync(path.join(repo, '.gitignore'), '/node_modules/\n/build/\n/out/\n/parent/cache/\n')
  fs.writeFileSync(path.join(repo, 'source'), 'committed')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'initial')
  git(repo, 'worktree', 'add', '-q', '-b', 'task/test', tree)
  const admin = git(tree, 'rev-parse', '--absolute-git-dir'), marker = path.join(admin, 'wherdr-setup')
  fs.writeFileSync(marker, '')
  const put = (relative: string, contents = 'keep me', base = tree) => {
    const file = path.join(base, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, contents)
    return file
  }
  const cleanup = (folders: string[], from = repo, at = tree, env = process.env, head = 'refs/heads/task/test') => spawnSync('sh',
    ['-c', REBUILDABLE_REMOVE_SCRIPT, 'sh', from, at, head, ...folders], { env, encoding: 'utf8', cwd: root, timeout: 8000 })
  return { root, repo, tree, git, marker, put, cleanup }
}

function removed(r: SpawnSyncReturns<string>, folder: string) {
  expect(r.status, r.stdout + r.stderr).toBe(0)
  expect(r.stdout).toContain(`Removed rebuildable folder: ${folder}`)
}

describe('rebuildable folder cleanup in a real worktree', () => {
  it('removes only the declared ignored folder and resets setup; leaves all other work intact', fixture(({ repo, tree, git, marker, put, cleanup }) => {
    const changed = put('source'), unknown = put('notes'), unlisted = put('out/file'), clone = put('node_modules/file', 'clone', repo)
    const dependency = put('node_modules/pkg/file')
    fs.symlinkSync(clone, path.join(tree, 'node_modules', 'link'))
    const before = git(tree, 'status', '--porcelain')
    removed(cleanup(['./node_modules/', 'missing']), 'node_modules')
    expect(fs.existsSync(dependency)).toBe(false)
    expect(fs.existsSync(marker)).toBe(false)
    for (const file of [changed, unknown, unlisted, clone]) expect(fs.existsSync(file)).toBe(true)
    expect(git(tree, 'status', '--porcelain')).toBe(before)
    expect(git(tree, 'branch', '--show-current')).toBe('task/test')
    const retry = cleanup(['node_modules', 'missing'])
    expect(retry.status).toBe(0)
    expect(retry.stdout).toBe('')
  }))

  it('keeps indexed and staged-removed files even under an ignored folder', fixture(({ tree, git, marker, put, cleanup }) => {
    const file = put('node_modules/only-copy')
    git(tree, 'add', '-f', 'node_modules/only-copy')
    const staged = cleanup(['node_modules'])
    expect(staged.status).not.toBe(0)
    expect(staged.stdout).toContain('tracked')
    git(tree, 'commit', '-qm', 'track file')
    git(tree, 'rm', '--cached', 'node_modules/only-copy')
    fs.writeFileSync(file, 'changed after the staged removal')
    const deleted = cleanup(['node_modules'])
    expect(deleted.status).not.toBe(0)
    expect(deleted.stdout).toContain('tracked')
    expect(fs.readFileSync(file, 'utf8')).toBe('changed after the staged removal')
    expect(fs.existsSync(marker)).toBe(true)
  }))

  it('refuses links, unsafe paths, mismatched registrations and a locked worktree', fixture(({ root, repo, tree, git, marker, put, cleanup }) => {
    const outside = put('outside/cache/file', 'outside', root)
    const inside = put('build/file'), tabbed = put('build/unsafe\tpath/file')
    fs.symlinkSync(path.join(root, 'outside', 'cache'), path.join(tree, 'node_modules'))
    fs.symlinkSync(path.join(root, 'outside'), path.join(tree, 'parent'))
    fs.symlinkSync(tree, path.join(root, 'alias'))
    const other = path.join(root, 'other')
    git(root, 'init', '-q', other)
    for (const result of [cleanup(['node_modules']), cleanup(['parent/cache']), cleanup(['../outside']), cleanup(['.']), cleanup(['build/unsafe\tpath']),
      cleanup(['build'], repo, path.join(root, 'alias')), cleanup(['build'], other), cleanup(['build'], repo, repo)]) {
      expect(result.status, result.stdout + result.stderr).not.toBe(0)
    }
    git(repo, 'worktree', 'lock', tree)
    const locked = cleanup(['build'])
    expect(locked.status).not.toBe(0)
    expect(locked.stdout).toContain('locked')
    for (const file of [inside, tabbed, outside, marker]) expect(fs.existsSync(file)).toBe(true)
  }))

  it.each(['cwd', 'open file', 'mapped executable'])('waits without killing a child with its %s in use', mode => fixture(async ({ root, tree, put, cleanup }) => {
    const file = put('node_modules/file'), other = put('out/file')
    if (mode === 'mapped executable') {
      fs.copyFileSync(process.platform === 'darwin' ? '/bin/bash' : '/bin/sh', other)
      fs.chmodSync(other, 0o755)
    }
    const child = spawn(mode === 'mapped executable' ? other : 'sh',
      ['-c', mode === 'open file' ? 'exec 3<"$1"; printf ready; read stop' : 'printf ready; read stop', 'sh', other],
      { argv0: 'sh', cwd: mode === 'cwd' ? tree : root, stdio: ['pipe', 'pipe', 'ignore'] })
    const ended = once(child, 'exit')
    try {
      await once(child.stdout, 'data')
      const busy = cleanup(['node_modules'])
      expect(busy.status).not.toBe(0)
      expect(busy.stdout).toContain(`PID ${child.pid}`)
      expect(child.exitCode).toBeNull()
      expect(fs.existsSync(file)).toBe(true)
    } finally { child.stdin.end('\n'); await ended }
    removed(cleanup(['node_modules']), 'node_modules')
  })())

  // A program its user may run but not read hides its /proc entries, as a protected browser helper does.
  it.skipIf(process.platform !== 'linux')('skips a process the system does not let it inspect', fixture(async ({ root, put, cleanup }) => {
    const file = put('node_modules/file'), hidden = path.join(root, 'hidden')
    fs.copyFileSync('/bin/sh', hidden)
    fs.chmodSync(hidden, 0o111)
    const child = spawn(hidden, ['-c', 'printf ready; read stop'], { argv0: 'sh', cwd: root, stdio: ['pipe', 'pipe', 'ignore'] })
    const ended = once(child, 'exit')
    try {
      await once(child.stdout, 'data')
      if (process.getuid?.() !== 0) expect(() => fs.readlinkSync(`/proc/${child.pid}/cwd`)).toThrow()
      removed(cleanup(['node_modules']), 'node_modules')
      expect(fs.existsSync(file)).toBe(false)
      expect(child.exitCode).toBeNull()
    } finally { child.stdin.end('\n'); await ended }
  }))

  it('keeps initially unsafe folders and those changed during size estimation', fixture(({ root, tree, git, marker, put, cleanup }) => {
    const unignored = put('out/still-here'), changed = put('build/keep')
    put('.gitignore', '/node_modules/\n/build/\n')
    const nested = path.dirname(put('node_modules/nested/file'))
    git(nested, 'init', '-q')
    const du = put('bin/du', '#!/bin/sh\ncase "$2" in */build) printf "/node_modules/\\n" > "$2/../.gitignore";; esac\n', root)
    const timer = put('bin/timeout', '#!/bin/sh\nshift\nexec "$@"\n', root)
    for (const file of [du, timer]) fs.chmodSync(file, 0o755)
    const result = cleanup(['out', 'node_modules', 'build'], undefined, undefined, { ...process.env, PATH: `${path.dirname(du)}:${process.env.PATH}` })
    expect(result.status, result.stdout + result.stderr).not.toBe(0)
    for (const reason of ['out is not ignored', 'node_modules contains another Git repository', 'build is not ignored']) expect(result.stdout).toContain(reason)
    for (const file of [unignored, changed, path.join(tree, 'node_modules/nested/.git'), marker]) expect(fs.existsSync(file)).toBe(true)
  }))

  it('keeps a folder holding a file an exception un-ignores, or a bare repository', fixture(({ root, git, put, cleanup }) => {
    put('.gitignore', '/node_modules/\n/build/*\n!/build/notes\n')
    const notes = put('build/notes'), mirror = path.join(path.dirname(put('node_modules/pkg/file')), 'mirror')
    git(root, 'init', '-q', '--bare', mirror)
    const both = cleanup(['build', 'node_modules'])
    expect(both.stdout).toContain('build is not ignored')
    expect(both.stdout).toContain('node_modules contains another Git repository')
    // The folder itself is the bare repository.
    fs.rmSync(path.join(mirror, '..', '..'), { recursive: true })
    git(root, 'init', '-q', '--bare', path.join(mirror, '..', '..'))
    expect(cleanup(['node_modules']).stdout).toContain('node_modules contains another Git repository')
    expect(fs.existsSync(notes)).toBe(true)
  }))

  it('waits when the worktree is no longer on the branch that was checked', fixture(({ tree, git, put, cleanup }) => {
    const file = put('node_modules/file')
    git(tree, 'checkout', '-qb', 'task/other')
    expect(cleanup(['node_modules']).stdout).toContain('the worktree changed branch')
    git(tree, 'checkout', '-q', '--detach')
    expect(cleanup(['node_modules']).stdout).toContain('the worktree changed branch')
    expect(fs.existsSync(file)).toBe(true)
    removed(cleanup(['node_modules'], undefined, undefined, undefined, ''), 'node_modules')
  }))

  it('resets setup before interrupted removal and reports partial outcomes on retry', fixture(({ root, tree, marker, put, cleanup }) => {
    const build = put('build/file'), old = put('node_modules/half'), intact = put('node_modules/last'), kept = put('out/keep')
    put('.gitignore', '/node_modules/\n/build/\n')
    const rm = put('bin/rm', '#!/bin/sh\nfor arg do [ "$arg" = ./node_modules ] && { /bin/rm -f "$arg/half"; kill -TERM "$$"; }; done\nexec /bin/rm "$@"\n', root)
    const du = put('bin/du', '#!/bin/sh\nexit 0\n', root)
    const timer = put('bin/timeout', '#!/bin/sh\nshift\nexec "$@"\n', root)
    for (const file of [rm, du, timer]) fs.chmodSync(file, 0o755)
    const env = { ...process.env, PATH: `${path.dirname(rm)}:${process.env.PATH}` }
    const interrupted = cleanup(['node_modules'], undefined, undefined, env)
    expect(interrupted.status, interrupted.stdout + interrupted.stderr).not.toBe(0)
    expect(interrupted.stdout).toContain('could not finish removing node_modules')
    expect(fs.existsSync(old)).toBe(false)
    expect(fs.existsSync(intact)).toBe(true)
    expect(fs.existsSync(marker)).toBe(false)
    fs.unlinkSync(rm)
    const retry = cleanup(['out', 'build', 'node_modules'], undefined, undefined, env)
    expect(retry.status, retry.stdout + retry.stderr).not.toBe(0)
    for (const outcome of ['out is not ignored', 'Removed rebuildable folder: build (size unavailable)', 'Removed rebuildable folder: node_modules']) expect(retry.stdout).toContain(outcome)
    expect(fs.existsSync(kept)).toBe(true)
    expect(fs.existsSync(build)).toBe(false)
    expect(fs.existsSync(path.join(tree, 'node_modules'))).toBe(false)
  }))

  describe('the next start after a removal cut short', () => {
    // lost: the scripts whose call runs past its time.
    const start = ({ repo, tree }: Fixture, worktree: object, more: { inUse?: string, lost?: string[], via?: string[] } = {}) => prepareWorktree({
      call: async (_m: string, p: { argv: string[] }) => {
        if (more.lost?.includes(p.argv[2]!)) return { code: null, stdout: '', timed_out: true }
        const argv = [...more.via ?? [], ...p.argv], r = spawnSync(argv[0]!, argv.slice(1))
        return { code: r.status, stdout: r.stdout.toString('base64'), stderr: r.stderr.toString('base64') }
      },
    } as never, undefined, repo, tree, { id: 'x', taskTypes: { a: { steps: [{ id: 'w' }] } }, worktree } as never, undefined, async () => more.inUse)
    const cutShort = (f: Fixture, how: string) => {
      const rm = f.put('bin/rm', `#!/bin/sh\nfor arg do [ "$arg" = ./node_modules ] && { /bin/rm -rf "$arg/pkg"; ${how}; }; done\nexec /bin/rm "$@"\n`, f.root)
      fs.chmodSync(rm, 0o755)
      f.cleanup(['./node_modules/'], undefined, undefined, { ...process.env, PATH: `${path.dirname(rm)}:${process.env.PATH}` })
      expect(fs.existsSync(path.join(f.tree, 'node_modules/pkg'))).toBe(false)
      expect(fs.existsSync(path.join(f.tree, 'node_modules/other'))).toBe(true)
    }
    const partial = (f: Fixture, how = 'exit 1') => {
      f.put('package-lock.json', '{}'); f.put('package-lock.json', '{}', f.repo)
      f.put('node_modules/pkg/file'); f.put('node_modules/other', 'partial')
      cutShort(f, how)
    }
    const command = 'echo ran >> cmd-ran; mkdir -p node_modules/pkg; echo built > node_modules/pkg/file'
    const listed = (f: Fixture) => fs.existsSync(path.join(path.dirname(f.marker), REBUILDABLE_REMOVING))

    // The whole script killed, as a time limit or a stopped machine does, or only its rm failing.
    it.each(['exit 1', 'kill -KILL "$PPID" "$$"'])('discards the rest and shares the folder again (%s)', how => fixture(async (f) => {
      partial(f, how)
      f.put('node_modules/pkg/file', 'clone', f.repo)
      const r = await start(f, { share: ['node_modules'], command })
      expect(r.log).toBe('worktree setup: shared node_modules from the clone')
      expect(fs.readFileSync(path.join(f.tree, 'node_modules/pkg/file'), 'utf8')).toBe('clone')
      expect(fs.existsSync(path.join(f.tree, 'node_modules/other'))).toBe(false)
      // Rebuilt: a later start keeps it, with what the worker changed.
      f.put('node_modules/mine')
      expect((await start(f, { share: ['node_modules'], command })).log).toBe('')
      expect(fs.existsSync(path.join(f.tree, 'node_modules/mine'))).toBe(true)
    })())

    it('runs the setup command when the clone has none to share, once', fixture(async (f) => {
      partial(f)
      for (let n = 0; n < 2; n++) expect((await start(f, { share: ['node_modules'], command })).failed).toBeUndefined()
      expect(fs.readFileSync(path.join(f.tree, 'cmd-ran'), 'utf8')).toBe('ran\n')
      expect(fs.readFileSync(path.join(f.tree, 'node_modules/pkg/file'), 'utf8')).toBe('built\n')
      expect(fs.existsSync(path.join(f.tree, 'node_modules/other'))).toBe(false)
    }))

    it('forgets the interruption once a later sweep finished the removal', fixture(async (f) => {
      partial(f)
      removed(f.cleanup(['node_modules']), 'node_modules')
      expect(listed(f)).toBe(false)
      partial(f)
      fs.rmSync(path.join(f.tree, 'node_modules'), { recursive: true })
      expect(f.cleanup(['node_modules']).status).toBe(0)
      expect(listed(f)).toBe(false)
    }))

    it.skipIf(process.getuid?.() === 0)('never calls a rest it cannot delete ready: runs the command, or tells the worker', fixture(async (f) => {
      partial(f)
      f.put('node_modules/pkg/file', 'clone', f.repo)
      f.put('node_modules/stuck/file')
      const stuck = path.join(f.tree, 'node_modules/stuck')
      fs.chmodSync(stuck, 0o555)
      try {
        for (let n = 0; n < 2; n++) {
          const told = await start(f, { share: ['./node_modules'] })
          expect(told.note).toContain('Not prepared: ./node_modules (an unfinished cleanup left part of it): run npm ci first')
          expect(told.note).not.toContain('Do not reinstall')
          expect(told.install).toBeUndefined()
        }
        expect((await start(f, { share: ['node_modules'], command: 'exit 4' })).failed).toContain('exited with code 4')
        expect((await start(f, { share: ['node_modules'], command })).note).toContain('ran')
        expect(listed(f)).toBe(false)
      } finally { fs.chmodSync(stuck, 0o755) }
    }))

    // Never deleted, by wherdr or by the setup command, and the worker knows why.
    const replaces = { share: ['node_modules'], command: 'rm -rf node_modules; echo ran >> cmd-ran' }
    const refuses = async (f: Fixture, why: string, more?: Parameters<typeof start>[2]) => {
      const r = await start(f, replaces, more)
      expect(r.note).toContain('Not prepared: node_modules (an unfinished cleanup left part of it, kept: ')
      expect(r.note).toContain(why)
      expect(r.note).toContain('look at what is in it before you reinstall')
      expect(fs.readFileSync(path.join(f.tree, 'node_modules/other'), 'utf8')).toBe('partial')
      expect(fs.existsSync(path.join(f.tree, 'cmd-ran'))).toBe(false)
      expect(listed(f)).toBe(true)
    }

    it.each<[string, string, (f: Fixture) => void]>([
      ['a file staged for removal', 'contains tracked files', ({ tree, git }) => {
        git(tree, 'add', '-f', 'node_modules/other')
        git(tree, 'commit', '-qm', 'track')
        git(tree, 'rm', '-q', '--cached', 'node_modules/other')
      }],
      ['a file an exception un-ignores', 'is not ignored by Git', ({ put }) => { put('.gitignore', '/node_modules/*\n!/node_modules/other\n') }],
      ['a bare repository', 'contains another Git repository', ({ root, tree, git }) => { git(root, 'init', '-q', '--bare', path.join(tree, 'node_modules/mirror')) }],
      ['a locked worktree', 'the worktree is locked', ({ repo, tree, git }) => { git(repo, 'worktree', 'lock', tree) }],
    ])('keeps the rest with %s', (_what, why, change) => fixture(async (f) => {
      partial(f)
      change(f)
      await refuses(f, why)
    })())

    it('keeps the rest while a terminal or a process uses the worktree, then rebuilds it', fixture(async (f) => {
      partial(f)
      f.put('node_modules/pkg/file', 'clone', f.repo)
      await refuses(f, 'a live terminal uses the worktree', { inUse: 'a live terminal uses the worktree' })
      const child = spawn('sh', ['-c', 'printf ready; read stop'], { cwd: f.tree, stdio: ['pipe', 'pipe', 'ignore'] }), ended = once(child, 'exit')
      try {
        await once(child.stdout, 'data')
        await refuses(f, `a process is using the worktree (PID ${child.pid})`)
      } finally { child.stdin.end('\n'); await ended }
      expect((await start(f, replaces)).log).toBe('worktree setup: shared node_modules from the clone')
    }))

    it.skipIf(process.platform !== 'linux')('keeps the rest under a mount', async ({ skip }) => {
      await fixture(async (f) => {
        partial(f)
        const held = path.dirname(f.put('outside/other', 'partial', f.root))
        const via = ['unshare', '-Urm', 'sh', '-c', 'mount --bind "$1" "$2" || exit 77; shift 2; exec "$@"', 'sh', held, path.join(f.tree, 'node_modules')]
        const probe = spawnSync(via[0]!, [...via.slice(1), 'true'])
        if (probe.error || probe.status !== 0) { skip(); return }
        await refuses(f, 'a mount overlaps the folder', { via })
        expect(fs.readdirSync(held)).toEqual(['other'])
      })()
    })

    it('leaves a folder no longer shared alone, and still knows it as unfinished when it is shared again', fixture(async (f) => {
      partial(f)
      const rest = path.join(f.tree, 'node_modules/other'), build = { share: ['build'], command: 'mkdir -p build' }
      for (let n = 0; n < 2; n++) expect((await start(f, build)).failed).toBeUndefined()
      expect(fs.existsSync(rest)).toBe(true)
      expect((await start(f, { share: [] })).failed).toBeUndefined()
      expect(fs.existsSync(rest)).toBe(true)
      f.put('node_modules/pkg/file', 'clone', f.repo)
      expect((await start(f, { share: ['node_modules'] })).log).toBe('worktree setup: shared node_modules from the clone')
      expect(fs.existsSync(rest)).toBe(false)
    }))

    it('tells the worker when the removal ran past its time, and does not start it when the setup did', fixture(async (f) => {
      partial(f)
      await refuses(f, 'the cleanup did not finish', { lost: [REBUILDABLE_REMOVE_SCRIPT] })
      const lost = await start(f, replaces, { lost: [SETUP_SCRIPT] })
      expect(lost.failed).toContain('The worktree setup did not finish: its folders could not be read to the end')
    }))

    it('leaves alone what someone put in its place', fixture(async (f) => {
      partial(f)
      const outside = f.put('outside/file', 'outside', f.root), folder = path.join(f.tree, 'node_modules')
      fs.rmSync(folder, { recursive: true })
      fs.symlinkSync(path.dirname(outside), folder)
      await start(f, { share: ['node_modules'] })
      expect(fs.readlinkSync(folder)).toBe(path.dirname(outside))
      fs.unlinkSync(folder)
      partial(f)
      const own = f.put('node_modules/own')
      f.git(f.tree, 'add', '-f', 'node_modules/own')
      expect((await start(f, { share: ['node_modules'] })).note).toContain('Not prepared')
      for (const file of [outside, own]) expect(fs.existsSync(file)).toBe(true)
    }))
  })

  it.skipIf(process.platform !== 'linux')('detects a process using a bind-mounted alias of the worktree', async ({ skip }) => {
    await fixture(({ root, repo, tree, marker, put }) => {
      const file = put('node_modules/keep')
      put('out/subdir/file')
      const alias = path.join(root, 'alias')
      fs.mkdirSync(alias)
      const result = spawnSync('unshare', ['-Urm', 'sh', '-c', `
        mount --bind "$2/out/subdir" "$1/alias" || exit 77
        mkfifo "$1/ready" "$1/stop" || exit 2
        (cd "$1/alias" && echo ready > "$1/ready" && read -r stop < "$1/stop") &
        pid=$!
        read -r ready < "$1/ready" || exit 2
        sh -c "$3" sh "$4" "$2" '*' node_modules
        rc=$?
        echo stop > "$1/stop"
        wait "$pid"
        exit "$rc"
      `, 'sh', root, tree, REBUILDABLE_REMOVE_SCRIPT, repo], { encoding: 'utf8', cwd: root, timeout: 8000 })
      if (result.error?.code === 'ENOENT' || result.status === 77 || /unshare failed/.test(result.stderr)) { skip(); return }
      expect(result.status).not.toBe(0)
      expect(result.stdout).toContain('a process is using the worktree')
      expect(fs.existsSync(file)).toBe(true)
      expect(fs.existsSync(marker)).toBe(true)
    })()
  })

  it.skipIf(process.platform !== 'linux')('refuses bind mounts at the folder or anywhere below it', async ({ skip }) => {
    await fixture(({ root, repo, tree, marker, put }) => {
      const held = put('outside/file', 'survives bind', root)
      const nested = put('node_modules/holding/own')
      for (const mountpoint of ['node_modules', 'node_modules/holding']) {
        const result = spawnSync('unshare', ['-Urm', 'sh', '-c', `
          mount --bind "$1" "$2/$3" || exit 77
          exec sh -c "$4" sh "$5" "$2" '*' node_modules
        `, 'sh', path.dirname(held), tree, mountpoint, REBUILDABLE_REMOVE_SCRIPT, repo], { encoding: 'utf8', cwd: root, timeout: 8000 })
        if (mountpoint === 'node_modules' && (result.error?.code === 'ENOENT' || result.status === 77 || /unshare failed/.test(result.stderr))) { skip(); return }
        expect(result.status).not.toBe(0)
        expect(result.stdout).toContain('mount overlaps')
      }
      for (const file of [held, nested, marker]) expect(fs.existsSync(file)).toBe(true)
    })()
  })
})
