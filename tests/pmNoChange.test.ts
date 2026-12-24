import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { AHEAD_SCRIPT, SIGNAL_READ_SCRIPT, advanceTick } from '../server/utils/pmAdvance'
import { mechanicTick } from '../server/utils/pmMechanic'
import { createPmStore } from '../server/utils/pmStore'
import { doneSection, dueText } from '../shared/pm/advance'
import { branchLine, cardOf, cardStatus } from '../shared/pm/board'
import { taskHistory } from '../shared/pm/history'
import { isNoChange, parseNoChange, type NoChangeClaim } from '../shared/pm/noChange'
import { linkedMerge, type Task } from '../shared/pm/run'
import { READ_HOLD } from '../shared/pm/sentinel'
import { archivedStep } from '../shared/pm/stop'
import { initialState, landed, onEvent, planSteps, type PlannedStep, type StepEvent, type StepState } from '../shared/pm/steps'
import { validateTemplate, type Step, type Template } from '../shared/pm/workflow'
import { workflowChanges } from '../shared/pm/workflowChanges'

const work: Step = { id: 'work', holder: 'worker', ends: 'report', evidence: ['link', 'screenshots'] }
const review: Step = { id: 'review', holder: 'reviewer', ends: 'verdict', sendBack: 'work' }
const merge: Step = { id: 'merge', ends: 'user', userLabel: 'Merge', action: { kind: 'github.merge' } }
// Every kind of step that follows a worker's, one review in the middle.
const steps: Step[] = [{ id: 'todo' }, work,
  { id: 'approve', ends: 'user' }, { id: 'pr', ends: 'action', action: { kind: 'github.pr', base: 'dev' } }, review,
  { id: 'own-pr', holder: 'worker', ends: 'report', evidence: ['link'] }, { id: 'coord-pr', holder: 'coordinator', ends: 'report' },
  merge, { id: 'bb', ends: 'action', action: { kind: 'bitbucket.merge' } }, { id: 'verify', ends: 'user', action: { kind: 'git.verify-merged', target: 'dev' } },
  { id: 'land', ends: 'action', action: { kind: 'git.land', target: 'dev' } }, { id: 'deploy', ends: 'action', action: { kind: 'pipeline.watch' } }, { id: 'done' }]
const flow = (more: Partial<Template['taskTypes'][string]> = {}, list = steps): Template =>
  ({ id: 'x', prefs: { agent: 'claude', model: 'sonnet', reviewModel: 'opus' }, taskTypes: { issue: { allowNoChange: true, ...more, steps: list } } })

const nothing = (c: Partial<NoChangeClaim> = {}): StepEvent => ({ kind: 'report', from: 'worker', noChange: { reason: 'Fixed in 1a2b3c4', ahead: 0, ...c } })
const verdict = (major = false): StepEvent => ({ kind: 'verdict', from: 'reviewer', findings: major ? [{ id: 'still', severity: 'major', title: 'Still broken', proof: 'npm test: 1 failed' }] : [] })
const start = (plan: PlannedStep[]) => onEvent(plan, initialState(), { kind: 'start' }, 1).state
const at = (plan: PlannedStep[], s: StepState) => plan[s.at]!.id

describe('allowNoChange in a workflow', () => {
  it('is true or false on a task type or a worker\'s report step only', () => {
    expect(validateTemplate(flow())).toEqual([])
    expect(validateTemplate(flow({}, [{ ...work, allowNoChange: true }, { id: 'done' }]))).toEqual([])
    const bad = { ...flow({}, [work, { ...review, allowNoChange: true }, { id: 'done' }]) }
    expect(validateTemplate(bad).map(e => e.path)).toEqual(['taskTypes.issue.steps[1].allowNoChange'])
    expect(validateTemplate(flow({ allowNoChange: 'yes' as never })).map(e => e.path)).toEqual(['taskTypes.issue.allowNoChange'])
  })

  it('a step\'s own setting wins over its type\'s; left out, no step has it', () => {
    const allowed = (t: Template) => planSteps(t, { type: 'issue' }).filter(s => s.allowNoChange).map(s => s.id)
    expect(allowed(flow())).toEqual(['work', 'own-pr'])
    expect(allowed(flow({}, [{ ...work, allowNoChange: false }, { id: 'done' }]))).toEqual([])
    expect(allowed(flow({ allowNoChange: undefined }))).toEqual([])
  })

  it('a proposal that turns it on for a type says so', () => {
    expect(workflowChanges(flow({ allowNoChange: undefined }), flow()).types[0]!.fields).toEqual([{ field: 'allowNoChange', after: 'true' }])
  })

  it('the worker is told how only where it may', () => {
    expect(doneSection('/n').join('\n')).not.toContain('no-change')
    expect(doneSection('/n', true).join('\n')).toContain('wherdr.report=no-change: ')
    for (const [t, told] of [[flow(), true], [flow({ allowNoChange: undefined }), false]] as const) {
      const plan = planSteps(t, { type: 'issue' })
      expect(dueText(plan, start(plan))!.text.includes('no-change')).toBe(told)
    }
  })
})

describe('a no-change report', () => {
  const plan = planSteps(flow(), { type: 'issue' })

  it('skips to the review with no proof asked, then to Done: no action runs, nothing waits for the user', () => {
    const said = onEvent(plan, start(plan), nothing(), 2)
    expect(at(plan, said.state)).toBe('review')
    expect(said.effects.filter(e => e.kind === 'action')).toEqual([])
    expect(said.effects).toContainEqual({ kind: 'log', text: 'work: nothing to change: Fixed in 1a2b3c4' })
    const passed = onEvent(plan, said.state, verdict(), 3)
    expect(passed.effects).toEqual([{ kind: 'done' }])
    expect(passed.state).toMatchObject({ done: true, noChange: { reason: 'Fixed in 1a2b3c4' } })
    expect(passed.state.yourTurn).toBeUndefined()
    expect(landed(passed.state)).toBe(false)
    const card = cardOf({ id: 'X-1', project: 'X', title: 't', description: '', type: 'issue', state: 'working', createdAt: 0, step: passed.state } as Task, plan, [])
    expect(card.yourTurn).toBeUndefined()
    expect(card.phase).toBe('done')
    expect(cardStatus(card)).toEqual({ text: 'nothing to change: Fixed in 1a2b3c4', tone: 'ok' })
  })

  it('no line promises a PR or a merge, from the claim on', () => {
    const line = (state: StepState) => branchLine({ branch: 'task/X-1', plan, state })
    const said = onEvent(plan, start(plan), nothing(), 2).state
    expect(line(start(plan))).toEqual({ head: 'task/X-1', base: 'dev', pending: true })
    expect([line(said), line(onEvent(plan, said, verdict(), 3).state)]).toEqual([undefined, undefined])
  })

  it('with no review, the task is done at once', () => {
    const p = planSteps(flow({}, steps.filter(s => s.id !== 'review')), { type: 'issue' })
    expect(onEvent(p, start(p), nothing(), 2).state.done).toBe(true)
  })

  it('the reviewer is told the claim to check, not to look for screenshots', () => {
    const text = dueText(plan, onEvent(plan, start(plan), nothing(), 2).state)!.text
    expect(text).toContain('"Fixed in 1a2b3c4"')
    expect(text).not.toContain('Screenshots of the result')
  })

  it('a send-back drops the claim: the worker\'s done then runs every step', () => {
    const p = planSteps(flow({}, steps.map(s => (s.id === 'work' ? { ...s, evidence: undefined } : s)).filter(s => s.id !== 'approve')), { type: 'issue' })
    const back = onEvent(p, onEvent(p, start(p), nothing(), 2).state, verdict(true), 3)
    expect(at(p, back.state)).toBe('work')
    expect(back.state.noChange).toBeUndefined()
    const done = onEvent(p, back.state, { kind: 'report', from: 'worker' }, 4)
    expect(at(p, done.state)).toBe('pr')
    expect(done.effects.some(e => e.kind === 'action')).toBe(true)
  })

  it('a PR its note cites is never the task\'s: after a send-back the worker still owes its own link', () => {
    const p = planSteps(flow({}, [{ ...work, evidence: ['link'] }, review, merge, { id: 'done' }]), { type: 'issue' })
    const s0 = onEvent(p, initialState(), { kind: 'start' }, 1).state
    const cited = { ...nothing(), evidence: { link: 'https://github.com/a/b/pull/42', report: 'Fixed in https://github.com/a/b/pull/42' } } as StepEvent
    const back = onEvent(p, onEvent(p, s0, cited, 2).state, verdict(true), 3).state
    expect(onEvent(p, back, { kind: 'report', from: 'worker', evidence: { report: 'Fixed.' } }, 4).refused).toContain('needs a link')
    const own = onEvent(p, back, { kind: 'report', from: 'worker', evidence: { link: 'https://github.com/a/b/pull/43' } }, 4).state
    expect(linkedMerge(p, onEvent(p, own, verdict(), 5).state)).toBe('https://github.com/a/b/pull/43')
  })

  it('a claim the task did not end on is not its outcome: abandoned, marked done or archived', () => {
    const p = planSteps(flow({}, [{ ...work, evidence: undefined }, { ...review, rounds: 1 }, merge, { id: 'done' }]), { type: 'issue' })
    const claim = (s: StepState) => onEvent(p, s, nothing(), 2).state
    const first = claim(onEvent(p, initialState(), { kind: 'start' }, 1).state)
    const asked = onEvent(p, claim(onEvent(p, first, verdict(true), 3).state), verdict(true), 4).state
    expect(asked.yourTurn?.reason).toBe('rounds')
    const abandoned = onEvent(p, asked, { kind: 'decide', by: 'user', choice: 'abandon' }, 5).state
    expect(abandoned.abandoned).toBe(true)
    for (const state of [abandoned, onEvent(p, first, { kind: 'close' }, 5).state, archivedStep(first)]) {
      expect(state.done).toBe(true)
      expect(cardStatus({ plan: p, state } as Parameters<typeof cardStatus>[0])).toBeUndefined()
    }
  })

  it('is refused, the step unmoved: not allowed, commits ahead, uncommitted changes, a branch that cannot be compared', () => {
    const off = planSteps(flow({ allowNoChange: undefined }), { type: 'issue' })
    const s = start(plan)
    for (const [p, ev, why] of [
      [off, nothing(), 'allowNoChange'], [plan, nothing({ ahead: 2 }), '2 commits ahead of its base'],
      [plan, nothing({ dirty: true }), 'uncommitted changes'], [plan, nothing({ ahead: undefined }), 'could not be compared'],
    ] as const) {
      const r = onEvent(p, s, ev, 2)
      expect(r.refused).toContain(why)
      expect(r.state).toBe(s)
    }
  })

  it('reads the reason from the label, on one line', () => {
    expect(isNoChange('no-change: x')).toBe(true)
    expect(isNoChange('done')).toBe(false)
    expect(isNoChange('no-changes')).toBe(false)
    expect(parseNoChange('no-change:  Fixed\n in 1a2b3c4 ')).toBe('Fixed in 1a2b3c4')
    expect(parseNoChange('no-change:')).toBeUndefined()
    expect(parseNoChange('no-change')).toBeUndefined()
  })

  it('the history keeps its reason with the worker\'s note', () => {
    const log = [{ at: 1, by: 'worker claude sonnet', text: 'work: nothing to change: Fixed in 1a2b3c4 (skipped: pr)' }]
    expect(taskHistory(log, plan, undefined, false, [{ step: 'work', text: 'npm test passes.' }]))
      .toMatchObject([{ label: 'Nothing to change', text: 'Fixed in 1a2b3c4 (skipped: pr)\n\nnpm test passes.' }])
  })

  it.each(['check.issue', 'Check the issue', 'fix: check'])('the history knows the reports and verdicts of a step named "%s"', (id) => {
    const log = [{ at: 1, by: 'worker claude sonnet', text: `${id}: nothing to change: Fixed: see 1a2b3c4` }, { at: 2, by: 'reviewer claude opus', text: `${id}2: verdict, 0 finding(s)` }]
    expect(taskHistory(log, [{ id }, { id: `${id}2` }], { proofs: {}, minor: { [`${id}2`]: [] } }, false, [{ step: id, text: 'npm test passes.' }]))
      .toMatchObject([{ label: 'Nothing to change', text: 'Fixed: see 1a2b3c4\n\nnpm test passes.' }, { label: 'Passed' }])
  })
})

describe('the commits ahead of the base (the real script)', () => {
  const inRepo = async (run: (git: (...a: string[]) => string, ahead: (base?: string, named?: string) => string, dir: string) => void) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ahead-'))
    try {
      const dir = path.join(root, 'w')
      const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' })
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(root, 'o')])
      execFileSync('git', ['init', '-q', '-b', 'main', dir])
      git('commit', '-q', '--allow-empty', '-m', 'one')
      git('remote', 'add', 'origin', path.join(root, 'o'))
      git('push', '-q', 'origin', 'main')
      git('remote', 'set-head', 'origin', 'main')
      git('checkout', '-q', '-b', 'task/X-1')
      run(git, (base = 'main', named = '') => { const r = spawnSync('sh', ['-c', AHEAD_SCRIPT, 'sh', dir, 'task/X-1', base, named], { encoding: 'utf8' }); return r.status ? 'failed' : r.stdout.trim() }, dir)
    }
    finally { await fs.rm(root, { recursive: true, force: true }) }
  }

  it('none on a fresh branch or one brought up to date; a commit counts, with or without a base set', () => inRepo((git, ahead) => {
    expect([ahead(), ahead('')]).toEqual(['0', '0'])
    // The base moved on, and the branch followed it.
    git('checkout', '-q', 'main'); git('commit', '-q', '--allow-empty', '-m', 'two'); git('push', '-q', 'origin', 'main')
    git('checkout', '-q', 'task/X-1'); git('merge', '-q', '--ff-only', 'main')
    expect([ahead(), ahead('')]).toEqual(['0', '0'])
    git('commit', '-q', '--allow-empty', '-m', 'mine')
    expect([ahead(), ahead('')]).toEqual(['1', '1'])
  }))

  it('commits left on the task\'s branch, or on one the note names, count when the worktree is elsewhere', () => inRepo((git, ahead) => {
    git('commit', '-q', '--allow-empty', '-m', 'mine')
    git('checkout', '-q', '--detach', 'main')
    expect(ahead()).toBe('1')
    git('branch', '-q', '-f', 'task/X-1', 'main')
    git('checkout', '-q', '-b', 'fix/other'); git('commit', '-q', '--allow-empty', '-m', 'mine'); git('checkout', '-q', '--detach', 'main')
    expect([ahead(), ahead('main', 'fix/other')]).toEqual(['0', '1'])
  }))

  it('fails, never 0, when no base is known', () => inRepo((_git, ahead) => { expect(ahead('gone')).toBe('failed') }))

  it('commits only the local base has, or a continued branch had at its takeover, still count', () => inRepo((git, ahead) => {
    git('commit', '-q', '--allow-empty', '-m', 'mine')
    git('branch', '-q', '-f', 'main', 'HEAD')
    git('config', 'branch.task/X-1.wherdrstart', git('rev-parse', 'HEAD').trim())
    expect([ahead(), ahead('')]).toEqual(['1', '1'])
  }))

  it('a base origin does not have is the local one', () => inRepo((git, ahead) => {
    git('branch', '-q', 'dev')
    expect(ahead('dev')).toBe('0')
    git('commit', '-q', '--allow-empty', '-m', 'mine')
    expect(ahead('dev')).toBe('1')
  }))

  it('reads origin as it is now: a commit pushed from elsewhere counts, a base moved there does not', () => inRepo((git, ahead, dir) => {
    const other = `${dir}2`
    execFileSync('git', ['clone', '-q', path.join(dir, '../o'), other])
    const there = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', other, ...a], { stdio: 'pipe' })
    there('commit', '-q', '--allow-empty', '-m', 'two'); there('push', '-q', 'origin', 'HEAD:main', 'HEAD:task/X-1')
    expect([ahead(), ahead('')]).toEqual(['0', '0'])
    there('commit', '-q', '--allow-empty', '-m', 'three'); there('push', '-q', 'origin', 'HEAD:task/X-1', 'HEAD:fix/other')
    expect([ahead(), ahead('')]).toEqual(['1', '1'])
    there('push', '-q', '-f', 'origin', 'HEAD~1:task/X-1')
    expect([ahead(), ahead('main', 'fix/other')]).toEqual(['0', '1'])
  }))

  it('fails when origin does not answer; with no origin, the local base or the branch\'s start tells', () => inRepo((git, ahead, dir) => {
    git('remote', 'set-url', 'origin', path.join(dir, 'gone'))
    expect([ahead(), ahead('')]).toEqual(['failed', 'failed'])
    git('remote', 'remove', 'origin')
    expect([ahead(), ahead('')]).toEqual(['0', 'failed'])
    git('config', 'branch.task/X-1.wherdrstart', git('rev-parse', 'HEAD').trim())
    git('commit', '-q', '--allow-empty', '-m', 'mine')
    expect([ahead(), ahead('')]).toEqual(['1', '1'])
  }))
})

describe('advanceTick', () => {
  async function run(label: string, ahead: string | ((argv: string[]) => string), template = flow({}, [{ id: 'todo' }, { id: 'work', holder: 'worker', ends: 'report' }, { id: 'pr', ends: 'action', action: { kind: 'github.pr', base: 'dev' } }, merge, { id: 'done' }]), read = { note: 'npm test passes.', branch: 'task/CO-1' }) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-nochange-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await store.saveTemplate(template)
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'x' }, async (_m, p) => p)
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'issue' })
      const first = start(planSteps(template, { type: 'issue' }))
      await store.saveRun({ id: 'r1', task: t.id, role: 'worker', program: 'claude', model: 'sonnet', machine: '', worktree: '/w', branch: 'task/CO-1', instructions: '/h/CO-1/instructions.md', terminal: 'h/t1', attempt: 1, state: 'running', startedAt: 1 })
      await store.saveTask({ ...t, state: 'working', run: 'r1', step: { ...first, told: first.since } })
      const labels: Record<string, string> = { 'wherdr.report': label }, sent: string[] = [], scripts: string[] = []
      const call = async (method: string, p: Record<string, unknown>) => {
        if (method === 'terminal.list') return { terminals: [{ address: 'h/t1', labels }] }
        if (method === 'terminal.label') Object.assign(labels, p.labels)
        if (method === 'terminal.send') sent.push(p.text as string)
        if (method !== 'machine.exec') return {}
        const argv = p.argv as string[], script = argv[2]!
        scripts.push(script)
        const out = script === SIGNAL_READ_SCRIPT ? ['abc1234', '0', read.note, '', read.branch].join(`\n${argv.at(-1)}\n`) : script === AHEAD_SCRIPT ? typeof ahead === 'string' ? ahead : ahead(argv) : ''
        return { code: 0, stdout: Buffer.from(out).toString('base64') }
      }
      await advanceTick({ store, call, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof advanceTick>[0])
      return { task: (await store.task(t.id))!, sent, scripts, label: labels['wherdr.report'] }
    }
    finally { await fs.rm(dir, { recursive: true, force: true }) }
  }

  it('a worker\'s no-change ends the task, logged with its reason and the steps skipped; no PR opens', async () => {
    const r = await run('no-change: Fixed in 1a2b3c4', '0')
    expect(r.task.step).toMatchObject({ done: true, noChange: { reason: 'Fixed in 1a2b3c4' } })
    expect(r.task.log!.map(l => l.text)).toContain('work: nothing to change: Fixed in 1a2b3c4 (skipped: pr, merge)')
    expect(r.scripts.some(s => s.includes('gh pr create'))).toBe(false)
    expect(r.task.workReports).toMatchObject([{ step: 'work', text: 'npm test passes.' }])
    expect(r.label).toBe('')
  })

  it.each([['still under review', ''], ['passed', 'done']])('a claim %s reads no PR, and an old failure to read one is gone', async (_, label) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-nochange-'))
    try {
      const store = createPmStore(dir), template = flow({}, [{ id: 'todo' }, { ...work, evidence: undefined }, { id: 'pr', ends: 'action', action: { kind: 'github.pr', base: 'dev' } }, review, { id: 'done' }])
      await store.setEnabled(true)
      await store.saveTemplate(template)
      await store.addProject({ key: 'CO', machine: '', path: '/src', template: 'x' }, async (_m, p) => p)
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'issue' }), plan = planSteps(template, { type: 'issue' })
      const run = { task: t.id, program: 'claude', machine: '', worktree: '/w', branch: 'task/CO-1', attempt: 1, state: 'running' as const, startedAt: Date.now() }
      await store.saveRun({ ...run, id: 'r1', role: 'worker', model: 'sonnet', instructions: '/h/CO-1/instructions.md', terminal: 'h/t1' })
      await store.saveRun({ ...run, id: 'r2', role: 'reviewer', model: 'opus', instructions: '/h/CO-1/review.md', terminal: 'h/t2' })
      const said = onEvent(plan, start(plan), nothing(), Date.now()).state
      await store.saveTask({ ...t, state: 'working', run: 'r2', held: `${READ_HOLD}could not read the PR: HTTP 502`, step: { ...said, told: said.since } })
      const scripts: string[] = [], labels: Record<string, string> = { 'wherdr.report': label }
      const call = async (method: string, p: Record<string, unknown>) => {
        if (method === 'terminal.list') return { terminals: [{ address: 'h/t1', labels: {} }, { address: 'h/t2', labels }] }
        if (method === 'terminal.get') return { status: 'working' }
        if (method !== 'machine.exec') return {}
        const argv = p.argv as string[], script = argv[2]!
        scripts.push(script)
        if (script.includes('gh pr list')) return { code: 1, stdout: '' }
        return { code: 0, stdout: Buffer.from(script === SIGNAL_READ_SCRIPT ? ['abc1234', '0', '', '{"findings":[]}', 'task/CO-1'].join(`\n${argv.at(-1)}\n`) : '').toString('base64') }
      }
      await mechanicTick({ store, call, machines: () => [{ key: '', local: true, label: 'host' }], launchWatchMs: 0 } as unknown as Parameters<typeof mechanicTick>[0])
      const task = (await store.task(t.id))!
      expect(scripts.some(s => s.includes('gh pr list'))).toBe(false)
      expect(!!task.step!.done).toBe(label === 'done')
      expect(cardStatus(cardOf(task, plan, []))).toMatchObject({ text: 'nothing to change: Fixed in 1a2b3c4', tone: label ? 'ok' : 'wait' })
    }
    finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it.each([
    ['only checked out', { note: 'Already done.', branch: 'fix/other' }],
    ['named in its note', { note: 'Branch: fix/other', branch: 'task/CO-1' }],
  ])('commits on another branch, %s, refuse the claim; the task keeps its own branch', async (_, read) => {
    const r = await run('no-change: Nothing', argv => argv.slice(4).includes('fix/other') ? '1' : '0', undefined, read)
    expect(r.sent.join('\n')).toContain('1 commit ahead')
    expect(r.task.step).toMatchObject({ at: 1 })
    expect(r.task.branch).toBeUndefined()
  })

  it.each([
    ['no-change: Nothing', '1', undefined, '1 commit ahead'],
    ['no-change:', '0', undefined, 'say why'],
    ['no-change: Nothing', '0', flow({ allowNoChange: undefined }, [{ id: 'todo' }, { id: 'work', holder: 'worker', ends: 'report' }, { id: 'done' }]), 'allowNoChange'],
  ])('%s with %s ahead is refused: the worker is told why, the step stays', async (label, ahead, template, why) => {
    const r = await run(label, ahead, template)
    expect(r.sent.join('\n')).toContain(why)
    expect(r.task.step).toMatchObject({ at: 1 })
    expect(r.task.step!.done).toBeUndefined()
    expect(r.label).toBe('')
  })
})
