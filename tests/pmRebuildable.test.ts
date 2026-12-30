import { execFileSync, spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { REBUILDABLE_REMOVE_SCRIPT } from '../server/utils/pmRebuildable'

interface Fixture {
  root: string
  repo: string
  tree: string
  marker: string
  git: (cwd: string, ...args: string[]) => string
  put: (relative: string, contents?: string, base?: string) => string
  cleanup: (folders: string[], from?: string, at?: string, env?: NodeJS.ProcessEnv) => SpawnSyncReturns<string>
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
  const cleanup = (folders: string[], from = repo, at = tree, env = process.env) => spawnSync('sh',
    ['-c', REBUILDABLE_REMOVE_SCRIPT, 'sh', from, at, ...folders], { env, encoding: 'utf8', cwd: root, timeout: 8000 })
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
        sh -c "$3" sh "$4" "$2" node_modules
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
          exec sh -c "$4" sh "$5" "$2" node_modules
        `, 'sh', path.dirname(held), tree, mountpoint, REBUILDABLE_REMOVE_SCRIPT, repo], { encoding: 'utf8', cwd: root, timeout: 8000 })
        if (mountpoint === 'node_modules' && (result.error?.code === 'ENOENT' || result.status === 77 || /unshare failed/.test(result.stderr))) { skip(); return }
        expect(result.status).not.toBe(0)
        expect(result.stdout).toContain('mount overlaps')
      }
      for (const file of [held, nested, marker]) expect(fs.existsSync(file)).toBe(true)
    })()
  })
})
