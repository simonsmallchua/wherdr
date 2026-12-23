<script setup lang="ts">
// A workspace's or a member's counts on the sidebar (CoordinatorsSection.vue):
// "2 working · 1 needs you", nothing when zero; only: one of the two. "n need you" is a
// link: `open` with the waiting tasks' ids (the row decides where it leads).
import type { WorkCounts } from '#shared/pm/coordinator'

import { liveCounts } from '#shared/pm/coordinator'

const props = defineProps<{ counts: WorkCounts, only?: 'working' | 'waiting' }>()
defineEmits<{ open: [ids: string[]] }>()
// A waiting task whose agent works counts as working until it is idle again.
const live = computed(() => {
  const { working, waiting } = liveCounts(props.counts, taskAgentWorking)
  return { working: props.only === 'waiting' ? 0 : working, waiting: props.only === 'working' ? [] : waiting }
})
</script>

<template>
  <small v-if="live.working || live.waiting.length" class="work-counts" data-testid="workspace-counts">
    <span v-if="live.working">{{ tl(`${live.working} working`) }}</span>
    <template v-if="live.working && live.waiting.length"> · </template>
    <button v-if="live.waiting.length" type="button" class="work-waiting" data-testid="workspace-waiting" @click.stop="$emit('open', live.waiting)">{{ tl(`${live.waiting.length} ${live.waiting.length === 1 ? 'needs' : 'need'} you`) }}</button>
  </small>
</template>

<style scoped>
.work-counts { color: var(--muted); font: 12px/1.4 var(--mono); white-space: nowrap; }
.work-waiting { position: relative; padding: 0; border: 0; background: none; color: var(--blocked); font: inherit; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
/* A 44 px high hit area around the short text. */
.work-waiting::after { content: ''; position: absolute; inset: -14px -6px; }
.work-waiting:hover { color: var(--text); }
.work-waiting:focus-visible { outline: 1px solid var(--mauve); outline-offset: 2px; }
</style>
