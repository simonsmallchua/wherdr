import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { AHEAD_SCRIPT, SIGNAL_READ_SCRIPT, advanceTick } from '../server/utils/pmAdvance'
import { createPmStore } from '../server/utils/pmStore'
import { doneSection, dueText } from '../shared/pm/advance'
import { branchLine, cardOf, cardStatus } from '../shared/pm/board'
import { taskHistory } from '../shared/pm/history'
import { isNoChange, parseNoChange, type NoChangeClaim } from '../shared/pm/noChange'
import type { Task } from '../shared/pm/run'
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
})

describe('advanceTick', () => {
  async function run(label: string, ahead: string, template = flow({}, [{ id: 'todo' }, { id: 'work', holder: 'worker', ends: 'report' }, { id: 'pr', ends: 'action', action: { kind: 'github.pr', base: 'dev' } }, merge, { id: 'done' }])) {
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
        const out = script === SIGNAL_READ_SCRIPT ? ['abc1234', '0', 'npm test passes.', '', 'task/CO-1'].join(`\n${argv.at(-1)}\n`) : script === AHEAD_SCRIPT ? ahead : ''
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
