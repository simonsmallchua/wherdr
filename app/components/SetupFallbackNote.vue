<script setup lang="ts">
import type { SetupFallbackReason } from '#shared/pm/setupFallback'

defineProps<{ reason: SetupFallbackReason }>()
const notes: Record<SetupFallbackReason, string> = {
  'branch-lockfile': 'Setup ran instead of sharing: this branch changed the lockfile',
  'old-base': 'Setup ran instead of sharing: this task starts from an older base with a different lockfile',
  lockfile: 'Setup ran instead of sharing: lockfile missing or different',
  missing: 'Setup ran instead of sharing: no shared install available',
  copy: 'Setup ran instead of sharing: could not copy shared folders',
}
</script>

<template>
  <small class="setup-note" :class="{ muted: reason === 'branch-lockfile' }" data-testid="setup-fallback">{{ t(notes[reason]) }}</small>
</template>

<style scoped>
.setup-note { min-width: 0; overflow-wrap: anywhere; font-size: 12px; }
.setup-note:not(.muted) { color: var(--ui-warning); }
</style>
