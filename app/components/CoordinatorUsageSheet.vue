<script setup lang="ts">
// The memory and CPU use behind a coordinator's figures on Home (shared/pm/usageView.ts): the coordinator,
// then each of its tasks' agents, one line each; what runs on its own is listed apart, outside
// the total. Read on open and every 30 s while it shows on a visible page.
import type { UsageDetail, UsageLine } from '#shared/pm/usageView'
import { gb } from '#shared/pm/memory'
import { openTaskSheet } from '~/composables/useTaskSheet'
import { usageHistoryDaysSetting } from '~/composables/useCoordinators'

// past: opens on History (nothing runs to show now).
const props = defineProps<{ project: string, name: string, past?: boolean }>()
const open = defineModel<boolean>('open', { default: false })
const view = ref('now')
const views = [{ label: tl('Now'), value: 'now' }, { label: tl('History'), value: 'history' }]
watch([open, usageHistoryDaysSetting], ([visible, days]) => {
  if (!visible || !days) view.value = 'now'
})
watch(open, (v) => { if (v && props.past && usageHistoryDaysSetting.value) view.value = 'history' }, { immediate: true })
const detail = ref<UsageDetail | null>(null)
const error = ref('')
let asked = 0
// Gone to another page from it (a task's sheet leads to its agent): closed.
const route = useRoute()
watch(() => route.path, () => { open.value = false })

async function load() {
  const mine = ++asked
  try {
    const got = await api<UsageDetail>(`/api/pm/usage?project=${encodeURIComponent(props.project)}`, undefined, AbortSignal.timeout(8000))
    if (mine !== asked) return
    detail.value = got
    error.value = ''
  } catch (e) { if (mine === asked) error.value = (e as Error).message }
}
function retry() {
  error.value = ''
  void load()
}
let timer: ReturnType<typeof setInterval> | undefined
watch([open, () => props.project, view], ([v]) => {
  clearInterval(timer)
  asked++
  if (!v || view.value !== 'now') return
  detail.value = null
  error.value = ''
  void load()
  timer = setInterval(() => { if (pageVisible.value) void load() }, 30_000)
}, { immediate: true })
watch(pageVisible, (v) => { if (v && open.value && view.value === 'now') void load() })
onBeforeUnmount(() => clearInterval(timer))

// The coordinator's own line first, then the lines of each task together.
const groups = computed(() => {
  const by = new Map<string, UsageLine[]>()
  for (const l of detail.value?.lines ?? []) by.set(l.task ?? '', [...by.get(l.task ?? '') ?? [], l])
  return [...by].sort(([a], [b]) => Number(!!a) - Number(!!b))
})
const badge = (id: string) => {
  const i = id.lastIndexOf('-')
  const project = projectBadgeOf(id.slice(0, i))
  return { text: `${project?.label ?? id.slice(0, i)}${id.slice(i)}`, color: project?.color }
}
const who = (l: UsageLine) => !l.task ? tl('Coordinator') : l.role === 'worker' ? tl('Worker') : l.role === 'reviewer' ? tl('Reviewer') : tl('Left running')
const seenAt = (at: number) => new Date(at).toDateString() === new Date().toDateString()
  ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  : new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const offline = (l: UsageLine) => (l.seen ? tl(`Offline, last seen ${seenAt(l.seen)}`) : tl('Offline'))
// The two columns of a line or of the total: a dash for what is not known, nothing offline.
const figures = (u: { mb?: number, cores?: number, offline?: unknown }) => u.offline === true
  ? ['', '']
  : [u.mb === undefined ? '–' : gb(u.mb), u.cores === undefined ? '–' : coresText(u.cores)]
</script>

<template>
  <AppSheet v-model:open="open" :title="tl(`${name} · Usage`)">
    <div class="usage" data-testid="usage-sheet">
      <SettingsChoice v-if="usageHistoryDaysSetting" v-model="view" class="usage-view" :label="tl('Usage')" :items="views" />
      <LazyUsageHistory v-if="view === 'history'" :key="project" :project="project" />
      <template v-else-if="!detail && !error">
        <USkeleton v-for="i in 3" :key="i" class="usage-skel" />
      </template>
      <p v-else-if="!detail" class="usage-note">{{ error }} <UButton color="neutral" variant="link" @click="retry">{{ t('Try again') }}</UButton></p>
      <p v-else-if="!detail.lines.length && !detail.apart.length" class="usage-note">{{ tl('Nothing is running.') }}</p>
      <template v-else>
        <p class="usage-row usage-head"><span /><span>{{ tl('Memory') }}</span><span>{{ tl('CPU') }}</span></p>
        <p v-if="detail.total" class="usage-row usage-total" data-testid="usage-total">
          <span>{{ tl('Total') }} <small v-if="detail.total.offline?.length">{{ tl(`${detail.total.offline.join(', ')} offline`) }}</small></span>
          <b v-for="(f, i) in figures(detail.total)" :key="i">{{ f }}</b>
        </p>
        <div v-for="[task, lines] in groups" :key="task" class="usage-group">
          <button v-if="task" type="button" class="usage-task" data-testid="usage-task" @click="openTaskSheet(task)">
            <ProjectBadge :text="badge(task).text" :color="badge(task).color" /><span>{{ lines.find(l => l.title)?.title }}</span>
          </button>
          <p v-for="(l, i) in lines" :key="i" class="usage-row" :class="{ own: !task }" data-testid="usage-line">
            <span>{{ who(l) }} <small>{{ l.machine }}<template v-if="l.offline"> · {{ offline(l) }}</template></small></span>
            <b v-for="(f, j) in figures(l)" :key="j">{{ f }}</b>
          </p>
        </div>
        <p class="usage-note usage-average">{{ tl('CPU is the average of the last 5 minutes.') }}</p>
        <section v-if="detail.apart.length" class="usage-apart" data-testid="usage-apart">
          <h3>{{ tl('Running on its own') }}</h3>
          <p class="usage-note">{{ tl('Started by one of these agents, not in the total.') }}</p>
          <p v-for="(a, i) in detail.apart" :key="i" class="usage-row">
            <span>{{ a.name }} <small>{{ a.machine }}</small></span>
            <b>{{ gb(a.mb) }}</b>
          </p>
        </section>
      </template>
    </div>
  </AppSheet>
</template>

<style scoped>
.usage { display: grid; grid-template-columns: minmax(0, 1fr); padding-bottom: 8px; }
.usage-view { margin: 5px 0 12px; }
.usage-skel { height: 40px; margin-bottom: 8px; }
.usage-row { display: grid; grid-template-columns: minmax(0, 1fr) 56px 76px; align-items: baseline; gap: 10px; margin: 0; padding: 6px 0; font-size: 14px; overflow-wrap: anywhere; }
.usage-row small { margin-left: 6px; color: var(--muted); font: 12px/1.4 var(--mono); }
.usage-row b { font: 600 13px/1.4 var(--mono); font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.usage-head { padding: 0 0 4px; color: var(--muted); font: 600 11px/1.6 var(--mono); letter-spacing: .08em; text-transform: uppercase; }
.usage-head span { text-align: right; }
.usage-average { margin-top: 8px; color: var(--muted); font-size: 12px; }
.usage-total { padding: 2px 0 10px; font-weight: 600; }
.usage-group { border-top: 1px solid var(--line); padding: 4px 0; }
.usage-task { display: flex; align-items: center; gap: var(--badge-gap); width: 100%; min-height: 44px; padding: 4px 0; border: 0; background: none; color: var(--text); font-size: 14px; text-align: left; cursor: pointer; }
.usage-task > span:last-child { min-width: 0; overflow-wrap: anywhere; }
.usage-task:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.usage-group .usage-row:not(.own) { color: var(--text-2); }
.usage-apart { margin-top: 12px; border-top: 1px solid var(--line); padding-top: 10px; }
.usage-apart h3 { margin: 0; color: var(--muted); font: 600 11px/1.6 var(--mono); letter-spacing: .08em; text-transform: uppercase; }
.usage-note { margin: 2px 0 6px; color: var(--text-2); font-size: 14px; }
</style>
