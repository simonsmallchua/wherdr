<script setup lang="ts">
// The task sheet over any page but the board (which shows its own): opened by
// ?task=ID on the current route (useTaskSheet.ts). The page under it stays
// mounted, so closing returns to it as it was (scroll, conversation).
// Its card is read on its own (useArchivedCard); the board's summary gives the
// project's working branch and the cards it waits for.
import { waitsFor } from '#shared/pm/board'
import type { BoardSummary } from '#shared/pm/boardSummary'

const route = useRoute()
const id = computed(() => (route.path !== BOARD_PATH && typeof route.query.task === 'string' ? route.query.task : null))
const data = ref<BoardSummary | null>(null)
let latest = 0 // the newest board read: an older one answering late is dropped
const load = () => {
  const n = ++latest
  return api<BoardSummary>('/api/pm/board?view=summary').then((b) => { if (n === latest) data.value = b }, () => {})
}
let timer: ReturnType<typeof setInterval> | undefined
watch(id, (v) => {
  clearInterval(timer)
  if (!v) return
  readCard(v) // a card on the page may hold it already, up to its poll old
  load()
  timer = setInterval(() => { if (!document.hidden) { readCard(v); load() } }, 10_000)
}, { immediate: true })
watch(taskSheetTick, () => { if (id.value) load() })
watchTaskAgents()
onBeforeUnmount(() => clearInterval(timer))

// By any key its project had, archived ones too.
const whole = useArchivedCard(() => id.value, () => true)
// Until it is read, the sheet opens at once on its title, id and badge (cardHead).
const card = computed(() => whole.value ?? (id.value ? cardHead(id.value, data.value?.cards) : null))
const pane = computed(() => (card.value?.terminal ? herdrState.value?.panes.find(p => p.coreAddress === card.value!.terminal) : undefined))
// The project's working branch, for the sheet's branch line.
const projectBase = computed(() => data.value?.projects.find(p => p.key === card.value?.project)?.base)
const waits = computed(() => (card.value?.phase === 'todo' ? waitsFor(card.value, data.value?.cards ?? []) : []))
</script>

<template>
  <TaskSheet v-if="card" :key="card.id" :card="card" :loading="!whole" :pane="pane" :waits-for="waits" :project-base="projectBase" :cards="data?.cards" @closed="closeTaskSheet" @changed="taskChanged" />
</template>
