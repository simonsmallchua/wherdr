<script setup lang="ts">
// A task's screenshots an agent showed (`ui show shots`, shared/uiShow.ts):
// each step's set, as in the task sheet (TaskShots.vue: before and after side
// by side, toggled on a phone); a task with none, the images of its folder's
// shots/ as a plain gallery, loaded one by one. "Open task" for the rest; approving goes
// through the task sheet or the agent's `ui action step` button.
import { folderShotUrl, shotMode } from '#shared/pm/shots'

const props = defineProps<{ task: string }>()
// Its card read on its own, again after an action in a task's sheet (useArchivedCard); null: unknown or unread.
const card = useArchivedCard(() => props.task, () => true)
const failed = computed(() => !card.value && cardRead(props.task))
const steps = computed(() => (card.value?.plan ?? []).filter(s => card.value?.state?.shots?.[s.id]?.length))

// No step has screenshots: the task folder's own (null while not read).
const folder = ref<{ files: string[], cut: boolean } | null>(null)
const folderError = ref('')
const bare = computed(() => (card.value && !steps.value.length ? card.value.id : ''))
watch([bare, card], ([id], [previous], cleanup) => {
  if (id !== previous) { folder.value = null; folderError.value = '' }
  if (!id) return
  let current = true
  cleanup(() => { current = false })
  api<{ files: string[], cut: boolean }>(`/api/pm/shots-folder?task=${encodeURIComponent(id)}`)
    .then((r) => { if (current) { folder.value = r; folderError.value = '' } }, (e: Error) => { if (current) folderError.value = e.message })
}, { immediate: true })
const srcs = computed(() => (folder.value?.files ?? []).map(f => folderShotUrl(bare.value, f)))
</script>

<template>
  <div class="ui-show-shots" data-testid="ui-show-shots">
    <p v-if="failed" class="muted">{{ t('Could not load the task') }}</p>
    <template v-else-if="card">
      <section v-for="s in steps" :key="s.id">
        <span class="mono-label">{{ s.column || s.id }}</span>
        <TaskShots :task="card.id" :shots="card.state!.shots![s.id]!" :mode="shotMode(s)" :head="card.state!.shotsHead?.[s.id]" />
      </section>
      <template v-if="!steps.length">
        <p v-if="folderError" class="muted">{{ folderError }}</p>
        <template v-else-if="folder">
          <ul v-if="srcs.length" class="ui-show-folder" data-testid="ui-show-folder">
            <li v-for="(f, i) in folder.files" :key="f">
              <button type="button" class="ui-show-thumb" :aria-label="tl(`${f}, full size`)" data-testid="shot" @click="openLightbox(srcs, i)">
                <img :src="srcs[i]" alt="" loading="lazy" decoding="async">
              </button>
              <span class="ui-show-file mono-label muted">{{ f }}</span>
            </li>
          </ul>
          <p v-else class="muted">{{ t('No screenshots yet') }}</p>
          <p v-if="folder.cut" class="muted">{{ tl(`Only the first ${folder.files.length} images are shown`) }}</p>
        </template>
      </template>
      <UButton color="neutral" variant="outline" icon="i-lucide-square-arrow-out-up-right" class="ui-show-task" @click="openTaskSheet(task)">
        {{ tl(`Open ${task}`) }}
      </UButton>
    </template>
  </div>
</template>

<style scoped>
.ui-show-shots { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; padding: 16px; }
.ui-show-shots section { display: grid; gap: 8px; }
.ui-show-task { min-height: 44px; justify-self: start; }
.ui-show-folder { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 12px 8px; margin: 0; padding: 0; list-style: none; }
.ui-show-folder li { display: grid; gap: 4px; align-content: start; min-width: 0; }
/* The whole image, whatever its shape (a phone's or a computer's capture). */
.ui-show-thumb { display: block; width: 100%; aspect-ratio: 4 / 3; padding: 0; border: 1px solid var(--line); background: var(--surface); cursor: zoom-in; overflow: hidden; }
.ui-show-thumb img { display: block; width: 100%; height: 100%; object-fit: contain; }
.ui-show-file { overflow-wrap: anywhere; text-transform: none; }
</style>
