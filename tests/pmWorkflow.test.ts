import { describe, expect, it } from 'vitest'
import { AGY_MODELS, validateTaskInput, validateTemplate, type Template } from '../shared/pm/workflow'
import { modelRefusal, reviewerPlan, workerPlan, type Task } from '../shared/pm/run'
import { agentChangeRefusal } from '../shared/pm/stop'
import { parseCommand } from '../shared/pm/coordinator'
import { combineGuards, mayMerge } from '../shared/pm/guards'

const template = (): Template => ({
  id: 'pr-flow',
  guards: { protected: ['main'], merge: { protected: 'user', others: 'engine' } },
  instructions: 'Commit small, clear commits.',
  steps: { review: { id: 'review', column: 'Review', holder: 'reviewer', ends: 'verdict', sendBack: 'work', rounds: 2 } },
  taskTypes: {
    simple: {
      steps: [
        { id: 'todo', column: 'To do' },
        { id: 'work', column: 'Working', holder: 'worker', ends: 'report', instructions: 'Run the quick check.' },
        { id: 'pr', column: 'Review', ends: 'action', action: { kind: 'github.pr', base: 'dev' } },
        'review',
        { id: 'merge', column: 'Review', holder: 'none', ends: 'user', userLabel: 'Merged', badge: 'Merge the PR', action: { kind: 'git.verify-merged', target: 'dev' } },
        { id: 'deploy', holder: 'coordinator', ends: 'report', recheck: '5m', timeout: '90m' },
        { id: 'done', column: 'Done' },
      ],
    },
    split: {
      childType: 'simple',
      steps: [{ id: 'split', holder: 'worker', ends: 'report', evidence: ['proposed-tasks'] }, { id: 'done' }],
    },
  },
})

const paths = (errs: { path: string }[]) => errs.map(e => e.path)

describe('validateTemplate', () => {
  it('accepts a well-formed template', () => {
    expect(validateTemplate(template())).toEqual([])
  })

  it('points at each field at fault', () => {
    const t = template() as any
    const steps = t.taskTypes.simple.steps
    steps[1].holder = 'robot'
    steps[2].action = { kind: 'github.pr', base: 7 }
    steps[5].recheck = 'soon'
    steps.push({ id: 'again', holder: 'reviewer', ends: 'verdict', sendBack: 'later', rounds: 0 })
    steps.push({ id: 'todo' })
    t.taskTypes.split.childType = 'nope'
    t.extra = 1
    expect(paths(validateTemplate(t))).toEqual([
      'extra',
      'taskTypes.simple.steps[1].holder',
      'taskTypes.simple.steps[2].action.base',
      'taskTypes.simple.steps[5].recheck',
      'taskTypes.simple.steps[7].sendBack',
      'taskTypes.simple.steps[7].rounds',
      'taskTypes.simple.steps[8].id',
      'taskTypes.split.childType',
    ])
  })

  it('takes a merge method and required checks on github.merge only', () => {
    const t = template() as any
    const steps = t.taskTypes.simple.steps
    steps.splice(4, 1, { id: 'merge', ends: 'action', action: { kind: 'github.merge', method: 'squash', checks: ['smoke'] } })
    expect(validateTemplate(t)).toEqual([])
    steps[4].action = { kind: 'github.merge', method: 'fast', checks: [''] }
    steps[2].action.method = 'squash'
    expect(validateTemplate(t)).toEqual([
      { path: 'taskTypes.simple.steps[2].action.method', message: 'only for github.merge or bitbucket.merge' },
      { path: 'taskTypes.simple.steps[4].action.method', message: 'must be one of merge, squash, rebase' },
      { path: 'taskTypes.simple.steps[4].action.checks', message: 'must be a list of check names' },
    ])
  })

  it.each(['same', 'two words', 123])('refuses a non-pinned correction model (%s)', correctionModel => {
    const t = template()
    expect(validateTemplate({ ...t, steps: { review: { ...t.steps!.review, rounds: 6, correctionModel } } }))
      .toEqual([{ path: 'steps.review.correctionModel', message: 'must name a pinned model other than "same"' }])
  })

  it('only allows correction models on reviewer verdict steps with at least three rounds', () => {
    const t = template()
    const review = t.steps!.review!
    t.steps!.review = { ...review, correctionModel: 'strong-model' }
    expect(paths(validateTemplate(t))).toEqual(['steps.review.rounds'])
    t.steps!.review = { ...review, correctionModel: 'strong-model', rounds: undefined }
    expect(paths(validateTemplate(t))).toEqual(['steps.review.rounds'])
    t.steps!.review = { ...review, correctionModel: 'strong-model', rounds: 3, holder: 'coordinator' }
    expect(paths(validateTemplate(t))).toEqual(['steps.review.correctionModel'])
    t.steps!.review = { id: 'review', correctionModel: 'strong-model', holder: 'reviewer', ends: 'report' }
    expect(paths(validateTemplate(t))).toEqual(['steps.review.correctionModel'])
  })

  it('checks that a shared reviewer sends back to an earlier worker report in every type', () => {
    const t = template()
    t.steps!.review = { ...t.steps!.review!, correctionModel: 'strong-model', rounds: 6 }
    t.steps!.work = { id: 'work', holder: 'worker', ends: 'report' }
    t.taskTypes.simple.steps[1] = 'work'
    expect(validateTemplate(t)).toEqual([])
    t.taskTypes.split.steps = [{ id: 'work', holder: 'coordinator', ends: 'report' }, 'review']
    expect(paths(validateTemplate(t))).toEqual(['taskTypes.split.steps[1].sendBack'])
    t.taskTypes.split.steps = [{ id: 'work', holder: 'worker', ends: 'user' }, 'review']
    expect(paths(validateTemplate(t))).toEqual(['taskTypes.split.steps[1].sendBack'])
    t.taskTypes.split.steps = ['review', 'work']
    expect(paths(validateTemplate(t))).toEqual(['taskTypes.split.steps[0]'])
  })

  it('checks inline correction steps against the configured models of their task type', () => {
    const t = template()
    const tt = t.taskTypes.simple
    tt.steps[3] = { ...t.steps!.review!, correctionModel: 'strong-model', rounds: 3 }
    t.prefs = { agent: 'claude', model: 'strong-model', reviewModel: 'review-model', reviewFallbackAgent: 'codex', reviewFallbackModel: 'fallback-model' }
    const validate = () => paths(validateTemplate(t))
    expect(validate()).toEqual(['taskTypes.simple.steps[3].correctionModel'])
    tt.prefs = { model: 'baseline', reviewModel: 'strong-model' }
    expect(validate()).toEqual(['taskTypes.simple.steps[3].correctionModel'])
    tt.prefs = { model: 'baseline', reviewModel: 'same', reviewFallbackModel: 'strong-model' }
    expect(validate()).toEqual(['taskTypes.simple.steps[3].correctionModel'])
    tt.prefs.reviewFallbackModel = 'fallback-model'
    expect(validate()).toEqual([])
    // The worker's own program must be able to run it, in a conversation that can be taken up again.
    tt.steps[3] = { ...t.steps!.review!, correctionModel: 'gpt-5', rounds: 3 }
    expect(validate()).toEqual(['taskTypes.simple.steps[3].correctionModel'])
    tt.steps[3] = { ...t.steps!.review!, correctionModel: 'strong-model', rounds: 3 }
    tt.prefs = { ...tt.prefs, agent: 'agy', reviewModel: 'review-model' }
    expect(validate()).toEqual(['taskTypes.simple.steps[3].correctionModel'])
  })

  it('checks a shared step against the task type that reuses it', () => {
    const t = template()
    t.taskTypes.simple.steps.splice(1, 1) // remove "work", the review's sendBack
    expect(validateTemplate(t)).toEqual([{ path: 'taskTypes.simple.steps[2]', message: 'sendBack "work" is not an earlier step here' }])
    t.taskTypes.simple.steps.push('missing')
    expect(paths(validateTemplate(t))).toContain('taskTypes.simple.steps[6]')
  })

  it('does not take object built-ins for steps or task types', () => {
    const t = { id: 'x', taskTypes: { a: { childType: 'constructor', steps: ['toString', { id: 'w', holder: 'worker', ends: 'report' }] } } }
    expect(paths(validateTemplate(t))).toEqual(['taskTypes.a.childType', 'taskTypes.a.steps[0]'])
  })

  it('a task type may start from another branch: a branch name, never empty or invalid', () => {
    const t = (start: unknown) => ({ id: 'x', taskTypes: { promote: { start, steps: [{ id: 'w', holder: 'worker', ends: 'report' }] } } })
    expect(validateTemplate(t('develop'))).toEqual([])
    for (const bad of ['', 'bad..name', 'a b', 3]) expect(validateTemplate(t(bad))).toEqual([{ path: 'taskTypes.promote.start', message: 'must be a branch name, such as develop' }])
  })

  it('needs at least one task type', () => {
    expect(paths(validateTemplate({ id: 'x', taskTypes: {} }))).toEqual(['taskTypes'])
  })

  it('takes an omp role alias as a model for omp only', () => {
    const withPrefs = (prefs: Record<string, string>) => paths(validateTemplate({ ...template(), prefs }))
    const omp = { agent: 'omp', model: '@standard', reviewAgent: 'omp', reviewModel: '@plan:high', reviewFallbackAgent: 'omp', reviewFallbackModel: '@plan' }
    expect(withPrefs(omp)).toEqual([])
    expect(withPrefs({ ...omp, reviewFallbackAgent: 'claude' })).toEqual(['prefs.reviewFallbackModel'])
    expect(withPrefs({ ...omp, reviewFallbackModel: '@bad role' })).toEqual(['prefs.reviewFallbackModel'])
    const task = (prefs: Record<string, string>) => ({ type: 'simple', prefs }) as Task
    expect(workerPlan(template(), task({ agent: 'omp', model: '@plan:high' }))).toEqual({ program: 'omp', model: '@plan:high' })
    expect(workerPlan(template(), task({ agent: 'claude', model: '@plan' }))).toEqual({ reason: 'Invalid model "@plan"' })
  })
})

describe('a model per program', () => {
  const t = (): Template => ({ ...template(), prefs: { agent: 'claude', model: 'sonnet', reviewModel: 'opus', models: { codex: 'gpt-5' } } })
  const task = (prefs?: Record<string, string>) => ({ type: 'simple', ...(prefs ? { prefs } : {}) }) as Task

  it('takes prefs.models for another program than the one model was set for', () => {
    expect(workerPlan(t(), task())).toEqual({ program: 'claude', model: 'sonnet' })
    expect(workerPlan(t(), task({ agent: 'codex' }))).toEqual({ program: 'codex', model: 'gpt-5' })
    expect(workerPlan(t(), task({ agent: 'codex', model: 'gpt-5-mini' }))).toEqual({ program: 'codex', model: 'gpt-5-mini' })
    // omp takes any family: its model is the one set for it, or the nearest one.
    expect(workerPlan(t(), task({ agent: 'omp' }))).toEqual({ program: 'omp', model: 'sonnet' })
  })

  it('refuses a model of another program\'s family, with how to fix it; an unknown name passes', () => {
    const why = 'model sonnet is a Claude model; codex needs a Codex model: set --model or prefs.models.codex'
    expect(workerPlan({ ...t(), prefs: { agent: 'claude', model: 'sonnet', reviewModel: 'opus' } }, task({ agent: 'codex' }))).toEqual({ reason: why, misfit: true })
    expect(modelRefusal(t(), task({ model: 'gpt-5' }))).toBe('model gpt-5 is a Codex model; claude needs a Claude model: set --model or prefs.models.claude')
    expect(modelRefusal(t(), task({ reviewAgent: 'codex' }))).toContain('set --review-model or prefs.reviewModel')
    expect(modelRefusal(t(), task({ reviewAgent: 'codex', reviewModel: 'o3' }))).toBeUndefined()
    expect(modelRefusal(t(), task({ agent: 'codex', model: 'my-local-model', reviewAgent: 'claude' }))).toBeUndefined()
    // Inherited, with no prefs of the task's own (task add with no flag): refused too.
    const codexType: Template = { ...t(), prefs: { agent: 'claude', model: 'sonnet', reviewModel: 'opus' }, taskTypes: { simple: { ...template().taskTypes.simple!, prefs: { agent: 'codex', reviewAgent: 'claude' } } } }
    expect(modelRefusal(codexType, task())).toBe(why)
    expect(paths(validateTemplate({ ...t(), prefs: { ...t().prefs, models: { codex: 'opus', gemini: 'x' } } }))).toEqual(['prefs.models.codex', 'prefs.models.gemini'])
  })

  it('task add and task edit take --model and --review-model', () => {
    expect(parseCommand(['task', 'add', 'Fix it', '--type', 'simple', '--agent', 'codex', '--model', 'gpt-5', '--review-model', 'opus'])).toMatchObject({ prefs: { agent: 'codex', model: 'gpt-5', reviewModel: 'opus' } })
    expect(parseCommand(['task', 'edit', 'WEB-1', '--model', '', '--reason', 'back to the workflow'])).toMatchObject({ prefs: { model: '' } })
    expect(parseCommand(['task', 'add', 'Fix it', '--type', 'simple', '--model', 'not a model'])).toEqual({ error: expect.stringContaining('--model') })
  })

  it('changes a started task\'s agents only once it is stopped at its worker\'s step', () => {
    const stopped = { ...task(), id: 'WEB-1', state: 'waiting', stopped: { by: 'the user', why: 'wrong model', at: 1 }, step: { at: 1, started: true } } as unknown as Task
    expect(agentChangeRefusal(stopped, 'worker')).toBeUndefined()
    expect(agentChangeRefusal({ ...stopped, state: 'working', stopped: undefined }, 'worker')).toContain('stop it first')
    expect(agentChangeRefusal(stopped, 'reviewer')).toContain('its worker does not hold')
  })
})

describe('Antigravity workflow prefs', () => {
  const task = (prefs?: Task['prefs']) => ({ type: 'simple', prefs }) as Task

  it.each(AGY_MODELS)('pins $label for a worker from a workflow or task without expanding it to an alias', ({ value: model }) => {
    const prefs = { agent: 'agy', model }
    const t = { ...template(), prefs }
    expect(validateTemplate(t)).toEqual([])
    expect(validateTemplate(t, [])).toEqual([])
    expect(validateTaskInput({ type: 'simple', prefs })).toEqual([])
    expect(workerPlan(t, task())).toEqual({ program: 'agy', model })
    expect(workerPlan(template(), task(prefs))).toEqual({ program: 'agy', model })
    expect(workerPlan(t, task({ model: 'configured-custom-id' }))).toEqual({ program: 'agy', model: 'configured-custom-id' })
  })

  it.each(AGY_MODELS)('pins $label for an explicit Antigravity reviewer', ({ value: model }) => {
    const t = { ...template(), prefs: { agent: 'claude', model: 'sonnet', reviewAgent: 'agy', reviewModel: model } }
    expect(reviewerPlan(t, task())).toEqual({ program: 'agy', model })
    expect(reviewerPlan(t, task({ reviewModel: 'same' }))).toEqual({ reason: 'reviewModel "same" needs the worker\'s agent (claude)' })
  })

  it('inherits Antigravity from the worker without changing the same-model rule', () => {
    const [neon, hydrogen] = AGY_MODELS
    const t = { ...template(), prefs: { agent: 'agy', model: neon.value, reviewModel: 'same' } }
    expect(reviewerPlan(t, task())).toEqual({ program: 'agy', model: neon.value })
    expect(reviewerPlan(t, task({ reviewModel: hydrogen.value }))).toEqual({ program: 'agy', model: hydrogen.value })
    expect(reviewerPlan(t, task({ reviewModel: neon.value }))).toEqual({ reason: `The reviewer must use another model than the worker (${neon.value}), or set reviewModel to "same"` })
    expect(reviewerPlan(t, task({ reviewAgent: 'claude', reviewModel: 'opus' }))).toEqual({ program: 'claude', model: 'opus' })
  })
})

describe('validateTaskInput', () => {
  it('lets a task add instructions and a timeout', () => {
    expect(validateTaskInput({ type: 'simple', instructions: 'Also update the docs.', steps: { work: { instructions: 'x', timeout: '2h' } } })).toEqual([])
  })

  it('refuses a task that changes rounds, sendBack, correctionModel or the holder', () => {
    const errs = validateTaskInput({ type: 'simple', steps: { review: { rounds: 5, sendBack: 'todo', correctionModel: 'strong-model', holder: 'none' } } })
    expect(paths(errs)).toEqual(['steps.review.rounds', 'steps.review.sendBack', 'steps.review.correctionModel', 'steps.review.holder'])
    expect(errs[0]!.message).toMatch(/edit the template/)
  })
})

describe('combineGuards', () => {
  const project = template().guards

  it('keeps the defaults when nobody sets a guard', () => {
    const g = combineGuards([])
    expect(g.merge.protected).toEqual({ value: 'user', source: 'builtin' })
    expect(g.merge.others).toEqual({ value: 'engine', source: 'builtin' })
  })

  it('lets a task harden the guards but never loosen them', () => {
    const g = combineGuards([
      { source: 'task', guards: { protected: [], merge: { protected: 'engine', others: 'user' } } },
      { source: 'project', guards: project },
      { source: 'task-type', guards: { protected: ['release'] } },
    ])
    expect(g.protected).toEqual([{ value: 'main', source: 'project' }, { value: 'release', source: 'task-type' }])
    expect(g.merge.protected).toEqual({ value: 'user', source: 'project' })
    expect(g.merge.others).toEqual({ value: 'user', source: 'task' })
    expect(mayMerge(g, 'main', 'engine')).toBe(false)
    expect(mayMerge(g, 'feature', 'engine')).toBe(false)
    expect(mayMerge(g, 'main', 'user')).toBe(true)
  })

  it('keeps the default when only a task type or a task speaks', () => {
    for (const source of ['task', 'task-type'] as const) {
      const g = combineGuards([
        { source, guards: { merge: { protected: 'engine', others: 'user' } } },
        { source: 'project', guards: { protected: ['main'] } },
      ])
      expect(g.merge.protected).toEqual({ value: 'user', source: 'builtin' })
      expect(g.merge.others).toEqual({ value: 'user', source })
      expect(mayMerge(g, 'main', 'engine')).toBe(false)
    }
  })

  it('lets the user and the project choose, the stricter of the two winning', () => {
    const vibe = combineGuards([{ source: 'project', guards: { merge: { protected: 'engine' } } }])
    expect(mayMerge(vibe, 'main', 'engine')).toBe(true) // nothing protected
    const g = combineGuards([
      { source: 'user', guards: { protected: ['main'], merge: { others: 'user' } } },
      { source: 'project', guards: { protected: ['dev'], merge: { others: 'engine' } } },
    ])
    expect(g.merge.others).toEqual({ value: 'user', source: 'user' })
    expect(g.protected.map(p => p.value)).toEqual(['main', 'dev'])
  })

  it('combines user → workspace → project → task type → task, each later level only stricter', () => {
    const g = combineGuards([
      { source: 'task', guards: { protected: ['hotfix'] } },
      { source: 'project', guards: { protected: ['dev'], merge: { protected: 'engine', others: 'engine' } } },
      { source: 'workspace', guards: { protected: ['main'], merge: { others: 'user' } } },
      { source: 'user', guards: { merge: { protected: 'user' } } },
      { source: 'task-type', guards: { protected: ['main'] } },
    ])
    expect(g.protected.map(p => `${p.value}:${p.source}`)).toEqual(['main:workspace', 'dev:project', 'hotfix:task'])
    expect(g.merge).toEqual({ protected: { value: 'user', source: 'user' }, others: { value: 'user', source: 'workspace' } })
    // Without the user's, the workspace's choice replaces the default; the project still only hardens it.
    expect(combineGuards([{ source: 'workspace', guards: { merge: { protected: 'engine' } } }, { source: 'project', guards: { merge: { protected: 'user' } } }]).merge.protected).toEqual({ value: 'user', source: 'project' })
  })
})
