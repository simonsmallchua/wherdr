import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { cleanupOf, cleanupRefusal, factsRefusal, mergedByStep, mergedCommit, parseFacts, rebuildableDue, underRoot } from '../shared/pm/cleanup'
import type { CoreInventory } from '../shared/coreInventory'
import type { PlannedStep } from '../shared/pm/steps'
import { LABEL, TMP_DIR, agentEnv, taskPaths, tmpRefusal, type Run, type Task } from '../shared/pm/run'
import { github } from '../shared/pm/examples'
import { createPmStore } from '../server/utils/pmStore'
import { TMP_MAX, pmDir, shortTmp } from '../server/utils/pmHome'
import { TMP_SCRIPT, holdStart } from '../server/utils/pmLaunch'
import { prepareWorktree } from '../server/utils/pmDeps'
import { REMOVING, WORKTREE_PROBE_SCRIPT, WORKTREE_REMOVE_SCRIPT, cleanTask, sweepWorktrees } from '../server/utils/pmCleanup'
import { REBUILDABLE_REMOVE_SCRIPT } from '../server/utils/pmRebuildable'

const root = '/home/user/.wherdr/pm/worktrees'
const task = (step: Partial<NonNullable<Task['step']>> = {}): Task => ({
  id: 'WH-1', project: 'WH', title: 'Fix it', description: '', type: 'simple', state: 'working', createdAt: 0,
  step: { at: 5, since: 0, started: true, ...step } as Task['step'],
})
const run = (state: Run['state']) => ({ task: 'WH-1', state }) as Run
const clean = { exists: true, listed: true, dirty: 0, unique: 0 }

describe('which worktree may go', () => {
  it('merged and done: worktree and branch; archived: the worktree only; not done: nothing', () => {
    expect(cleanupOf(task({ done: true }))).toBe('worktree+branch')
    expect(cleanupOf(task({ done: true, abandoned: true }))).toBe('worktree')
    expect(cleanupOf(task())).toBeUndefined()
  })

  it('only a folder inside the pm worktrees folder', () => {
    expect(underRoot(`${root}/WH-1`, root)).toBe(true)
    expect(underRoot(`${root}/WH-1`, `${root}/`)).toBe(true)
    for (const dir of [root, `${root}/`, `${root}/../WH-1`, `${root}/a/./b`, `${root}x/WH-1`, '/home/user/project', 'WH-1'])
      expect(underRoot(dir, root)).toBe(false)
    expect(underRoot('/x/WH-1', 'x')).toBe(false)
  })

  it('refuses a task not done, one with an agent still running, a folder elsewhere', () => {
    const done = task({ done: true })
    expect(cleanupRefusal(done, [run('ended')], `${root}/WH-1`, root)).toBeUndefined()
    expect(cleanupRefusal(task(), [], `${root}/WH-1`, root)).toMatch(/not done/)
    expect(cleanupRefusal(done, [run('running')], `${root}/WH-1`, root)).toMatch(/agent still runs/)
    expect(cleanupRefusal(done, [], '/home/user/project', root)).toMatch(/not under/)
    expect(cleanupRefusal(done, [], `${root}/WH-2`, root)).toMatch(/not named for this task/)
  })

  it('keeps a worktree with changes, unknown to git, or with commits found nowhere else', () => {
    expect(factsRefusal(clean)).toBeUndefined()
    expect(factsRefusal({ ...clean, exists: false, listed: false })).toBeUndefined()
    expect(factsRefusal({ ...clean, listed: false })).toMatch(/not a worktree/)
    expect(factsRefusal({ ...clean, dirty: 2 })).toBe('2 uncommitted changes')
    expect(factsRefusal({ ...clean, unique: 1 })).toBe('1 commit neither pushed nor merged')
    // Worktree gone, branch with its own commits: nothing left to keep, the branch stays.
    expect(factsRefusal({ ...clean, exists: false, listed: false, unique: 3 })).toBeUndefined()
  })

  it('a merge step\'s proof: merged, and the commit it merged', () => {
    const plan = [{ id: 'pr', action: { kind: 'github.pr' } }, { id: 'merge', action: { kind: 'github.merge' } }] as PlannedStep[]
    const sha = 'a'.repeat(40)
    expect(mergedByStep(plan, task({ done: true, proofs: { merge: { link: 'https://example.com/pull/1' } } }).step)).toBe(true)
    expect(mergedByStep(plan, task({ done: true, proofs: { pr: { link: 'https://example.com/pull/1' } } }).step)).toBe(false)
    expect(mergedCommit(plan, task({ done: true, proofs: { pr: { commit: 'b'.repeat(40) }, merge: { commit: sha } } }).step)).toBe(sha)
    expect(mergedCommit(plan, task({ proofs: { merge: { commit: sha } } }).step)).toBeUndefined()
    expect(mergedCommit(plan, task({ done: true, proofs: { merge: { commit: '-x' } } }).step)).toBeUndefined()
  })

  it('reads the probe line; anything else is no answer', () => {
    expect(parseFacts('warning\n1 1 0 2\n')).toEqual({ exists: true, listed: true, dirty: 0, unique: 2 })
    for (const out of ['', '1 1 0', '1 1 x 0', '1 1 -1 0']) expect(parseFacts(out)).toBeUndefined()
  })
})

describe('removing a squash-merged worktree, in a temporary folder', () => {
  it('removes the merged one with its size; keeps one with uncommitted changes or a commit after the merged one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-sweep-'))
    const sh = (script: string, ...args: string[]) => execFileSync('sh', ['-c', script, 'sh', ...args], { encoding: 'utf8' })
    const git = 'git -c user.name=t -c user.email=t@example.com'
    try {
      const origin = path.join(dir, 'origin.git'), repo = path.join(dir, 'repo'), wts = path.join(dir, 'worktrees')
      sh(`git init -q --bare -b main "$1" && git clone -q "$1" "$2" 2>/dev/null && ${git} -C "$2" commit -q --allow-empty -m init && git -C "$2" push -q origin main`, origin, repo)
      for (const id of ['WH-1', 'WH-2']) {
        // Its commit pushed, squash-merged on main, its remote branch deleted.
        sh(`git -C "$1" worktree add -q -b task/$2 "$3/$2" && echo $2 > "$3/$2/$2.txt" && ${git} -C "$3/$2" add . && ${git} -C "$3/$2" commit -q -m $2 && git -C "$3/$2" push -q origin task/$2
          git -C "$1" checkout -q main && git -C "$1" pull -q && ${git} -C "$1" merge -q --squash task/$2 && ${git} -C "$1" commit -q -m "$2 (#1)" && git -C "$1" push -q origin main --delete task/$2 2>/dev/null; git -C "$1" fetch -q --prune`, repo, id, wts)
      }
      const head = (id: string) => sh('git -C "$1" rev-parse HEAD', `${wts}/${id}`).trim()
      const merged1 = head('WH-1'), merged2 = head('WH-2')
      fs.writeFileSync(path.join(wts, 'WH-2', 'notes.txt'), 'wip')
      const probe = (id: string, merged: string) => parseFacts(sh(WORKTREE_PROBE_SCRIPT, repo, `${wts}/${id}`, `task/${id}`, merged))!
      expect(probe('WH-1', '').unique).toBeGreaterThan(0)
      // A commit added after the merged one is not merged: kept.
      sh(`${git} -C "$1" commit -q --allow-empty -m later`, `${wts}/WH-1`)
      expect(factsRefusal(probe('WH-1', merged1))).toBe('1 commit neither pushed nor merged')
      sh('git -C "$1" reset -q --hard HEAD~1', `${wts}/WH-1`)
      expect(factsRefusal(probe('WH-1', merged1))).toBeUndefined()
      expect(sh(WORKTREE_REMOVE_SCRIPT, repo, `${wts}/WH-1`, 'task/WH-1', '1')).toMatch(/^freed \d+$/m)
      expect(fs.existsSync(`${wts}/WH-1`)).toBe(false)
      expect(sh('git -C "$1" branch --list task/WH-1', repo)).toBe('')
      expect(factsRefusal(probe('WH-2', merged2))).toBe('1 uncommitted change')
      expect(fs.existsSync(`${wts}/WH-2/notes.txt`)).toBe(true)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('a worktree reached through a link (a linked home)', () => {
  it('is known to git: its changes keep it, then it is removed with its branch, one left halfway too', () => {
    const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-linked-')))
    const sh = (script: string, ...args: string[]) => execFileSync('sh', ['-c', script, 'sh', ...args], { encoding: 'utf8' })
    try {
      const home = path.join(real, 'home'), repo = path.join(home, 'repo')
      fs.mkdirSync(path.join(real, 'disk'))
      fs.symlinkSync(path.join(real, 'disk'), home)
      sh('git init -q "$1" && echo a > "$1/a.txt" && git -C "$1" add . && git -C "$1" -c user.name=t -c user.email=t@example.com commit -q -m init', repo)
      for (const id of ['WH-1', 'WH-2']) sh('git -C "$1" worktree add -q -b task/$3 "$2/$3"', repo, home, id)
      const wt = path.join(home, 'WH-1'), half = path.join(home, 'WH-2')
      fs.writeFileSync(path.join(wt, 'notes.txt'), 'wip')
      expect(parseFacts(sh(WORKTREE_PROBE_SCRIPT, repo, wt, 'task/WH-1'))).toMatchObject({ exists: true, listed: true, dirty: 1 })
      expect(() => sh(WORKTREE_REMOVE_SCRIPT, repo, wt, 'task/WH-1', '1')).toThrow()
      fs.rmSync(path.join(wt, 'notes.txt'))
      sh('git -C "$1" worktree lock --reason "$3" "$2" && rm "$2/a.txt" "$2/.git"', repo, half, REMOVING)
      for (const [dir, branch] of [[wt, 'task/WH-1'], [half, 'task/WH-2']] as const) {
        expect(parseFacts(sh(WORKTREE_PROBE_SCRIPT, repo, dir, branch))).toMatchObject({ exists: true, listed: true, dirty: 0 })
        sh(WORKTREE_REMOVE_SCRIPT, repo, dir, branch, '1')
        expect(fs.existsSync(dir)).toBe(false)
        expect(sh('git -C "$1" branch --list "$2"', repo, branch)).toBe('')
      }
    } finally { fs.rmSync(real, { recursive: true, force: true }) }
  }, 30_000)
})

describe('a task\'s folder replaced by a link', () => {
  it('to another worktree of the project: kept, that checkout, its processes and the branch untouched; a dead link too', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-redirected-'))
    const sh = (script: string, ...args: string[]) => execFileSync('sh', ['-c', script, 'sh', ...args], { encoding: 'utf8', stdio: 'pipe' })
    let loop = 0
    try {
      const repo = path.join(root, 'repo'), managed = path.join(root, 'managed'), other = path.join(root, 'other')
      sh('git init -q "$1" && echo local.txt > "$1/.gitignore" && git -C "$1" add . && git -C "$1" -c user.name=t -c user.email=t@example.com commit -q -m init && git -C "$1" branch task/WH-1 && git -C "$1" worktree add -q -b other "$2"', repo, other)
      fs.writeFileSync(path.join(other, 'local.txt'), 'only here')
      fs.mkdirSync(managed)
      const wt = path.join(managed, 'WH-1')
      loop = Number(sh('cd "$1" || exit 1; sleep 60 >/dev/null 2>&1 & echo $!', other))
      for (const target of [other, path.join(root, 'gone')]) {
        fs.symlinkSync(target, wt)
        expect(factsRefusal(parseFacts(sh(WORKTREE_PROBE_SCRIPT, repo, wt, 'task/WH-1'))!)).toMatch(/not a worktree/)
        expect(spawnSync('sh', ['-c', WORKTREE_REMOVE_SCRIPT, 'sh', repo, wt, 'task/WH-1', '1']).status).toBe(3)
        expect(fs.readlinkSync(wt)).toBe(target)
        fs.unlinkSync(wt)
      }
      expect(fs.readFileSync(path.join(other, 'local.txt'), 'utf8')).toBe('only here')
      expect(() => process.kill(loop, 0)).not.toThrow()
      expect(sh('git -C "$1" branch --list task/WH-1', repo)).toMatch(/task\/WH-1/)
    } finally {
      if (loop) try { process.kill(loop) } catch { /* already gone */ }
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)
})

describe('a done task whose branch cannot go with its worktree', () => {
  it('its folder removed by hand, commits left: done, the branch stays; its branch in use elsewhere: said, not a failure', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-branch-stays-')))
    const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8' }).trim()
    const call = async (method: string, p: { argv: string[] }) => {
      if (method !== 'machine.exec') return {}
      const r = spawnSync(p.argv[0]!, p.argv.slice(1), { env: { ...process.env, HOME: home } })
      return { code: r.status, stdout: r.stdout.toString('base64') }
    }
    try {
      const store = createPmStore(path.join(home, 'data')), repo = path.join(home, 'repo'), other = path.join(home, 'other')
      const deps = { store, call, machines: () => [{ key: 'stays', label: 'stays', status: 'online' }] } as unknown as Parameters<typeof cleanTask>[0]
      git(home, 'init', '-q', '-b', 'main', 'repo')
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
      await store.setEnabled(true)
      await store.saveTemplate(github)
      await store.addProject({ key: 'CO', machine: 'stays', path: repo, base: 'main', template: 'github' }, async (_m, p) => p)
      const ended = async () => {
        const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' }), at = taskPaths(home, t.id)
        git(repo, 'worktree', 'add', '-q', '-b', at.branch, at.worktree)
        // As the clean-up before this left it.
        await store.saveTask({ ...t, cleanup: { skipped: 'an earlier reason' }, step: { at: 9, started: true, since: 1, done: true, proofs: {}, rounds: {} } })
        await store.saveRun({ id: `r-${t.id}`, task: t.id, role: 'worker', program: 'claude', model: 'opus', machine: 'stays', ...at, attempt: 1, state: 'ended', startedAt: 1 })
        const clean = async () => { await cleanTask(deps, t.id); const now = (await store.task(t.id))!; return [now.cleanup, now.log!.at(-1)!.text] }
        return { ...at, clean }
      }
      const gone = await ended()
      git(gone.worktree, 'commit', '-q', '--allow-empty', '-m', 'work')
      const tip = git(repo, 'rev-parse', gone.branch)
      fs.rmSync(gone.worktree, { recursive: true })
      expect(await gone.clean()).toEqual([{ done: true }, `its worktree was already gone; its branch ${gone.branch} stays`])
      expect(git(repo, 'rev-parse', gone.branch)).toBe(tip)
      const used = await ended()
      git(used.worktree, 'checkout', '-q', '--detach')
      git(repo, 'worktree', 'add', '-q', other, used.branch)
      expect(await used.clean()).toEqual([{ done: true }, expect.stringMatching(new RegExp(`^removed its worktree.*; its branch ${used.branch} stays, in use in ${other}$`))])
      expect([fs.existsSync(used.worktree), git(other, 'branch', '--show-current')]).toEqual([false, used.branch])
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  }, 30_000)
})

describe('a worktree an earlier removal left halfway, in a temporary folder', () => {
  it('only tracked files deleted (its .git file too): finished; a file changed besides: kept', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-half-'))
    const sh = (script: string, ...args: string[]) => execFileSync('sh', ['-c', script, 'sh', ...args], { encoding: 'utf8' })
    const status = (script: string, ...args: string[]) => { try { sh(script, ...args); return 0 } catch (e) { return (e as { status: number }).status } }
    try {
      const repo = path.join(root, 'repo')
      sh('git init -q "$1" && for f in a b c; do echo $f > "$1/$f.txt"; done && git -C "$1" add . && git -C "$1" -c user.name=t -c user.email=t@example.com commit -q -m init', repo)
      // As a removal killed halfway leaves them: locked, some tracked files and the .git file gone.
      for (const id of ['WH-1', 'WH-2']) sh('git -C "$1" worktree add -q -b task/$2 "$3/$2" && git -C "$1" worktree lock --reason "$4" "$3/$2" && rm "$3/$2/a.txt" "$3/$2/.git"', repo, id, root, REMOVING)
      // WH-1: only deletions. Its removal's prune does not forget WH-2 (locked).
      const wt1 = path.join(root, 'WH-1')
      expect(parseFacts(sh(WORKTREE_PROBE_SCRIPT, repo, wt1, 'task/WH-1'))).toMatchObject({ exists: true, listed: true, dirty: 0 })
      // No timeout command (a plain macOS) and a du that never ends: removed all the same, its size not said.
      const bin = path.join(root, 'bin')
      fs.mkdirSync(bin)
      for (const d of (process.env.PATH ?? '').split(':').filter(d => fs.existsSync(d))) {
        for (const f of fs.readdirSync(d)) {
          if (['timeout', 'gtimeout', 'du'].includes(f) || fs.existsSync(path.join(bin, f))) continue
          fs.symlinkSync(path.join(d, f), path.join(bin, f))
        }
      }
      fs.writeFileSync(path.join(bin, 'du'), '#!/bin/sh\nexec sleep 600\n', { mode: 0o755 })
      const out = execFileSync('sh', ['-c', WORKTREE_REMOVE_SCRIPT, 'sh', repo, wt1, 'task/WH-1', '0'], { encoding: 'utf8', env: { ...process.env, PATH: bin } })
      expect(out).not.toMatch(/^freed/m)
      expect(fs.existsSync(wt1)).toBe(false)
      // WH-2: a modified file besides the deletions: kept, the probe and the removal both say so.
      const wt2 = path.join(root, 'WH-2')
      fs.writeFileSync(path.join(wt2, 'b.txt'), 'edited')
      expect(factsRefusal(parseFacts(sh(WORKTREE_PROBE_SCRIPT, repo, wt2, 'task/WH-2'))!)).toBe('1 uncommitted change')
      expect(status(WORKTREE_REMOVE_SCRIPT, repo, wt2, 'task/WH-2', '0')).toBe(3)
      expect(fs.readFileSync(path.join(wt2, 'b.txt'), 'utf8')).toBe('edited')
      // A worktree locked by someone else stays.
      const wt3 = path.join(root, 'WH-3')
      sh('git -C "$1" worktree add -q -b task/WH-3 "$2" && git -C "$1" worktree lock --reason mine "$2"', repo, wt3)
      expect(status(WORKTREE_REMOVE_SCRIPT, repo, wt3, 'task/WH-3', '0')).toBe(3)
      expect(fs.existsSync(path.join(wt3, 'b.txt'))).toBe(true)
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
   }, 30_000)
})

describe('delayed rebuildable folder cleanup', () => {
  const day = 86_400_000

  it('uses the actual finish, cutoff and age, never a later archive or log, whatever it waited for when marked done', () => {
    const t = { ...task({ done: true }), log: [{ at: 3 * day, by: 'engine', text: 'worktree kept' }], archived: 3 * day }
    const policy = { days: 1, since: day }
    expect(rebuildableDue(t, policy, 4 * day)).toBeUndefined()
    const mark = { done: true as const, at: day, step: t.step!.at }, done: Task = { ...t, marks: [{ at: 0, step: 0 }, mark] }
    // Done before marks existed: its first one comes with a later write, whenever that is.
    expect(rebuildableDue({ ...t, marks: [mark] }, policy, 4 * day)).toBeUndefined()
    expect(rebuildableDue(done, { days: 0, since: day }, 4 * day)).toBeUndefined()
    expect(rebuildableDue(done, { ...policy, since: day + 1 }, 4 * day)).toBeUndefined()
    expect(rebuildableDue(done, policy, 2 * day - 1)).toBeUndefined()
    expect(rebuildableDue(done, policy, 2 * day)).toBe(day)
    expect(rebuildableDue({ ...done, step: { ...done.step!, since: undefined } }, policy, 2 * day)).toBeUndefined()
    expect(rebuildableDue({ ...done, state: 'waiting', waitKind: 'question' }, policy, 2 * day)).toBe(day)
  })

  it('keeps open or reopening worktrees, then only removes shared folders and the normal setup restores them', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-rebuildable-sweep-')))
    const machine = 'host-a'
    let now = 2 * day, duringInventory: (() => Promise<void>) | undefined
    let terminals: CoreInventory['terminals'] | undefined = []
    let historicalState: string | undefined = 'finished', checkStarts: (() => void) | undefined
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8' }).trim()
    const call = async <T>(method: string, p: object): Promise<T> => {
      if (method === 'terminal.list') {
        if (duringInventory) await duringInventory()
        if (!terminals) throw new Error('no terminal inventory')
        return { terminals, machines: [{ name: machine, state: 'connected' }] } as T
      }
      if (method === 'terminal.get' && 'terminal' in p && p.terminal === `${machine}/t1`) return { state: historicalState } as T
      if (method !== 'machine.exec' || !('argv' in p) || !Array.isArray(p.argv)) throw new Error(`Unexpected ${method}`)
      const [bin, ...args] = p.argv as string[]
      if (args[1] === REBUILDABLE_REMOVE_SCRIPT) checkStarts?.()
      const r = spawnSync(bin!, args, { env: { ...process.env, HOME: home } })
      return { code: r.status, stdout: r.stdout.toString('base64') } as T
    }
    try {
      const repo = path.join(home, 'repo'), store = createPmStore(path.join(home, 'data'))
      const deps: Parameters<typeof cleanTask>[0] = {
        store, call, machines: () => [{ key: machine, label: machine, local: false, status: 'online', error: null }],
      }
      git(home, 'init', '-q', '-b', 'main', 'repo')
      fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\nvendor/deps/\n')
      git(repo, 'add', '.gitignore')
      git(repo, 'commit', '-qm', 'init')
      await store.setEnabled(true)
      await store.addProject({ key: 'CO', machine, path: repo, base: 'main' }, async (_m, p) => p)
      await store.updateProject('CO', { rebuildableCleanupAfter: 1 })
      await store.saveWorkflow('CO', {
        ...github, worktree: { share: ['vendor/deps'], command: "mkdir -p vendor/deps && printf '%s' installed > vendor/deps/dependency" },
      })
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
      const at = taskPaths(home, t.id, undefined, pmDir()), flow = (await store.workflow('CO'))!
      git(repo, 'worktree', 'add', '-qb', at.branch, at.worktree)
      const setup = () => prepareWorktree(deps, undefined, repo, at.worktree, flow)
      const dep = path.join(at.worktree, 'vendor/deps/dependency')
      const stays = async (why: string) => {
        await sweepWorktrees(deps)
        expect(fs.readFileSync(dep, 'utf8'), why).toBe('installed')
      }
      checkStarts = () => {
        for (const role of ['worker', 'reviewer'] as const) {
          const release = holdStart(t.id, role, 'fixture launch')
          release?.()
          expect(release, `${role} start during removal`).toBeUndefined()
        }
      }
      const notes = path.join(at.worktree, 'notes.txt'), local = path.join(at.worktree, 'node_modules', 'keep')
      expect((await setup()).failed).toBeUndefined()
      expect(fs.readFileSync(dep, 'utf8')).toBe('installed')
      fs.writeFileSync(notes, 'uncommitted work')
      fs.mkdirSync(path.dirname(local))
      fs.writeFileSync(local, 'not shared')
      const worker: Run = { id: 'run-finished', task: t.id, role: 'worker', program: 'claude', model: 'opus', machine, ...at, terminal: `${machine}/t1`, attempt: 1, state: 'ended', startedAt: now }
      await store.saveRun(worker)
      const step = { at: 5, started: true, since: now, done: true, proofs: {}, rounds: {} } as NonNullable<Task['step']>
      await store.saveTask({ ...t, step: { ...step, done: undefined } })
      await store.saveTask({ ...t, run: worker.id, state: 'waiting', waiting: 'Which port?', waitKind: 'question', step })

      await stays('before the delay')
      now += day
      let other!: Task
      duringInventory = async () => {
        duringInventory = undefined
        other = await store.addTask({ project: 'CO', title: 'Continue', type: 'simple', fromBranch: at.branch })
      }
      await stays('an open branch continuation appeared during inventory')
      await store.updateTask(other.id, fresh => ({ ...fresh, fromBranch: undefined }))
      await store.saveRun({ ...worker, id: 'run-continuation', task: other.id, branch: 'different-branch', terminal: undefined })
      await stays('an open continuation uses the worktree, not the branch')
      expect((await store.task(t.id))!.log?.filter(e => e.text.includes('another task uses'))).toHaveLength(1)
      await store.removeTask(other, 'user', 'removed')

      // The agent switched branch without a report: a task continuing that one keeps the folders.
      git(at.worktree, 'checkout', '-qb', 'switched')
      other = await store.addTask({ project: 'CO', title: 'Continue the new branch', type: 'simple', fromBranch: 'switched' })
      await stays('an open task continues the branch checked out now')
      await store.removeTask(other, 'user', 'removed')
      git(at.worktree, 'checkout', '-q', at.branch)

      const release = holdStart(t.id, 'worker', 'fixture launch')!
      try { await stays('another start holds the task') } finally { release() }

      const shell = { address: `${machine}/t2`, cwd: home, state: 'running' }
      for (const [why, list] of [
        ['inventory unavailable', undefined],
        ['terminal cwd', [{ ...shell, cwd: at.worktree }]],
        ['foreground cwd', [{ ...shell, foreground: { argv: [], cwd: path.join(at.worktree, 'vendor') } }]],
        ['labelled shell that cd-ed away', [{ ...shell, labels: { [LABEL.task]: t.id } }]],
      ] satisfies [string, CoreInventory['terminals'] | undefined][]) {
        terminals = list
        await stays(why)
      }
      terminals = []
      for (historicalState of ['running', undefined]) await stays(`unlisted terminal says ${historicalState ?? 'nothing'}`)
      historicalState = 'finished'

      duringInventory = async () => { await store.updateProject('CO', { rebuildableCleanupAfter: 3 }) }
      await stays('latest project delay')
      now += 2 * day
      duringInventory = async () => { await store.saveWorkflow('CO', { ...flow, worktree: { ...flow.worktree, share: [] } }) }
      await stays('latest share list')
      duringInventory = undefined
      await store.saveWorkflow('CO', flow)

      await sweepWorktrees(deps)
      await sweepWorktrees(deps)
      expect(fs.existsSync(dep)).toBe(false)
      expect(fs.readFileSync(notes, 'utf8')).toBe('uncommitted work')
      expect(fs.readFileSync(local, 'utf8')).toBe('not shared')
      expect(git(at.worktree, 'branch', '--show-current')).toBe(at.branch)
      expect((await store.task(t.id))!.log?.filter(e => e.text.includes('Removed rebuildable folder: vendor/deps'))).toHaveLength(1)
      expect((await setup()).failed).toBeUndefined()
      expect(fs.readFileSync(dep, 'utf8')).toBe('installed')

      duringInventory = async () => {
        duringInventory = undefined
        await store.updateTask(t.id, fresh => ({ ...fresh, state: 'waiting', waiting: 'reopened', step: { ...step, done: undefined } }))
      }
      await stays('the task reopened during inventory')
      expect(await store.task(t.id)).toMatchObject({ state: 'waiting', waiting: 'reopened' })

      // The store's original done mark is frozen even if another run finished since.
      const newer = { ...worker, id: 'run-newer', startedAt: now }
      await store.saveRun(newer)
      await store.updateTask(t.id, fresh => ({ ...fresh, run: newer.id, state: 'working', waiting: undefined, step }))
      await stays('a newer run followed the original done mark')
    } finally {
      clock.mockRestore()
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 15_000)

  it('after a move, only clears due shared folders on later retained machines', async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-rebuildable-moved-')))
    const hosts = ['moved-a', 'moved-b', 'moved-c']
    const machines = hosts.map(key => ({ key, label: key, local: false, status: 'online' as const, error: null }))
    const store = createPmStore(path.join(base, 'data'))
    let now = 2 * day
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8' })
    const deps: Parameters<typeof cleanTask>[0] = {
      store, machines: () => machines, call: async <T>(method: string, p: object): Promise<T> => {
        if (method === 'terminal.list') return { terminals: [], machines: hosts.map(name => ({ name, state: 'connected' })) } as T
        if (method !== 'machine.exec' || !('argv' in p) || !Array.isArray(p.argv) || !('on' in p) || typeof p.on !== 'string') throw new Error(`Unexpected ${method}`)
        const [bin, ...args] = p.argv as string[]
        const r = spawnSync(bin!, args, { env: { ...process.env, HOME: path.join(base, p.on) } })
        return { code: r.status, stdout: r.stdout.toString('base64') } as T
      },
    }
    try {
      const repos = hosts.map(h => path.join(base, h, 'repo'))
      await store.setEnabled(true)
      await store.addProject({ key: 'CO', machine: hosts[0]!, path: repos[0]!, base: 'main' }, async (_m, p) => p)
      await store.updateProject('CO', { rebuildableCleanupAfter: 1, machines: hosts.slice(1), clones: { [hosts[1]!]: repos[1]!, [hosts[2]!]: repos[2]! } })
      await store.saveWorkflow('CO', { ...github, worktree: { share: ['deps'] } })
      const t = await store.addTask({ project: 'CO', title: 'Moved', type: 'simple' })
      const paths = []
      for (const [i, machine] of hosts.entries()) {
        const home = path.join(base, machine), repo = repos[i]!
        fs.mkdirSync(home)
        git(home, 'init', '-q', '-b', 'main', 'repo')
        fs.writeFileSync(path.join(repo, '.gitignore'), 'deps/\n')
        git(repo, 'add', '.gitignore')
        git(repo, 'commit', '-qm', 'init')
        const at = taskPaths(home, t.id, undefined, pmDir())
        git(repo, 'worktree', 'add', '-qb', at.branch, at.worktree)
        fs.mkdirSync(path.join(at.worktree, 'deps'))
        if (i !== 1) fs.writeFileSync(path.join(at.worktree, 'notes.txt'), machine)
        await store.saveRun({ id: `run-${i}`, task: t.id, role: 'worker', program: 'claude', model: 'opus', machine, ...at, attempt: 1, state: 'ended', startedAt: now - 3 + i })
        paths.push(at.worktree)
      }
      const step = { at: 5, started: true, since: now, proofs: {}, rounds: {} }
      await store.saveTask({ ...t, step })
      await store.saveTask({ ...t, run: 'run-2', state: 'working', step: { ...step, done: true } })

      const depsExist = () => paths.map(wt => fs.existsSync(path.join(wt, 'deps')))
      await cleanTask(deps, t.id)
      expect(depsExist()).toEqual([true, true, true])
      now += day
      await cleanTask(deps, t.id)
      expect(depsExist()).toEqual([false, true, false])
      expect(paths.map(wt => fs.existsSync(path.join(wt, '.git')))).toEqual([true, true, true])
      expect(fs.readFileSync(path.join(paths[2]!, 'notes.txt'), 'utf8')).toBe('moved-c')
      expect((await store.task(t.id))?.cleanup).toEqual({ skipped: 'moved-a: 1 uncommitted change' })
    } finally {
      clock.mockRestore()
      fs.rmSync(base, { recursive: true, force: true })
    }
  }, 15_000)
})

describe('the agents\' temp folder', () => {
  it('points the temp variables into the worktree, TMPDIR by its short link, and refuses a nearly full /tmp', () => {
    const tmp = `/home/user/.wherdr/pm/worktrees/WH-1/${TMP_DIR}`
    expect(agentEnv('/home/user/.wherdr/pm/worktrees/WH-1', '/home/user/.wherdr/t/1')).toEqual({ DISABLE_AUTOUPDATER: '1', TMPDIR: '/home/user/.wherdr/t/1', CLAUDE_CODE_TMPDIR: tmp, NODE_COMPILE_CACHE: tmp })
    expect(tmpRefusal(`${300 * 1024}\n`)).toMatch(/only 300 MB free/)
    for (const out of [`${600 * 1024}`, '', 'df: no such file']) expect(tmpRefusal(out)).toBeUndefined()
  })

  it('a TMPDIR short enough for a Chromium socket, whatever the task, install and home, never shared', () => {
    const homes = ['/root', '/home/user', '/Users/alice', `/home/${'u'.repeat(32)}`, `/srv/${'é'.repeat(40)}`, `/${'long/'.repeat(40)}home`]
    const seen = new Set<string>()
    for (const home of homes) for (const pm of ['.wherdr/pm', `.wherdr/${'pm-second-'.repeat(20)}`]) for (const id of ['A-1', `${'LONGKEY'.repeat(30)}-123456789`]) {
      const link = shortTmp(`${home}/${pm}/worktrees/${id}`, pm)
      expect(Buffer.byteLength(link)).toBeLessThanOrEqual(TMP_MAX)
      expect(Buffer.byteLength(`${link}/org.chromium.Chromium.XXXXXX/SingletonSocket`)).toBeLessThanOrEqual(103)
      seen.add(link)
    }
    expect(seen.size).toBe(homes.length * 4)
    expect(shortTmp('/home/user/.wherdr/pm/worktrees/WH-1', '.wherdr/pm')).toMatch(/^\/home\/user\/\.wherdr\/t\/[0-9a-f]{12}$/)
    expect(shortTmp(`/${'long/'.repeat(40)}home/.wherdr/pm/worktrees/WH-1`, '.wherdr/pm')).toMatch(/^\/tmp\/wherdr-[0-9a-f]{12}\/t$/)
  })

  it('its link: a private folder, repaired when it points elsewhere, refused in a folder reached through a link', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-link-'))
    const sh = (link: string) => execFileSync('sh', ['-c', TMP_SCRIPT, 'sh', root, TMP_DIR, link], { stdio: 'pipe' })
    try {
      execFileSync('git', ['init', '-q', root])
      const own = path.join(root, 't'), link = path.join(own, 'x')
      fs.mkdirSync(own, { mode: 0o755 })
      fs.symlinkSync('/nowhere', link)
      sh(link)
      expect(fs.statSync(own).mode & 0o777).toBe(0o700)
      expect(fs.readlinkSync(link)).toBe(path.join(root, TMP_DIR))
      fs.symlinkSync(own, path.join(root, 'planted'))
      expect(() => sh(path.join(root, 'planted/y'))).toThrow()
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })

  it('is ignored by git, does not keep the worktree, and goes with it', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-tmp-'))
    const sh = (script: string, ...args: string[]) => execFileSync('sh', ['-c', script, 'sh', ...args], { encoding: 'utf8' })
    try {
      const repo = path.join(root, 'repo'), wt = path.join(root, 'WH-1'), link = path.join(root, 't/x')
      sh('git init -q "$1" && git -C "$1" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m init && git -C "$1" worktree add -q -b task/WH-1 "$2"', repo, wt)
      expect(Number(sh(TMP_SCRIPT, wt, TMP_DIR, link))).toBeGreaterThan(0)
      sh(TMP_SCRIPT, wt, TMP_DIR, link)
      fs.writeFileSync(path.join(link, 'cache.bin'), 'x')
      expect(fs.existsSync(path.join(wt, TMP_DIR, 'cache.bin'))).toBe(true)
      expect(fs.readFileSync(path.join(repo, '.git/info/exclude'), 'utf8').split('\n').filter(l => l === `/${TMP_DIR}/`)).toHaveLength(1)
      expect(parseFacts(sh(WORKTREE_PROBE_SCRIPT, repo, wt, 'task/WH-1'))).toMatchObject({ exists: true, listed: true, dirty: 0 })
      // A shell left looping in it, re-parented to init, is killed first.
      const loop = Number(sh('cd "$1" || exit 1; sh -c "while :; do sleep 1; done" >/dev/null 2>&1 & echo $!', path.join(wt, TMP_DIR)))
      expect(sh(WORKTREE_REMOVE_SCRIPT, repo, wt, 'task/WH-1', '0', link)).toMatch(/^killed [12]$/m)
      expect(fs.lstatSync(link, { throwIfNoEntry: false })).toBeUndefined()
      expect(fs.existsSync(wt)).toBe(false)
      expect(() => process.kill(loop, 0)).toThrow()
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
})
