<script setup lang="ts">
// The agent's live line under the conversation ("✻ Orbiting…", omp's step,
// "Waiting for your reply", "1 shell running in the background"). It reads the line itself through `get`, so a new
// verb on each push re-renders this line and not every message above it.
import type { BackgroundJob } from '#shared/types'

// `background`: Claude's own count of its jobs ("1 shell"), when `jobs` is set.
type ChatStatus = { typing: boolean, text: string, verb?: boolean, omp?: boolean, since?: number | null, error?: boolean, calm?: boolean, jobs?: boolean, background?: string, wake?: boolean }
const props = defineProps<{ get: () => ChatStatus | null, paneId?: string }>()
// `jobs`: the line opens the background jobs' sheet (BackgroundJobsSheet.vue).
// `wake`: the Wake button of a sleeping agent.
const emit = defineEmits<{ jobs: [], wake: [] }>()
const status = computed(() => props.get())

// Exactly one job: the line names it (a shell by its description, an agent or a monitor by
// its own). Read when Claude's count changes, then every NAME_MS while it stays at one: a job
// can end and another start under the same count ("1 shell"). Several, or a shell without one: the count.
const NAME_MS = 10_000
const name = ref('')
const one = computed(() => (status.value?.jobs && /^1 /.test(status.value.background || '') ? status.value.background! : ''))
const nameOf = (j: BackgroundJob) => j.title || (j.kind === 'shell' ? '' : j.command)
let asked = 0
let timer: ReturnType<typeof setTimeout> | null = null
async function ask(pane: string) {
  const mine = ++asked
  try {
    const { jobs } = await api<{ jobs: BackgroundJob[] }>(`/api/jobs?pane=${encodeURIComponent(pane)}`)
    if (mine === asked) name.value = jobs.length === 1 ? nameOf(jobs[0]!) : ''
  } catch { if (mine === asked) name.value = '' }
  if (mine === asked) timer = setTimeout(() => ask(pane), NAME_MS)
}
function stop() {
  asked++
  if (timer) clearTimeout(timer)
  timer = null
}
watch([one, () => props.paneId], ([o, pane]) => {
  stop()
  name.value = ''
  if (o && pane) void ask(pane)
}, { immediate: true })
onBeforeUnmount(stop)
</script>

<template>
  <div v-if="status" class="chat-status" :class="{ typing: status.typing, waiting: !status.typing && !status.calm, calm: status.calm }">
    <!-- Claude's verb and omp's step have their own spinner: no extra state dot. -->
    <span v-if="status.verb" class="claude-verb-line"><ClaudeSpinner /><UChatShimmer :text="status.text" :duration="2.4" class="claude-verb" /></span>
    <span v-else-if="status.omp" class="omp-step-line"><OmpSpinner :since="status.since"><UChatShimmer :text="status.text" :duration="2.4" class="omp-step" /></OmpSpinner></span>
    <button v-else-if="status.jobs && name" type="button" class="chat-status-open" @click="emit('jobs')"><i class="status-dot" /><span class="chat-status-job"><span class="chat-status-name">{{ name }}</span> {{ t('running in the background') }}</span></button>
    <button v-else-if="status.jobs" type="button" class="chat-status-open" @click="emit('jobs')"><i class="status-dot" /><span>{{ status.text }}</span></button>
    <template v-else>
      <i class="status-dot" />
      <UChatShimmer v-if="status.typing" :text="status.text" :duration="2.4" />
      <span v-else>{{ status.text }}</span>
      <UButton v-if="status.wake" size="sm" color="neutral" variant="outline" class="mono-btn chat-status-wake" icon="i-lucide-sun" @click="emit('wake')">{{ t('Wake') }}</UButton>
    </template>
  </div>
</template>
