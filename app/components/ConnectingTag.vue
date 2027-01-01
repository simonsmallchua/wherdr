<script setup lang="ts">
const props = defineProps<{
  view?: 'conversation' | 'board'
  kept?: boolean
  refreshing?: boolean
  loading?: boolean
  stale?: boolean
  offline?: boolean
}>()
const { shown, recovered } = useConnectionNotice(computed(() => !!(props.refreshing || props.stale)))
const loadingShown = useDelayedFlag(computed(() => !!props.loading), 300, 0)
const label = computed(() => {
  if (netDown.value || props.offline) return ''
  if (shown.value) {
    if (connecting.value || reconnecting.value) {
      if (props.kept) return props.view === 'board'
        ? t('Reconnecting… · Showing older cards') : t('Reconnecting… · Showing older messages')
      return reconnecting.value ? t('Reconnecting…') : t('Connecting…')
    }
    if (props.stale) return t('Conversation not up to date — reconnecting…')
    return props.view === 'board' ? t('Updating board…') : t('Updating conversation…')
  }
  if (loadingShown.value && !connecting.value && !reconnecting.value) return t('Loading conversation…')
  return recovered.value && props.view ? t('Up to date') : ''
})
</script>

<template>
  <span v-if="label" class="cached-tag connection-notice" :class="{ 'chat-cached': !view, current: recovered }" role="status" :data-testid="recovered ? 'up-to-date' : 'connecting'">{{ label }}</span>
</template>

<style scoped>
.connection-notice { flex: none; padding: 8px 12px; color: var(--text); background: var(--surface); border-bottom: 1px solid var(--line); font-size: 11px; line-height: 1.4; letter-spacing: .04em; white-space: normal; overflow-wrap: anywhere; }
.connection-notice::before { flex: none; background: var(--blocked); }
.connection-notice.current::before { background: var(--done); }
</style>
