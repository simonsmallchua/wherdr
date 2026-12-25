<script setup lang="ts">
// "Move to…" asks in place (the task's sheet): the machine, what the move does,
// then Move. The server answers once the target is checked: a refusal stays said
// here, the form open. When its conversation turns out not to go across, the form
// says so, and only a second Move accepts a new agent.
import type { BoardMachine, Card } from '#shared/pm/board'

const props = defineProps<{ card: Card }>()
const emit = defineEmits<{ moved: [], cancel: [] }>()
const machines = computed(() => props.card.move?.to ?? [])
const chosen = ref<string>()
// The one picked, while it is online: never another in its place. None picked yet: the only possible one.
const target = computed(() => {
  const up = machines.value.filter(m => m.online)
  return chosen.value === undefined ? (up.length === 1 ? up[0] : undefined) : up.find(m => m.key === chosen.value)
})
const stays = ref(false) // the server found that its conversation cannot go across
const fresh = computed(() => stays.value || !!props.card.move?.fresh)
const checking = ref('') // the machine being checked, named
const error = ref('')
async function move() {
  const to = target.value
  if (!to || checking.value) return
  chosen.value = to.key
  checking.value = to.label
  error.value = ''
  try {
    await moveTask(props.card.id, to.key, !fresh.value)
    emit('moved')
  }
  catch (e) {
    error.value = (e as Error).message
    if ((e as { code?: string }).code === 'conversation_stays') stays.value = true
  }
  finally { checking.value = '' }
}
// A refusal just said below: its reason is not repeated on the machine.
const noteOf = (m: BoardMachine) => (m.online && m.unready && error.value.includes(m.unready) ? tl('Not ready') : machineNote(m, tl('Checked before the task moves')))
const root = ref<HTMLElement>()
onMounted(() => root.value?.scrollIntoView?.({ block: 'nearest' }))
</script>

<template>
  <form ref="root" class="task-move" data-testid="task-move-confirm" @submit.prevent="move">
    <p class="mono-label">{{ tl(`Move from ${card.move?.from} to`) }}</p>
    <div class="task-move-machines" role="group">
      <UButton v-for="m in machines" :key="m.key" :color="target?.key === m.key ? 'primary' : 'neutral'" :variant="target?.key === m.key ? 'solid' : 'outline'" size="xl" :disabled="!m.online || !!checking" :aria-pressed="target?.key === m.key" :data-machine="m.key" @click="chosen = m.key">
        <span class="task-move-machine"><span>{{ m.label }}</span><small>{{ noteOf(m) }}</small></span>
      </UButton>
    </div>
    <p>{{ tl('The agent stops, its uncommitted work is committed and pushed, and the task goes on there.') }}</p>
    <p v-if="card.stopped" data-testid="task-move-restarts">{{ tl('This task is stopped: moving it starts it again on the new machine.') }}</p>
    <p v-if="!fresh" data-testid="task-move-talk">{{ tl('Its conversation goes with it: checked first, and you are asked if it cannot.') }}</p>
    <p v-else class="task-move-warning" data-testid="task-move-warning"><strong>{{ tl('The conversation does not go across: the new agent reads a handover note instead.') }}</strong></p>
    <p>{{ tl('Files git ignores (.env…) stay behind. If a step fails, the task goes on here, in its conversation.') }}</p>
    <p v-if="error" class="error" role="alert" data-testid="task-move-error">{{ error }}</p>
    <p v-if="checking" class="muted" role="status" data-testid="task-move-checking">{{ tl(`Checking ${checking}…`) }}</p>
    <div class="task-move-actions">
      <UButton type="submit" color="primary" size="xl" :loading="!!checking" :disabled="!target || !!card.move?.refused" data-testid="task-move-yes">{{ tl('Move') }}</UButton>
      <UButton color="neutral" variant="outline" size="xl" :disabled="!!checking" @click="emit('cancel')">{{ t('Cancel') }}</UButton>
    </div>
  </form>
</template>

<style scoped>
.task-move { display: grid; gap: 8px; min-width: 0; padding: 10px 12px; border: 1px solid var(--line); }
.task-move p { margin: 0; overflow-wrap: anywhere; }
.task-move-machines { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.task-move-machine { display: grid; gap: 2px; min-width: 0; text-align: left; overflow-wrap: anywhere; }
.task-move-warning { padding-left: 10px; border-left: 2px solid var(--working); }
.task-move-actions { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; }
@media (max-width: 699px) { .task-move-actions > * { flex: 1 1 auto; justify-content: center; } }
</style>
