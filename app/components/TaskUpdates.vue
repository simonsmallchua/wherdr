<script setup lang="ts">
import type { Card } from '#shared/pm/board'
import { useTrayView } from '~/utils/notificationTray'

const props = defineProps<{ card: Card }>()
const stall = ref<HTMLElement>()
const plan = ref<HTMLElement>()
useTrayView(stall, () => props.card.stallView ? { kind: 'stall', key: props.card.id, occurrence: props.card.stallView } : undefined)
useTrayView(plan, () => props.card.planUpdate ? { kind: 'plan', key: props.card.id, occurrence: String(props.card.planUpdate.at) } : undefined)
</script>

<template>
  <p v-if="card.stall" ref="stall" class="task-update" data-testid="task-stall-update">
    <strong>{{ tl('Stalled') }}:</strong> {{ t(card.stall.reason) }}
  </p>
  <p v-if="card.planUpdate" ref="plan" class="task-update" data-testid="task-plan-update">
    <strong>{{ tl('Plan lines not ticked') }}.</strong> {{ card.planUpdate.skipped || tl('No matching plan lines were ticked.') }}
  </p>
</template>

<style scoped>
.task-update { margin: 0; color: var(--text-2); overflow-wrap: anywhere; font-size: 13px; }
</style>
