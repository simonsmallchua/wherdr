<script setup lang="ts">
// The review of a project coordinator's proposed workflow change: the change
// in one line, who proposed it and the user's request behind it
// (ProposalOrigin), the change drawn on the workflow it proposes (WorkflowChart,
// one changed task type at a time), as a list, or the JSON diff,
// Refuse or Accept. An outdated proposal (the workflow changed since) is
// refused by the server: its reason shows here.
import type { CoordinatorView } from '#shared/pm/coordinator'
import { changeHeadline, changeTitle } from '#shared/pm/workflowChanges'
import { proposalDecisionOccurrence } from '#shared/pm/decisions'
import { useTrayView } from '~/utils/notificationTray'

// canGoto, goto: opened from the conversation, the link back to the request.
const props = defineProps<{ c: CoordinatorView, canGoto?: boolean }>()
const emit = defineEmits<{ answered: [accepted: boolean], goto: [] }>()
const open = defineModel<boolean>('open', { default: false })
const { busy, error, answer } = useProposalAnswer(() => props.c.project, (accepted) => { open.value = false; emit('answered', accepted) })
// Keep the exact name-only proposal shown when the review opened. A polling
// update can replace it; that must not turn this click into an answer to its successor.
const pinned = shallowRef<CoordinatorView['proposal']>()
const current = computed(() => pinned.value ? { ...props.c, proposal: pinned.value } : props.c)
const lines = computed(() => diffLines(current.value.proposal?.diff ?? ''))
// Ordinary edits open on the diagram; a rename opens on its mapping and references.
const view = ref<'diagram' | 'readable' | 'json'>('diagram')
const proposed = computed(() => current.value.proposal?.template)
// Nothing readable (a change the builder does not describe): the JSON diff only.
const changes = computed(() => { const c = current.value.proposal?.changes; return c && (c.all.length || c.types.length) ? c : undefined })
const VIEWS = computed(() => {
  const diagram = changes.value && proposed.value ? ['diagram' as const] : []
  const readable = changes.value ? ['readable' as const] : []
  return current.value.proposal?.renames ? [...readable, ...diagram, 'json' as const] : [...diagram, ...readable, 'json' as const]
})
// Its title says what it does: 'New task type proposed', 'First workflow proposed'…
const title = computed(() => `${changeTitle(current.value.proposal?.changes)} proposed`)
const headline = computed(() => changeHeadline(current.value.proposal?.changes ?? { all: [], types: [] }))
const headlineEl = ref<HTMLElement>()
const diffEl = ref<HTMLElement>()
useTrayView(computed(() => headlineEl.value ?? diffEl.value), () => {
  const { project, proposal } = current.value
  if (open.value && proposal) return { kind: 'decision', key: proposalDecisionOccurrence(project, proposal.at) }
})
// The task types it changes (a change to them all: every type).
const types = computed(() => (changes.value?.types.length ? changes.value.types.map(x => x.type) : Object.keys(proposed.value?.taskTypes ?? {})))
const type = ref('')
let captured = false
watch([open, () => props.c.proposal], ([o, proposal]) => {
  if (!o) { captured = false; pinned.value = undefined; return }
  if (captured) return
  captured = !!proposal
  if (proposal?.renames) pinned.value = proposal
  error.value = ''
  view.value = VIEWS.value[0]!
  type.value = types.value[0] ?? ''
}, { immediate: true })
const VIEW_LABEL = { diagram: 'Diagram', readable: 'List', json: 'JSON' }
</script>

<template>
  <AppSheet v-model:open="open" :title="tl(title)" tall wide top>
    <div class="review" data-testid="proposal-review">
      <template v-if="current.proposal">
        <p v-if="headline" ref="headlineEl" class="review-headline" data-testid="proposal-headline">{{ headline }}</p>
        <ProposalOrigin :c="current" :can-goto="canGoto" @goto="emit('goto')" />
        <span class="mono-label muted">{{ tl('Proposed') }} · {{ fmtDateTime(current.proposal.at) }}</span>
        <div v-if="VIEWS.length > 1" class="segmented review-tabs" role="tablist" :style="{ '--segment-count': VIEWS.length }">
          <button v-for="k in VIEWS" :key="k" type="button" role="tab" :class="{ on: view === k }" :aria-selected="view === k" :data-testid="`proposal-view-${k}`" @click="view = k">
            <span>{{ tl(VIEW_LABEL[k]) }}</span>
          </button>
        </div>
        <template v-if="view === 'diagram' && changes && proposed">
          <div v-if="types.length > 1" class="segmented" role="tablist" :aria-label="tl('Task type')" :style="{ '--segment-count': types.length }">
            <button v-for="k in types" :key="k" type="button" role="tab" :class="{ on: type === k }" :aria-selected="type === k" :data-type="k" @click="type = k">{{ k }}</button>
          </div>
          <WorkflowChart v-if="type" :key="type" :workflow="proposed" :type="type" :changes="changes" :headline="headline" />
        </template>
        <ProposalChanges v-else-if="changes && view === 'readable'" :changes="changes" />
        <pre v-else ref="diffEl" class="review-diff" data-testid="proposal-diff"><span v-for="(d, i) in lines" :key="i" :class="d.k">{{ d.l }}
</span></pre>
        <div class="review-actions">
          <UButton color="neutral" variant="outline" size="xl" :loading="busy === 'refuse'" :disabled="busy !== ''" data-testid="proposal-refuse" @click="answer(false, pinned?.id)">{{ tl('Refuse') }}</UButton>
          <UButton color="primary" variant="solid" size="xl" :loading="busy === 'accept'" :disabled="busy !== ''" data-testid="proposal-accept" @click="answer(true, pinned?.id)">{{ tl('Accept') }}</UButton>
        </div>
      </template>
      <p v-else-if="!error" class="muted settings-hint">{{ tl('This proposal was answered.') }}</p>
      <p v-if="error" class="form-error" role="alert">{{ t(error) }}</p>
    </div>
  </AppSheet>
</template>

<style scoped>
.review { display: grid; gap: 12px; }
.review-headline { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
.review-diff { margin: 0; max-height: 55vh; overflow: auto; padding: 8px; border: 1px solid var(--line); background: var(--bg); font: 12px/1.5 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; }
.review-diff .add { color: var(--green); }
.review-diff .del { color: var(--rose); }
.review-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
</style>
