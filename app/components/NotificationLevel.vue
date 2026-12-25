<script setup lang="ts">
// A level from the scale (Muted → All activity), a preset that sets the switches
// of each type: shown for the default, folded under "Customize" in an exception.
import { LEVEL_EVENTS, NOTIFICATION_EVENTS, NOTIFICATION_LEVELS, levelOf, type NotificationEvent, type NotificationLevel } from '#shared/notificationRules'
// types: the ones an exception can get.
const props = defineProps<{ events: NotificationEvent[], label: string, muted?: boolean, types?: readonly NotificationEvent[] }>()
const emit = defineEmits<{ change: [events: NotificationEvent[]] }>()
const level = computed(() => props.muted ? 'muted' : levelOf(props.events))
const icons: Record<NotificationLevel, string> = { 'muted': 'i-lucide-bell-off', 'needs-you': 'i-lucide-message-circle-question-mark', 'finished': 'i-lucide-bell', 'all': 'i-lucide-bell-ring' }
const items = computed(() => NOTIFICATION_LEVELS.map(l => ({ label: levelLabel(l), value: l, icon: icons[l] })))
function pick(value: NotificationLevel | undefined) { if (value) emit('change', [...LEVEL_EVENTS[value]]) }
function toggle(event: NotificationEvent, on: boolean) {
  emit('change', NOTIFICATION_EVENTS.filter(e => e === event ? on : !props.muted && props.events.includes(e)))
}
</script>

<template>
  <div class="notification-level">
    <SettingsChoice :model-value="level === 'custom' ? undefined : level" :items="items" :label="label" data-testid="notification-level" @update:model-value="pick" />
    <small class="notification-level-hint">{{ level === 'custom' ? t('Your own choice of the types below.') : levelHint(level) }}</small>
    <component :is="types ? 'details' : 'div'" class="notification-types" :open="types && level === 'custom' ? true : undefined">
      <summary v-if="types"><UIcon name="i-lucide-chevron-right" class="notification-chev" />{{ t('Customize') }}</summary>
      <label v-for="event in types ?? NOTIFICATION_EVENTS" :key="event" class="settings-toggle" :data-testid="`notification-type-${event}`">
        <span><b>{{ eventText(event)[0] }}</b><small>{{ eventText(event)[1] }}</small></span>
        <USwitch :model-value="!muted && events.includes(event)" size="xl" @update:model-value="on => toggle(event, on)" />
      </label>
    </component>
  </div>
</template>

<style scoped>
.notification-level { display:flex; flex-direction:column; gap:6px; min-width:0; }
.notification-level-hint { color:var(--muted); font-size:12px; }
.notification-types { margin-top:6px; }
.notification-types summary { cursor:pointer; min-height:36px; display:flex; align-items:center; gap:4px; color:var(--muted); font-size:13px; list-style:none; }
.notification-types summary::-webkit-details-marker { display:none; }
.notification-chev { transition:transform .15s; }
.notification-types[open] .notification-chev { transform:rotate(90deg); }
</style>
