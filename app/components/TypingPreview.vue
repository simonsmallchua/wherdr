<script setup lang="ts">
// Live preview of the typewriter (Settings): sample reply
// revealed by ChatMarkdown, as in the conversation. Replayed on each
// change of speed or cipher text, and by the ↻ button.
import type { ChatItem, OmpToolView } from '#shared/types'
import { previewStart, typingSample } from '~/utils/typingPreview'
import { ompTotalMs, ompWall } from '~/utils/ompTool'

// A synthetic omp group, rendered by the conversation's own console markup and
// rows (OmpTool) so each Tool actions mode shows what it does there.
const PREVIEW_TOOLS: (ChatItem & { omp: OmpToolView })[] = [
  { role: 'tool', text: '', ts: '2000-01-01T00:00:00Z', omp: { title: 'Read', target: 'src/cache.ts:1-40', ms: 120 } },
  { role: 'tool', text: '', ts: '2000-01-01T00:00:01Z', omp: { title: 'Grep', target: 'invalidate', matches: 4, files: 2, ms: 340 } },
  { role: 'tool', text: '', ts: '2000-01-01T00:00:02Z', omp: { title: 'Edit', target: 'src/cache.ts', added: 3, removed: 1, ms: 80 } },
]
const toolsTotal = ompWall(ompTotalMs(PREVIEW_TOOLS))
const compact = computed(() => conversationToolActions.value === 'compact')
const toolsOpen = ref(false)

const html = md(typingSample(language))
const typing = ref<number | null>(null)
const box = ref<HTMLElement | null>(null)
// Final height reserved (measured before the first reveal, full text):
// the card does not grow while writing.
const height = ref('')
const replay = () => { typing.value = previewStart(typingSpeed.value, Date.now()) }
onMounted(() => {
  if (box.value) height.value = `${box.value.offsetHeight}px`
  replay()
})
watch([typingSpeed, encryptedActive], replay)
</script>

<template>
  <figure class="typing-preview">
    <figcaption>
      <span>{{ t('Preview') }}</span>
      <UTooltip :text="t('Replay')">
        <button type="button" class="typing-replay" :aria-label="t('Replay')" :disabled="!typewriterActive" @click="replay">
          <UIcon name="i-lucide-rotate-ccw" />
        </button>
      </UTooltip>
    </figcaption>
    <div v-if="conversationToolActions !== 'none'" class="tools omp-console typing-tools" data-testid="preview-tools">
      <span class="fx-ring omp-ring" aria-hidden="true"><span class="fx-spin" /></span>
      <component
        :is="compact ? 'button' : 'div'" class="omp-console-head" :class="{ 'omp-console-toggle': compact, collapsed: compact && !toolsOpen }"
        :type="compact ? 'button' : undefined" :data-testid="compact ? 'preview-tools-toggle' : undefined"
        :aria-expanded="compact ? toolsOpen : undefined" @click="compact && (toolsOpen = !toolsOpen)"
      >
        <span class="omp-console-title">omp</span>
        <span>{{ PREVIEW_TOOLS.length }} {{ t('actions') }}</span>
        <span class="omp-console-total">Σ {{ toolsTotal }}</span>
        <UIcon v-if="compact" :name="toolsOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="omp-console-chev shrink-0" aria-hidden="true" />
      </component>
      <template v-if="!compact || toolsOpen">
        <OmpTool v-for="(tool, i) in PREVIEW_TOOLS" :key="i" :tool="tool" />
      </template>
    </div>
    <div ref="box" class="typing-sample md" :style="{ minHeight: height }">
      <ChatMarkdown :html="html" :typing="typing" @done="typing = null" />
    </div>
  </figure>
</template>
