<script setup lang="ts">
// Copy and Reply under a message another agent sent (ChatView.vue), as under the agent's own.
defineProps<{ reply: boolean }>()
defineEmits<{ copy: [], reply: [] }>()
</script>

<template>
  <div class="msg-actions">
    <UTooltip :text="tl('Copy message', 'Copier le message')" :disabled="!desk">
      <UButton icon="i-lucide-copy" color="neutral" variant="ghost" size="xs" class="turn-copy" :aria-label="tl('Copy message', 'Copier le message')" @click="$emit('copy')" />
    </UTooltip>
    <button v-if="reply" type="button" class="msg-reply" @click="$emit('reply')">
      <UIcon name="i-lucide-reply" /><span>{{ t('Reply') }}</span>
    </button>
  </div>
</template>
