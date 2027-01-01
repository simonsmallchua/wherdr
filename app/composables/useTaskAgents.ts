// The running agents of tasks (GET /api/pm/agents), by herdr-core address:
// their sidebar row, conversation header and search result name the task.
import { labelKey, type TaskAgent } from '#shared/pm/taskAgents'
import type { Pane } from '#shared/types'
import { taskAgentTitle } from '~/utils/taskAgentRow'

export const taskAgents = ref<Record<string, TaskAgent>>({})
// The rows' durations and wait deadlines follow this clock, even if a read is slow.
export const taskAgentsNow = ref(Date.now())
let reading: Promise<void> | undefined
// A view that opens: the read already on its way, else a new one.
export const openTaskAgents = () => reading ?? loadTaskAgents()
// An unchanged answer leaves the rows as they are.
export function loadTaskAgents() {
  taskAgentsNow.value = Date.now()
  const done = api<Record<string, TaskAgent>>('/api/pm/agents', undefined, AbortSignal.timeout(8000))
    .then((v) => {
      taskAgentsNow.value = Date.now()
      const next = v && typeof v === 'object' && !Array.isArray(v) ? v : {}
      if (JSON.stringify(next) !== JSON.stringify(taskAgents.value)) taskAgents.value = next
      markHomeLoad('agents', true)
    }, () => markHomeLoad('agents', false))
    .finally(() => { if (reading === done) reading = undefined })
  return (reading = done)
}

// By its address, else by its task and role labels (a re-attached or resumed terminal).
export const taskAgentOf = (p?: Pane | null) => (p?.coreAddress && taskAgents.value[p.coreAddress])
  || (p?.task && p.role ? taskAgents.value[labelKey(p.task, p.role)] : undefined)
// The pane's task title (without its key when a badge shows it), '' for a renamed pane or one that is no task's.
export const paneTaskTitle = (p?: Pane | null, withKey = true) => (p ? taskAgentTitle(p, taskAgentOf(p), withKey) : '')

// While the list is on screen: read now, then every 30 s while the page shows.
export function useTaskAgentsLoader() {
  let timer: ReturnType<typeof setInterval> | undefined
  onMounted(() => { openTaskAgents(); timer = setInterval(() => { if (!document.hidden) loadTaskAgents() }, 30_000) })
  onBeforeUnmount(() => clearInterval(timer))
}
