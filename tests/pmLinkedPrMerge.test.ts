import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { actionsSettled } from '../server/utils/pmBoard'
import { checkOnGithub } from '../server/utils/pmGhCheck'
import type { PmLaunchDeps } from '../server/utils/pmLaunch'
import { mechanicTick } from '../server/utils/pmMechanic'
import { createPmStore } from '../server/utils/pmStore'
import type { StepState } from '../shared/pm/steps'
import type { Template } from '../shared/pm/workflow'

// Issue #1289: the worker opens the PR and gives its link as the step's proof
// (no github.pr step); the merge waits for the user, and GitHub's merge queue
// merges the PR. The engine's real scripts run here, against a stub gh.
const flow: Template = {
  id: 'flow', prefs: { agent: 'claude', model: 'sonnet' },
  taskTypes: { simple: { steps: [{ id: 'todo', column: 'To do' },
    { id: 'work', column: 'Working', holder: 'worker', ends: 'report' },
    { id: 'open', column: 'Working', holder: 'worker', ends: 'report', evidence: ['link'] },
    { id: 'merge', column: 'Merging', holder: 'none', ends: 'user', userLabel: 'Merge into staging', action: { kind: 'github.merge', method: 'merge' } },
    { id: 'done', column: 'Done' }] } },
}
const URL = 'https://github.com/o/r/pull/12'

describe('a PR its worker linked as proof, at a github.merge step', () => {
  let dir = '', head = ''
  const file = (f: string) => path.join(dir, f)
  const git = (...a: string[]) => execFileSync('git', a, { cwd: file('wt'), env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-linked-'))
    fs.mkdirSync(file('home/.local/bin'), { recursive: true })
    fs.mkdirSync(file('wt'))
    git('init', '-q', '-b', 'task/WH-1')
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'work')
    head = git('rev-parse', 'HEAD')
    // open.json, merged.txt: the branch's PRs; view.txt: the linked PR, wherever its branch is.
    fs.writeFileSync(file('home/.local/bin/gh'), `#!/bin/sh
printf '%s\\n' "$*" >> "${dir}/calls"
case "$*" in
  "pr list"*"--state open"*) cat "${dir}/open.json" 2>/dev/null || echo '[]';;
  "pr list"*"--state merged"*) cat "${dir}/merged.txt" 2>/dev/null;;
  "pr view ${URL} "*" -q "*) cat "${dir}/view.txt";;
  "pr view ${URL} "*) cat "${dir}/view.json";;
  "pr merge"*) exit 1;;
  "api graphql"*) echo '{}';;
esac
exit 0
`, { mode: 0o755 })
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

  const pr = (more: object = {}) => ({ url: URL, baseRefName: 'staging', headRefOid: head, ...more })
  function linked(state: 'OPEN' | 'MERGED', oid = head) {
    fs.writeFileSync(file('view.txt'), `${state} ${oid} ${URL} ${JSON.stringify(pr({ headRefOid: oid, merged: true }))}\n`)
    fs.writeFileSync(file('view.json'), `${JSON.stringify(pr({ state, headRefOid: oid }))}\n`)
  }

  // WH-1 at its merge step, as the engine left it once the user pressed the button (approved), or before.
  async function setup(step: Partial<StepState> = { approved: { by: 'user', at: 1 } }) {
    const store = createPmStore(file('data'))
    await store.setEnabled(true)
    await store.saveTemplate(flow)
    await store.addProject({ key: 'WH', machine: 'm1', path: '/home/u/wh', template: 'flow' }, async (_m, p) => p)
    const call = async (method: string, p: { argv?: string[], input?: string }) => {
      if (method !== 'machine.exec') return method === 'terminal.list' ? { terminals: [] } : { state: 'running' }
      const r = spawnSync(p.argv![0]!, p.argv!.slice(1), { encoding: 'utf8', input: p.input && Buffer.from(p.input, 'base64').toString(), env: { PATH: `${file('home/.local/bin')}:${process.env.PATH}`, HOME: file('home'), GIT_CONFIG_NOSYSTEM: '1' } })
      const b64 = (s: string) => Buffer.from(s).toString('base64')
      return { code: r.status, stdout: b64(r.stdout), stderr: b64(r.stderr) }
    }
    const deps = { call, store, machines: () => [{ key: 'm1', label: 'm1', local: false, status: 'online' }], launchWatchMs: 0, graceMs: 0 } as unknown as PmLaunchDeps
    const t = await store.addTask({ project: 'WH', title: 'Fix', type: 'simple' })
    await store.saveRun({ id: 'r1', task: t.id, role: 'worker', machine: 'm1', worktree: file('wt'), branch: 'task/WH-1', program: 'claude', state: 'ended', startedAt: 1 } as never)
    await store.saveTask({ ...t, state: 'working', run: 'r1', step: { at: 3, started: true, since: 1, proofs: { open: { link: `${URL}/files` } }, rounds: {}, ...step } })
    const tick = async (now = Date.now()) => { await mechanicTick(deps, now); await actionsSettled(); return (await store.task('WH-1'))! }
    return { store, deps, tick }
  }
  const calls = () => fs.readFileSync(file('calls'), 'utf8')

  it('merged by the merge queue: the step ends as merged and the task goes on, with no stall wake', async () => {
    linked('MERGED')
    fs.writeFileSync(file('merged.txt'), `${head} ${JSON.stringify(pr({ merged: true }))}\n`)
    const { tick } = await setup()
    const t = await tick()
    expect(t.step).toMatchObject({ done: true, proofs: { merge: { link: URL, commit: head } } })
    expect(t.prBase).toEqual({ base: 'staging' })
    expect(t.log!.map(e => e.text).filter(l => l.includes('no progress'))).toEqual([])
    expect(calls()).not.toContain('pr merge')
  })

  it('merged before the user pressed the button: nothing is left to approve, the step ends', async () => {
    linked('MERGED')
    const { tick } = await setup({ yourTurn: { reason: 'user', badge: 'Merge into staging' } })
    expect((await tick()).step).toMatchObject({ done: true, proofs: { merge: { link: URL } } })
  })

  it('task check accepts it, open then merged', async () => {
    linked('OPEN')
    const { deps } = await setup()
    expect((await checkOnGithub(deps, 'WH-1', 'coordinator')).check).toMatchObject({ outcome: 'open', url: URL })
    linked('MERGED')
    const { task, check } = await checkOnGithub(deps, 'WH-1', 'coordinator')
    expect(check).toMatchObject({ outcome: 'merged', text: 'Merged on GitHub: the merge step ended' })
    expect(task.step!.done).toBe(true)
  })

  it('never takes another PR of the branch for the linked one', async () => {
    linked('OPEN')
    const other = pr({ url: 'https://github.com/o/r/pull/1' })
    fs.writeFileSync(file('merged.txt'), `${head} ${JSON.stringify({ ...other, merged: true })}\n`)
    const { tick } = await setup()
    expect((await tick()).step).toMatchObject({ at: 3 })
    fs.writeFileSync(file('open.json'), `${JSON.stringify([{ ...other, mergeStateStatus: 'CLEAN', statusCheckRollup: [], commits: [] }])}\n`)
    const t = await tick(Date.now() + 3_600_000)
    expect(t.step).toMatchObject({ at: 3 })
    expect(t.step!.done).toBeUndefined()
    expect(calls()).not.toContain('pr merge')
  })

  it('open and blocked by the branch rules: its card says so, and the sentinel wakes nobody', async () => {
    linked('OPEN')
    fs.writeFileSync(file('open.json'), `${JSON.stringify([pr({ mergeStateStatus: 'BLOCKED', statusCheckRollup: [], commits: [] })])}\n`)
    const { tick } = await setup()
    await tick()
    const t = await tick(Date.now() + 3_600_000)
    expect(t.queueOut).toBe('blocked by the branch rules')
    expect((t.log ?? []).map(e => e.text).filter(l => l.includes('no progress'))).toEqual([])
    expect(calls()).not.toContain('pr merge')
  })
})
