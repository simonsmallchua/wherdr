// A task's sheet over the page the user is on (TaskSheetHost.vue, in app.vue):
// ?task=ID on the current route, so it survives a reload and can be linked.
// The board shows its own sheet from the same parameter (BoardView.vue).
import type { LocationQuery } from 'vue-router'

// Bumped by an action in a sheet (merge, try again, start…): the board, the
// open sheet and Tasks to handle read again.
export const taskSheetTick = ref(0)
export const taskChanged = () => { taskSheetTick.value++ }

// A task's agent works now, as the live panes say (the events the board already reads). A task that waits
// for the user while its agent works shows as working, and leaves every waiting count (waitsOnYou).
export const taskAgentWorking = (id: string) => !!herdrState.value?.panes.some(p => p.task === id && p.status === 'working')

// A task's agent at work again (its question answered here, in its
// conversation, by a coordinator's tell or on another device) or idle again
// (its words are new): every task list (Tasks to review, Tasks to handle, the
// board, the counts) reads again once the server saved it. The changes are
// coalesced: one read 1–2 s after the last one (a random share per tab, so the
// tabs do not all ask in the same instant), at most AGENTS_MAX_WAIT after the
// first under constant churn, and one more when a change came too late for the
// read just sent. (What a working agent hides, ReviewCard filters at once.)
// The first live state is no change: the lists on screen read as they mount.
// TaskSheetHost.vue, always mounted.
export const AGENTS_SETTLE = 1000
export const AGENTS_MAX_WAIT = 5000
export function watchTaskAgents() {
  let timer: ReturnType<typeof setTimeout> | undefined
  let first = 0, last = 0
  const read = () => {
    timer = undefined
    taskChanged()
    if (Date.now() - last < AGENTS_SETTLE) { first = Date.now(); timer = setTimeout(read, AGENTS_SETTLE) }
  }
  // None while the state is not the server's (not in yet, or kept on this device).
  const working = () => (herdrState.value?.ok && cachedAt.value === null
    ? new Set(herdrState.value.panes.filter(p => p.task && p.status === 'working').map(p => p.id)) : null)
  let before = working()
  watch(working, (now) => {
    if (!now) return
    const was = before
    before = now
    if (!was || (![...now].some(id => !was.has(id)) && ![...was].some(id => !now.has(id)))) return
    last = Date.now()
    if (!timer) first = last
    clearTimeout(timer)
    timer = setTimeout(read, Math.max(0, Math.min(AGENTS_SETTLE * (1 + Math.random()), first + AGENTS_MAX_WAIT - last)))
  })
}

const without = (q: LocationQuery) => Object.fromEntries(Object.entries(q).filter(([k]) => k !== 'task'))

export function openTaskSheet(id: string) {
  const router = useRouter()
  const { path, query } = router.currentRoute.value
  return router.push({ path, query: { ...query, task: id } })
}

// Back to the page as it was: the entry openTaskSheet pushed is left (so Back
// does not open the sheet again); a linked or reloaded one only drops ?task.
export function closeTaskSheet() {
  const router = useRouter()
  const { path, query } = router.currentRoute.value
  if (query.task === undefined) return
  const before = router.resolve({ path, query: without(query) })
  if (history.state?.back === before.fullPath) router.back()
  else router.replace(before)
}
