// The board, read once for every task card on screen in the chats
// (ChatTaskCard.vue): read again every 15 s while one shows and the page is
// visible, and after an action in a task's sheet. No card on screen, no read.
import type { Board, Card } from '#shared/pm/board'
import { storedTaskId } from '#shared/pm/projectKey'

const board = ref<Board | null>(null)
let users = 0
let timer: ReturnType<typeof setInterval> | undefined
let stopTick: (() => void) | undefined
const load = () => api<Board>('/api/pm/board').then((b) => { board.value = b }, () => {})

// The card of a task, by any key its project had, archived ones too; undefined until the board is read, null when unknown.
// No id: no card needed now, no read.
export function useBoardCard(id: MaybeRefOrGetter<string | undefined>) {
  let reading = false
  const read = (on: boolean) => {
    if (on === reading) return
    reading = on
    if (on) {
      if (users++) return
      load()
      timer = setInterval(() => { if (!document.hidden) load() }, 15_000)
      stopTick = watch(taskSheetTick, load)
    } else if (!--users) {
      clearInterval(timer)
      stopTick?.()
    }
  }
  onMounted(() => { watch(() => !!toValue(id), read, { immediate: true }) })
  onBeforeUnmount(() => read(false))
  const found = computed<Card | null | undefined>(() => {
    const b = board.value, asked = toValue(id)
    if (!b || !asked) return undefined
    const want = storedTaskId(b.projects, asked) ?? asked
    return b.cards.find(c => c.id === want) ?? null
  })
  // An archived task is not on the board: its card read on its own (null: unknown).
  const archived = useArchivedCard(() => toValue(id) ?? null, () => found.value === null)
  return computed<Card | null | undefined>(() => (found.value === null ? archived.value : found.value))
}

// Every card on the board as last read (empty before the first read), for a card
// that names others (Mark done's waiting tasks, TaskPill): read while one shows.
export const useBoardCards = () => computed<Card[]>(() => board.value?.cards ?? [])
