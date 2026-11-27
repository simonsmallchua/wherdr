<script setup lang="ts">
import type { Pane } from '#shared/types'

defineProps<{ pane: Pane }>()
</script>

<template>
  <span v-if="pane.agentRole || pane.model?.label" class="session-metadata">
    <span v-if="pane.agentRole" class="session-metadata-item" :title="`${t('Agent role')}: ${pane.agentRole}`">{{ t('Agent role') }}: {{ pane.agentRole }}</span>
    <span v-if="pane.model?.label" class="session-metadata-item" :title="`${t('Model')}: ${pane.model.label}`">{{ t('Model') }}: {{ pane.model.label }}</span>
  </span>
</template>

<style scoped>
.session-metadata { display: inline-flex; min-width: 0; gap: 8px; overflow: hidden; color: var(--text-3); font: 400 11px/1.2 var(--mono); white-space: nowrap; }
.session-metadata-item { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
</style>
