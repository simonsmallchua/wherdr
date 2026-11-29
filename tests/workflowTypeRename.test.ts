import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import alfredEndpoint from '../server/api/alfred/cli.post'
import ownerEndpoint from '../server/api/pm/template-proposal.post'
import { runAlfredCommand } from '../server/utils/alfredCli'
import type { CoreAdminDeps } from '../server/utils/coreCreate'
import { cliTokenCall } from '../server/utils/network'
import { ALFRED_TOKEN_FILE, coordinatorsView, issueAlfredToken, noteTurn } from '../server/utils/pmCoordinator'
import { projectView } from '../server/utils/pmProject'
import { createPmStore, type AutomationsFile, type PmStore } from '../server/utils/pmStore'
import { MAIN, WHERDR_SCRIPT } from '../shared/pm/coordinator'
import { taskPlan, type Task } from '../shared/pm/run'
import type { TaskType, Template } from '../shared/pm/workflow'
import type { WorkflowChanges } from '../shared/pm/workflowChanges'

// This setup runs before imports so even ancillary reads (Alfred's name, app URL)
// use an isolated environment, and Nuxt's auto-imports exist for the real routes.
const runtimeDir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(`${tmpdir()}/wherdr-name-only-`)
  vi.stubEnv('DATA_DIR', dir)
  vi.stubEnv('HOME', dir)
  vi.stubGlobal('defineApi', (handler: unknown) => handler)
  vi.stubGlobal('getRequestHeader', ({ node: { req } }: CliEvent, name: string) => req.headers[name])
  vi.stubGlobal('getRequestURL', ({ node: { req } }: CliEvent) => new URL(req.url!, `http://${req.headers.host}`))
  vi.stubGlobal('setResponseHeader', () => {})
  return dir
})

let dir: string, store: PmStore, token: string
const coreCall = vi.fn(async (method: string) => { throw new Error(`Unexpected core call: ${method}`) })
const fakeCore = (): CoreAdminDeps => ({ call: coreCall, machines: () => [], panes: () => [], workspaces: () => [], settle: async () => {}, recent: async () => [], remember: async () => {} })
vi.mock('../server/utils/coreAdminDeps', () => ({ coreAdminDeps: () => fakeCore() }))
vi.mock('../server/utils/pmStore', async (original) => ({ ...(await original<object>()), pmStore: () => store }))

type CliBody = Parameters<typeof runAlfredCommand>[2]
type CliEvent = { node: { req: IncomingMessage } }
type OwnerBody = { project: string, accept: boolean, proposalId?: string }
type RenameProposal = { proposed: true, id: string, renames: Record<string, string>, diff: string, changes: WorkflowChanges }
const cliRoute = alfredEndpoint as unknown as (event: CliEvent, body: CliBody) => Promise<unknown>
const ownerRoute = ownerEndpoint as unknown as (event: unknown, body: OwnerBody) => Promise<unknown>
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(runtimeDir, 'board-'))
  store = createPmStore(path.join(dir, 'pm'))
  await store.setEnabled(true)
  await issueAlfredToken(store, dir)
  token = (await fs.readFile(path.join(dir, ALFRED_TOKEN_FILE), 'utf8')).trim()
  await noteTurn(store, MAIN, 'user', 'Change only the workflow names')
  coreCall.mockClear()
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))
afterAll(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await fs.rm(runtimeDir, { recursive: true, force: true })
})

const noFolderCheck = async (_machine: string, folder: string) => folder
const addProject = (key: string, scope: { kind?: 'workspace', workspace?: string } = {}) =>
  store.addProject({ ...scope, key, name: key, machine: '', path: path.join(dir, 'projects', scope.workspace ?? '', key) }, noFolderCheck)
const argv = (key: string, ...pairs: string[]) => ['project', 'workflow', 'rename', key, ...pairs]
const command = (args: string[], input?: string) => runAlfredCommand({ ...fakeCore(), store, check: noFolderCheck, urls: { local: 'http://127.0.0.1:7690' } }, token, { argv: args, input })
const propose = async (key: string, ...pairs: string[]) => await command(argv(key, ...pairs)) as RenameProposal
const answer = (project: string, accept: boolean, proposalId?: string) => ownerRoute({}, { project, accept, ...(proposalId ? { proposalId } : {}) })
const task = (id: string, type: string, fields: Partial<Task> = {}): Task => ({ id, type, project: id.split('-')[0]!, state: 'todo', title: id, description: 'The text type-1 is not a reference.', createdAt: 1, ...fields })
const finished = (at: number): Pick<Task, 'state' | 'archived' | 'step'> => ({ state: 'working', archived: 30, step: { at, started: true, done: true, since: 20, proofs: {}, rounds: {} } })
const saveAutomations = (key: string, file: AutomationsFile) => store.changeAutomations(key, () => ({ file, out: undefined }))

async function shellProposal(key: string, ...pairs: string[]): Promise<RenameProposal> {
  const script = path.join(dir, 'bin', 'wherdr')
  await fs.mkdir(path.dirname(script))
  await fs.writeFile(script, WHERDR_SCRIPT, { mode: 0o755 })
  const server = createServer(async (req, res) => {
    try {
      expect([req.method, req.url]).toEqual(['POST', '/api/alfred/cli'])
      let text = ''
      for await (const chunk of req) text += String(chunk)
      const body: CliBody = JSON.parse(text)
      expect(body).toEqual({ argv64: argv(key, ...pairs).map(word => Buffer.from(word).toString('base64')) })
      res.end(JSON.stringify(await cliRoute({ node: { req } }, body)))
    } catch (error) {
      res.statusCode = 400
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
    }
  })
  const listening = Promise.withResolvers<void>()
  server.once('error', listening.reject)
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a loopback TCP listener')
    const url = `http://127.0.0.1:${address.port}`
    const { stdout } = await promisify(execFile)(script, ['alfred', ...argv(key, ...pairs)], { cwd: dir, timeout: 4000, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, WHERDR_URL: url } })
    return JSON.parse(stdout) as RenameProposal
  } finally {
    const closed = Promise.withResolvers<void>()
    server.close(error => error ? closed.reject(error) : closed.resolve())
    await closed.promise
  }
}

async function snapshot(key: string, automationKeys: string[] = [], s = store) {
  const [workflow, workflowLog, tasks, runs, projects, override, automations, receipt, projectLog, wakes] = await Promise.all([
    s.savedWorkflow(key), s.workflowLog(key), s.tasks(), s.runs(), fs.readFile(s.files.projects, 'utf8'), s.savedWorkflow('OWN'),
    Promise.all(automationKeys.map(k => s.automations(k))), s.receipt('OMR-1-land-1'), s.projectLog(key), s.wakes(),
  ])
  return { workflow: workflow!, workflowLog, tasks, runs, projects, override, automations, receipt, projectLog, wakes }
}

const members = ['OHP', 'OMR', 'OMW', 'SRC']
const osTypes = { 'type-1': 'config', 'type-2': 'contribution', 'type-4': 'study', 'type-3': 'local' }
const simple: TaskType = { steps: [{ id: 'todo', column: 'To do' }, 'work', { id: 'done', column: 'Done' }] }
const osWorkflow: Template = {
  id: 'os', instructions: 'The label type-1 in instructions must stay.', prefs: { agent: 'omp', model: 'default' }, worktree: { share: [] },
  guards: { protected: ['master'], merge: { protected: 'user', others: 'engine' } },
  steps: { work: { id: 'work', column: 'Working', holder: 'worker', ends: 'report', evidence: ['report'] } },
  taskTypes: {
    'type-1': { ...simple, guards: { protected: ['release'], merge: { others: 'user' } }, childType: 'type-3',
      steps: [...simple.steps.slice(0, -1), { id: 'land', ends: 'user', userLabel: 'Land on master', action: { kind: 'git.land', target: 'master' } }, simple.steps.at(-1)!] },
    'type-2': { ...simple, instructions: 'Review the contribution.', context: 'all' },
    'type-4': simple, 'type-3': simple, // Equal bodies: only the explicit mapping identifies these routes.
    feature: { childType: 'type-2', steps: [{ id: 'todo' }, { id: 'done' }] },
  },
}
async function seedWorkspace() {
  await addProject('OS', { kind: 'workspace' })
  for (const key of [...members, 'OWN']) await addProject(key, { workspace: 'OS' })
  await store.saveWorkflow('OS', osWorkflow)
  await store.saveWorkflow('OWN', { ...osWorkflow, instructions: 'An independent override with the same type names.' })
}

it('the generated Alfred command proposes; the owner applies only the names across the workspace', async () => {
  await seedWorkspace()
  await store.saveTask(task('OHP-4', 'type-2'))
  await store.saveTask(task('OMR-1', 'type-1', {
    state: 'working', run: 'run-1', base: 'master', branch: 'task/OMR-1', machine: '', order: 4,
    step: { at: 1, started: true, since: 20, deadline: 500, rounds: {}, proofs: { work: { report: 'Existing proof' } } },
    stateRan: { started: 20 }, tags: ['type-1'], after: 'SRC-11', log: [{ at: 14, by: 'user', text: 'History for type-1' }],
    specNotes: [{ at: 15, by: 'user', text: 'Keep this exact' }],
  }))
  await store.saveTask(task('OMW-8', 'type-4'))
  await store.saveTask(task('SRC-11', 'type-3', { ...finished(2), cleanup: { done: true } }))
  await store.saveTask(task('OWN-1', 'type-3', finished(2)))
  await store.saveTask(task('OS-1', 'feature', { kind: 'feature' }))
  await store.saveRun({ id: 'run-1', task: 'OMR-1', role: 'worker', program: 'omp', model: 'default', machine: '',
    worktree: path.join(dir, 'worktree'), branch: 'task/OMR-1', instructions: path.join(dir, 'instructions.md'), terminal: 'fixture/run-1', attempt: 1, state: 'running', startedAt: 20 })
  await store.saveReceipt({ id: 'OMR-1-land-1', task: 'OMR-1', step: 'land', action: { kind: 'git.land', target: 'master' }, state: 'done', by: 'user', at: 18 })
  await store.saveWakes([{ id: 'wake-1', coordinator: 'OS', kind: 'step', about: 'OMR-1 (work)', reasons: ['A waiting check'], createdAt: Date.now(), tries: 0 }])
  await store.logProject('OS', { by: 'user', text: 'Existing project history' })
  const scheduled = { id: 'sync', name: 'Sync', prompt: 'Describe type-1 literally', type: 'type-1', on: true, schedule: 'daily 09:00', last: 24,
    firings: [{ at: 24, by: 'schedule' as const, task: 'OMR-1' }] }
  const implicit = { id: 'implicit', name: 'Implicit', prompt: 'Uses the first type', on: true, event: 'added' as const, last: 24 }
  const pending = { id: 'auto-proposal', project: 'OMR', action: 'change' as const, at: 25, by: 'OS', automation: { ...scheduled, type: 'type-3', on: false } }
  const historical = { ...pending, id: 'auto-old', at: 18, outcome: 'accepted' as const, answeredAt: 19 }
  await saveAutomations('OS', { automations: [scheduled, implicit], seen: { 'OS-1': { rounds: 0 } } })
  await saveAutomations('OMR', { automations: [{ ...scheduled, type: 'type-2', on: false }], proposals: [historical, pending] })
  await saveAutomations('OWN', { automations: [scheduled] })
  const automationKeys = ['OS', 'OMR', 'OWN']
  const before = await snapshot('OS', automationKeys)
  const planBefore = taskPlan((await store.workflow('OMR'))!, (await store.task('OMR-1'))!, await store.project('OMR'))
  expect(planBefore.find(s => s.id === 'land')).toMatchObject({ guarded: true, ends: 'user', action: { kind: 'git.land', target: 'master' } })

  // Deliberately pass the equal-body routes in a different order from their stored order.
  const proposal = await shellProposal('OS', 'type-3=local', 'type-2=contribution', 'type-1=config', 'type-4=study')
  expect(proposal).toMatchObject({ proposed: true, id: expect.any(String), renames: osTypes })
  const review = (await coordinatorsView(store)).find(c => c.project === 'OS')!.proposal!
  expect(review).toMatchObject({ id: proposal.id, renames: osTypes, diff: proposal.diff, by: 'main', said: 'Change only the workflow names' })
  expect(review.changes).toEqual(proposal.changes)
  expect(review.changes!.types).toEqual([])
  expect(review.changes!.all).toEqual(expect.arrayContaining(Object.entries(osTypes).map(([before, after]) => expect.objectContaining({ before, after }))))
  expect(review.changes!.all).toEqual(expect.arrayContaining([
    { field: 'childType in type-1', before: 'type-3', after: 'local' },
    { field: 'childType in feature', before: 'type-2', after: 'contribution' },
    ...['task.type — all current and archived tasks', 'automations[].type — configured automations, on or off,', 'proposals[].automation.type — unanswered automation proposals']
      .map(field => expect.objectContaining({ field: expect.stringContaining(`${field} in OS and any members that inherit its workflow when accepted`) })),
  ]))
  expect(review.diff).toMatch(/-\s+"type-1": \{/)
  expect(review.diff).toMatch(/\+\s+"config": \{/)
  expect(await snapshot('OS', automationKeys)).toEqual(before)
  expect(cliTokenCall('/api/pm/template-proposal', { ok: true, zone: 'local' }, `Bearer ${token}`)).toBe(false)
  await expect(answer('OS', true)).rejects.toThrow()
  await expect(answer('OWN', true, proposal.id)).rejects.toThrow()
  expect((await store.coordinator('OS'))!.proposal).toBeDefined()

  // The review describes a scope, not a frozen list of IDs. New references within it move too.
  await store.saveTask(task('OMR-12', 'type-2'))
  const beforeAccept = await snapshot('OS', automationKeys)
  const stateDispatch = vi.fn()
  store.onStateChanges(stateDispatch)
  expect(await answer('OS', true, proposal.id)).toEqual({ accepted: true })
  const after = await snapshot('OS', automationKeys)
  const old = before.workflow.taskTypes
  const version = before.workflow.version! + 1
  const expectedType: Record<string, string> = { 'OHP-4': 'contribution', 'OMR-1': 'config', 'OMR-12': 'contribution', 'OMW-8': 'study', 'SRC-11': 'local' }
  expect(after).toEqual({
    ...beforeAccept,
    workflow: { ...before.workflow, version, taskTypes: { config: { ...old['type-1'], childType: 'local' }, contribution: old['type-2'], study: old['type-4'], local: old['type-3'], feature: { ...old.feature, childType: 'contribution' } } },
    tasks: beforeAccept.tasks.map(t => expectedType[t.id] ? { ...t, type: expectedType[t.id] } : t),
    automations: [
      { ...before.automations[0], automations: [{ ...scheduled, type: 'config' }, implicit] },
      { ...before.automations[1], automations: [{ ...scheduled, type: 'contribution', on: false }], proposals: [historical, { ...pending, automation: { ...pending.automation, type: 'local' } }] },
      before.automations[2],
    ],
    workflowLog: [...before.workflowLog, expect.objectContaining({ version, by: 'main coordinator', said: 'Change only the workflow names' })],
  })
  expect(Object.keys(after.workflow.taskTypes)).toEqual(['config', 'contribution', 'study', 'local', 'feature']) // implicit automation's first type is still the same route
  for (const key of members) {
    expect(await store.savedWorkflow(key)).toBeNull()
    expect((await store.workflow(key))!.taskTypes).toEqual(after.workflow.taskTypes)
  }
  expect((await store.workflow('OWN'))!.taskTypes).toEqual(before.override!.taskTypes)
  const { task: current, p, t } = await store.taskWorkflow('OMR-1')
  expect(taskPlan(t!, current!, p)).toEqual(planBefore)
  expect((await store.coordinator('OS'))!.proposal).toBeUndefined()
  expect((await store.coordinator('OS'))!.answers!.map(a => a.outcome)).toEqual(['accepted'])
  await nextTurn()
  expect(stateDispatch).not.toHaveBeenCalled()
  expect(coreCall).not.toHaveBeenCalled()
})

it('the member with an independent workflow can propose on its own Workflow screen without touching its workspace', async () => {
  await seedWorkspace()
  await store.saveTask(task('OMR-1', 'type-1'))
  await store.saveTask(task('OWN-1', 'type-1'))
  const before = await snapshot('OS')
  const proposal = await propose('OWN', 'type-1=config')
  expect(await projectView(store, 'OWN')).toMatchObject({ proposal: { id: proposal.id, renames: { 'type-1': 'config' }, diff: proposal.diff } })
  expect(await projectView(store, 'OMR')).toMatchObject({ inherited: 'OS' })
  expect(await snapshot('OS')).toEqual(before)
  expect(await answer('OWN', true, proposal.id)).toEqual({ accepted: true })
  const { override, tasks, ...workspace } = await snapshot('OS')
  expect({ ...workspace, override: before.override, tasks: before.tasks }).toEqual(before)
  expect(tasks).toEqual(before.tasks.map(t => t.project === 'OWN' ? { ...t, type: 'config' } : t))
  expect(Object.keys(override!.taskTypes)).toEqual(['config', 'type-2', 'type-4', 'type-3', 'feature'])
  expect(override!.taskTypes.config).toEqual(before.override!.taskTypes['type-1'])
})

// A small, portable reproduction of BLM's original route lengths and task references.
const blmTypes = ['type-3=ops-task', 'type-2=design', 'type-1=bug-fix']
const blmTaskNames: Record<string, string> = { 'BLM-10': 'ops-task', 'BLM-114': 'design', 'BLM-123': 'bug-fix' }
async function seedBlm() {
  await addProject('BLM')
  const n = (id: string) => ({ id })
  const stages = ['stage-1', 'stage-2', 'pr', 'stage-3', 'stage-4', 'stage-5']
  const feature = stages.map(n)
  await store.saveWorkflow('BLM', { id: 'blm', prefs: { agent: 'omp', model: 'default' }, taskTypes: {
    feature: { steps: [n('todo'), ...feature, n('done')] },
    'type-1': { steps: [n('todo'), n('stage-6'), n('stage-7'), ...feature, n('done')] },
    'type-2': { steps: [n('todo'), n('stage-8'), n('stage-2'), n('stage-9'), n('done')] },
    'type-3': { steps: [n('todo'), n('stage-1'), n('done')] },
  } } satisfies Template)
  for (const [id, name, at] of [['BLM-1', 'feature', 2], ['BLM-10', 'type-3', 2], ['BLM-114', 'type-2', 4], ['BLM-123', 'type-1', 9]] as const) {
    await store.saveTask(task(id, name, finished(at)))
  }
}

it('declining does not change BLM; an accepted proposal changes its stored route keys and only the referenced task types', async () => {
  await seedBlm()
  const before = await snapshot('BLM')
  const first = await propose('BLM', ...blmTypes)
  expect(await answer('BLM', false, first.id)).toEqual({ accepted: false })
  expect(await snapshot('BLM')).toEqual(before)
  expect((await store.coordinator('BLM'))!.proposal).toBeUndefined()
  await expect(answer('BLM', true, first.id)).rejects.toThrow()
  const next = await propose('BLM', ...blmTypes)
  expect(await answer('BLM', true, next.id)).toEqual({ accepted: true })
  const after = await snapshot('BLM')
  expect(after.workflow).toEqual({ ...before.workflow, version: before.workflow.version! + 1, taskTypes: {
    feature: before.workflow.taskTypes.feature, 'bug-fix': before.workflow.taskTypes['type-1'], design: before.workflow.taskTypes['type-2'], 'ops-task': before.workflow.taskTypes['type-3'],
  } })
  expect(after.tasks).toEqual(before.tasks.map(t => ({ ...t, type: blmTaskNames[t.id] ?? t.type })))
  expect((await store.coordinator('BLM'))!.answers!.map(a => a.outcome)).toEqual(['refused', 'accepted'])
  expect(coreCall).not.toHaveBeenCalled()
})

it('a click on a replaced proposal can neither accept nor decline its replacement', async () => {
  await seedBlm()
  const before = await snapshot('BLM')
  const first = await propose('BLM', 'type-1=bug-fix')
  const second = await propose('BLM', 'type-1=repair')
  expect(second.id).not.toBe(first.id)
  for (const accept of [true, false]) await expect(answer('BLM', accept, first.id)).rejects.toThrow()
  expect(await snapshot('BLM')).toEqual(before)
  expect(await answer('BLM', true, second.id)).toEqual({ accepted: true })
  expect(await store.task('BLM-123')).toMatchObject({ type: 'repair' })
  expect((await store.coordinator('BLM'))!.answers!.map(a => a.outcome)).toEqual(['replaced', 'accepted'])
})

it('a stale rename ID never answers a regular workflow edit that replaced it', async () => {
  await seedBlm()
  const before = await snapshot('BLM')
  const first = await propose('BLM', 'type-1=bug-fix')
  await command(['project', 'workflow', 'edit', 'BLM'], JSON.stringify({ ...before.workflow, instructions: 'Independent edit' }))
  for (const accept of [true, false]) await expect(answer('BLM', accept, first.id)).rejects.toThrow()
  expect(await snapshot('BLM')).toEqual(before)
  expect((await store.coordinator('BLM'))!.proposal?.template.instructions).toBe('Independent edit')
})

it.each(['next version', 'same version'] as const)('refuses a stale workflow base at the %s', async (base) => {
  await seedBlm()
  const proposal = await propose('BLM', ...blmTypes)
  const edited = { ...(await store.savedWorkflow('BLM'))!, instructions: 'Intervening user edit' }
  if (base === 'next version') await store.saveWorkflow('BLM', edited)
  else await fs.writeFile(path.join(store.files.workflows, 'BLM.json'), JSON.stringify(edited))
  const before = await snapshot('BLM')
  await expect(answer('BLM', true, proposal.id)).rejects.toThrow()
  expect(await snapshot('BLM')).toEqual(before)
})

it('refuses invalid mappings and application flags without replacing a waiting proposal', async () => {
  await seedBlm()
  const valid = await propose('BLM', 'type-1=bug-fix')
  const before = await snapshot('BLM')
  for (const pairs of [[], ['type-1'], ['type-1='], ['type-1=foo=bar'], ['type-1=ops-task', 'type-1=bug-fix'],
    ['type-1=design', 'type-2=design'], ['unknown=design'], ['type-1=type-1'], ['type-1=feature'], ['type-1=constructor'], ['type-1=0'],
    ['type-1=type-2', 'type-2=type-1'], ['type-1=type-2', 'type-2=design'], ['type-1=bug-fix', '--apply'], ['type-1=bug-fix', '--propose']]) {
    await expect(propose('BLM', ...pairs), pairs.join(' ')).rejects.toThrow()
  }
  expect(await snapshot('BLM')).toEqual(before)
  expect((await store.coordinator('BLM'))!.proposal).toMatchObject({ id: valid.id })
})

it('refuses unsafe scopes, orphan references, and changes to type-derived branch naming', async () => {
  await seedWorkspace()
  await addProject('NEW') // no accepted workflow
  for (const args of [argv('OMR', 'type-1=config'), argv('NEW', 'task=work'), argv('OS', 'feature=project'), argv('OS', 'type-1=feature')]) {
    await expect(command(args), args.join(' ')).rejects.toThrow()
  }
  await store.updateProject('OMR', { branchName: '{type}/{id}' })
  await expect(propose('OS', 'type-1=bug-fix')).rejects.toThrow(/uses \{type\}/)
  expect((await store.coordinator('OS'))!.proposal).toBeUndefined()
  const proposal = await propose('OS', 'type-1=config')
  const beforeLaunch = await snapshot('OS')
  await store.withWorkflowPlan('OMR', async () => {
    await expect(answer('OS', true, proposal.id)).rejects.toThrow(/preparing a task or step/)
  })
  expect(await snapshot('OS')).toEqual(beforeLaunch)
  expect((await store.coordinator('OS'))!.proposal?.id).toBe(proposal.id)
  // A legacy orphan appearing after the proposal must not acquire a workflow at apply.
  await store.saveTask(task('OHP-9', 'config'))
  const before = await snapshot('OS')
  await expect(answer('OS', true, proposal.id)).rejects.toThrow(/OHP-9 already references "config"/)
  expect(await snapshot('OS')).toEqual(before)
})

it('requires a user turn and leaves the regular workflow edit guard gate intact', async () => {
  await seedWorkspace()
  const before = await snapshot('OS')
  await noteTurn(store, MAIN, 'wake')
  await expect(propose('OS', 'type-1=config')).rejects.toThrow(/user|wake/i)
  await noteTurn(store, MAIN, 'user', 'Do not change the merge guard')
  await expect(command(argv('OS', 'type-1=config'), '{"guards":{}}')).rejects.toThrow(/no workflow JSON/)
  await expect(command(['project', 'workflow', 'edit', 'OS'], JSON.stringify({ ...before.workflow, guards: { protected: [] } }))).rejects.toThrow(/guards/i)
  expect(await snapshot('OS')).toEqual(before)
  expect((await store.coordinator('OS'))!.proposal).toBeUndefined()
})

it.each(['before commit', 'after commit'] as const)('a write interruption %s reopens without a mixed workflow, tasks, or automation', async (phase) => {
  await seedBlm()
  const automation = { id: 'ops', name: 'Ops', prompt: 'Report', type: 'type-3', on: false, event: 'failed' as const, last: 12 }
  await saveAutomations('BLM', { automations: [automation] })
  const proposal = await propose('BLM', ...blmTypes)
  const staleCoordinator = (await store.coordinator('BLM'))!
  const before = await snapshot('BLM', ['BLM'])
  const pm = path.dirname(store.files.pm)
  const journal = path.join(pm, 'workflow-rename.json')
  const paths = [path.join(store.files.workflows, 'BLM.json'), path.join(store.files.workflowLog, 'BLM.json'),
    path.join(store.files.automations, 'BLM.json'), path.join(store.files.coordinators, 'BLM.json'), ...Object.keys(blmTaskNames).map(id => path.join(store.files.tasks, `${id}.json`))]
  const bytes = () => Promise.all(paths.map(file => fs.readFile(file, 'utf8')))
  const rawBefore = await bytes()
  const rename = fs.rename
  let reachedJournal = false, firstWrite: string | undefined
  let concurrentReaders: Promise<PromiseSettledResult<unknown>[]> | undefined
  const interrupted = Object.assign(new Error('Test: interrupted workflow write'), { code: 'EIO' })
  const fault = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === journal) {
      reachedJournal = true
      if (phase === 'before commit') throw interrupted
    } else if (reachedJournal && paths.includes(String(to))) {
      if (firstWrite !== undefined && firstWrite !== to) throw interrupted
      if (firstWrite === undefined) {
        firstWrite = String(to)
        await rename(from, to)
        // Start readers after one record was replaced, while the commit is in flight.
        concurrentReaders = Promise.allSettled([store.taskWorkflow('BLM-10'), store.tasks(), store.savedWorkflow('BLM'), store.automations('BLM')])
        return
      }
    }
    await rename(from, to)
  })
  try {
    await expect(answer('BLM', true, proposal.id)).rejects.toThrow(interrupted.message)
    expect(reachedJournal).toBe(true)
    const rawAfter = await bytes()
    if (phase === 'before commit') {
      expect(rawAfter).toEqual(rawBefore)
      await expect(fs.access(journal)).rejects.toMatchObject({ code: 'ENOENT' })
    } else {
      // The actual files are torn, but no application reader may serve that view.
      expect(rawAfter.filter((bytes, i) => bytes !== rawBefore[i])).toHaveLength(1)
      await expect(fs.access(journal)).resolves.toBeUndefined()
      expect((await concurrentReaders)?.map(r => r.status)).toEqual(['rejected', 'rejected', 'rejected', 'rejected'])
    }
  } finally { fault.mockRestore() }

  store = createPmStore(pm)
  if (phase === 'before commit') {
    expect(await snapshot('BLM', ['BLM'])).toEqual(before)
    expect(await answer('BLM', true, proposal.id)).toEqual({ accepted: true })
  }
  const [after, resolved] = await Promise.all([snapshot('BLM', ['BLM']), store.taskWorkflow('BLM-10')])
  expect(Object.keys(after.workflow.taskTypes)).toEqual(['feature', 'bug-fix', 'design', 'ops-task'])
  expect(after.workflow.version).toBe(before.workflow.version! + 1)
  expect(after.tasks).toEqual(before.tasks.map(t => ({ ...t, type: blmTaskNames[t.id] ?? t.type })))
  expect(after.automations).toEqual([{ ...before.automations[0], automations: [{ ...automation, type: 'ops-task' }] }])
  expect(after.workflowLog.slice(0, -1)).toEqual(before.workflowLog)
  expect(after.workflowLog).toHaveLength(before.workflowLog.length + 1)
  expect(resolved.task).toEqual(after.tasks.find(t => t.id === 'BLM-10'))
  expect(taskPlan(resolved.t!, resolved.task!, resolved.p)).toEqual(taskPlan(before.workflow, before.tasks.find(t => t.id === 'BLM-10')!))
  expect((await store.coordinator('BLM'))!.proposal).toBeUndefined()
  expect((await store.coordinator('BLM'))!.answers!.map(a => a.outcome)).toEqual(['accepted'])
  await store.saveCoordinator(staleCoordinator)
  expect((await store.coordinator('BLM'))!.proposal).toBeUndefined()
  await expect(answer('BLM', true, proposal.id)).rejects.toThrow()
  await expect(fs.access(journal)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(coreCall).not.toHaveBeenCalled()

  // A tick that fetched the old task before the write may save it later, but cannot restore its old type.
  const stale = before.tasks.find(t => t.id === 'BLM-10')!
  await store.saveTask({ ...stale, tags: ['tick'] })
  await store.logTask(stale, 'worker', 'Report arrived after the rename')
  expect(await store.task(stale.id)).toMatchObject({ type: 'ops-task', log: [expect.objectContaining({ text: 'Report arrived after the rename' })] })
})
