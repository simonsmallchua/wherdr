<script setup lang="ts">
// "Connecting…" (Home says it in its header) over the view's top right corner (nothing moves), only once it lasts.
const shown = useDelayedFlag(connecting, CONNECTING_TAG_MS)
</script>

<template>
  <span v-if="shown" class="cached-tag chat-cached" role="status" data-testid="connecting">{{ t('Connecting…') }}</span>
</template>
