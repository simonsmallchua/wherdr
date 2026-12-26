<script setup lang="ts">
// The state of an environment recipe's last check, with what to do by hand while it is not gone.
import type { EnvCheck } from '#shared/pm/environment'

defineProps<{ check: EnvCheck & { dot: string, text: string } }>()
</script>

<template>
  <div class="env-check" role="status" data-testid="env-check-state">
    <span class="env-state"><span class="card-state" :class="check.dot" aria-hidden="true"><i /></span><small>{{ check.text }}</small></span>
    <small v-if="check.error" class="form-error">{{ t(check.error) }}</small>
    <small v-if="check.stuck" class="form-error">{{ t(check.stuck) }}</small>
    <small v-if="check.byHand">{{ tl('To remove it by hand, run there (busy: one of its scripts is still running):') }} <code>{{ check.byHand }}</code></small>
    <small v-if="check.sent" class="muted" data-testid="env-sent">{{ check.sent.length ? tl(`Your files sent into it: ${check.sent.join(', ')}.`) : tl('None of your files was sent into it.') }}</small>
    <small v-if="check.unlimited?.length" class="muted">{{ tl(`Not limited by this recipe: ${check.unlimited.join(', ')}.`) }}</small>
    <small v-if="check.strays?.length" class="muted">{{ tl(`Also there, unknown to this wherdr and left alone: ${check.strays.slice(0, 20).join(', ')}.`) }}</small>
  </div>
</template>

<style scoped>
.env-check { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; overflow-wrap: anywhere; }
.env-state { display: flex; align-items: center; gap: 6px; min-width: 0; }
</style>
