import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { DONE_CMD, READ_SEP, chainState, dueText, parseRead, proofsOf, runsNow, signalEvent, signalKept, type SignalRead } from '../shared/pm/advance'
import { SIGNAL_READ_SCRIPT, advanceTick } from '../server/utils/pmAdvance'
import { shortTmp } from '../server/utils/pmHome'
import { createPmStore } from '../server/utils/pmStore'
import { initialState, onEvent, planSteps, type StepEvent, type StepState } from '../shared/pm/steps'
import { company, github, vibe, common } from '../shared/pm/examples'
import type { Template } from '../shared/pm/workflow'
import type { Task } from '../shared/pm/run'
import { taskHistory } from '../shared/pm/history'
import { CAPACITY_SCRIPT } from '../shared/pm/capacity'
import { KIND_PROBE_SCRIPT } from '../server/utils/agentAvailability'
import { actionsSettled } from '../server/utils/pmBoard'
import { CoreError } from '../server/utils/core'
import { reconcileRuns, startTask, type PmLaunchDeps } from '../server/utils/pmLaunch'
import { reviveWorker } from '../server/utils/pmRelease'
import { endAgents } from '../server/utils/pmStop'

const read = (more: Partial<SignalRead> = {}): SignalRead => ({ head: 'abc1234', diffLines: 12, note: '', verdict: '', ...more })
const major = '{"findings":[{"id":"no-test","severity":"major","title":"No test","proof":"npm test: 0 tests"}]}'

// A task through its plan: the worker's first step is told by its
// instructions file (startTask), then each agent's "done" goes through signalEvent.
function walk(t: Template, type: string) {
  const plan = planSteps(t, { type })
  const first = onEvent(plan, initialState(), { kind: 'start' }, 0).state
  let s: StepState = { ...first, told: first.since }
  let now = 1
  const step = () => plan[s.at]!
  const on = (ev: StepEvent) => {
    const r = onEvent(plan, s, ev, now++)
    if (!r.refused) s = r.state
    return r
  }
  const done = (role: 'worker' | 'reviewer', r = read()) => {
    const ev = signalEvent(step(), role, r)
    if (!ev || 'fix' in ev) throw new Error(`no event: ${JSON.stringify(ev)}`)
    return on(ev)
  }
  // What the engine tells the holder now, marked told as the advance pass does.
  const tell = () => { const d = dueText(plan, s); if (d) s = { ...s, told: s.since }; return d }
  return { plan, get s() { return s }, step, on, done, tell }
}

describe('after the worker, with each example template', () => {
  it('vibe: the worker\'s done lands the branch at once, then the task is done', () => {
    const w = walk(vibe, 'simple')
    expect(w.tell()).toBeUndefined()
    w.done('worker')
    expect(w.step().id).toBe('land')
    expect(runsNow(w.step(), w.s)).toBe(true)
    w.on({ kind: 'action-result', ok: true, evidence: { commit: 'abc' } })
    expect(w.s.done).toBe(true)
    expect(w.s.yourTurn).toBeUndefined()
  })

  it('company: a reviewer of another model, a send-back, the PR by the worker, then the user\'s "Merged"', () => {
    const w = walk(company, 'feature')
    w.done('worker')
    expect(w.step().id).toBe('review')
    const review = w.tell()!
    expect(review.holder).toBe('reviewer')
    expect(review.text).toContain('{"findings":')
    expect(w.tell()).toBeUndefined() // once per step start
    // The worker cannot end the reviewer's step.
    expect(signalEvent(w.step(), 'worker', read())).toBeUndefined()
    w.done('reviewer', read({ verdict: `Looks wrong.\n${major}` }))
    expect(w.step().id).toBe('work')
    const back = w.tell()!
    expect(back).toMatchObject({ holder: 'worker' })
    expect(back.text).toContain('no-test [major] No test')
    expect(back.text).toContain(DONE_CMD)
    w.done('worker')
    expect(w.tell()!.text).toContain('Check only these findings of the last round')
    w.done('reviewer', read({ verdict: '{"findings":[]}' }))
    expect(w.step().id).toBe('pr')
    expect(w.tell()!.text).toContain('Create the PR to develop')
    // The PR step needs its link: missing, the agent is told and the step stays.
    expect(w.done('worker').refused).toBe('Not done yet: step "pr" needs a link.')
    w.done('worker', read({ note: 'PR: https://github.com/o/r/pull/7\nDone.' }))
    expect(w.s.proofs.pr?.link).toBe('https://github.com/o/r/pull/7')
    // The template asks for the user's gesture here, and only here.
    expect(w.step().id).toBe('merge')
    expect(w.s.yourTurn).toMatchObject({ reason: 'user', badge: 'Merge the PR on GitHub' })
    expect(runsNow(w.step(), w.s)).toBe(false)
    expect(w.tell()).toBeUndefined()
    w.on({ kind: 'user' })
    w.on({ kind: 'action-result', ok: true })
    // The engine watches the deploy: no agent is told.
    expect(w.step().id).toBe('deploy')
    expect(w.tell()).toBeUndefined()
    expect(runsNow(w.step(), w.s)).toBe(true)
    w.on({ kind: 'action-result', ok: true })
    expect(w.s.done).toBe(true)
  })

  it('a worker\'s "Contested: <id>" lines reach the review as disputes', () => {
    const w = walk(company, 'feature')
    const stuck = '{"findings":[{"id":"no-test","severity":"major","title":"No test","proof":"npm test: 0 tests"},{"id":"other","severity":"major","title":"Other","proof":"x"}]}'
    w.done('worker')
    w.done('reviewer', read({ verdict: stuck }))
    w.tell()
    w.done('worker', read({ note: 'Fixed other.\nContested: no-test, nope\n  contested:  other-id \nNot a dispute: Contested: inline' }))
    expect(w.s.reviews?.review?.at(-1)?.disputed).toEqual(['no-test', 'nope', 'other-id'])
    expect(w.tell()!.text).toContain('The agent contests: no-test, nope, other-id.')
    for (let i = 0; i < 5 && !w.s.yourTurn; i++) {
      w.done('reviewer', read({ verdict: stuck }))
      if (!w.s.yourTurn) { w.tell(); w.done('worker') }
    }
    expect(w.s.yourTurn).toMatchObject({ reason: 'rounds', advice: { outcome: 'arbitrate', findings: ['no-test'] } })
  })

  it('github: the engine opens the PR, the reviewer checks it, the merge waits for its checks', () => {
    const w = walk(github, 'simple')
    w.done('worker')
    expect(w.step().id).toBe('pr')
    expect(runsNow(w.step(), w.s)).toBe(true)
    w.on({ kind: 'action-result', ok: true, evidence: { link: 'https://github.com/o/r/pull/8' } })
    expect(w.tell()?.holder).toBe('reviewer')
    w.done('reviewer', read({ verdict: '{"findings":[{"id":"nit","severity":"minor","title":"Name"}]}' }))
    // A merge the branch rule gives the engine: pmMechanic merges once CI is green.
    expect(w.step().id).toBe('merge')
    expect(w.s.acting).toBe(true)
    expect(runsNow(w.step(), w.s)).toBe(false)
    w.on({ kind: 'action-result', ok: true })
    expect(w.s.done).toBe(true)
    // Into a protected base, the merge runs now so its guard hands it to the user.
    const guarded = walk({ ...github, taskTypes: { simple: { steps: github.taskTypes.simple!.steps.map(s => (typeof s !== 'string' && s.id === 'pr' ? { ...s, action: { kind: 'github.pr' as const, base: 'main' } } : s)) } } }, 'simple')
    const merge = guarded.plan.find(p => p.id === 'merge')!
    expect(merge.guarded).toBe(true)
    expect(runsNow(merge, { ...guarded.s, acting: true })).toBe(true)
  })

  it('common: a study ends with its report; a split waits for the user to create the tasks', () => {
    const study = walk(common, 'study')
    expect(study.done('worker', read({ note: '' })).refused).toBe('Not done yet: step "work" needs your report.')
    study.done('worker', read({ note: 'Findings: …' }))
    expect(study.s.done).toBe(true)
    const split = walk(common, 'feature-split')
    split.done('worker', read({ note: '1. CO-2 …\n2. CO-3 …' }))
    expect(split.step().id).toBe('pick')
    expect(split.s.yourTurn).toMatchObject({ reason: 'user', badge: 'Create these tasks' })
  })

  it('a conflict an action sends back reaches the worker as what to fix', () => {
    const w = walk(vibe, 'simple')
    w.done('worker')
    w.on({ kind: 'action-result', ok: false, error: 'land: conflict in a.ts', toAgent: true })
    expect(w.step().id).toBe('work')
    expect(w.tell()!.text).toMatch(/^land: conflict in a\.ts\. Fix it, commit/)
  })
})

describe('end signals', () => {
  it('reads the engine\'s script output, and the proofs a note gives', () => {
    const r = parseRead(['abc1234', '42', 'See https://github.com/o/r/pull/3.\n', '{"findings":[]}'].join(`\n${READ_SEP}\n`), READ_SEP)
    expect(r).toEqual({ head: 'abc1234', diffLines: 42, note: 'See https://github.com/o/r/pull/3.', verdict: '{"findings":[]}' })
    expect(proofsOf(r)).toMatchObject({ link: 'https://github.com/o/r/pull/3', commit: 'abc1234', report: r.note })
    expect(proofsOf(read({ head: undefined }))).toEqual({})
    // Then the branch, its own commits' fingerprint and its files with their line counts (binary: 0).
    const w = parseRead(['abc1234', '42', '', '', 'task/X-1\n', '123 45\n', '3\t1\tsrc/a.ts\n-\t-\tlogo.png\n'].join(`${READ_SEP}\n`), READ_SEP)
    expect(w.work).toEqual({ commits: '123 45', files: [{ path: 'src/a.ts', add: 3, del: 1 }, { path: 'logo.png', add: 0, del: 0 }] })
  })

  it('a send-back round adds its section to the report: both stay, the proofs come from the round alone', () => {
    const first = '## Report\n\nCause found. https://example.com/issue/1'
    const out = (note: string) => parseRead(['abc1234', '5', note, '', '', '', '', first].join(`\n${READ_SEP}\n`), READ_SEP)
    const appended = out(`${first}\n\n## Review round 1\n\nFixed the test.`)
    expect(appended).toMatchObject({ note: '## Review round 1\n\nFixed the test.', whole: `${first}\n\n## Review round 1\n\nFixed the test.` })
    expect(appended.rewrote).toBeUndefined()
    expect(proofsOf(appended)).toMatchObject({ report: appended.whole })
    expect(proofsOf(appended).link).toBeUndefined()
    // The worker rewrote the file: the first report goes back on top.
    const replaced = out('## Review round 1\n\nFixed the test.')
    expect(replaced).toMatchObject({ rewrote: true, whole: `${first}\n\n## Review round 1\n\nFixed the test.` })
  })

  it('keeps each worker report as it arrives, and the commits a verdict read', () => {
    const w = (commits: string) => ({ commits, files: [] })
    const base = { id: 'X-1', project: 'X', title: 't', description: '', type: 'feature', state: 'working' } as Task
    const a = signalKept(base, 'work', { kind: 'report' }, read({ note: 'First', work: w('1') }))
    expect(a).toEqual({ work: w('1'), workReports: [{ step: 'work', text: 'First' }] })
    const b = signalKept({ ...base, ...a }, 'review', { kind: 'verdict' }, read({ verdict: '{}', work: w('1') }))
    expect(b).toEqual({ work: { ...w('1'), reviewed: '1' } })
    const c = signalKept({ ...base, ...a, ...b }, 'work', { kind: 'report' }, read({ note: 'Second', work: w('2') }))
    expect(c).toEqual({ work: { ...w('2'), reviewed: '1' }, workReports: [{ step: 'work', text: 'First' }, { step: 'work', text: 'Second' }] })

    // An empty report keeps its place: the earlier one stays on its own "done".
    const d = signalKept({ ...base, ...c }, 'work', { kind: 'report' }, read({ note: '', work: w('3') }))
    expect(d.workReports!.map(r => r.text)).toEqual(['First', 'Second', ''])
    const log = ['work: done', 'review: verdict, 0 finding(s)', 'work: done'].map((text, i) => ({ at: i, by: i === 1 ? 'reviewer x' : 'worker x', text }))
    const reports = [{ step: 'work', text: 'Original report' }, { step: 'work', text: '' }]
    expect(taskHistory(log, [{ id: 'work' }, { id: 'review' }], { proofs: {} }, false, reports).filter(e => e.who === 'worker').map(e => e.text))
      .toEqual(['Original report', 'Reported done.'])
  })

  it('a worker\'s done with uncommitted changes is sent back to commit; clean, it goes through', () => {
    const step = planSteps(company, { type: 'feature' }).find(s => s.id === 'work')
    expect(signalEvent(step, 'worker', read({ dirty: true }))).toEqual({ fix: `Commit your work, then run ${DONE_CMD} again` })
    expect(signalEvent(step, 'worker', read())).toMatchObject({ kind: 'report' })
    const out = ['abc', '3', 'note', '', 'main', '', '', '', ' M a.ts\n'].join(`${READ_SEP}\n`)
    expect(parseRead(out, READ_SEP).dirty).toBe(true)
    expect(parseRead(out.replace(' M a.ts', ''), READ_SEP).dirty).toBeUndefined()
  })

  it('a clean worktree: the trimmed output ends on the separator, the report and the verdict are read from their own sections', () => {
    const verdict = '{"findings":[]}'
    const out = ['abc', '3', '\nhttps://example.com/pull/1\n\n', `${verdict}\n\n`, 'main\n', '1 2\n', '1\t0\ta.ts\n', '\n', ''].join(`${READ_SEP}\n`).trim()
    expect(out.endsWith(READ_SEP)).toBe(true)
    const r = parseRead(out, READ_SEP)
    expect(r).toMatchObject({ note: 'https://example.com/pull/1', verdict })
    expect(r.rewrote).toBeUndefined()
    expect(r.whole).toBeUndefined()
    expect(r.dirty).toBeUndefined()
  })

  it('a separator line inside the report or the verdict does not shift the sections (the real script)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'read-'))
    try {
      const verdict = '{"findings":[{"id":"F1"}]}'
      await fs.writeFile(path.join(dir, 'report.md'), `${READ_SEP}\n\nhttps://example.com/pull/1\n${READ_SEP}\ntail\n`)
      await fs.writeFile(path.join(dir, 'report.before.md'), `${READ_SEP}\n\nolder\n`)
      await fs.writeFile(path.join(dir, 'verdict.json'), verdict)
      const sep = `${READ_SEP}-test`
      const out = execFileSync('sh', ['-c', SIGNAL_READ_SCRIPT, 'sh', dir, 'b', path.join(dir, 'report.md'), path.join(dir, 'verdict.json'), '', path.join(dir, 'report.before.md'), sep], { encoding: 'utf8' }).trim()
      const r = parseRead(out, sep)
      expect(r.verdict).toBe(verdict)
      expect(r.whole ?? r.note).toContain(`${READ_SEP}\n\nhttps://example.com/pull/1\n${READ_SEP}\ntail`)
    }
    finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('a changed tracked file makes the read dirty; an untracked file does not (the real script)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'read-git-'))
    try {
      const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' })
      git('init', '-q')
      await fs.writeFile(path.join(dir, 'a.txt'), 'one\n')
      git('add', 'a.txt')
      git('commit', '-qm', 'one')
      const sep = `${READ_SEP}-test`
      const readNow = () => parseRead(execFileSync('sh', ['-c', SIGNAL_READ_SCRIPT, 'sh', dir, 'b', path.join(dir, 'none.md'), path.join(dir, 'none.json'), '', path.join(dir, 'none.before.md'), sep], { encoding: 'utf8' }).trim(), sep)
      await fs.writeFile(path.join(dir, 'scratch.log'), 'x\n')
      expect(readNow().dirty).toBeUndefined()
      await fs.writeFile(path.join(dir, 'a.txt'), 'two\n')
      expect(readNow().dirty).toBe(true)
    }
    finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('a verdict that does not parse is sent back to the reviewer, with how to answer', () => {
    const step = planSteps(company, { type: 'feature' }).find(s => s.id === 'review')
    expect(signalEvent(step, 'reviewer', read({ verdict: 'LGTM' }))).toEqual({ fix: expect.stringContaining(DONE_CMD) })
    expect(signalEvent(step, 'reviewer', read({ verdict: major, diffLines: 30 }))).toMatchObject({ kind: 'verdict', diffLines: 30, findings: [{ id: 'no-test' }] })
  })
})

describe('chained tasks', () => {
  const task = (id: string, more: Partial<Task> = {}): Task => ({ id, project: 'CO', title: id, description: '', type: 'simple', state: 'todo', createdAt: 0, ...more })
  const finished = (id: string, more: Partial<StepState> = {}) => task(id, { state: 'working', step: { ...initialState(), started: true, done: true, ...more } })

  it('starts once every task before it is done; waits for the user when one failed or stopped', () => {
    const next = task('CO-3', { after: 'CO-1, CO-2' })
    expect(chainState(next, [finished('CO-1'), task('CO-2', { state: 'working' }), next])).toBeUndefined()
    // An agent's question is not a failure.
    expect(chainState(next, [finished('CO-1'), task('CO-2', { state: 'waiting', waitKind: 'question' }), next])).toBeUndefined()
    expect(chainState(next, [finished('CO-1'), finished('CO-2'), next])).toBe('go')
    expect(chainState(next, [finished('CO-1'), finished('CO-2', { abandoned: true }), next])).toEqual({ wait: 'CO-2, which this task starts after, was abandoned' })
    expect(chainState(next, [finished('CO-1'), task('CO-2', { state: 'waiting', waiting: 'git worktree failed\nmore' }), next]))
      .toEqual({ wait: 'CO-2, which this task starts after, stopped: git worktree failed' })
    expect(chainState(next, [finished('CO-1'), next])).toEqual({ wait: 'CO-2, which this task starts after, does not exist' })
    // Its project removed since (WHR-513): waits for the user, never forever with no word.
    expect(chainState(next, [finished('CO-1'), task('CO-2', { project: 'API', state: 'working' }), next], [{ key: 'CO' }]))
      .toEqual({ wait: 'CO-2, which this task starts after, belongs to project API, which was removed' })
  })
})

describe('advanceTick (store and a fake herdr-core)', () => {
  it('a task stopped at its review, started again, gets its reviewer again, never a new worker', async () => {
    const { createPmStore } = await import('../server/utils/pmStore')
    const { advanceTick } = await import('../server/utils/pmAdvance')
    const { startTask } = await import('../server/utils/pmLaunch')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-advance-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate(github)
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'github' }, async (_m, p) => p)
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
      const at = planSteps(github, { type: 'simple' }).findIndex(s => s.id === 'review')
      await store.saveRun({ id: 'r1', task: t.id, role: 'worker', program: 'claude', model: 'sonnet', machine: '', worktree: '/w', branch: 'task/CO-1', instructions: '/h/.wherdr/pm/tasks/CO-1/instructions.md', attempt: 1, state: 'ended', startedAt: 1 })
      await store.saveTask({ ...t, state: 'waiting', waiting: 'The reviewer (claude) stopped right after starting', run: 'r1', step: { at, started: true, since: 5, told: 5, proofs: {}, rounds: {} } })
      const calls: [string, Record<string, unknown>][] = []
      const call = async (method: string, p: Record<string, unknown>) => {
        calls.push([method, p])
        if (method === 'terminal.list') return { terminals: [] }
        if (method === 'terminal.run') return { address: 'h/t2' }
        if (method === 'terminal.get') return { state: 'running' }
        return method === 'machine.exec' ? { code: 0, stdout: '' } : {}
      }
      const deps = { store, call, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof advanceTick>[0]
      expect(await startTask(deps, t.id)).toMatchObject({ state: 'working', step: { at } })
      expect(calls.some(([m]) => m === 'terminal.run')).toBe(false)
      await advanceTick(deps)
      const runs = calls.filter(([m]) => m === 'terminal.run')
      expect(runs).toHaveLength(1)
      expect(runs[0]![1]).toMatchObject({ cwd: '/w', labels: { 'wherdr.role': 'reviewer' } })
    }
    finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it.each(['exact match', 'prefix only', 'startup error'])('starts the native Antigravity reviewer with an exact model or reports the failure (%s)', async (scenario) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-advance-'))
    try {
      const store = createPmStore(dir)
      const model = 'gemini-4-neon-medium', instructions = '/h/.wherdr/pm/tasks/CO-1/instructions.md'
      const error = scenario === 'prefix only' ? `Antigravity model "${model}" is not available on this machine (agy models)` : 'error: invalid model selection'
      const bin = path.join(dir, '.local/bin')
      await fs.mkdir(bin, { recursive: true })
      // Only the launch line's user PATH can find this fake, which prints its exact argv.
      await fs.writeFile(path.join(bin, 'agy'), `#!/bin/sh
if [ "$1" = models ]; then
  printf '%s\\tGemini 4 Neon (Medium)\\n' "$AGY_MODEL"
  exit
fi
if [ -n "$AGY_LAUNCH_ERROR" ]; then
  printf '%s\\n' "$AGY_LAUNCH_ERROR" 'Available models:' >&2
  i=0; while [ "$i" -lt 40 ]; do printf '  model-%s\\n' "$i" >&2; i=$((i + 1)); done
  exit 1
fi
printf '%s\\n' "$@"`, { mode: 0o700 })
      await store.setEnabled(true)
      await store.saveTemplate({ ...github, prefs: { ...github.prefs, reviewAgent: 'agy', reviewModel: model } })
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'github' }, async (_m, p) => p)
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
      const at = planSteps(github, { type: 'simple' }).findIndex(s => s.id === 'review')
      await store.saveRun({ id: 'w1', task: t.id, role: 'worker', program: 'claude', model: 'sonnet', machine: '', worktree: '/w', branch: 'task/CO-1', instructions, attempt: 1, state: 'ended', startedAt: 1 })
      await store.saveTask({ ...t, state: 'working', run: 'w1', step: { at, started: true, since: 5, proofs: {}, rounds: {} } })
      const launches: Record<string, unknown>[] = []
      let exitCode = 0, stdout = '', stderr = ''
      const call = async (method: string, p: Record<string, unknown>) => {
        if (method === 'terminal.list') return { terminals: [] }
        if (method === 'terminal.run') {
          launches.push(p)
          const result = spawnSync('/bin/sh', ['-c', p.line as string], { encoding: 'utf8', env: {
            HOME: dir, PATH: '/usr/bin:/bin', AGY_MODEL: scenario === 'prefix only' ? `${model}-preview` : model,
            AGY_LAUNCH_ERROR: scenario === 'startup error' ? error : '',
          } })
          if (result.error) throw result.error
          exitCode = result.status ?? 1
          stdout = result.stdout
          stderr = result.stderr
          return { address: 'h/r1' }
        }
        if (method === 'terminal.get') return exitCode ? { state: 'finished', exit_code: exitCode } : { state: 'running' }
        if (method === 'terminal.read') return { text: stderr.trimEnd().split('\n').slice(-(p.lines as number)).join('\n') }
        return method === 'machine.exec' ? { code: 0, stdout: '' } : {}
      }
      await advanceTick({ store, call, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof advanceTick>[0])
      expect(launches).toEqual([expect.objectContaining({ cwd: '/w', labels: expect.objectContaining({ 'wherdr.role': 'reviewer' }) })])
      const started = scenario === 'exact match'
      expect((await store.runs()).find(r => r.role === 'reviewer')).toMatchObject({ program: 'agy', model, state: started ? 'running' : 'ended' })
      if (started) {
        expect(stdout.trimEnd().split('\n')).toEqual(['--model', model, '--prompt-interactive', 'Read /h/.wherdr/pm/tasks/CO-1/review.md and follow it.'])
        expect(await store.task(t.id)).toMatchObject({ state: 'working' })
      } else {
        expect(stdout).toBe('')
        expect(await store.task(t.id)).toMatchObject({ state: 'waiting', waiting: `The reviewer (agy) stopped right after starting (exit code 1). Last output:\n${error}` })
      }
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('a reviewer that hits its account limit mid-review: the fallback takes the review over from the start', async () => {
    const { createPmStore } = await import('../server/utils/pmStore')
    const { advanceTick } = await import('../server/utils/pmAdvance')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-advance-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate({ ...github, prefs: { ...github.prefs, reviewAgent: 'codex', reviewModel: 'gpt-6.1-sol', reviewFallbackAgent: 'claude', reviewFallbackModel: 'same' } })
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'github' }, async (_m, p) => p)
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
      const at = planSteps(github, { type: 'simple' }).findIndex(s => s.id === 'review')
      const run = { task: t.id, machine: '', worktree: '/w', branch: 'task/CO-1', attempt: 1, state: 'running' as const }
      await store.saveRun({ ...run, id: 'r1', role: 'worker', program: 'claude', model: 'sonnet', instructions: '/h/.wherdr/pm/tasks/CO-1/instructions.md', terminal: 'h/t1', startedAt: 1 })
      await store.saveRun({ ...run, id: 'r2', role: 'reviewer', program: 'codex', model: 'gpt-6.1-sol', instructions: '/h/.wherdr/pm/tasks/CO-1/review.md', terminal: 'h/t2', startedAt: 2 })
      await store.saveTask({ ...t, state: 'working', run: 'r2', step: { at, started: true, since: 5, told: 5, proofs: {}, rounds: {} } })
      const install = await store.install(), now = Date.now(), resetsAt = now + 3_600_000
      const labels = (id: string, role: string) => ({ 'wherdr.install': install, 'wherdr.task': t.id, 'wherdr.run': id, 'wherdr.role': role })
      const started: Record<string, unknown>[] = []
      const call = async (method: string, p: Record<string, unknown>) => {
        if (method === 'terminal.list') return { terminals: [{ address: 'h/t1', labels: labels('r1', 'worker') }, { address: 'h/t2', state: 'finished', exit_code: 1, finished_ms: now, labels: labels('r2', 'reviewer') }] }
        if (method === 'terminal.run') { started.push(p); return { address: 'h/t3' } }
        return method === 'machine.exec' ? { code: 0, stdout: '' } : {}
      }
      // The engine's account reading: Codex at its limit for another hour.
      const quotas = async () => ({ claude: null, codex: { at: now, five: null, week: null, limited: { resetsAt } }, accounts: [] })
      await advanceTick({ store, call, quotas, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof advanceTick>[0], now)
      expect(started).toHaveLength(1)
      expect(started[0]!.line).toMatch(/exec claude '--add-dir' '[^']+' '--model' 'sonnet'/)
      const runs = await store.runs()
      expect(runs.find(r => r.id === 'r2')).toMatchObject({ state: 'ended', endedBy: 'lost' })
      expect(runs.find(r => r.role === 'reviewer' && r.id !== 'r2')).toMatchObject({ program: 'claude', model: 'sonnet' })
      const until = new Date(resetsAt).toTimeString().slice(0, 5)
      expect((await store.task(t.id))!.log?.map(l => l.text)).toContain(`review: Codex out of quota until ${until}, reviewed by claude sonnet`)
    }
    finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it.each(['claude', 'agy'])('a Codex reviewer idle on its usage-limit message, the reading empty: its review and the waiting ones go to %s', async (fallback) => {
    const { createPmStore } = await import('../server/utils/pmStore')
    const { advanceTick, SCREEN_OUT } = await import('../server/utils/pmAdvance')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-advance-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      const model = fallback === 'agy' ? 'gemini-4-hydrogen-medium' : 'sonnet'
      await store.saveTemplate({ ...github, prefs: { ...github.prefs, reviewAgent: 'codex', reviewModel: 'gpt-6.1-sol', reviewFallbackAgent: fallback, reviewFallbackModel: fallback === 'agy' ? model : 'same' } })
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'github' }, async (_m, p) => p)
      const at = planSteps(github, { type: 'simple' }).findIndex(s => s.id === 'review')
      const install = await store.install(), labels: Record<string, Record<string, string>> = {}
      for (const [n, told] of [[1, 5], [2, 0]] as const) {
        const t = await store.addTask({ project: 'CO', title: `Fix ${n}`, type: 'simple' })
        const run = { task: t.id, machine: '', worktree: `/w${n}`, branch: `task/CO-${n}`, attempt: 1, state: 'running' as const }
        await store.saveRun({ ...run, id: `w${n}`, role: 'worker', program: 'claude', model: 'sonnet', instructions: `/h/.wherdr/pm/tasks/CO-${n}/instructions.md`, terminal: `h/w${n}`, startedAt: 1 })
        labels[`h/w${n}`] = { 'wherdr.install': install, 'wherdr.task': t.id, 'wherdr.run': `w${n}`, 'wherdr.role': 'worker' }
        // CO-1's Codex reviewer was told and sits on the limit; CO-2's review is due, no reviewer yet.
        if (n === 1) {
          await store.saveRun({ ...run, id: 'r1', role: 'reviewer', program: 'codex', model: 'gpt-6.1-sol', instructions: '/h/.wherdr/pm/tasks/CO-1/review.md', terminal: 'h/r1', startedAt: 2 })
          labels['h/r1'] = { 'wherdr.install': install, 'wherdr.task': t.id, 'wherdr.run': 'r1', 'wherdr.role': 'reviewer' }
        }
        await store.saveTask({ ...t, state: 'working', ...(n === 1 ? { run: 'r1' } : {}), step: { at, started: true, since: 5, told, proofs: {}, rounds: {} } })
      }
      const screen = '• Reading the diff\n\n■ You\'ve hit your usage limit. Upgrade to Pro (https://example.com), or try again at 11:59 PM.\n\n› Ask Codex to do anything'
      const calls: [string, Record<string, unknown>][] = []
      const call = async (method: string, p: Record<string, unknown>) => {
        calls.push([method, p])
        if (method === 'terminal.list') return { terminals: Object.entries(labels).map(([address, l]) => ({ address, labels: l })) }
        if (method === 'terminal.read') return { text: p.terminal === 'h/r1' ? screen : '' }
        if (method === 'terminal.run') return { address: `h/n${calls.length}` }
        return method === 'machine.exec' ? { code: 0, stdout: '' } : {}
      }
      // Codex's reading has no numbers: primary and secondary null.
      const quotas = async () => ({ claude: null, codex: { at: Date.now(), five: null, week: null }, accounts: [] })
      await advanceTick({ store, call, quotas, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof advanceTick>[0])
      expect(calls.some(([m, p]) => m === 'terminal.kill' && p.terminal === 'h/r1')).toBe(true)
      expect((await store.runs()).find(r => r.id === 'r1')).toMatchObject({ state: 'ended', endedBy: 'lost' })
      const started = calls.filter(([m]) => m === 'terminal.run').map(([, p]) => p)
      expect(started.map(p => p.cwd)).toEqual(['/w1', '/w2'])
      for (const [i, p] of started.entries()) {
        const native = fallback === 'agy' ? ` '--prompt-interactive'` : ''
        expect(p.line).toContain(`exec ${fallback}${fallback === 'claude' ? ` '--add-dir' '${shortTmp(`/w${i + 1}`)}'` : ''} '--model' '${model}'${native} 'Read /h/.wherdr/pm/tasks/CO-${i + 1}/review.md and follow it.'`)
        if (fallback === 'agy') expect(p.line).toContain('agy_models=$(agy models)')
      }
      expect((await store.task('CO-2'))!.log?.map(l => l.text)).toContain(`review: Codex out of quota until 23:59, reviewed by ${fallback} ${model}`)
    }
    finally { SCREEN_OUT.clear(); await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('a live fallback reviewer keeps a new round while the review agent is out, then ends once it has quota again', async () => {
    const { createPmStore } = await import('../server/utils/pmStore')
    const { advanceTick } = await import('../server/utils/pmAdvance')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-advance-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate({ ...github, prefs: { ...github.prefs, reviewAgent: 'codex', reviewModel: 'gpt-6.1-sol', reviewFallbackAgent: 'claude', reviewFallbackModel: 'same' } })
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'github' }, async (_m, p) => p)
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
      const at = planSteps(github, { type: 'simple' }).findIndex(s => s.id === 'review')
      const run = { task: t.id, machine: '', worktree: '/w', branch: 'task/CO-1', attempt: 1, state: 'running' as const }
      await store.saveRun({ ...run, id: 'r1', role: 'worker', program: 'claude', model: 'sonnet', instructions: '/h/.wherdr/pm/tasks/CO-1/instructions.md', terminal: 'h/t1', startedAt: 1 })
      await store.saveRun({ ...run, id: 'r3', role: 'reviewer', program: 'claude', model: 'sonnet', instructions: '/h/.wherdr/pm/tasks/CO-1/review.md', terminal: 'h/t3', startedAt: 3 })
      // A new review round: the step's text not told yet.
      const round = async () => store.saveTask({ ...(await store.task(t.id))!, state: 'working', run: 'r3', step: { at, started: true, since: 9, told: 5, proofs: {}, rounds: {} } })
      const install = await store.install(), now = Date.now()
      const labels = (id: string, role: string) => ({ 'wherdr.install': install, 'wherdr.task': t.id, 'wherdr.run': id, 'wherdr.role': role })
      const calls: [string, Record<string, unknown>][] = []
      const call = async (method: string, p: Record<string, unknown>) => {
        calls.push([method, p])
        if (method === 'terminal.list') return { terminals: [{ address: 'h/t1', labels: labels('r1', 'worker') }, { address: 'h/t3', labels: labels('r3', 'reviewer') }] }
        if (method === 'terminal.run') return { address: 'h/t4' }
        return method === 'machine.exec' ? { code: 0, stdout: '' } : {}
      }
      let limited: { resetsAt: number } | undefined = { resetsAt: now + 3_600_000 }
      const quotas = async () => ({ claude: null, codex: { at: now, five: null, week: null, ...(limited ? { limited } : {}) }, accounts: [] })
      const deps = { store, call, quotas, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof advanceTick>[0]
      await round()
      await advanceTick(deps)
      expect(calls.filter(([m, p]) => m === 'terminal.send' && p.terminal === 'h/t3')).toHaveLength(1)
      expect(calls.some(([m]) => m === 'terminal.run' || m === 'terminal.kill')).toBe(false)
      // Codex has quota again: the next round goes to it, the fallback ends.
      limited = undefined
      await round()
      await advanceTick(deps)
      expect(calls.filter(([m, p]) => m === 'terminal.send' && p.terminal === 'h/t3')).toHaveLength(1)
      expect(calls.filter(([m]) => m === 'terminal.run').map(([, p]) => p.line as string)).toEqual([expect.stringContaining(`exec codex '-c' 'check_for_update_on_startup=false' '--model' 'gpt-6.1-sol'`)])
      expect((await store.runs()).find(r => r.id === 'r3')).toMatchObject({ state: 'ended', endedBy: 'stopped' })
      expect((await store.task(t.id))!.log?.map(l => l.text)).toEqual(expect.arrayContaining(['review: Codex has quota again, the fallback reviewer (claude sonnet) ends', 'review: started the reviewer (codex gpt-6.1-sol)']))
    }
    finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('two live workers on a task: the one the task tracks goes on, the other is ended and logged', async () => {
    const { createPmStore } = await import('../server/utils/pmStore')
    const { advanceTick } = await import('../server/utils/pmAdvance')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-advance-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate(github)
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'github' }, async (_m, p) => p)
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
      const r = (id: string, startedAt: number) => store.saveRun({ id, task: t.id, role: 'worker', program: 'claude', model: 'sonnet', machine: '', worktree: '/w', branch: 'task/CO-1', instructions: '/i.md', terminal: `h/${id}`, attempt: 1, state: 'running', startedAt })
      await r('r1', 1)
      await r('r2', 2)
      const first = onEvent(planSteps(github, { type: 'simple' }), initialState(), { kind: 'start' }, 1).state
      await store.saveTask({ ...t, state: 'working', run: 'r1', step: { ...first, told: first.since } })
      const install = await store.install()
      const killed: unknown[] = []
      const call = async (method: string, p: Record<string, unknown>) => {
        if (method === 'terminal.list') return { terminals: ['r1', 'r2'].map(id => ({ address: `h/${id}`, labels: { 'wherdr.install': install, 'wherdr.task': t.id, 'wherdr.run': id, 'wherdr.role': 'worker' } })) }
        if (method === 'terminal.kill') killed.push(p.terminal)
        return method === 'machine.exec' ? { code: 0, stdout: '' } : {}
      }
      await advanceTick({ store, call, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof advanceTick>[0])
      expect(killed).toEqual(['h/r2'])
      expect((await store.runs()).map(x => [x.id, x.state])).toEqual(expect.arrayContaining([['r1', 'running'], ['r2', 'ended']]))
      expect((await store.task(t.id))!.log?.map(l => l.text)).toContain('ended a second worker (run r2): one worker per task, run r1 goes on')
      // The record moves on to the reviewer: r1 is still its worker, also once it ended too.
      const { taskWorker } = await import('../shared/pm/attempts')
      const reviewed = { ...(await store.task(t.id))!, run: 'rev' }
      expect(taskWorker(await store.runs(), reviewed)?.id).toBe('r1')
      await store.saveRun({ ...(await store.runs()).find(x => x.id === 'r1')!, state: 'ended', endedBy: 'released' })
      expect(taskWorker(await store.runs(), reviewed)?.id).toBe('r1')
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('two workers gone in the same crash: the one that had the task is taken up again, not the newer', async () => {
    const { createPmStore } = await import('../server/utils/pmStore')
    const { advanceTick } = await import('../server/utils/pmAdvance')
    const { taskWorker } = await import('../shared/pm/attempts')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-advance-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate(github)
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'github' }, async (_m, p) => p)
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
      for (const [i, id] of ['r1', 'r2'].entries())
        await store.saveRun({ id, task: t.id, role: 'worker', program: 'claude', model: 'sonnet', machine: '', worktree: '/w', branch: 'task/CO-1', instructions: '/i.md', terminal: `t${i + 1}`, attempt: 1, state: 'running', startedAt: i + 1 })
      const first = onEvent(planSteps(github, { type: 'simple' }), initialState(), { kind: 'start' }, 1).state
      await store.saveTask({ ...t, state: 'working', run: 'r1', step: { ...first, told: first.since } })
      const install = await store.install()
      const terminals = ['r1', 'r2'].map((id, i) => ({ address: `t${i + 1}`, state: 'finished', exit_code: 137, labels: { 'wherdr.install': install, 'wherdr.task': t.id, 'wherdr.run': id, 'wherdr.role': 'worker' } }))
      const call = async (method: string) => method === 'terminal.list' ? { terminals } : method === 'machine.exec' ? { code: 0, stdout: '' } : {}
      await advanceTick({ store, call, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof advanceTick>[0])
      expect((await store.runs()).find(r => r.id === 'r2')).toMatchObject({ state: 'ended', spare: true })
      const own = (await store.runs()).find(r => r.id === 'r1')!
      if (own.state !== 'ended') await store.saveRun({ ...own, state: 'ended', endedBy: 'exit' })
      expect(taskWorker(await store.runs(), (await store.task(t.id))!)?.id).toBe('r1')
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('turns the worker\'s done into the PR on the branch it checked out, starts the reviewer of another model, then reads its verdict', async () => {
    const { createPmStore } = await import('../server/utils/pmStore')
    const { advanceTick } = await import('../server/utils/pmAdvance')
    const { startChained } = await import('../server/utils/pmMechanic')
    const { actionsSettled } = await import('../server/utils/pmBoard')
    // The step actions a tick starts run outside it: each tick here waits for them.
    const tick = async (d: Parameters<typeof advanceTick>[0]) => { await advanceTick(d); await actionsSettled() }
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-advance-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate(github)
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'github' }, async (_m, p) => p)
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
      const next = await store.addTask({ project: 'CO', title: 'Then', type: 'simple', after: t.id })
      const plan = planSteps(github, { type: 'simple' })
      const first = onEvent(plan, initialState(), { kind: 'start' }, 1).state
      await store.saveRun({ id: 'r1', task: t.id, role: 'worker', program: 'claude', model: 'sonnet', machine: '', worktree: '/w', branch: 'task/CO-1', instructions: '/h/.wherdr/pm/tasks/CO-1/instructions.md', terminal: 'h/t1', attempt: 1, state: 'running', startedAt: 1 })
      await store.saveTask({ ...t, state: 'working', run: 'r1', step: { ...first, told: first.since } })
      const terms: Record<string, Record<string, string>> = { 'h/t1': { 'wherdr.report': 'done' } }
      let verdict = ''
      const calls: [string, Record<string, unknown>][] = []
      const call = async (method: string, p: Record<string, unknown>) => {
        calls.push([method, p])
        if (method === 'terminal.list') return { terminals: Object.entries(terms).map(([address, labels]) => ({ address, labels })) }
        if (method === 'terminal.label') Object.assign(terms[p.terminal as string]!, p.labels)
        if (method === 'terminal.run') { terms['h/t2'] = {}; return { address: 'h/t2' } }
        if (method === 'terminal.get') return { state: 'running' }
        if (method !== 'machine.exec') return {}
        const script = (p.argv as string[])[2]!
        // The worker checked out its own branch: the engine follows it.
        const sep = (p.argv as string[]).at(-1)!
        const out = script === SIGNAL_READ_SCRIPT ? ['abc1234', '5', '', verdict, 'feature/CO-1-fix'].join(`\n${sep}\n`)
          : script.includes('gh pr create') ? 'https://github.com/o/r/pull/9'
            : script.includes('command -v') ? 'claude' : script.includes('$HOME') ? '/h' : ''
        return { code: script.includes('--contains') ? 1 : 0, stdout: Buffer.from(out).toString('base64') }
      }
      const deps = { store, call, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof advanceTick>[0]

      await tick(deps)
      let task = (await store.task(t.id))!
      // The worker's done went on to the PR, opened at once; its signal is cleared.
      expect(plan[task.step!.at]!.id).toBe('review')
      expect(task.step!.proofs.pr?.link).toBe('https://github.com/o/r/pull/9')
      expect(terms['h/t1']!['wherdr.report']).toBe('')
      expect(task.log?.map(l => l.text)).toContain('work: done')
      expect(task.branch).toBe('feature/CO-1-fix')
      expect((await store.runs()).find(r => r.id === 'r1')!.branch).toBe('feature/CO-1-fix')
      const pr = calls.find(([m, p]) => m === 'machine.exec' && (p.argv as string[])[2]!.includes('gh pr create'))![1].argv as string[]
      expect(pr).toContain('feature/CO-1-fix')
      expect(pr).not.toContain('task/CO-1')

      await tick(deps)
      task = (await store.task(t.id))!
      const started = calls.find(([m]) => m === 'terminal.run')![1]
      expect(started).toMatchObject({ cwd: '/w', labels: { 'wherdr.role': 'reviewer', 'wherdr.task': t.id }, env: { DISABLE_AUTOUPDATER: '1' } })
      expect(started.line).toContain(`exec claude '--add-dir' '${shortTmp('/w')}' '--model' 'opus' 'Read /h/.wherdr/pm/tasks/CO-1/review.md and follow it.'`)
      expect(task.run).not.toBe('r1')
      expect(task.step!.told).toBe(task.step!.since)
      await tick(deps) // nothing new: told once
      expect(calls.filter(([m]) => m === 'terminal.run')).toHaveLength(1)

      // A major finding: back to the worker, its report kept and copied (the round adds its section).
      verdict = major
      terms['h/t2']!['wherdr.report'] = 'done'
      await tick(deps)
      expect(plan[(await store.task(t.id))!.step!.at]!.id).toBe('work')
      await tick(deps)
      const sent = calls.filter(([m, p]) => m === 'terminal.send' && p.terminal === 'h/t1').map(([, p]) => p.text as string)
      expect(sent.at(-1)).toContain('no-test [major] No test')
      expect(sent.at(-1)).toContain('keep /h/.wherdr/pm/tasks/CO-1/report.md as it is and add this round\'s section at its end')
      expect(calls.some(([m, p]) => m === 'machine.exec' && (p.argv as string[]).includes('/h/.wherdr/pm/tasks/CO-1/report.before.md') && (p.argv as string[])[2]!.includes('cp -f'))).toBe(true)
      // The fix, then the review again in the same reviewer's terminal.
      terms['h/t1']!['wherdr.report'] = 'done'
      await tick(deps) // the PR again (same branch), then the review
      await tick(deps)
      expect(calls.filter(([m, p]) => m === 'terminal.send' && p.terminal === 'h/t2').at(-1)![1].text).toBe('Review again: read /h/.wherdr/pm/tasks/CO-1/review.md and follow it.')
      expect(calls.filter(([m]) => m === 'terminal.run')).toHaveLength(1)
      verdict = '{"findings":[]}'
      terms['h/t2']!['wherdr.report'] = 'done'
      await tick(deps)
      task = (await store.task(t.id))!
      expect(plan[task.step!.at]!.id).toBe('merge')
      expect(task.log?.at(-1)?.text).toBe('review: verdict, 0 finding(s)')

      // Merged (pmMechanic's move): the task is done, its agents stop, the chained one starts.
      await store.saveTask({ ...task, step: onEvent(plan, task.step!, { kind: 'action-result', ok: true }, 9).state })
      await tick(deps)
      expect(calls.filter(([m]) => m === 'terminal.kill').map(([, p]) => p.terminal).sort()).toEqual(['h/t1', 'h/t2'])
      expect((await store.runs()).every(r => r.state === 'ended')).toBe(true)
      expect((await store.task(next.id))!.state).toBe('todo')
      const before = calls.length
      await startChained(deps)
      expect(calls.slice(before).some(([m]) => m === 'terminal.run')).toBe(true)
      expect((await store.task(next.id))!.log?.at(-1)?.text).toBe(`started: ${t.id} done`)

      // A chained task held because the task before it stopped: to do again once that one goes on.
      const third = await store.addTask({ project: 'CO', title: 'Last', type: 'simple', after: next.id })
      await store.saveTask({ ...(await store.task(next.id))!, state: 'waiting', waiting: 'git worktree failed' })
      await startChained(deps)
      expect(await store.task(third.id)).toMatchObject({ state: 'waiting', waiting: `${next.id}, which this task starts after, stopped: git worktree failed` })
      await store.saveTask({ ...(await store.task(next.id))!, state: 'working', waiting: undefined })
      await startChained(deps)
      expect(await store.task(third.id)).toMatchObject({ state: 'todo' })
      expect((await store.task(third.id))!.waiting).toBeUndefined()
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('a stop made while the worker\'s done is read keeps the step, and the signal waits', async () => {
    const { createPmStore } = await import('../server/utils/pmStore')
    const { advanceTick } = await import('../server/utils/pmAdvance')
    const { stoppedTask } = await import('../shared/pm/stop')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-advance-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate(github)
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'github' }, async (_m, p) => p)
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'simple' })
      const plan = planSteps(github, { type: 'simple' })
      const first = onEvent(plan, initialState(), { kind: 'start' }, 1).state
      await store.saveRun({ id: 'r1', task: t.id, role: 'worker', program: 'claude', model: 'sonnet', machine: '', worktree: '/w', branch: 'task/CO-1', instructions: '/h/.wherdr/pm/tasks/CO-1/instructions.md', terminal: 'h/t1', attempt: 1, state: 'running', startedAt: 1 })
      await store.saveTask({ ...t, state: 'working', run: 'r1', step: { ...first, told: first.since } })
      const labels: Record<string, string> = { 'wherdr.report': 'done' }
      const call = async (method: string, p: Record<string, unknown>) => {
        if (method === 'terminal.list') return { terminals: [{ address: 'h/t1', labels }] }
        if (method === 'terminal.label') Object.assign(labels, p.labels)
        if (method !== 'machine.exec') return {}
        const argv = p.argv as string[]
        if (argv[2] !== SIGNAL_READ_SCRIPT) return { code: 0, stdout: '' }
        // The user stops the task while the engine reads the worker's report.
        await store.saveTask(stoppedTask((await store.task(t.id))!, { by: 'the user', why: 'wrong way', at: 5 }))
        return { code: 0, stdout: Buffer.from(['abc1234', '5', '', '', 'task/CO-1'].join(`\n${argv.at(-1)}\n`)).toString('base64') }
      }
      await advanceTick({ store, call, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof advanceTick>[0])
      const task = (await store.task(t.id))!
      expect(task).toMatchObject({ state: 'waiting', stopped: { by: 'the user' } })
      expect(task.step!.at).toBe(first.at)
      expect(labels['wherdr.report']).toBe('done')
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })
})

const BASELINE_MODEL = 'fixture-baseline'
const CORRECTION_MODEL = 'fixture-correction'
const REVIEW_MODEL = 'fixture-review'
const BASELINE_SESSION = '11111111-1111-4111-8111-111111111111'
const WORKTREE = '/worktrees/CO-1'
const BRANCH = 'task/CO-1'
const TASK_DIR = '/home/user/.wherdr/pm/tasks/CO-1'
const REPORT = `${TASK_DIR}/report.md`
const BEFORE = `${TASK_DIR}/report.before.md`
const VERDICT = `${TASK_DIR}/verdict.json`
const MACHINE = 'fixture-correction-host'
const BASELINE = `${MACHINE}/baseline`

const OMP_SESSION = '/home/user/.omp/agent/sessions/-worktrees-CO-1/baseline.jsonl'

interface CorrectionOptions { session?: boolean, correction?: boolean, workerProgram?: 'claude' | 'omp' | 'agy' }

async function correctionFixture(dir: string, { session = true, correction = true, workerProgram = 'claude' }: CorrectionOptions = {}) {
  const template: Template = {
    id: 'corrections',
    // Refused in a workflow (validateTemplate): Antigravity comes from the task's own prefs.
    prefs: { agent: workerProgram === 'agy' ? 'claude' : workerProgram, model: BASELINE_MODEL, reviewAgent: 'claude', reviewModel: REVIEW_MODEL },
    taskTypes: { simple: { steps: [
      { id: 'work', column: 'Working', holder: 'worker', ends: 'report', evidence: ['report'] },
      { id: 'review', column: 'Review', holder: 'reviewer', ends: 'verdict', sendBack: 'work', rounds: 6, ...(correction ? { correctionModel: CORRECTION_MODEL } : {}) },
      { id: 'ci', column: 'Review', ends: 'action', action: { kind: 'pipeline.watch', source: 'command', command: 'fixture-ci-check' } },
    ] } },
  }
  const store = createPmStore(dir)
  await store.setEnabled(true)
  await store.saveTemplate(template)
  await store.addProject({ key: 'CO', machine: MACHINE, path: '/src', template: template.id }, async (_m, p) => p)
  await store.setVisibility('CO', { value: 'private', at: Date.now(), by: 'user' })
  const t = await store.addTask({ project: 'CO', title: 'Fix the widget', type: 'simple' })
  const first = onEvent(planSteps(template, t), initialState(), { kind: 'start' }, Date.now()).state
  await store.saveRun({
    id: 'baseline', task: t.id, role: 'worker', program: workerProgram, model: BASELINE_MODEL, machine: MACHINE,
    worktree: WORKTREE, branch: BRANCH, instructions: `${TASK_DIR}/instructions.md`,
    terminal: BASELINE, attempt: 1, state: 'running', startedAt: Date.now(),
    ...(session ? { session: workerProgram === 'omp' ? OMP_SESSION : BASELINE_SESSION } : {}),
  })
  await store.saveTask({ ...t, ...(workerProgram === 'agy' ? { prefs: { agent: 'agy' } } : {}), state: 'working', machine: MACHINE, branch: BRANCH, run: 'baseline', step: { ...first, told: first.since } })
  const install = await store.install()
  const terminals = new Map<string, { state: 'running' | 'finished', status: { state: 'idle' }, labels: Record<string, string>, exit_code?: number }>([
    [BASELINE, { state: 'running', status: { state: 'idle' }, labels: { 'wherdr.install': install, 'wherdr.task': t.id, 'wherdr.run': 'baseline', 'wherdr.role': 'worker' } }],
  ])
  const files = new Map([[REPORT, '## Initial report\nImplemented the widget.'], [`${TASK_DIR}/instructions.md`, 'Fix the widget.']])
  const attempts: { method: string, target: string }[] = []
  const launches: { address: string, role: string, on: string, cwd: string, line: string }[] = []
  const messages: { terminal: string, text: string }[] = []
  const scripts: string[] = []
  const faults: { kill?: boolean, launch?: 'refused' | 'exited' | 'reply lost' } = {}
  const done = (terminal: string) => { terminals.get(terminal)!.labels['wherdr.report'] = 'done' }
  const machines = [{ name: MACHINE, state: 'connected' }]
  const call = async (method: string, p: Record<string, unknown>) => {
    const terminal = String(p.terminal ?? '')
    if (method === 'machine.list') return { machines }
    if (method === 'terminal.list') {
      const selector = Object.entries((p.labels ?? {}) as Record<string, string>)
      return { machines, terminals: [...terminals].filter(([, term]) => selector.every(([k, v]) => term.labels[k] === v))
        .map(([address, term]) => ({ address, ...term, labels: { ...term.labels } })) }
    }
    if (method === 'terminal.get') return terminals.get(terminal) ?? { state: 'finished', exit_code: 1 }
    if (method === 'terminal.read') return { text: '' }
    if (method === 'terminal.label') return Object.assign(terminals.get(terminal)!.labels, p.labels)
    if (method === 'terminal.send') {
      if (terminals.get(terminal)?.state !== 'running') throw new Error('terminal is not running')
      messages.push({ terminal, text: String(p.text) })
      return {}
    }
    if (method === 'terminal.kill') {
      attempts.push({ method, target: terminal })
      if (faults.kill) throw new CoreError('rpc', 'herdr-core rejected the request')
      Object.assign(terminals.get(terminal)!, { state: 'finished', exit_code: 0 })
      return {}
    }
    if (method === 'terminal.run') {
      const labels = p.labels as Record<string, string>, role = labels['wherdr.role']!
      attempts.push({ method, target: role })
      const fault = role === 'worker' ? faults.launch : undefined
      if (fault === 'refused') throw new CoreError('rpc', 'herdr-core rejected the request')
      const address = `${MACHINE}/term-${launches.length + 1}`
      launches.push({ address, role, on: String(p.on), cwd: String(p.cwd), line: String(p.line) })
      terminals.set(address, { status: { state: 'idle' }, labels: { ...labels }, ...(fault === 'exited' ? { state: 'finished', exit_code: 1 } : { state: 'running' }) })
      if (fault === 'reply lost') throw new CoreError('timeout', 'herdr-core did not respond in time')
      return { address }
    }
    if (method !== 'machine.exec') throw new Error(`Unexpected fake core call: ${method}`)
    const [, , script, , first = '', second = '', note = '', verdict = '', , before = ''] = p.argv as [string, string, string, ...string[]]
    scripts.push(script)
    const out = script === SIGNAL_READ_SCRIPT
      ? ['abc1234', '12', files.get(note) ?? '', files.get(verdict) ?? '', BRANCH, '', '', files.get(before) ?? ''].join(`\n${(p.argv as string[]).at(-1)}\n`)
      // 2 GiB: one automatic slot. Replacing the outgoing worker must not ask for a second slot.
      : script === CAPACITY_SCRIPT ? 'cores: 8\nloadavg: 0\nMemTotal: 2097152 kB\nMemAvailable: 1800000 kB'
        : script === KIND_PROBE_SCRIPT ? 'claude\nomp\nagy' : script.includes('$HOME') ? '/home/user' : ''
    if (script.includes('cp -f') && first === REPORT && second === BEFORE) files.set(BEFORE, files.get(REPORT)!)
    if (typeof p.input === 'string' && script.includes('cat > "$1"')) {
      files.set(first, Buffer.from(p.input, 'base64').toString('utf8'))
      if (script.includes('rm -f "$2"')) files.delete(second)
    }
    if (script.includes('printf') && first === REPORT) files.set(REPORT, second)
    return { code: 0, stdout: Buffer.from(out).toString('base64') }
  }
  const deps = {
    store, call, machines: () => [{ key: MACHINE, local: false, status: 'online', label: MACHINE, error: null }],
    quotas: async () => ({ claude: null, codex: null, accounts: [] }), launchWatchMs: 0,
  } as unknown as PmLaunchDeps
  const tick = async (active = deps) => {
    vi.setSystemTime(Date.now() + 1000)
    await advanceTick(active, Date.now())
    await actionsSettled()
  }
  const task = async () => (await store.task(t.id))!
  const reviewer = () => launches.find(r => r.role === 'reviewer')!.address
  const sendBack = async (n: number, active = deps) => {
    files.set(VERDICT, JSON.stringify({ findings: [{ id: `defect-${n}`, severity: 'major', title: `Defect ${n}`, proof: `widget.ts: ${n}` }] }))
    done(reviewer())
    await tick(active)
    await tick(active)
  }
  const finish = async (terminal: string, report: string, active = deps) => {
    files.set(REPORT, report)
    done(terminal)
    await tick(active)
    await tick(active)
  }
  done(BASELINE)
  await tick()
  await tick()
  return { attempts, deps, dir, done, faults, files, finish, launches, messages, reviewer, scripts, sendBack, store, task, terminals, tick }
}

type CorrectionFixture = Awaited<ReturnType<typeof correctionFixture>>

async function withCorrectionFixture(test: (h: CorrectionFixture) => Promise<void>, options?: CorrectionOptions) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-advance-correction-'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(1_800_000_000_000)
  try { await test(await correctionFixture(dir, options)) }
  finally {
    vi.useRealTimers()
    await fs.rm(dir, { recursive: true, force: true })
  }
}

async function finishBaselineRounds(h: CorrectionFixture) {
  for (const n of [1, 2]) {
    await h.sendBack(n)
    await h.finish(BASELINE, `${h.files.get(REPORT)}\n\nFix ${n}`)
  }
}

describe('automatic correction model at advanceTick', () => {
  it('uses its baseline twice, resumes exactly once, then starts two distinct stronger conversations before Your turn', () => withCorrectionFixture(async h => {
    const originalReport = h.files.get(REPORT)!
    expect(h.launches).toEqual([{ address: h.reviewer(), role: 'reviewer', on: MACHINE, cwd: WORKTREE, line: expect.stringMatching(new RegExp(`exec claude .*'--model' '${REVIEW_MODEL}'`)) }])
    let worker = BASELINE
    const freshSessions = new Set<string>()
    for (const [round, replace] of [[1, false], [2, false], [3, true], [4, false], [5, true], [6, true]] as const) {
      const before = h.files.get(REPORT)!, sent = h.messages.length, attempted = h.attempts.length
      await h.sendBack(round)
      const task = await h.task()
      expect(task).toMatchObject({ state: 'working', branch: BRANCH, step: { at: 0, rounds: { review: round } } })
      expect(task.step!.yourTurn).toBeUndefined()
      expect(h.files.get(REPORT)).toBe(before)
      expect(h.files.get(BEFORE)).toBe(before)
      const run = (await h.store.runs()).find(r => r.id === task.run)!
      expect(run).toMatchObject({ role: 'worker', state: 'running', program: 'claude', model: round <= 2 ? BASELINE_MODEL : CORRECTION_MODEL, worktree: WORKTREE, branch: BRANCH, attempt: 1 })
      let prompt: string
      if (replace) {
        expect(h.attempts.slice(attempted)).toEqual([{ method: 'terminal.kill', target: worker }, { method: 'terminal.run', target: 'worker' }])
        const launched = h.launches.at(-1)!
        expect(launched).toMatchObject({ on: MACHINE, cwd: WORKTREE, role: 'worker', address: run.terminal, line: expect.stringMatching(new RegExp(`exec claude .*'--model' '${CORRECTION_MODEL}'`)) })
        expect(launched.line).not.toMatch(/--continue|--last/)
        expect(run.terminal).not.toBe(worker)
        if (round === 3) {
          expect(run.session).toBe(BASELINE_SESSION)
          expect(launched.line).toContain(`'--resume' '${BASELINE_SESSION}'`)
        } else {
          expect(run.session).toEqual(expect.any(String))
          expect(run.session).not.toBe(BASELINE_SESSION)
          expect(launched.line).not.toContain('--resume')
          expect(launched.line).toContain(`'--session-id' '${run.session}'`)
          freshSessions.add(run.session!)
        }
        worker = launched.address
        const readFile = /Read ([^ ]+\.md) and follow it/.exec(launched.line)?.[1]
        prompt = [launched.line, readFile && h.files.get(readFile), ...h.messages.slice(sent).filter(m => m.terminal === worker).map(m => m.text)].filter(Boolean).join('\n')
      } else {
        expect(h.attempts.slice(attempted)).toEqual([])
        expect(run.terminal).toBe(worker)
        expect(run.session).toBe(BASELINE_SESSION)
        expect(h.messages.slice(sent)).toEqual([{ terminal: worker, text: expect.stringContaining(`defect-${round} [major] Defect ${round}`) }])
        prompt = h.messages[sent]!.text
      }
      expect(prompt).toContain(`defect-${round} [major] Defect ${round}`)
      if (round > 1) expect(prompt).not.toContain(`defect-${round - 1} [major]`)
      expect(prompt).toContain(`keep ${REPORT} as it is`)
      expect(h.terminals.get(h.reviewer())?.state).toBe('running')

      // A stale done at the wrong holder must not consume a new round.
      h.done(h.reviewer())
      await h.tick()
      expect(h.attempts.slice(attempted)).toHaveLength(replace ? 2 : 0)
      expect((await h.task()).step!.rounds.review).toBe(round)
      const nextReport = `## Fix ${round}\nCorrected the widget.`
      await h.finish(worker, round === 5 ? nextReport : `${before}\n\n${nextReport}`)
      expect((await h.task()).step).toMatchObject({ at: 1, rounds: { review: round } })
      expect(h.files.get(REPORT)).toContain(originalReport)
      expect(h.files.get(REPORT)).toContain(nextReport)
    }
    expect(freshSessions.size).toBe(2)
    expect(h.launches.filter(r => r.role === 'reviewer')).toHaveLength(1)
    expect(h.messages.filter(m => m.terminal === h.reviewer())).toHaveLength(6)
    const attempted = h.attempts.length, sent = h.messages.length
    await h.sendBack(7)
    h.done(h.reviewer())
    await h.tick()
    const task = await h.task()
    expect(task.step).toMatchObject({ at: 1, rounds: { review: 7 }, yourTurn: { reason: 'rounds', badge: 'Decide: review failed 7 times' } })
    expect(h.attempts).toHaveLength(attempted)
    expect(h.messages).toHaveLength(sent)
    expect(task.workReports?.map(r => r.text)).toEqual([originalReport, ...[1, 2, 3, 4, 5, 6].map(n => `## Fix ${n}\nCorrected the widget.`)])
    expect(task.recovery).toBeUndefined()
    expect(task.stalls).toBeUndefined()
    expect(task.selfFix).toBeUndefined()
    expect(task.step!.tries).toBeUndefined()
    expect(h.scripts).toContain(CAPACITY_SCRIPT)
    expect(h.scripts.join('\n')).not.toMatch(/fixture-ci-check|worktree (?:add|remove)/)
  }))

  it('without a correction model, the third send-back still uses the baseline terminal', () => withCorrectionFixture(async h => {
    await finishBaselineRounds(h)
    await h.sendBack(3)
    expect(h.messages.at(-1)).toMatchObject({ terminal: BASELINE, text: expect.stringContaining('defect-3 [major] Defect 3') })
    expect(h.attempts).toEqual([{ method: 'terminal.run', target: 'reviewer' }])
  }, { correction: false }))

  it('resumes the exact named OMP session rather than choosing the latest conversation', () => withCorrectionFixture(async h => {
    await finishBaselineRounds(h)
    await h.sendBack(3)
    const worker = h.launches.at(-1)!
    expect(worker).toMatchObject({ role: 'worker', on: MACHINE, cwd: WORKTREE, line: expect.stringContaining(`exec omp '--model' '${CORRECTION_MODEL}' '--resume=${OMP_SESSION}'`) })
    expect(worker.line).not.toContain('--continue')
    expect(h.launches.filter(r => r.role === 'reviewer')).toHaveLength(1)
  }, { workerProgram: 'omp' }))

  it('never escalates an Antigravity worker, whose conversation cannot be taken up again', () => withCorrectionFixture(async h => {
    await finishBaselineRounds(h)
    const attempted = h.attempts.length
    await h.sendBack(3)
    expect(await h.task()).toMatchObject({ state: 'waiting', waiting: expect.stringContaining('Antigravity') })
    expect(h.attempts).toHaveLength(attempted)
    expect(h.terminals.get(BASELINE)?.state).toBe('running')
  }, { workerProgram: 'agy' }))

  it.each([3, 5])('tries round %i again after herdr-core refused its start, without resuming the conversation that never began', round => withCorrectionFixture(async h => {
    let worker = BASELINE
    for (let n = 1; n < round; n++) {
      await h.sendBack(n)
      worker = n < 3 ? BASELINE : h.launches.filter(r => r.role === 'worker').at(-1)!.address
      await h.finish(worker, `${h.files.get(REPORT)}\n\nFix ${n}`)
    }
    h.faults.launch = 'refused'
    await h.sendBack(round)
    expect(await h.task()).toMatchObject({ state: 'waiting', waiting: expect.stringMatching(/refused to start/) })
    h.faults.launch = undefined
    await startTask(h.deps, 'CO-1', { by: 'user' })
    const line = h.launches.at(-1)!.line, run = (await h.store.runs()).find(r => r.terminal === h.launches.at(-1)!.address)!
    expect(await h.task()).toMatchObject({ state: 'working', run: run.id })
    expect(run).toMatchObject({ model: CORRECTION_MODEL, worktree: WORKTREE })
    if (round === 3) expect(line).toContain(`'--resume' '${BASELINE_SESSION}'`)
    else {
      expect(line).toContain(`'--session-id' '${run.session}'`)
      expect((await h.store.runs()).filter(r => r.session === run.session)).toHaveLength(1)
    }
    expect(line).toContain(`defect-${round} [major] Defect ${round}`)
  }))

  it('starts a released correction worker again in the same round, model and conversation', () => withCorrectionFixture(async h => {
    await finishBaselineRounds(h)
    await h.sendBack(3)
    const first = h.launches.at(-1)!
    await endAgents(h.deps, await h.task(), 'released')
    await reviveWorker(h.deps, 'CO-1', 'a message of the coordinator', 'Keep the API unchanged.')
    const again = h.launches.at(-1)!
    expect(again.address).not.toBe(first.address)
    expect(again.line).toContain(`'--model' '${CORRECTION_MODEL}' '--resume' '${BASELINE_SESSION}'`)
    expect(again.line).toContain('Keep the API unchanged.')
    expect(again.line).toContain('defect-3 [major] Defect 3')
    expect((await h.task()).step).toMatchObject({ at: 0, rounds: { review: 3 } })
    await h.finish(again.address, `${h.files.get(REPORT)}\n\nFix 3`)
    expect((await h.task()).step).toMatchObject({ at: 1, rounds: { review: 3 } })
  }))

  it.each([
    { failure: 'missing exact session', session: false, killed: false, launch: undefined, waiting: /exact .* conversation/ },
    { failure: 'kill refused', session: true, killed: false, launch: undefined, waiting: /replace .* correction worker/ },
    { failure: 'launch refused', session: true, killed: true, launch: 'refused' as const, waiting: /refused to start/ },
    { failure: 'agent exits at launch', session: true, killed: true, launch: 'exited' as const, waiting: /stopped right after starting/ },
  ])('holds the correction on $failure without a fresh fallback or a second attempt', ({ failure, session, killed, launch, waiting }) => withCorrectionFixture(async h => {
    await finishBaselineRounds(h)
    if (failure === 'kill refused') h.faults.kill = true
    h.faults.launch = launch
    const attempted = h.attempts.length, sent = h.messages.length, report = h.files.get(REPORT)
    await h.sendBack(3)
    await h.tick({ ...h.deps, store: createPmStore(h.dir) })
    expect(await h.task()).toMatchObject({ state: 'waiting', waiting: expect.stringMatching(waiting), step: { at: 0, rounds: { review: 3 } } })
    expect(h.attempts.slice(attempted)).toEqual([
      ...(session ? [{ method: 'terminal.kill', target: BASELINE }] : []),
      ...(launch ? [{ method: 'terminal.run', target: 'worker' }] : []),
    ])
    expect(h.messages).toHaveLength(sent)
    expect(h.launches.map(r => r.role)).toEqual(launch === 'exited' ? ['reviewer', 'worker'] : ['reviewer'])
    expect(h.terminals.get(BASELINE)?.state).toBe(killed ? 'finished' : 'running')
    expect(h.terminals.get(h.reviewer())?.state).toBe('running')
    expect(h.files.get(REPORT)).toBe(report)
  }, { session }))

  it('reopens the on-disk receipt after a lost resume reply without launching or prompting twice', () => withCorrectionFixture(async h => {
    await finishBaselineRounds(h)
    h.faults.launch = 'reply lost'
    const sent = h.messages.length
    await h.sendBack(3)
    const restarted = { ...h.deps, store: createPmStore(h.dir) }, task = await restarted.store.task('CO-1')
    const started = h.launches.at(-1)!
    expect((await restarted.store.runs()).find(r => r.id === task!.run)).toMatchObject({ state: 'starting', session: BASELINE_SESSION, model: CORRECTION_MODEL })
    expect(started.line).toContain(`'--resume' '${BASELINE_SESSION}'`)
    await reconcileRuns(restarted)
    await h.tick(restarted)
    expect((await restarted.store.runs()).find(r => r.id === task!.run)).toMatchObject({ state: 'running', terminal: started.address })
    expect(h.launches.map(r => r.role)).toEqual(['reviewer', 'worker'])
    expect(h.messages).toHaveLength(sent)
    h.faults.launch = undefined
    await h.finish(started.address, `${h.files.get(REPORT)}\n\nFix 3`, restarted)
    await h.sendBack(4, restarted)
    expect(h.launches.map(r => r.role)).toEqual(['reviewer', 'worker'])
    expect(h.messages.at(-1)).toMatchObject({ terminal: started.address, text: expect.stringContaining('defect-4 [major] Defect 4') })
  }))
})
