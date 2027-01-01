// `wherdr alfred …` on the server: Alfred's token, kept in a file of its home
// (never in its environment, never sent off this machine), and its commands.
// A change is only described unless the call says --apply; Alfred applies it
// after the user's yes. Nothing here removes data.
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { mayHaveReached } from './coreHeld'
import { CHANGES, SETTING_TARGETS, SETTING_VALUES, alfredCommandList, dryRun, memoryLines, parseAlfredCommand, workflowEditRefusal, type AlfredPlan } from '../../shared/pm/alfredCli'
import { GUARDED_PROGRAMS, MAIN, TOOL_GUARDED_PROGRAMS, defaultProjectProgram, templateDiff, type CoordinatorAgent, type Proposal } from '../../shared/pm/coordinator'
import { validateTemplate, type Template } from '../../shared/pm/workflow'
import { templateChanges } from '../../shared/pm/templateText'
import { workflowRenameChanges } from '../../shared/pm/workflowNames'
import { ALFRED } from '../../shared/pm/alfred'
import { offeredAgents, readAgentOrder, readHiddenAgents } from '../../shared/agentList'
import { allowedMachines, cleanProjectInput, cleanProjectUpdate, machinesOf } from '../../shared/pm/project'
import { keyClash, projectOf as findProject, shownKey } from '../../shared/pm/projectKey'
import { HerdrError } from './herdr'
import { alfredTokenOk, appendCoordinatorMemory, coordinatorsView, noteTurn, saveWorkflowProposal, startCoordinator, v2Projects, type CoordinatorUrls } from './pmCoordinator'
import { sendOrStart, takenUp } from './pmCoordinatorRest'
import type { V2Candidate } from './v2Board'
import { noTemporary, type CoreAdminDeps } from './coreCreate'
import { resendFirst } from './coordinatorFirst'
import { lastWords } from './pmRead'
import type { FolderCheck, PmStore } from './pmStore'
import { namedAgents, readSettings } from './settings'
import { addChangeCard, addSettingCard, addThemeCard } from './uiActions'
import { importThemeText, themeFile } from '../../app/utils/customThemes'
import { contrastIssues } from '../../app/utils/themes'
import { CHANGE_PLACES, choiceArgv, type CardChoice } from '../../shared/uiActions'
import { UI_TARGETS } from '../../shared/uiTargets'
import { saveProjectGuards } from './pmProject'
import { coordinatorKey, workspaceInput } from '../../shared/pm/workspace'
import { checkMachine } from './pmReady'
import { projectPlace } from '../../shared/pm/places'
import { EXAMPLES } from '../../shared/pm/examples'
import { DATA_DIR } from './env'
import { openUi, uiTargetsList, type UiOpenDeps } from './uiOpen'
import { notesStore, runNotes, type NotesStore } from './notesStore'
import { alfredBrief, alfredGroups, type BriefDeps } from './alfredBrief'

type Deps = CoreAdminDeps & { store: PmStore, check: FolderCheck, urls: CoordinatorUrls, settingsFile?: string, dataDir?: string, notes?: NotesStore, herdrProjects?: string, clients?: UiOpenDeps['clients'], quotas?: BriefDeps['quotas'] }

// The command a card keeps: without --propose; a card with checkboxes, without --only and --start too.
function cardArgv(argv: string[], picks: boolean) {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--propose') continue
    if (picks && (argv[i] === '--only' || argv[i] === '--start')) { i++; continue }
    out.push(argv[i]!)
  }
  return out
}

// A turn the server saw start over an hour ago is not trusted any more (as a coordinator's).
const TURN_MS = 3_600_000

const unb64 = (v: unknown) => (typeof v === 'string' ? Buffer.from(v, 'base64').toString('utf8') : v)

// POST /api/alfred/cli: { argv } (or { argv64 } from Alfred's `wherdr` script).
export async function runAlfredCommand(deps: Deps, token: unknown, body: { argv?: unknown, argv64?: unknown, input?: unknown, input64?: unknown }) {
  if (!(await alfredTokenOk(deps.store, token))) throw new HerdrError('forbidden', 'Unknown Alfred token')
  const argv = Array.isArray(body.argv64) ? body.argv64.map(unb64) : body.argv
  return alfredCommand(deps, argv, body.input64 !== undefined ? unb64(body.input64) : body.input)
}

// The user's Apply on a change Alfred proposed (POST /api/ui/act): the same
// command, made only while its dry run still shows the card's lines (null:
// it no longer does); its outcome's lines, one per project of a `v2 import`.
export async function applyProposedChange(deps: Deps, argv: string[], lines: string[], choice?: CardChoice): Promise<string[] | null> {
  const out = await alfredCommand(deps, choiceArgv(argv, choice), undefined, lines) as { applied?: boolean, result?: { outcome?: string[] } }
  return out.applied === true ? out.result?.outcome ?? [] : null
}

// card: the lines of the proposal the user applies (no token: their click).
async function alfredCommand(deps: Deps, argv: unknown, input: unknown, card?: string[]) {
  const cmd = parseAlfredCommand(argv)
  if ('error' in cmd) throw new HerdrError('bad_input', cmd.error)
  const { store } = deps
  const projects = await store.projects()
  const machines = deps.machines()
  const projectOf = (key: string) => {
    const p = findProject(projects, key)
    if (!p) throw new HerdrError('not_found', `Unknown project ${key}: ${projects.map(shownKey).join(', ') || 'none yet'}`)
    return p
  }
  // A member's coordinator is its workspace's: it has none of its own.
  const coordinatorOf = (key: string) => projectOf(coordinatorKey(projectOf(key).key, projects))
  const machineName = (key: string) => (key ? machines.find(m => m.key === key)?.label ?? key : 'this machine')
  const remoteOf = (key: string) => (key && !machines.find(m => m.key === key)?.local ? machineName(key) : undefined)
  const needPm = async () => { if (!(await store.enabled())) throw new HerdrError('pm_off', `Projects are off: the user switches them on in ${projectPlace(undefined, 'general', true)}`) }
  const knownTemplate = async (id: string) => {
    if (id && !EXAMPLES.some(e => `example:${e.id}` === id)) throw new HerdrError('not_found', `No example ${id} (see wherdr alfred examples)`)
  }
  // A project coordinator's agent: its default while the user offers it (omp
  // too: choosing it is the opt-in), else their first offered agent that can run
  // it (Settings › Agents), a Claude or Codex before omp, else Claude.
  const projectAgent = async (key: string): Promise<CoordinatorAgent> => {
    const s = await readSettings(deps.settingsFile)
    const offered = offeredAgents([...GUARDED_PROGRAMS, ...TOOL_GUARDED_PROGRAMS], readHiddenAgents(s.hiddenAgents ?? null), readAgentOrder(s.agentOrder ?? null)) as CoordinatorAgent['program'][]
    const own = (await coordinatorsView(store)).find(x => x.project === key)?.agent
    return own && offered.includes(own.program) ? own : { program: defaultProjectProgram(offered) ?? 'claude' }
  }
  // Its conversation runs: its terminal is a live pane (a shell kept across a herdr-core
  // restart is none). stopped: it ended (its machine restarted, say), and `coordinator start --resume` takes it up again.
  const runState = (terminal?: string) => (!terminal ? { running: false } : deps.panes().some(p => p.coreAddress === terminal && !p.lostToRestart) ? { running: true } : { running: false, stopped: true })
  // Alfred's own turn: from the user's message, or a wake (or too old to know).
  const alfredTurn = async () => {
    const t = (await store.coordinator(MAIN))?.turn
    return t && Date.now() - t.at < TURN_MS ? t : undefined
  }
  // The project coordinator's terminal, when it runs: never a shell kept across a
  // herdr-core restart (a tell starts it again, the shell ended).
  const coordinatorPane = async (key: string) => {
    const c = await store.coordinator(key)
    return c?.terminal ? deps.panes().find(p => p.coreAddress === c.terminal && !p.lostToRestart) : undefined
  }
  // A change: its plan, then (with --apply, or the user's Apply on its card
  // while the plan is the same) the change itself; --propose: the card.
  // picks, on, start: a card with a checkbox per line (v2 import); the click
  // gives --only and --start again, so the card's argv leaves them out.
  const change = async (plan: AlfredPlan & { picks?: (string | null)[], on?: string[], start?: boolean, pm?: true }, make: () => Promise<unknown>) => {
    if (card) return plan.change.join('\n') === card.join('\n') ? { applied: true, change: plan.change, result: await make() } : { stale: true }
    // Only in a turn of the user's own message: never a wake, a card's click, or text read meanwhile.
    if ('apply' in cmd && cmd.apply) {
      if ((await alfredTurn())?.kind !== 'user') throw new HerdrError('refused', '--apply is only for a turn that comes from the user, never a wake: show the change and wait for their yes')
      return { applied: true, change: plan.change, result: await make() }
    }
    if (!('propose' in cmd && cmd.propose)) return dryRun(argv as string[], plan)
    const key = 'input' in cmd ? cmd.input.key : 'key' in cmd ? cmd.key : '', place = CHANGE_PLACES[cmd.name]!, turn = await alfredTurn()
    const target = cmd.name === 'project add' || cmd.name === 'workspace add' ? undefined : place.target
    return addChangeCard(store, { turn: turn?.kind ?? 'none', by: ALFRED, label: place.label(key), change: { argv: cardArgv(argv as string[], !!plan.picks), lines: plan.change, project: key, ...(plan.picks ? { picks: plan.picks, ...(plan.on ? { on: plan.on } : {}), start: plan.start, ...(plan.pm ? { pm: plan.pm } : {}) } : {}), ...(turn?.said ? { said: turn.said } : {}), ...(target ? { target } : {}) } })
  }

  switch (cmd.name) {
    case 'help': return { commands: alfredCommandList(), note: `Changes (${CHANGES.join(', ')}) are only shown without --apply` }
    case 'projects': return { enabled: await store.enabled(), projects: projects.map(p => ({ ...p, machineName: machineName(p.machine) })) }
    case 'project': {
      const p = projectOf(cmd.key)
      const c = (await coordinatorsView(store)).find(x => x.project === p.key)
      const tasks: Record<string, number> = {}
      for (const t of await store.tasks()) if (t.project === p.key) tasks[t.state] = (tasks[t.state] ?? 0) + 1
      return { project: { ...p, machineName: machineName(p.machine) }, coordinator: c && { agent: (await projectAgent(p.key)).program, ...runState(c.terminal), ...(c.proposal ? { proposalWaits: { by: c.proposal.by === 'main' ? ALFRED : 'the coordinator', at: c.proposal.at } } : {}) }, tasks }
    }
    case 'examples': return { examples: EXAMPLES.map(e => ({ id: `example:${e.id}`, instructions: e.instructions, taskTypes: Object.keys(e.taskTypes), guards: e.guards })) }
    case 'v2': {
      const candidates = await v2Projects(store, deps.herdrProjects)
      if (!candidates.length) return { fromV2: false }
      // The v3 project made from each: same folder (on any machine) or same name.
      const made = (c: V2Candidate) => projects.find(p => p.path === c.path || p.name === c.name)?.key ?? null
      return {
        fromV2: true, report: path.join(deps.dataDir ?? DATA_DIR, 'migration-report.md'),
        projects: candidates.map(c => ({ ...c, project: made(c) })),
        note: 'Read now from the herdr-projects board of this machine (read only). Folders are those of the machine v2 ran on (this one). Bring them over with wherdr alfred v2 import --propose (one card); add tasks again with wherdr pm task add once the project is added',
      }
    }
    case 'v2 import': {
      // Projects off: the card turns them on with its own checkbox; the change itself needs them on.
      const off = !(await store.enabled())
      // Each v2 project not made yet, on this machine (where v2 ran), its folder checked now (read only).
      const rows = await Promise.all((await v2Projects(store, deps.herdrProjects))
        .filter(c => !projects.some(p => p.path === c.path || p.name === c.name))
        .map(async (c) => {
          const why = await deps.check('', c.path).then(() => '', (e: Error) => e.message)
          return { c, why, line: `${c.key} "${c.name}" on this machine, folder ${c.path}${why ? `: cannot be added: ${why}` : ''}` }
        }))
      if (!rows.length) throw new HerdrError('not_found', 'No v2 project left to bring over (see wherdr alfred v2)')
      const only = cmd.only && new Set(cmd.only)
      return change({ change: rows.map(r => r.line), picks: rows.map(r => (r.why ? null : r.c.key)), ...(cmd.only ? { on: cmd.only } : {}), start: cmd.start, ...(off ? { pm: true as const } : {}) }, async () => {
        await needPm()
        // One project failing does not stop the others: each line says what happened.
        const outcome: string[] = []
        for (const { c, why } of rows) {
          if (why || (only && !only.has(c.key))) continue
          try { await store.addProject({ key: c.key, name: c.name, machine: '', path: c.path, ...(c.base ? { base: c.base } : {}) }, deps.check) }
          catch (e) { outcome.push(`${c.key}: not added: ${(e as Error).message}`); continue }
          if (!cmd.start) { outcome.push(`${c.key}: added`); continue }
          // No workflow needed: the minimal default; its first reply proposes one (startCoordinator).
          try { await startCoordinator(deps, c.key, await projectAgent(c.key), deps.urls); outcome.push(`${c.key}: added, coordinator started (its first message is typed once it is ready)`) }
          catch (e) { outcome.push(`${c.key}: added; coordinator not started: ${(e as Error).message}`) }
        }
        return { outcome }
      })
    }
    case 'machines': return { machines: machines.map(m => ({ key: m.key, label: m.label, local: m.local, status: m.status })) }
    case 'coordinators': return { coordinators: await Promise.all((await coordinatorsView(store)).map(async c => ({ project: c.project, name: c.name, agent: c.main ? c.agent?.program : (await projectAgent(c.project)).program, ...runState(c.terminal), ...(c.undelivered ? { firstMessage: c.undelivered.unsure
        ? `not confirmed: ${c.undelivered.why}; wherdr alfred coordinator resend ${c.project} only checks for it, it is never typed again`
        : `not delivered: ${c.undelivered.why}; tell the user, and send it again with wherdr alfred coordinator resend ${c.project}` } : {}) }))) }
    case 'coordinator resend': {
      const k = findProject(projects, cmd.key)?.key ?? cmd.key
      return { ...await resendFirst(deps, k, async () => startCoordinator(deps, k, await projectAgent(k), deps.urls)), next: `wherdr alfred coordinators says whether it got it` }
    }
    case 'coordinator open': {
      const k = findProject(projects, cmd.key) ? coordinatorOf(cmd.key).key : cmd.key
      const c = (await coordinatorsView(store)).find(x => x.project === k)
      const pane = c?.terminal ? deps.panes().find(p => p.coreAddress === c.terminal) : undefined
      if (!pane) throw new HerdrError('not_found', `The coordinator of ${cmd.key} is not running: start it with wherdr alfred coordinator start ${cmd.key}`)
      return { link: `${deps.urls.remote ?? deps.urls.local}/#/a/${encodeURIComponent(pane.id)}`, note: 'Give the user this link; the sidebar shows it too' }
    }
    case 'ui targets': return uiTargetsList()
    case 'groups': return alfredGroups(deps)
    case 'brief': return alfredBrief(deps, cmd)
    case 'notes': return runNotes(deps.notes ?? notesStore(path.join(deps.dataDir ?? DATA_DIR, 'notes')), cmd.notes, input, { by: ALFRED }, deps.settingsFile, machines)
    case 'ui open': return openUi({ ...deps, clients: deps.clients ?? (() => []) }, { scope: MAIN, main: true, raw: cmd.link, turn: (await alfredTurn())?.kind ?? 'none', by: ALFRED })
    case 'settings': return { settings: await readSettings(deps.settingsFile), values: SETTING_VALUES, note: 'Alfred changes only the settings listed in values, to one of their values (1 = on, 0 = off)' }
    case 'setting set': {
      const old = (await readSettings(deps.settingsFile))[cmd.key]
      if (old === cmd.value) return { unchanged: true, [cmd.key]: old }
      const line = `setting ${cmd.key}: ${old === undefined ? '(default)' : JSON.stringify(old)} → ${JSON.stringify(cmd.value)}`
      if (!cmd.propose) return { dryRun: true, change: [line], next: `To propose it, run the same command with --propose: the user applies it from the card in your reply` }
      const turn = await alfredTurn(), target = SETTING_TARGETS[cmd.key]
      return addSettingCard(store, { turn: turn?.kind ?? 'none', by: ALFRED, label: target ? UI_TARGETS[target].label : cmd.key, change: { key: cmd.key, ...(old === undefined ? {} : { before: old }), after: cmd.value, ...(turn?.said ? { said: turn.said } : {}), ...(target ? { target } : {}) } })
    }
    case 'theme propose': {
      // Checked as an import is; the card keeps the file, the Apply gives it its id.
      const th = importThemeText(typeof input === 'string' ? input : input === undefined ? '' : JSON.stringify(input))
      if (typeof th === 'string') throw new HerdrError('bad_input', `${th}: fix the theme file and run it again`)
      const turn = await alfredTurn()
      const note = await addThemeCard(store, { turn: turn?.kind ?? 'none', by: ALFRED, theme: { file: themeFile(th), ...(turn?.said ? { said: turn.said } : {}) } })
      return { proposed: true, belowWcagAA: { dark: contrastIssues(th.c), light: contrastIssues(th.light) }, note }
    }
    case 'project add': {
      await needPm()
      // The machine by its key or its label.
      const m = machines.find(x => x.key === cmd.input.machine) ?? machines.find(x => x.label === cmd.input.machine)
      if (!m && cmd.input.machine) throw new HerdrError('not_found', `Unknown machine ${cmd.input.machine} (see wherdr alfred machines)`)
      const { project, errors } = cleanProjectInput({ ...cmd.input, machine: m?.key ?? '' })
      if (!project) throw new HerdrError('bad_input', errors.map(e => `${e.path}: ${e.message}`).join('; '))
      if (keyClash(projects, project.key)) throw new HerdrError('exists', 'A project already has this key')
      await knownTemplate(project.template ?? '')
      // The folder checks --apply makes (inside the home folder, a git
      // repository, not already a project): read-only, so run before the
      // user's yes on this machine; on another, only once the user asked.
      const remote = remoteOf(project.machine)
      const checked = remote ? project.path : await deps.check(project.machine, project.path)
      const folder = typeof checked === 'string' ? checked : checked.path
      const same = projects.find(p => p.machine === project.machine && p.path === folder)
      if (same) throw new HerdrError('exists', `This folder is already a project: ${shownKey(same)}`)
      return change({
        change: [`add project ${project.key} "${project.name}"`,
          remote ? `folder ${folder} on ${machineName(project.machine)} (checked when applied: inside the home folder, a git repository, not already a project)` : `folder ${folder} on ${machineName(project.machine)} (checked: a git repository)`,
          `template ${project.template ?? 'none'}`],
        remote,
      }, () => store.addProject(project, deps.check))
    }
    case 'workspace add': {
      await needPm()
      const roots = cmd.input.roots.map(([name, root]): [string, string] => {
        const m = machines.find(x => x.key === name) ?? machines.find(x => x.label === name)
        if (!m && name) throw new HerdrError('not_found', `Unknown machine ${name} (see wherdr alfred machines)`)
        return [m?.key ?? '', root]
      })
      // The tab group by its id or its name (Settings › Machines › Groups).
      let groups: { id: string, name: string }[] = []
      try { groups = JSON.parse(String((await readSettings(deps.settingsFile)).machineGroups ?? '[]')) } catch {}
      const g = cmd.input.group && (groups.find(x => x.id === cmd.input.group) ?? groups.find(x => x.name === cmd.input.group))
      if (cmd.input.group && !g) throw new HerdrError('not_found', `No tab group ${cmd.input.group}: ${groups.map(x => x.name).join(', ') || 'none yet'}`)
      const raw = workspaceInput({ ...cmd.input, roots, ...(g ? { group: g.id } : {}) })
      const { project, errors } = cleanProjectInput(raw)
      if (!project) throw new HerdrError('bad_input', errors.map(e => `${e.path}: ${e.message}`).join('; '))
      if (keyClash(projects, project.key)) throw new HerdrError('exists', 'A project already has this key')
      const remote = roots.map(([m]) => remoteOf(m)).find(Boolean)
      return change({
        change: [`add workspace ${project.key} "${project.name}"${g ? ` in tab group ${g.name}` : ''}`,
          ...roots.map(([m, root], i) => `${i ? 'clone root' : 'root folder'} ${root} on ${machineName(m)}${i ? '' : ' (its home: checked when applied, it must exist)'}`),
          'then its coordinator starts and offers to build the map of the repositories under the root'],
        remote,
      }, async () => {
        const added = await store.addProject(raw, deps.check, { plain: true })
        try { await startCoordinator(deps, added.key, await projectAgent(added.key), deps.urls); return { project: added, outcome: [`${added.key}: added, coordinator started (it offers to build the map)`] } }
        catch (e) { return { project: added, outcome: [`${added.key}: added; coordinator not started: ${(e as Error).message}`] } }
      })
    }
    case 'project template': {
      await needPm()
      const p = projectOf(cmd.key)
      await knownTemplate(cmd.template)
      // none on a workspace's project with its own workflow: it follows the workspace's again.
      const own = !cmd.template && p.workspace && !!(await store.savedWorkflow(p.key))
      if (!cmd.template && !p.from && !own) return { unchanged: true, project: p.key, template: 'none' }
      return change({ change: [own ? `project ${p.key}: remove its own workflow, follow workspace ${p.workspace}'s again` : `project ${p.key} template: ${p.from?.template ?? 'none'} → ${cmd.template || 'none'}`] }, () => store.setTemplate(p.key, cmd.template))
    }
    case 'project memory': {
      await needPm()
      const p = coordinatorOf(cmd.key)
      const lines = memoryLines(input)
      if ('error' in lines) throw new HerdrError('bad_input', lines.error)
      return change({ change: [`add to the end of the memory.md of ${p.key}'s coordinator, on ${machineName(p.machine)}:`, ...lines], remote: remoteOf(p.machine) }, () => appendCoordinatorMemory(deps, p.key, lines))
    }
    case 'project workflow edit': {
      await needPm()
      const p = projectOf(cmd.key)
      const old = await store.workflow(p.key)
      let next: Template
      try { next = JSON.parse(String(input ?? '')) as Template } catch { throw new HerdrError('bad_input', 'The new workflow is not valid JSON (give it on stdin)') }
      if (!next || typeof next !== 'object' || Array.isArray(next)) throw new HerdrError('bad_input', 'The new workflow is a JSON object')
      // Always the project's own workflow, whatever id the JSON names.
      if (old) next = { ...next, id: old.id }
      const turn = await alfredTurn()
      const why = workflowEditRefusal(old, next, turn?.kind ?? 'none', p.key)
      if (why) throw new HerdrError('refused', why)
      const errors = validateTemplate(next, await namedAgents())
      if (errors.length) throw new HerdrError('bad_input', errors.map(e => `${e.path}: ${e.message}`).join('; '))
      // Saved where the coordinator's proposal waits: the user answers it in the same review.
      const proposal = { template: next, diff: templateDiff(old, next), at: Date.now(), base: old!.version ?? 1, by: 'main', ...(turn?.said ? { said: turn.said, saidAt: turn.at } : {}) }
      const replaced = await saveWorkflowProposal(store, p.key, proposal)
      return {
        proposed: true, changes: templateChanges(old, next), diff: proposal.diff,
        ...(replaced ? { replaced: `the change proposed by ${replaced.by === 'main' ? 'you' : 'the coordinator'} that waited` } : {}),
        next: `The user accepts or refuses it in ${projectPlace(p.key, 'workflow', true)}; wherdr alfred project ${p.key} shows whether it still waits`,
      }
    }
    case 'project workflow rename': {
      if (card) throw new HerdrError('refused', 'Task type renames can only be answered in the Workflow review')
      if (input !== undefined && input !== '') throw new HerdrError('bad_input', 'Give only old=new task type mappings, no workflow JSON or other input')
      await needPm()
      const p = projectOf(cmd.key), turn = await alfredTurn()
      if (turn?.kind !== 'user') throw new HerdrError('refused', 'project workflow rename is only for a turn that comes from the user, never a wake')
      const { base, baseRef: renameBase, before, template, renames } = await store.previewWorkflowTypeRename(p.key, Object.fromEntries(cmd.renames.map(({ from, to }) => [from, to])))
      const id = randomUUID(), changes = workflowRenameChanges(p.key, template, renames), diff = templateDiff(before, template)
      const proposal: Proposal = { id, renames, template, base, renameBase, changes, diff, at: Date.now(), by: 'main', ...(turn.said ? { said: turn.said, saidAt: turn.at } : {}) }
      const replaced = await saveWorkflowProposal(store, p.key, proposal)
      return {
        proposed: true, id, renames, changes, diff,
        ...(replaced ? { replaced: 'the earlier task type rename that waited' } : {}),
        next: `The user accepts or refuses these names in ${projectPlace(p.key, 'workflow', true)}.`,
      }
    }
    case 'tell': {
      await needPm()
      const p = coordinatorOf(cmd.key)
      // Alfred relaying the user's message: a relay turn, never the user's own (the
      // user's yes to Alfred is no yes to the coordinator); a wake's otherwise.
      const turn = await alfredTurn()
      const said = tellText(cmd.text)
      const text = `From ${ALFRED}${turn?.kind === 'user' ? ', for the user' : ''}: ${said}`
      const relayedAt = (await store.coordinator(p.key))?.relayedAt
      const note = () => noteTurn(store, p.key, turn?.kind === 'user' ? 'relay' : 'wake', turn?.said)
      // Not running: its conversation taken up again (or a first one) with the message, typed once it is ready (coordinatorFirst.ts).
      const start = async (c: Awaited<ReturnType<PmStore['coordinator']>>, check: () => Promise<void>) =>
        startCoordinator(deps, p.key, takenUp(c) ?? await projectAgent(p.key), deps.urls, [text], undefined, false, check)
      // Refused, nothing typed: its open questions stay open (pmFinish.ts).
      const started = await sendOrStart(deps, p.key, text, start, note).catch(async (e) => { if (!mayHaveReached(e)) await store.updateCoordinator(p.key, f => f && { ...f, relayedAt }); throw e }) === 'started'
      if (started) await note()
      await store.logProject(p.key, { by: ALFRED, text: `told the coordinator: ${said.slice(0, 300)}`, ...(turn?.said ? { said: turn.said } : {}) })
      return { told: p.key, ...(started ? { started: `its coordinator was not running: started on ${machineName(p.machine)}, the message goes once it is ready` } : {}), next: `Read its answer later with wherdr alfred last ${p.key}` }
    }
    case 'last': {
      const p = coordinatorOf(cmd.key)
      const pane = await coordinatorPane(p.key)
      if (!pane) throw new HerdrError('not_found', `The coordinator of ${p.key} is not running: wherdr alfred tell ${p.key} "<text>" starts it`)
      const said = await lastWords(deps, pane.coreAddress!)
      if (!said) throw new HerdrError('unreachable', `Nothing to read from the coordinator of ${p.key}: its conversation and its terminal are out of reach`)
      // The tasks its coordinator added since Alfred last told it: the reply names them.
      const told = (await store.projectLog(p.key)).findLast(e => e.by === ALFRED && e.text.startsWith('told the coordinator'))
      const tasks = told ? (await store.tasks()).filter(t => t.project === p.key && (t.createdAt ?? 0) >= told.at).map(t => ({ id: t.id, title: t.title })) : []
      return { project: p.key, working: pane.status === 'working', ...said, ...(tasks.length ? { tasks, next: 'Name each in your reply as a task line of a ```wherdr block' } : {}) }
    }
    case 'project guards': {
      await needPm()
      const p = projectOf(cmd.key)
      const t = await store.workflow(p.key)
      if (!t) throw new HerdrError('not_found', `Project ${p.key} has no workflow: give it a template first`)
      const old = t.guards ?? {}, { protect, mergeProtected, mergeOthers, contributorPrs } = cmd.change
      if (!protect && !mergeProtected && !mergeOthers && !contributorPrs) return { project: p.key, guards: old }
      const merge = { ...old.merge, ...(mergeProtected ? { protected: mergeProtected } : {}), ...(mergeOthers ? { others: mergeOthers } : {}) }
      const branches = protect ?? old.protected
      const cp = contributorPrs ? (contributorPrs === 'off' ? undefined : contributorPrs) : old.contributorPrs
      const guards = { ...(branches ? { protected: branches } : {}), ...(Object.keys(merge).length ? { merge } : {}), ...(cp ? { contributorPrs: cp } : {}) }
      return change({ change: [`project ${p.key} guards: ${JSON.stringify(old)} → ${JSON.stringify(guards)}`] }, () => saveProjectGuards(store, p.key, guards, 'Alfred', deps))
    }
    case 'project machine': {
      await needPm()
      const p = projectOf(cmd.key)
      const allowed = allowedMachines(p).slice(1)
      // The machine by its key or its label; one no longer known is removed by its key.
      const m = machines.find(x => x.key === cmd.machine) ?? machines.find(x => x.label === cmd.machine)
      const mk = m?.key ?? (cmd.action === 'remove' && allowed.includes(cmd.machine) ? cmd.machine : undefined)
      if (mk === undefined) throw new HerdrError('not_found', `Unknown machine ${cmd.machine} (see wherdr alfred machines)`)
      if (mk === p.machine) throw new HerdrError('bad_input', `${machineName(mk)} is the project's own machine`)
      if (cmd.action === 'remove') {
        if (!allowed.includes(mk)) return { unchanged: true, project: p.key, machines: allowedMachines(p).map(machineName) }
        return change({ change: [`project ${p.key}: its tasks no longer start on ${machineName(mk)} (tasks already there stay)`] },
          () => store.updateProject(p.key, { machines: allowed.filter(x => x !== mk) }))
      }
      noTemporary(deps, [mk])
      const { update, errors } = cleanProjectUpdate({ machines: [...allowed.filter(x => x !== mk), mk], clones: { [mk]: cmd.clone } })
      const bad = update ? machinesOf(p, update).errors : errors
      if (!update || bad.length) throw new HerdrError('bad_input', bad.map(e => `${e.path}: ${e.message}`).join('; '))
      return change({
        change: [`project ${p.key}: its tasks may run on ${machineName(mk)}, in its clone ${update.clones![mk]}`, `then the readiness check of ${machineName(mk)} runs (read-only)`],
        remote: remoteOf(mk),
      }, async () => {
        const project = await store.updateProject(p.key, update)
        const ready = await checkMachine(deps, p.key, mk).catch((e: Error) => ({ refused: e.message }))
        return { project, ready }
      })
    }
    case 'coordinator start': {
      await needPm()
      const p = projectOf(cmd.key)
      const rec = await store.coordinator(p.key)
      if (cmd.resume && !rec?.ran) throw new HerdrError('bad_input', `The coordinator of ${p.key} has no conversation to resume: start a new one without --resume`)
      const agent = cmd.resume ? rec!.ran! : cmd.program ? { program: cmd.program } : await projectAgent(p.key)
      const running = runState(rec?.terminal).running
      return change({
        change: cmd.resume
          ? [`resume the last conversation of the coordinator of ${p.key} with ${agent.program} on ${machineName(p.machine)}`, ...(running ? ['its running terminal is stopped and replaced'] : [])]
          : [`start the coordinator of ${p.key} with ${agent.program} on ${machineName(p.machine)}`, ...(running ? ['its running conversation is stopped and replaced by a new one'] : [])],
        remote: remoteOf(p.machine),
      }, () => startCoordinator(deps, p.key, cmd.resume ? { resume: true } : agent, deps.urls))
    }
  }
}

// Alfred's text may already carry the prefix: never "From Alfred: From Alfred:".
export const tellText = (text: string) => text.replace(new RegExp(`^\\s*From ${ALFRED}(?:, for the user)?:\\s*`, 'i'), '')
