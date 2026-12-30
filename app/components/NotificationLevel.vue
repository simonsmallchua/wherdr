<script setup lang="ts">
import { NOTIFICATION_EVENTS, NOTIFICATION_LEVELS, chooseLevel, type NotificationChoice, type NotificationEvent, type NotificationLevel } from '#shared/notificationRules'
import { ApiError } from '~/composables/useHerdr'
// Exceptions supply their own types and never show example actions.
const { muted, level, custom, examples, types = NOTIFICATION_EVENTS } = defineProps<{
  level: NotificationLevel, custom: NotificationEvent[], label: string, muted?: boolean, types?: readonly NotificationEvent[], examples?: boolean
}>()
const emit = defineEmits<{ change: [choice: NotificationChoice] }>()
const current = computed(() => muted ? 'none' : level)
const items = computed(() => NOTIFICATION_LEVELS.map(l => ({ label: levelLabel(l), value: l, icon: levelIcons[l],
  description: l === 'none' ? t('No push is sent.') : l === 'all' ? t('Every type sends a push.')
    : types.some(e => custom.includes(e)) ? t('Only the types switched on below send a push.') : t('Every type below is off: no push is sent.') })))
function pick(value: NotificationLevel | undefined) { if (value) emit('change', chooseLevel(value, custom)) }
function toggle(event: NotificationEvent, on: boolean) {
  emit('change', chooseLevel('custom', NOTIFICATION_EVENTS.filter(e => e === event ? on : custom.includes(e))))
}

const examplesOpen = ref(false)
const typesId = useId()
const rows = computed(() => types.map(event => {
  const [name, description] = eventText(event)
  return { event, name, description }
}))
const sending = ref(false)
const results = ref<Partial<Record<NotificationEvent, string>>>({})

async function sendExample(event: NotificationEvent) {
  if (sending.value) return
  sending.value = true
  results.value[event] = tl('Sending example…', 'Envoi de l’exemple…')
  try {
    const { sent, failed } = await api<{ sent: number, failed: number }>('/api/push/example', { type: event }, undefined, true)
    const sentTo = sent === 1 ? tl('Sent to 1 device.', 'Envoyé à 1 appareil.') : sent ? tl(`Sent to ${sent} devices.`, `Envoyé à ${sent} appareils.`) : ''
    const failedOn = failed === 1 ? tl('Failed on 1 device.', 'Échec sur 1 appareil.') : failed ? tl(`Failed on ${failed} devices.`, `Échec sur ${failed} appareils.`) : ''
    results.value[event] = sentTo && failedOn ? `${sentTo} ${failedOn}` : sentTo || failedOn || tl('No subscribed devices available.', 'Aucun appareil abonné disponible.')
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0
    results.value[event] = status === 429 ? tl('Too many examples. Wait a moment and try again.', 'Trop d’exemples envoyés. Attendez un instant puis réessayez.')
      : status === 401 ? tl('A signed-in session is required to send examples.', 'Connectez-vous pour envoyer des exemples.')
        : tl('Could not send the example.', 'L’exemple n’a pas pu être envoyé.')
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <div class="notification-level">
    <SettingsChoice :model-value="current" :items="items" :label="label" data-testid="notification-level" @update:model-value="pick" />
    <UButton v-if="examples && current !== 'custom'" type="button" color="neutral" variant="ghost" size="sm"
      class="mono-btn notification-example-button" :icon="examplesOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
      :aria-expanded="examplesOpen" :aria-controls="typesId" @click="examplesOpen = !examplesOpen">
      {{ examplesOpen ? tl('Hide notification examples', 'Masquer les exemples de notification') : tl('Show notification examples', 'Afficher les exemples de notification') }}
    </UButton>
    <div v-if="current === 'custom' || examples" v-show="current === 'custom' || examplesOpen" :id="typesId">
      <p v-if="examples" class="muted notification-example-hint">{{ tl('Examples go to all subscribed devices, even for types switched off here.', 'Les exemples sont envoyés à tous les appareils abonnés, même pour les types désactivés ici.') }}</p>
      <div v-for="{ event, name, description } in rows" :key="event" class="notification-type" :data-testid="`notification-type-${event}`">
        <component :is="current === 'custom' ? 'label' : 'div'" class="settings-toggle notification-type-label">
          <span><b>{{ name }}</b><small>{{ description }}</small></span>
          <USwitch v-if="current === 'custom'" :model-value="custom.includes(event)" size="xl" @update:model-value="on => toggle(event, on)" />
        </component>
        <div v-if="examples" class="notification-example">
          <UButton type="button" color="neutral" variant="ghost" size="sm" class="mono-btn notification-example-button"
            :aria-label="tl(`Send example: ${name}`, `Envoyer un exemple : ${name}`)" :aria-disabled="sending" @click="sendExample(event)">
            {{ tl('Send example', 'Envoyer un exemple') }}
          </UButton>
          <span class="muted notification-example-result" role="status" aria-live="polite" aria-atomic="true">{{ results[event] }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.notification-level { display:flex; flex-direction:column; gap:6px; min-width:0; }
.notification-type + .notification-type .notification-type-label { border-top:0; }
.notification-type-label > span { min-width:0; overflow-wrap:anywhere; }
div.notification-type-label { cursor:default; }
.notification-type:has(.notification-example) .notification-type-label { border-bottom:0; padding-bottom:0; }
.notification-example {
  display:flex; align-items:center; flex-wrap:wrap; gap:0 8px; padding:0 16px;
  background:var(--bg-2); border:1px solid var(--line); border-top:0;
}
.notification-example-button { align-self:flex-start; min-width:44px; min-height:44px; max-width:100%; line-height:1.3; text-align:left; }
.notification-example-button[aria-disabled="true"] { opacity:.6; cursor:default; }
.notification-example-hint { font-size:12px; margin:0 0 8px; }
.notification-example-result { font-size:12px; min-width:0; overflow-wrap:anywhere; }
.notification-example-result:not(:empty) { padding-block:5px; }
</style>
