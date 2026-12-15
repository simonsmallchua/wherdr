<script setup lang="ts">
// To review: what a task waiting for the user has to look at, one tap each, right under the
// step's line and below its TL;DR (TaskTodo, the task sheet's To do tab and Tasks to review,
// ReviewSheet). The URLs the step (its badge, its instructions), the latest report and the
// task's own links name open in a new tab; the step's screenshots open in the image viewer,
// the set the gallery shows. The files the step and the report name are plain links the
// operating system handles, no viewer of ours: from a browser on the task's computer a tap
// opens the file in its default application (POST /api/pm/task-file-open, xdg-open / open,
// like a double-click), anywhere else (a phone, another machine) the link downloads it
// (/api/files/download). One row of chips in the order they are worth opening, each thing
// once (reviewRows), never what the page already shows beside it: the task's PR (the sheet's
// header, the PR link or button), the screenshots where their gallery is (gallery).
// The files a text names are looked for on the task's machine, in its worktree then its
// folder (one POST /api/pm/task-files per set of paths), so neither its agent nor its session
// need be open; a file that is not there is no row. While that is asked, each is a skeleton
// chip (the links are there at once); a failed ask says so and offers Try again.
// Then the files of the task's folder (its report, mockups), each opened in wherdr's own
// file viewer (FilesView's task source), never by the OS nor as a download.
// More than FOLD rows fold behind Show more. With nothing to list the block is not there.
import { prLink, type Card } from '#shared/pm/board'
import { workerNote } from '#shared/pm/report'
import { reviewItems } from '#shared/pm/reviewLinks'
import { namedPaths, reviewRows, type ReviewRow } from '#shared/pm/reviewRows'
import { shotMode } from '#shared/pm/shots'
import { foundFileUrl, taskFilesUrl, type FoundFile } from '#shared/pm/taskFiles'

const props = defineProps<{ card: Card, gallery?: boolean }>()

// What the step tells the user to look at, what the worker reported last, the task's links.
const items = computed(() => {
  const c = props.card
  const step = c.state ? c.plan[c.state.at] : undefined
  return reviewItems({
    step: [c.yourTurn, step?.badge, step?.instructions].filter((s): s is string => !!s),
    report: c.workReports?.at(-1)?.text.trim() || (c.state ? workerNote(c.plan, c.state) : undefined),
    links: c.links,
  })
})
// The newest step's screenshots, as the gallery shows them.
const shots = computed(() => {
  const s = shotSteps(props.card)[0]
  return s ? { task: props.card.id, shots: props.card.state!.shots![s.id]!, mode: shotMode(s) } : undefined
})
// The task folder's files, read once per task; none when it cannot be read.
const files = ref<string[]>([])
watch(() => props.card.id, async (id) => {
  files.value = []
  const r = await api<{ files: string[] }>(taskFilesUrl(id)).catch(() => null)
  if (r && id === props.card.id) files.value = r.files
}, { immediate: true })

// The server's answer for the files the texts name, asked again when the task or the paths
// change (a board refresh with the same paths asks nothing).
const named = computed(() => namedPaths(items.value, shots.value))
const lookup = ref<{ found: Record<string, FoundFile>, failed?: true }>()
const want = computed(() => [props.card.id, ...named.value].join('\n'))
let serial = 0
async function look() {
  const mine = ++serial
  lookup.value = undefined
  if (!named.value.length) return
  try {
    const r = await api<{ found: Record<string, FoundFile> }>('/api/pm/task-files', { task: props.card.id, paths: named.value })
    if (mine === serial) lookup.value = { found: r.found }
  } catch {
    if (mine === serial) lookup.value = { found: {}, failed: true }
  }
}
watch(want, look, { immediate: true })

const rows = computed(() => reviewRows({ items: items.value, shots: shots.value, files: files.value, found: lookup.value?.found, hide: { shots: props.gallery, url: prLink(props.card)?.url } }))
const FOLD = 5
const all = ref(false)
// A fold hides at least two rows: Show 1 more would only be a button to press.
const folded = computed(() => !all.value && rows.value.length > FOLD + 1)
const shown = computed(() => (folded.value ? rows.value.slice(0, FOLD) : rows.value))
watch(() => props.card.id, () => { all.value = false })

// Whether this browser is on the task's computer, where the OS can open a file for it.
const onThisComputer = ref(false)
if (import.meta.client) api<{ available: boolean }>('/api/open-terminal').then(r => { onThisComputer.value = r.available }, () => {})
async function openNamed(e: MouseEvent, r: Extract<ReviewRow, { kind: 'named' }>) {
  if (!r.at || !onThisComputer.value) return
  e.preventDefault()
  try {
    await api('/api/pm/task-file-open', { task: props.card.id, root: r.at.root, rel: r.at.rel })
  } catch {
    // Not a computer the OS can open it on (a remote task, no application): the download.
    window.open(foundFileUrl(props.card.id, r.at), '_blank', 'noopener')
  }
}

// The file opened, in a window above the sheet: its name as the title (the one a
// link of it leads to), its folder · size and controls under it (FilesView `head`).
const opened = ref('')
const openedName = ref('')
const head = `task-file-${useId()}`
const fileOpen = computed({ get: () => !!opened.value, set: (v) => { if (!v) opened.value = '' } })
function openFile(path: string) {
  openedName.value = ''
  opened.value = path
}
</script>

<template>
  <section v-if="rows.length || lookup?.failed" class="tr" :aria-label="tl('To review')" data-testid="task-review">
    <span class="mono-label">{{ tl('To review') }}</span>
    <ul class="tr-list">
      <li v-for="r in shown" :key="r.key">
        <a v-if="r.kind === 'url'" :href="r.url" target="_blank" rel="noopener" class="tr-row" :title="r.url" data-kind="url" data-testid="task-review-row">
          <UIcon :name="r.icon" class="tr-icon" />
          <span class="tr-label">{{ r.label }}</span>
          <span v-if="r.host" class="tr-meta mono-label">{{ r.host }}</span>
          <UIcon name="i-lucide-arrow-up-right" class="tr-go" />
        </a>
        <span v-else-if="r.kind === 'named' && !r.at" class="tr-row tr-pending" role="status" :aria-label="tl('Loading')" aria-busy="true" data-testid="task-review-pending">
          <USkeleton as="i" class="tr-skel" />
        </span>
        <a v-else-if="r.kind === 'named'" :href="foundFileUrl(card.id, r.at!)" target="_blank" rel="noopener" class="tr-row" :title="r.path" data-kind="named" data-testid="task-review-row" @click="openNamed($event, r)">
          <UIcon :name="r.icon" class="tr-icon" />
          <span class="tr-label">{{ r.label }}</span>
          <span class="tr-meta mono-label">{{ r.source === 'step' ? tl('Step') : tl('Report') }}</span>
          <UIcon name="i-lucide-arrow-up-right" class="tr-go" />
        </a>
        <button v-else-if="r.kind === 'file'" type="button" class="tr-row" :title="r.path" data-kind="file" data-testid="task-review-row" @click="openFile(r.path)">
          <UIcon :name="r.icon" class="tr-icon" />
          <span class="tr-label">{{ r.label }}</span>
          <span v-if="r.dir" class="tr-meta mono-label">{{ r.dir }}</span>
          <UIcon name="i-lucide-chevron-right" class="tr-go" />
        </button>
        <button v-else type="button" class="tr-row" data-kind="shots" data-testid="task-review-row" @click="openLightbox(r.srcs, 0)">
          <UIcon :name="r.icon" class="tr-icon" />
          <span class="tr-label">{{ tl(`Screenshots (${r.count})`) }}</span>
          <UIcon name="i-lucide-chevron-right" class="tr-go" />
        </button>
      </li>
    </ul>
    <button v-if="rows.length > FOLD + 1" type="button" class="tr-more mono-label" :aria-expanded="!folded" data-testid="task-review-more" @click="all = !all">
      {{ folded ? tl(`Show ${rows.length - FOLD} more`) : tl('Show less') }}
    </button>
    <p v-if="lookup?.failed" class="tr-failed muted" role="status" data-testid="task-review-failed">
      <span>{{ tl('The files this task names could not be checked.') }}</span>
      <button type="button" class="tr-more mono-label" data-testid="task-review-retry" @click="look">{{ tl('Try again') }}</button>
    </p>
    <AppSheet v-model:open="fileOpen" :title="openedName || opened.split('/').pop()" wide full screen>
      <template #sub><div :id="head" /></template>
      <FilesView v-if="opened" :key="opened" pane-id="" :task="card.id" :file="opened" in-folder :head="head" @name="openedName = $event" />
    </AppSheet>
  </section>
</template>

<style scoped>
.tr { display: grid; gap: 6px; min-width: 0; }
/* Each thing to open is its own square chip, wrapping inline: no box around them. */
.tr-list { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
.tr-list > li { min-width: 0; max-width: 100%; }
.tr-row { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-width: 0; min-height: 32px; padding: 4px 10px; border: 1px solid var(--line); border-radius: 0; background: var(--surface); color: var(--text); font: inherit; text-align: left; text-decoration: none; cursor: pointer; }
.tr-row:hover { background: var(--surface-2); }
.tr-row:focus-visible { outline: 1px solid var(--mauve); outline-offset: 1px; }
.tr-icon { flex: none; width: 14px; height: 14px; color: var(--text-3); }
.tr-go { flex: none; width: 12px; height: 12px; color: var(--muted); }
.tr-label { min-width: 0; overflow-wrap: anywhere; }
.tr-meta { flex: 0 1 auto; min-width: 0; overflow-wrap: anywhere; color: var(--muted); }
/* A file still being looked for: the width of a name, no hover, nothing to press. */
.tr-pending { cursor: default; }
.tr-pending:hover { background: var(--surface); }
.tr-skel { width: 90px; height: 14px; }
.tr-more { justify-self: start; min-height: 32px; padding: 0; border: 0; background: none; color: var(--accent); cursor: pointer; }
.tr-more:hover { text-decoration: underline; }
.tr-failed { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin: 0; overflow-wrap: anywhere; }
/* On the phone, and for any touch, every chip and button is a 44 px target. */
@media (max-width: 699px), (pointer: coarse) {
  .tr-row { min-height: 44px; }
  .tr-more { min-height: 44px; }
}
</style>
