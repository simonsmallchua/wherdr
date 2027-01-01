<script setup lang="ts">
// Settings › About › Performance tracking: one choice per wherdr install, off by
// default (server/utils/perf.ts). A saved DSN or endpoint and key stay on the
// wherdr machine; only their masked form comes back.
import type { PerfChange, PerfDest, PerfStatus, PerfTest } from '#shared/perf'
import type { SettingsChoiceItem } from '~/components/SettingsChoice.vue'

type Remote = 'sentry' | 'other'

const status = ref<PerfStatus | null>(null)
const loadError = ref('')
// A destination picked but not saved yet: it has no address.
const pending = ref<Remote | null>(null)
const replacing = ref(false)
const busy = ref(false)
const testing = ref(false)
const error = ref('')
const testResult = ref<PerfTest | null>(null)
const dsn = ref('')
const endpoint = ref('')
const key = ref('')
const header = ref('')

const items: SettingsChoiceItem<PerfDest>[] = [
  { value: 'off', label: t('Off'), icon: 'i-lucide-circle-off', description: tl('Nothing is measured or kept. Default.') },
  { value: 'local', label: tl('Local log'), icon: 'i-lucide-file-text', description: tl('Kept in files on the wherdr machine. Nothing is sent.') },
  { value: 'sentry', label: tl('Sentry'), icon: 'i-lucide-send', description: tl('Sent to your own Sentry project. Errors appear there under Traces, not as Issues.') },
  { value: 'other', label: tl('Other'), icon: 'i-lucide-radio-tower', description: tl('Sent to any OpenTelemetry (OTLP/HTTP) endpoint.') },
]
const inUse = computed(() => items.find(i => i.value === status.value?.dest)?.label ?? '')
const shown = computed<PerfDest>(() => pending.value ?? status.value?.dest ?? 'off')
const remote = computed<Remote | null>(() => shown.value === 'sentry' || shown.value === 'other' ? shown.value : null)
const showForm = computed(() => Boolean(remote.value && (!status.value?.[remote.value] || replacing.value)))
const example = computed(() => remote.value ? status.value?.example.remote : status.value?.example.local)
const lastTime = computed(() => status.value?.last ? new Date(status.value.last.at).toLocaleString(language) : '')

function apply(next: PerfStatus) {
  status.value = next
  setPerf(next.choice)
}

function resetForm() {
  replacing.value = false
  dsn.value = endpoint.value = key.value = header.value = ''
}

async function load() {
  loadError.value = ''
  try { apply(await api<PerfStatus>('/api/perf')) }
  catch (e) { loadError.value = (e as Error).message }
}
onMounted(load)

async function change(request: () => Promise<PerfStatus>) {
  busy.value = true
  error.value = ''
  testResult.value = null
  try {
    apply(await request())
    pending.value = null
    resetForm()
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

const save = (body: PerfChange) => change(() => api<PerfStatus>('/api/perf', body))

function pick(dest: PerfDest | undefined) {
  if (!dest || !status.value || dest === shown.value) return
  resetForm()
  error.value = ''
  testResult.value = null
  if (dest === status.value.dest) pending.value = null
  else if ((dest === 'sentry' || dest === 'other') && !status.value[dest]) pending.value = dest
  else {
    pending.value = null
    save({ dest })
  }
}

const canSave = computed(() => Boolean((remote.value === 'sentry' ? dsn.value : endpoint.value).trim()))

function submit() {
  if (!canSave.value || busy.value) return
  save(remote.value === 'sentry'
    ? { dest: 'sentry', dsn: dsn.value.trim() }
    : { dest: 'other', endpoint: endpoint.value.trim(), key: key.value.trim() || undefined, header: header.value.trim() || undefined })
}

function cancel() {
  resetForm()
  error.value = ''
}

const remove = (of: Remote) => change(async () => {
  const r = await fetch(`/api/perf?of=${of}`, { method: 'DELETE' })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(t(data.error || `HTTP ${r.status}`))
  return data as PerfStatus
})

async function test() {
  testing.value = true
  error.value = ''
  testResult.value = null
  try {
    testResult.value = await api<PerfTest>('/api/perf/test', {})
    apply(await api<PerfStatus>('/api/perf'))
  } catch (e) { error.value = (e as Error).message }
  finally { testing.value = false }
}
</script>

<template>
  <div class="settings-group perf" data-ui-target="about.performance" data-testid="perf-settings">
    <h3>{{ tl('Performance tracking') }}</h3>
    <SettingsSkeleton v-if="!status" :error="loadError" @retry="load" />
    <template v-else>
      <p class="muted settings-lead">{{ tl('Records how fast wherdr is, never what you or your agents write. One setting for this wherdr: it applies to every device using it.') }}</p>
      <SettingsChoice :model-value="shown" :items="items" :label="tl('Performance tracking')" :disabled="busy" @update:model-value="pick" />
      <p v-if="pending" class="perf-note" data-testid="perf-pending">{{ tl(`Nothing is sent there before you save. In use meanwhile: ${inUse}.`) }}</p>

      <p v-if="shown === 'local'" class="perf-note" data-testid="perf-local">
        {{ tl('Written to') }} <code>{{ status.logDir }}</code>{{ tl(`, on the wherdr machine only. Kept ${status.logDays} days and ${status.logMb} MB at most.`) }}
      </p>

      <form v-if="remote === 'sentry' && showForm" class="perf-form" @submit.prevent="submit">
        <label class="perf-field">
          <span>{{ tl('DSN') }}</span>
          <UInput v-model="dsn" type="password" size="lg" class="mono perf-input" autocomplete="off" autocapitalize="none" autocorrect="off" :spellcheck="false" maxlength="512" data-testid="perf-dsn" />
        </label>
        <div class="perf-actions">
          <UButton type="submit" color="primary" size="lg" class="perf-button" :label="tl('Save')" :loading="busy" :disabled="!canSave" />
          <UButton v-if="replacing" color="neutral" variant="ghost" size="lg" class="perf-button" :label="t('Cancel')" @click="cancel" />
        </div>
      </form>
      <form v-else-if="remote === 'other' && showForm" class="perf-form" @submit.prevent="submit">
        <label class="perf-field">
          <span>{{ tl('Endpoint') }}</span>
          <UInput v-model="endpoint" size="lg" class="mono perf-input" :placeholder="tl('https://…')" autocomplete="off" autocapitalize="none" autocorrect="off" :spellcheck="false" inputmode="url" maxlength="2048" data-testid="perf-endpoint" />
          <small class="muted">{{ tl("'/v1/traces' is added when missing.") }}</small>
        </label>
        <label class="perf-field">
          <span>{{ tl('Key (optional)') }}</span>
          <UInput v-model="key" type="password" size="lg" class="mono perf-input" autocomplete="off" autocapitalize="none" autocorrect="off" :spellcheck="false" maxlength="2048" data-testid="perf-key" />
        </label>
        <label class="perf-field">
          <span>{{ tl('Header name (optional)') }}</span>
          <UInput v-model="header" size="lg" class="mono perf-input" :placeholder="tl('Authorization')" autocomplete="off" autocapitalize="none" autocorrect="off" :spellcheck="false" maxlength="128" data-testid="perf-header" />
        </label>
        <div class="perf-actions">
          <UButton type="submit" color="primary" size="lg" class="perf-button" :label="tl('Save')" :loading="busy" :disabled="!canSave" />
          <UButton v-if="replacing" color="neutral" variant="ghost" size="lg" class="perf-button" :label="t('Cancel')" @click="cancel" />
        </div>
      </form>
      <div v-else-if="remote" class="perf-saved" data-testid="perf-saved">
        <p v-if="remote === 'sentry' && status.sentry">
          <code>{{ status.sentry.host }}</code> · {{ tl(`project ${status.sentry.project}`) }} · <code>••••••••{{ status.sentry.last4 }}</code>
        </p>
        <p v-else-if="remote === 'other' && status.other">
          <code>{{ status.other.origin }}</code>
          <template v-if="status.other.header"> · <code>{{ status.other.header }}</code> · <code>••••••••{{ status.other.last4 }}</code></template>
        </p>
        <div class="perf-actions">
          <UButton color="neutral" variant="outline" size="lg" class="perf-button" :label="tl('Replace')" :disabled="busy" @click="replacing = true" />
          <UButton color="error" variant="outline" size="lg" class="perf-button" :label="tl('Remove')" :loading="busy" @click="remove(remote)" />
        </div>
      </div>

      <p v-if="error" class="form-error" role="alert">{{ error }}</p>

      <template v-if="status.dest !== 'off' && !pending">
        <div class="perf-actions perf-test">
          <UButton color="neutral" variant="outline" size="lg" icon="i-lucide-activity" class="perf-button" :label="tl('Send a test event')" :loading="testing" :disabled="busy" data-testid="perf-test" @click="test" />
        </div>
        <template v-if="testResult">
          <p class="perf-note" :class="{ 'perf-failed': !testResult.ok }" role="status">{{ testResult.ok ? tl('Test event delivered.') : t(testResult.error || 'The test event was not delivered.') }}</p>
          <pre v-if="testResult.sent" class="perf-pre" data-testid="perf-sent">{{ testResult.sent }}</pre>
        </template>
        <p v-if="status.last || status.dropped > 0" class="perf-note muted" data-testid="perf-delivery">
          <template v-if="status.last">{{ status.last.ok ? tl(`Last delivery: ${lastTime}.`) : tl(`Last delivery failed (${lastTime}):`) }} <template v-if="!status.last.ok && status.last.error">{{ t(status.last.error) }}</template></template>
          <template v-if="status.dropped > 0"> {{ tl(`Measures dropped: ${status.dropped}.`) }}</template>
        </p>
      </template>

      <details class="perf-recorded">
        <summary>{{ tl('What is recorded') }}</summary>
        <p>{{ tl('Recorded:') }}</p>
        <ul>
          <li>{{ tl('Page load, the time to show a conversation, and the time for a sent reply to appear and to be confirmed.') }}</li>
          <li>{{ tl('The time to reconnect: from the page coming back, or losing the connection, until it is up to date again.') }}</li>
          <li>{{ tl('For each server request: its route pattern, duration, status and size.') }}</li>
          <li>{{ tl('For each request the page makes: its time split into server time and network time, with the route pattern, method and status only.') }}</li>
          <li>{{ tl('Server stalls, memory and CPU.') }}</li>
          <li>{{ tl('The wherdr version and patch count, and whether the device is a phone or a desktop.') }}</li>
          <li>{{ tl('The type of an error and its place in wherdr’s code.') }}</li>
        </ul>
        <p>{{ tl('Never recorded:') }}</p>
        <ul>
          <li>{{ tl('Messages, prompts, answers, task titles or content, reports.') }}</li>
          <li>{{ tl('File names or paths, project or machine names, terminal output.') }}</li>
          <li>{{ tl('Full addresses, query strings, request or response bodies, headers, cookies, keys.') }}</li>
          <li>{{ tl('User names, e-mail or IP addresses, screen recordings.') }}</li>
        </ul>
        <p>{{ tl('Sentry or another endpoint sees the IP address of the connection, as with any request. In Sentry, errors show as spans, not Issues. Each request is a span, so a busy wherdr uses your Sentry span quota.') }}</p>
        <p>{{ tl('Example of what is kept or sent:') }}</p>
        <pre class="perf-pre" data-testid="perf-example">{{ example }}</pre>
      </details>
    </template>
  </div>
</template>

<style scoped>
.perf > .settings-lead { margin-bottom: 12px; }
.perf-note { margin: 10px 2px 0; font-size: 13.5px; line-height: 1.45; overflow-wrap: anywhere; }
.perf-failed { color: var(--rose); }
.perf-form, .perf-saved { display: grid; gap: 12px; margin-top: 12px; padding: 13px 16px; background: var(--bg-2); border: 1px solid var(--line); min-width: 0; }
.perf-saved p { margin: 0; overflow-wrap: anywhere; }
.perf-field { display: grid; gap: 6px; min-width: 0; }
.perf-field > span { font: 500 11px/1.4 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
.perf-input { width: 100%; }
.perf-input :deep(input) { min-height: 44px; }
.perf-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.perf-test { margin-top: 12px; }
.perf-button { min-height: 44px; }
.perf-pre { margin: 8px 0 0; padding: 12px; background: var(--bg-2); border: 1px solid var(--line); font: 12px/1.5 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
.perf-recorded { margin-top: 12px; font-size: 13.5px; line-height: 1.45; }
.perf-recorded summary { min-height: 44px; display: flex; align-items: center; gap: 8px; cursor: pointer; }
.perf-recorded summary::before { content: '+'; font-family: var(--mono); color: var(--muted); }
.perf-recorded[open] summary::before { content: '−'; }
.perf-recorded p { margin: 10px 2px 4px; }
.perf-recorded ul { margin: 0; padding-left: 20px; list-style: square; }
</style>
