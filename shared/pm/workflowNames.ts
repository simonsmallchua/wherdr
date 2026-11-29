import { validateTemplate, type Template } from './workflow'
import type { WorkflowChanges } from './workflowChanges'

type Rename = { from: string, to: string }

// Type names are used literally as object keys and as trimmed task/automation input.
const validName = (name: unknown): name is string => typeof name === 'string' && !!name && name === name.trim()
  && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) && !Object.hasOwn(Object.prototype, name)

// The command validates the pairs before storing them in an object, which would
// otherwise silently discard a repeated source.
export function validateWorkflowRenames(renames: readonly Rename[]): string | undefined {
  if (!renames.length) return 'At least one task type rename is required'
  const sources = new Set<string>(), targets = new Set<string>()
  for (const { from, to } of renames) {
    if (!validName(from) || !validName(to)) return 'Each rename needs valid, non-empty task type names'
    if (from === to) return `Task type "${from}" is already named "${to}"`
    if (sources.has(from)) return `Task type "${from}" is renamed more than once`
    if (targets.has(to)) return `More than one task type would be named "${to}"`
    sources.add(from)
    targets.add(to)
  }
}

// Transform only the named keys and typed child references. Don't match types
// by their instructions, steps, or position: different types can run the same plan.
export function renameWorkflowTypes(template: Template, raw: unknown): { template: Template, renames: Record<string, string> } | { error: string } {
  if (!raw || typeof raw !== 'object' || (Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null))
    return { error: 'renames must map old task type names to new ones' }
  const entries = Object.entries(raw) as [string, string][]
  const why = validateWorkflowRenames(entries.map(([from, to]) => ({ from, to })))
  if (why) return { error: why }
  const errors = validateTemplate(template)
  if (errors.length) return { error: `The current workflow is invalid: ${errors.map(e => `${e.path}: ${e.message}`).join('; ')}` }
  for (const [from, to] of entries) {
    if (!Object.hasOwn(template.taskTypes, from)) return { error: `No task type named "${from}" in this workflow` }
    if (Object.hasOwn(template.taskTypes, to)) return { error: `Task type "${to}" already exists in this workflow` }
  }
  const renames = Object.fromEntries(entries)
  const types = Object.entries(template.taskTypes)
  if (types.some(([, type]) => type.childType !== undefined && typeof type.childType !== 'string'))
    return { error: 'The current workflow has a childType that is not a task type name' }
  const named = types.map(([name, type]) => {
    const childType = type.childType && Object.hasOwn(renames, type.childType) ? renames[type.childType] : undefined
    return [Object.hasOwn(renames, name) ? renames[name]! : name, childType === undefined ? type : { ...type, childType }] as const
  })
  const taskTypes = Object.fromEntries(named)
  // Integer-like keys can be reordered by JS even if inserted in place. Order
  // matters: automations without a type choose the first one.
  if (Object.keys(taskTypes).some((name, i) => name !== named[i]![0])) return { error: 'These names would change task type order' }
  return { template: { ...template, taskTypes }, renames }
}

// Show the actual name changes and exact reference fields in the existing
// review. References in the board are selected when the user accepts.
export function workflowRenameChanges(project: string, next: Template, renames: Record<string, string>): WorkflowChanges {
  const entries = Object.entries(renames), oldName = new Map(entries.map(([from, to]) => [to, from]))
  const scope = `${project} and any members that inherit its workflow when accepted`
  const migrate = (field: string) => ({ field, before: 'Old mapped names', after: 'Corresponding new names' })
  return {
    all: [
      ...entries.map(([before, after]) => ({ field: `Task type key: ${before}`, before, after })),
      ...Object.entries(next.taskTypes).flatMap(([name, type]) => {
        const after = type.childType
        if (after === undefined) return []
        const before = oldName.get(after)
        return before === undefined ? [] : [{ field: `childType in ${oldName.get(name) ?? name}`, before, after }]
      }),
      migrate(`task.type — all current and archived tasks in ${scope}`),
      migrate(`automations[].type — configured automations, on or off, in ${scope}`),
      migrate(`proposals[].automation.type — unanswered automation proposals in ${scope}`),
    ],
    types: [],
  }
}
