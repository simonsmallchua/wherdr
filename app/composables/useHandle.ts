// Tasks to handle (GET /api/pm/handle), read once for every card on screen
// that lists them (ReviewCard, NeedsYouCard): one poll, one read per
// taskSheetTick, however many of them are mounted. A read asked while one of
// the same tick is on its way shares it; a later response never replaces a
// newer one's.
import type { ToHandle } from '#shared/pm/board'

export const handleTasks = ref<ToHandle[]>([])
let reading: { tick: number, done: Promise<boolean> } | undefined
let sent = 0

// true when it read; a failed read keeps the last list.
export function readHandle(): Promise<boolean> {
  const tick = taskSheetTick.value
  if (reading?.tick === tick) return reading.done
  const n = ++sent
  const done = api<ToHandle[]>('/api/pm/handle', undefined, AbortSignal.timeout(8000))
    .then((v) => { if (n === sent) handleTasks.value = Array.isArray(v) ? v : []; return true }, () => false)
    .finally(() => { if (reading?.done === done) reading = undefined })
  reading = { tick, done }
  return done
}

let users = 0
let timer: ReturnType<typeof setInterval> | undefined
let scope: ReturnType<typeof effectScope> | undefined
// A card that lists them: reads when it mounts; the first one mounted starts the
// poll (a hidden page waits for the next tick it is shown) and the read on each
// action in a task's sheet or the review sheet, the last one unmounted stops them.
export function useHandle() {
  onMounted(() => {
    readHandle()
    if (users++) return
    timer = setInterval(() => { if (!document.hidden) readHandle() }, 15_000)
    // Detached: owned by no card, so it outlives the one that started it.
    scope = effectScope(true)
    scope.run(() => watch(taskSheetTick, () => { readHandle() }))
  })
  onBeforeUnmount(() => {
    if (--users) return
    clearInterval(timer)
    scope?.stop()
  })
  return handleTasks
}
