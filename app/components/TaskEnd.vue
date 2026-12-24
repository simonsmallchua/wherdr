<script setup lang="ts">
// Stop or Mark done asks once more, in place (the task's sheet, Tasks to review):
// what it does, then Stop's reason, or the tasks that go once this one is done.
import type { Card, Waiter } from '#shared/pm/board'
import type { TaskEnding } from '~/utils/pmStop'

// cards: the board's, whole or summary (the tasks that may wait on this one).
const props = defineProps<{ card: Card, how: TaskEnding, busy: boolean, cards?: Waiter[] }>()
const emit = defineEmits<{ stop: [why: string], done: [], cancel: [] }>()
const why = ref('')
const waiting = computed(() => (props.how === 'done' ? markDoneWaiting(props.card.id, props.cards ?? []) : ''))
// Under a long task in Tasks to review: brought into view.
const root = ref<HTMLElement>()
onMounted(() => root.value?.scrollIntoView?.({ block: 'nearest' }))
</script>

<template>
  <form v-if="how === 'stop'" ref="root" class="task-end stop" data-testid="task-stop-confirm" @submit.prevent="emit('stop', why)">
    <p>{{ tl('Stop this task? Its agent ends; the worktree, branch and work stay, and nothing is merged.', 'Arrêter cette tâche ? Son agent s’arrête ; le worktree, la branche et le travail restent, rien n’est fusionné.') }}</p>
    <UInput v-model="why" size="xl" maxlength="300" :placeholder="tl('Why (optional)', 'Pourquoi (facultatif)')" data-testid="task-stop-why" />
    <div class="task-end-actions">
      <UButton type="submit" color="error" size="xl" :loading="busy" data-testid="task-stop-yes">{{ tl('Stop the task', 'Arrêter la tâche') }}</UButton>
      <UButton color="neutral" variant="outline" size="xl" :disabled="busy" @click="emit('cancel')">{{ t('Cancel') }}</UButton>
    </div>
  </form>
  <div v-else ref="root" class="task-end" data-testid="task-done-confirm">
    <p>{{ tl('Mark this task done? Nothing is merged or landed and no step runs; it moves to Done as it stands.') }}</p>
    <p v-if="waiting" data-testid="task-done-waiting">{{ waiting }}</p>
    <div class="task-end-actions">
      <UButton color="primary" size="xl" :loading="busy" data-testid="task-done-yes" @click="emit('done')">{{ tl('Mark done') }}</UButton>
      <UButton color="neutral" variant="outline" size="xl" :disabled="busy" @click="emit('cancel')">{{ t('Cancel') }}</UButton>
    </div>
  </div>
</template>

<style scoped>
.task-end { display: grid; gap: 8px; padding: 10px 12px; border: 1px solid var(--danger); }
.task-end p { margin: 0; }
.task-end-actions { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; }
@media (max-width: 699px) { .task-end-actions > * { flex: 1 1 auto; justify-content: center; } }
</style>
