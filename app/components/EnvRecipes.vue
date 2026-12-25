<script setup lang="ts">
// The project sheet's Environment recipes: read when asked (`auto`: at once), each with its
// files, or what changed since the user's yes, and Approve. Nothing runs one. A base branch
// origin lacks is said, with a way to its setting (`base`). inherits: the workspace it is from.
import type { EnvRecipeView } from '#shared/pm/envRecipe'
import { envBudget, envDiff } from '~/utils/envDiff'

const props = defineProps<{ project: string, inherits?: string, auto?: boolean }>()
const emit = defineEmits<{ base: [] }>()
interface View { base: string, commit: string, recipes: EnvRecipeView[] }
const view = shallowRef<View>()
const error = ref<{ text: string, base: boolean }>()
const busy = ref('')
async function run(what: string, call: () => Promise<View>) {
  busy.value = what
  error.value = undefined
  try { view.value = await call() }
  catch (e) {
    const { message, code } = e as ApiError
    if (what === 'read') view.value = undefined
    if (code === 'changed') await read()
    error.value ??= { text: message, base: code === 'no_base' }
  }
  finally { busy.value = '' }
}
const read = () => run('read', () => api<View>(`/api/pm/env-recipes?key=${encodeURIComponent(props.project)}`))
const approve = (r: EnvRecipeView) => run(r.name, () => api<View>('/api/pm/env-approve', { key: props.project, name: r.name, hash: r.hash }))
onMounted(() => { if (props.auto) read() })

// A file's lines are in the page only while it is open: what the user did, else what asks for a yes.
const opened = reactive(new Map<string, boolean>())
const rows = computed(() => { const left = envBudget(); return view.value?.recipes.map(r => ({
  r, files: envDiff(r.files, r.was, left).map(f => ({ ...f, id: `${r.name} ${r.hash} ${r.approved} ${f.path}`, open: !r.approved && f.kind !== 'same' })),
  state: r.errors.length ? { dot: 'unknown', text: tl('Cannot be used') }
    : r.approved ? { dot: 'done', text: tl(`Approved ${new Date(r.approved).toLocaleDateString()}`) }
    : { dot: 'blocked', text: r.was ? tl('Changed since your approval') : tl('Needs your approval') },
})) })
</script>

<template>
  <div class="env-recipes" data-testid="env-recipes">
    <small class="muted">{{ tl('How to make a disposable environment for one task, from .wherdr/environments/ on the base branch. Nothing runs a recipe yet; none ever will before you approve every file of it.') }}</small>
    <div class="env-head">
      <UButton color="neutral" variant="outline" size="lg" class="min-h-[44px]" icon="i-lucide-refresh-cw" :loading="busy === 'read'" :disabled="busy !== ''" data-testid="env-read" @click="read">{{ view || error ? tl('Read again') : tl('Read recipes') }}</UButton>
      <small v-if="view" class="muted mono" data-testid="env-from">{{ view.base }} · {{ view.commit.slice(0, 8) }}</small>
    </div>
    <USkeleton v-if="busy === 'read' && !view" class="h-11" />
    <div v-if="error" role="alert">
      <p class="form-error">{{ t(error.text) }}</p>
      <template v-if="error.base">
        <p v-if="inherits" class="muted mb-2.5 text-[13px]">{{ tl(`This branch comes from ${inherits}. Choose one for this project to read its recipes.`) }}</p>
        <UButton color="neutral" variant="outline" size="lg" class="min-h-[44px]" icon="i-lucide-git-branch" data-testid="env-base" @click="emit('base')">{{ tl('Choose the base branch') }}</UButton>
      </template>
    </div>
    <p v-if="view && !view.recipes.length" class="muted text-[13px]" data-testid="env-none">{{ tl(`No recipe on ${view.base}.`) }}</p>
    <section v-for="{ r, files, state } in rows" :key="r.name" class="env-recipe" :data-recipe="r.name" data-testid="env-recipe">
      <div class="env-title justify-between">
        <b class="mono">{{ r.name }}</b>
        <span class="env-state"><span class="card-state" :class="state.dot" aria-hidden="true"><i /></span><small class="mono-label" data-testid="env-state">{{ state.text }}</small></span>
      </div>
      <small v-if="r.description">{{ r.description }}</small>
      <small v-if="r.env?.length" class="muted">{{ tl('Reads from the wherdr host:') }} <span class="mono">{{ r.env.join(', ') }}</span></small>
      <ul v-if="r.errors.length" class="form-error m-0 list-none p-0" data-testid="env-errors"><li v-for="(e, i) in r.errors" :key="i">{{ e.path }}: {{ e.message }}</li></ul>
      <details v-for="f in files" v-else :key="f.id" :open="(opened.get(f.id) ?? f.open) || undefined" :data-file="f.path" @toggle="opened.set(f.id, ($event.target as HTMLDetailsElement).open)">
        <summary><span class="mono">{{ f.path }}</span> <small class="mono-label">{{ tl(f.mode) }}<template v-if="f.kind"> · {{ tl(f.kind === 'same' ? 'not changed' : f.kind) }}</template></small></summary>
        <pre v-if="opened.get(f.id) ?? f.open"><span v-for="(d, i) in f.runs" :key="i" :class="d.k">{{ d.t }}
</span></pre>
      </details>
      <UButton v-if="r.hash && !r.approved" color="primary" size="lg" class="min-h-[44px] justify-self-start" :loading="busy === r.name" :disabled="busy !== ''" data-testid="env-approve" @click="approve(r)">{{ r.was ? tl('Approve these changes') : tl('Approve these files') }}</UButton>
    </section>
  </div>
</template>

<style scoped>
.env-recipes, .env-recipe { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; overflow-wrap: anywhere; }
.env-head, .env-title, .env-state { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.env-recipe { padding: 14px 16px; border: 1px solid var(--line); background: var(--bg-2); }
.env-recipe summary { min-height: 44px; padding: 10px 0; cursor: pointer; }
.env-recipe pre { margin: 0; padding: 8px; border: 1px solid var(--line); background: var(--bg); font: 12px/1.5 var(--font-mono); font-variant-ligatures: none; white-space: pre-wrap; content-visibility: auto; contain-intrinsic-size: auto 200px; }
.env-recipe pre .add { color: var(--green); }
.env-recipe pre .del { color: var(--rose); }
</style>
