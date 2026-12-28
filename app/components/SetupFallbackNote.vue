<script setup lang="ts">
import type { SetupFallbackReason } from '#shared/pm/setupFallback'

defineProps<{ reason: SetupFallbackReason }>()
const notes: Record<SetupFallbackReason, string> = {
  'branch-lockfile': 'Setup ran instead of sharing: this branch changed the lockfile',
  'old-base': 'Setup ran instead of sharing: this task starts from an older base with a different lockfile',
  'start-lockfile': 'Setup ran instead of sharing: this task starts from a commit whose lockfile differs from the base branch',
  'setup-lockfile': 'Setup ran instead of sharing: the setup command changes the lockfile',
  lockfile: 'Setup ran instead of sharing: lockfile missing or different',
  missing: 'Setup ran instead of sharing: no shared install available',
  stale: 'Setup ran instead of sharing: the install in the project folder is older than its lockfile',
  unshareable: 'Setup ran instead of sharing: a folder to share cannot be reused safely',
  space: 'Setup ran instead of sharing: not enough free disk space to keep a shared install',
  time: 'Setup ran instead of sharing: no time left to keep a shared install',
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
