<script setup lang="ts">
// The usage window's History: one coordinator's or task's memory and CPU over a period, then
// what used the most in it (GET /api/pm/usage-history). Loaded only once opened. Drawn as
// plain SVG: UChart's focus snaps to readings, so it could not say that a time has none.
import { USAGE_INTERVAL, type UsageHistory, type UsagePoint, type UsageRange, type UsageTop } from '#shared/pm/usageHistory'
import { gb } from '#shared/pm/memory'
import { usageHistoryDaysSetting } from '~/composables/useCoordinators'

const props = defineProps<{ project: string }>()
const periods = computed(() => {
  const items: { label: string, value: UsageRange }[] = [
    { label: tl('24 hours'), value: '24h' }, { label: tl('7 days'), value: '7d' },
  ]
  if (usageHistoryDaysSetting.value > 7) items.push({ label: tl('30 days'), value: '30d' })
  return items
})
const range = ref<UsageRange>('24h')
watch(usageHistoryDaysSetting, days => { if (days === 7 && range.value === '30d') range.value = '24h' })
const metrics = [{ label: tl('Memory'), value: 'mb' }, { label: tl('CPU'), value: 'cores' }]
const metric = ref('mb')
const all = ref(false)
const history = shallowRef<UsageHistory & { entry?: UsageTop, range: UsageRange }>()
const error = ref('')
const loading = ref(false)
const cursor = ref(0)
const same = (a: UsageTop, b?: UsageTop) => a.id === b?.id && a.machine === b.machine
let asked = 0
let wanted: UsageTop | undefined
async function load(entry?: UsageTop) {
  const mine = ++asked
  wanted = entry
  loading.value = true
  error.value = ''
  const url = `/api/pm/usage-history?range=${range.value}`
  const read = (row?: UsageTop) => api<UsageHistory>(url + (row ? `&id=${encodeURIComponent(row.id)}&machine=${encodeURIComponent(row.machine)}` : ''), undefined, AbortSignal.timeout(8000))
  try {
    let data = await read(entry)
    if (mine !== asked) return
    // The server lists the highest memory peaks first, across all machines.
    const selected = data.top.find(row => same(row, entry)) ?? data.top.find(row => row.id === props.project) ?? data.top[0]
    if (selected && !same(selected, entry)) data = await read(selected)
    if (mine !== asked) return
    // Buckets start on the clock, even when the request starts partway through one.
    const from = Math.floor(data.from / data.step) * data.step
    history.value = { ...data, from, entry: selected, range: range.value }
    cursor.value = data.points.at(-1)?.at ?? from
  } catch (e) { if (mine === asked) error.value = (e as Error).message }
  finally { if (mine === asked) loading.value = false }
}
watch(range, () => { all.value = false; void load(history.value?.entry) }, { immediate: true })
onBeforeUnmount(() => { asked++ })

const ranked = computed(() => {
  const rows = history.value?.top ?? []
  return metric.value === 'mb' ? rows : [...rows].sort((a, b) => (b.cpuHours ?? -1) - (a.cpuHours ?? -1))
})
const rows = computed(() => all.value ? ranked.value : ranked.value.slice(0, 10))
const badge = (id: string) => {
  const i = id.lastIndexOf('-')
  const project = projectBadgeOf(id.slice(0, i))
  return { text: `${project?.label ?? id.slice(0, i)}${id.slice(i)}`, color: project?.color }
}
// A row is under the chart it changes: on a phone, out of sight.
const chosen = ref<HTMLElement>()
async function choose(row: UsageTop) {
  await load(row)
  chosen.value?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
}
const name = (row: UsageTop) => row.task ? row.title : coordinatorNameOf(row.id) || row.id
const cpu = (n?: number) => n === undefined ? '–' : coresText(n)

const panel = ref<HTMLElement>()
const width = ref(0)
onMounted(() => {
  const observer = new ResizeObserver(([box]) => { if (box) width.value = box.contentRect.width })
  observer.observe(panel.value!)
  onBeforeUnmount(() => observer.disconnect())
})
const left = 78, top = 10, bottom = 100
const plot = computed(() => Math.max(1, width.value - left - 4))
function x(at: number) {
  const { from, to } = history.value!
  return left + plot.value * (at - from) / (to - from)
}
const ticks = computed(() => {
  const { range, from, to } = history.value!
  const format = new Intl.DateTimeFormat(language, range === '24h' ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' })
  const count = plot.value >= 300 ? 4 : 2
  return Array.from({ length: count + 1 }, (_, i) => {
    const at = from + (to - from) * i / count
    return { x: x(at), label: format.format(at), anchor: !i ? 'start' : i === count ? 'end' : 'middle' }
  })
})
// Points join only without a break between them. Each run starts with a new move. A move alone paints nothing, so mark single readings separately.
function series(key: Exclude<keyof UsagePoint, 'at'>, max: number) {
  const { points } = history.value!
  const joined = (i: number) => points[i - 1]?.[key] !== undefined && points[i]?.[key] !== undefined && points[i]!.at <= points[i - 1]!.to
  let path = ''
  const marks: { x: number, y: number }[] = []
  for (const [i, point] of points.entries()) {
    const value = point[key]
    if (value === undefined) continue
    const px = x(point.at), y = bottom - (bottom - top) * value / max
    const start = !joined(i)
    if (start && !joined(i + 1)) marks.push({ x: px, y })
    else path += `${start ? 'M' : 'L'}${px.toFixed(2)} ${y.toFixed(2)}`
  }
  return { path, marks }
}
const charts = computed(() => (['mb', 'cores'] as const).map(key => {
  const peak = key === 'mb' ? 'mbPeak' : 'coresPeak'
  const format = key === 'mb' ? gb : coresText
  const max = history.value!.points.reduce((m, p) => Math.max(m, p[peak] ?? 0), key === 'mb' ? 205 : 0.2)
  const grid = [0, 0.5, 1].map(f => ({ y: bottom - f * (bottom - top), label: format(f * max) }))
  return { title: key === 'mb' ? tl('Memory') : tl('CPU'), grid, lines: [series(peak, max), series(key, max)] }
}))
function pick(at: number) {
  const { from, to } = history.value!
  cursor.value = Math.floor(Math.max(from, Math.min(to, at)) / USAGE_INTERVAL) * USAGE_INTERVAL
}
// The arrows go from point to point, and stop once in each gap.
function move(by: 1 | -1) {
  const { from, points } = history.value!
  const stops = [from, ...points.flatMap((p, i) => (points[i + 1] && points[i + 1]!.at <= p.to ? [p.at] : [p.at, p.to]))].filter(at => by * (at - cursor.value) > 0)
  if (stops.length) pick(by > 0 ? Math.min(...stops) : Math.max(...stops))
}
function point(e: PointerEvent) {
  const { from, to } = history.value!
  const offset = e.clientX - (e.currentTarget as SVGElement).getBoundingClientRect().left - left
  pick(from + (to - from) * offset / plot.value)
}
const reading = computed(() => {
  const p = history.value!.points.find(p => p.at <= cursor.value && cursor.value < p.to)
  const time = new Date(p?.at ?? cursor.value).toLocaleString(language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  return p ? tl(`${time} · Average ${gb(p.mb)}, ${cpu(p.cores)} · Peak ${gb(p.mbPeak)}, ${cpu(p.coresPeak)}`) : tl(`${time} · No reading`)
})
</script>

<template>
  <section ref="panel" class="history" :aria-busy="loading">
    <SettingsChoice v-model="range" :label="tl('Period')" :items="periods" />
    <p v-if="error" role="alert">{{ tl(error) }} <UButton color="neutral" variant="link" class="retry" @click="load(wanted)">{{ t('Try again') }}</UButton></p>
    <template v-if="!history && loading">
      <USkeleton v-for="i in 2" :key="i" class="chart-skel" />
      <USkeleton v-for="i in 3" :key="i" class="row-skel" />
    </template>
    <p v-else-if="history && !history.entry">{{ tl('No readings in this period.') }}</p>
    <template v-else-if="history?.entry">
      <h3 ref="chosen"><ProjectBadge v-if="history.entry.task" v-bind="badge(history.entry.id)" /> {{ name(history.entry) }} <small>{{ history.entry.machine }}</small></h3>
      <p class="legend mono-label"><span>{{ tl('Average') }}</span><span class="peak">{{ tl('Peak') }}</span></p>
      <p class="reading" aria-live="polite">{{ reading }}</p>
      <figure v-for="chart in charts" :key="chart.title">
        <figcaption class="mono-label">{{ chart.title }}</figcaption>
        <svg
          width="100%" height="124" tabindex="0" role="img"
          :aria-label="tl(`${chart.title} average and peak for ${name(history.entry) || history.entry.id} on ${history.entry.machine}. Use the left and right arrows to read values.`)"
          @pointerdown="point" @pointermove="point" @keydown.left.prevent="move(-1)" @keydown.right.prevent="move(1)"
        >
          <g v-for="tick in chart.grid" :key="tick.y">
            <text :x="left - 6" :y="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
            <line :x1="left" :x2="left + plot" :y1="tick.y" :y2="tick.y" />
          </g>
          <text v-for="tick in ticks" :key="tick.x" :x="tick.x" y="118" :text-anchor="tick.anchor">{{ tick.label }}</text>
          <g v-for="(line, i) in chart.lines" :key="i" :class="{ peak: !i }">
            <path v-if="line.path" :d="line.path" />
            <rect v-for="mark in line.marks" :key="mark.x" :x="mark.x - 2" :y="mark.y - 2" width="4" height="4" />
          </g>
          <line class="cursor" :x1="x(cursor)" :x2="x(cursor)" :y1="top" :y2="bottom" />
        </svg>
      </figure>
      <h3>{{ tl('Used the most') }}</h3>
      <SettingsChoice v-model="metric" :label="tl('Rank by')" :items="metrics" />
      <div>
        <p class="row mono-label"><span /><span>{{ metric === 'mb' ? tl('Average') : tl('CPU hours') }}</span><span>{{ tl('Peak') }}</span></p>
        <button v-for="row in rows" :key="`${row.id}:${row.machine}`" type="button" class="row" :aria-pressed="same(row, history.entry)" @click="choose(row)">
          <span><ProjectBadge v-if="row.task" v-bind="badge(row.id)" /> {{ name(row) }} <small>{{ row.machine }}</small></span>
          <b>{{ metric === 'mb' ? gb(row.mb) : row.cpuHours?.toFixed(1) ?? '–' }}</b>
          <b>{{ metric === 'mb' ? gb(row.mbPeak) : cpu(row.coresPeak) }}</b>
        </button>
      </div>
      <UButton v-if="!all && ranked.length > 10" class="mono-btn" color="neutral" variant="outline" @click="all = true">{{ tl('Show all') }}</UButton>
    </template>
    <p class="note">{{ tl(`Readings every 5 minutes, kept ${usageHistoryDaysSetting} days. A blank means the agent was not running or could not be read.`) }}</p>
  </section>
</template>

<style scoped>
.history { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; overflow-wrap: anywhere; font-size: 14px; }
p, h3, figure { margin: 0; }
.chart-skel { height: 144px; }
.row-skel, .retry, .mono-btn { min-height: 44px; }
.mono-btn { justify-self: start; }
h3 { font-weight: 600; }
small { display: block; font: 12px/1.4 var(--mono); color: var(--muted); }
.legend { display: flex; gap: 16px; }
.legend span::before { content: ''; display: inline-block; width: 18px; border-top: 2px solid var(--teal); margin-right: 6px; vertical-align: middle; }
.legend .peak::before, g.peak { opacity: .55; }
.reading { font: 12px/1.5 var(--mono); min-height: 3em; }
svg { display: block; touch-action: pan-y; cursor: crosshair; font: 11px var(--mono); fill: var(--text-2); }
line { stroke: var(--line); }
.cursor { stroke: var(--ochre); stroke-dasharray: 3 3; }
path { stroke: var(--teal); stroke-width: 1.6; fill: none; }
rect { fill: var(--teal); }
.row { display: grid; grid-template-columns: minmax(0, 1fr) 74px 84px; gap: 6px; align-items: center; width: 100%; text-align: right; padding: 6px 4px; }
button.row { min-height: 44px; border-top: 1px solid var(--line); cursor: pointer; }
.row > span:first-child { text-align: left; min-width: 0; }
.history :deep(.project-badge) { max-width: 100%; white-space: normal; }
.row b { font: 600 12px/1.4 var(--mono); }
.row[aria-pressed=true] { background: var(--surface-2); box-shadow: inset 2px 0 var(--accent); }
.row:focus-visible, svg:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.note { color: var(--text-2); font-size: 13px; }
</style>
