import fs from 'node:fs/promises'
import path from 'node:path'
import type { Proposal, ProposalAnswer, ProposalOutcome } from '../../shared/pm/coordinator'
import { PROPOSAL_ANSWERS } from '../../shared/pm/coordinator'
import type { Project } from '../../shared/pm/project'
import type { Task } from '../../shared/pm/run'
import type { LogEntry } from '../../shared/pm/templateText'
import { changeSummary } from '../../shared/pm/workflowChanges'
import { effectiveProject, isRootMember, membersOf, workspaceOf } from '../../shared/pm/workspace'
import type { Template } from '../../shared/pm/workflow'
import { readJsonOrMissing } from './atomicWrite'
import { HerdrError } from './herdr'
import type { AutomationsFile, CoordinatorRecord } from './pmStore'
import type { RenameWrite } from './pmWorkflowRenameTransaction'

export interface WorkflowRenameLog { v?: number, entries?: LogEntry[], retiredTypes?: string[] }

// The numeric version can restart after a workflow is removed. Pin the saved
// file instance too, reading the bytes and identity from the same handle.
export async function readRenameBase(file: string) {
  const handle = await fs.open(file, 'r').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null
    throw e
  })
  if (!handle) return null
  try {
    const before = JSON.parse(await handle.readFile('utf8')) as Template | null
    const { dev, ino, ctimeNs, mtimeNs } = await handle.stat({ bigint: true })
    return before && { before, baseRef: `${dev}:${ino}:${ctimeNs}:${mtimeNs}` }
  } finally { await handle.close() }
}

export function recordWorkflowAnswer(record: CoordinatorRecord, answer: ProposalAnswer): CoordinatorRecord {
  const { proposal: _, answered, answers, ...rest } = record
  return { ...rest, answers: [...(answers ?? (answered ? [answered] : [])), answer].slice(-PROPOSAL_ANSWERS) }
}

export function renameProposalAnswer(proposal: Proposal, outcome: ProposalOutcome, at: number): ProposalAnswer {
  return {
    outcome, at, by: 'user', proposedAt: proposal.at, proposalId: proposal.id,
    summary: proposal.changes ? changeSummary(proposal.changes) : Object.entries(proposal.renames ?? {}).map(([from, to]) => `${from} → ${to}`),
  }
}

const renameState = (r: CoordinatorRecord) => r.proposal?.renames !== undefined
  || !!r.answered?.proposalId || !!r.answers?.some(a => a.proposalId)

// Other coordinator writes often spread a record read before an await. They
// may not overwrite the latest proposal or resurrect a consumed rename.
export function keepRenameProposalState(record: CoordinatorRecord, current: CoordinatorRecord | null): CoordinatorRecord {
  if (!current || !(renameState(record) || renameState(current))) return record
  const { proposal: _p, answers: _a, answered: _old, ...rest } = record
  const { proposal, answers, answered } = current
  return { ...rest, proposal, answers, answered }
}

const taskFile = /^([A-Z][A-Z0-9]{1,9})-\d{1,6}\.json$/
const malformed = (file: string) => new HerdrError('refused', `Cannot verify workflow type references in ${path.basename(file)}`)

export function automationTypeReferences(file: AutomationsFile): Set<string> {
  const types = new Set<string>()
  for (const automation of file.automations) if (automation.type) types.add(automation.type)
  for (const proposal of file.proposals ?? []) if (!proposal.outcome && proposal.automation.type) types.add(proposal.automation.type)
  return types
}

// Every changed object is spread, not cleaned/recomputed: timestamps,
// histories, step state, scheduling/event bookkeeping and unknown fields stay.
export async function workflowRenameWrites(files: { tasks: string, automations: string }, projects: Project[], all: Project[], renames: Record<string, string>): Promise<RenameWrite[]> {
  const affected = new Set(projects.map(p => p.key)), destinations = new Set(Object.values(renames))
  const renamedType = (type: string, where: string) => {
    if (Object.hasOwn(renames, type)) return renames[type]
    if (destinations.has(type)) throw new HerdrError('refused', `${where} already references ${JSON.stringify(type)}; the rename would give that reference a different workflow`)
    return undefined
  }
  // Branch/commit interpolation classifies a type name as feature or bugfix.
  // If used, a rename may not change that classification for any project.
  if (Object.entries(renames).some(([from, to]) => /bug|fix/i.test(from) !== /bug|fix/i.test(to))) {
    const project = projects.find(p => p.branchName?.includes('{type}') || p.commitMessage?.includes('{type}'))
    if (project) throw new HerdrError('refused', `${project.key} uses {type} in its Branch name or Commit message; these names would change its behavior`)
    // A sub-task ticks its feature's plan using the root repository's commit
    // message, even when that root owns a different workflow.
    for (const member of projects) {
      const ws = workspaceOf(member, all)
      if (!ws) continue
      const root = membersOf(ws.key, all).find(p => isRootMember(p, ws))
      const commit = root ? effectiveProject(root, ws).commitMessage : ws.shared?.commitMessage
      if (commit?.includes('{type}')) throw new HerdrError('refused', `${ws.key} uses {type} in its plan tick Commit message; these names would change its behavior`)
    }
  }
  const writes: RenameWrite[] = []
  const names = await fs.readdir(files.tasks).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  for (const name of names.sort()) {
    const key = taskFile.exec(name)?.[1]
    if (!key || !affected.has(key)) continue
    const file = path.join(files.tasks, name), task = await readJsonOrMissing(file) as Task | undefined
    if (!task || task.id !== name.slice(0, -5) || task.project !== key || typeof task.type !== 'string') throw malformed(file)
    const type = renamedType(task.type, task.id)
    if (type !== undefined) writes.push({ file, data: { ...task, type } })
  }
  for (const key of affected) {
    const file = path.join(files.automations, `${key}.json`), record = await readJsonOrMissing(file) as AutomationsFile | undefined
    if (record === undefined) continue
    if (!record || !Array.isArray(record.automations) || (record.proposals !== undefined && !Array.isArray(record.proposals))) throw malformed(file)
    let changed = false
    const rename = (a: AutomationsFile['automations'][number], where: string) => {
      if (!a || typeof a.id !== 'string' || (a.type !== undefined && typeof a.type !== 'string')) throw malformed(file)
      // Empty and unset are both the implicit first workflow type.
      const type = a.type ? renamedType(a.type, where) : undefined
      if (type === undefined) return a
      changed = true
      return { ...a, type }
    }
    const automations = record.automations.map(a => rename(a, `${key} automation ${a?.id}`))
    const proposals = record.proposals?.map(p => {
      if (!p || typeof p.id !== 'string' || p.project !== key) throw malformed(file)
      if (p.outcome) return p // previously answered proposals are history
      const automation = rename(p.automation, `${key} automation proposal ${p.id}`)
      return automation === p.automation ? p : { ...p, automation }
    })
    if (changed) writes.push({ file, data: { ...record, automations, ...(proposals ? { proposals } : {}) } })
  }
  return writes
}
