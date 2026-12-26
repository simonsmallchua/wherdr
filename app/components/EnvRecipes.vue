<script setup lang="ts">
// The project sheet's Environment recipes: read when asked (`auto`: at once), each with its
// files, or what changed since the user's yes, and Approve; approved, Check recipe makes an
// environment and removes it (its last check is followed while it is open). A base branch
// origin lacks is said, with a way to its setting (`base`). inherits: the workspace it is from.
// folder: that of the user's files for this project (envFolder).
import type { EnvRecipeView } from '#shared/pm/envRecipe'
import type { EnvCheck } from '#shared/pm/environment'
import { envBudget, envDiff } from '~/utils/envDiff'

const props = defineProps<{ project: string, folder: string, inherits?: string, auto?: boolean }>()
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
const checks = shallowRef<EnvCheck[]>([]), checksError = ref('')
let timer: ReturnType<typeof setTimeout> | undefined, gone = false
async function follow(call = () => api<EnvCheck[]>(`/api/pm/env-check?key=${encodeURIComponent(props.project)}`)) {
  clearTimeout(timer)
  try { checks.value = await call(); checksError.value = '' }
  finally { if (!gone && checks.value.some(c => c.state !== 'gone')) { clearTimeout(timer); timer = setTimeout(refollow, 2000) } }
}
const refollow = () => follow().catch((e) => { checksError.value = (e as Error).message })
onBeforeUnmount(() => { gone = true; clearTimeout(timer) })
const check = (r: EnvRecipeView) => run(r.name, async () => { await follow(() => api<EnvCheck[]>('/api/pm/env-check', { key: props.project, name: r.name, hash: r.hash, machine: envMachine.value })); return view.value! })
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
function checkText(c: EnvCheck) {
  const on = machineName(c.machine) || c.machine || t('This machine')
  if (c.state === 'checking') return { dot: 'working', text: tl(`Asking ${on} for its environments`) }
  if (c.state === 'creating') return { dot: 'working', text: tl(`Making an environment on ${on}`) }
  if (c.state === 'linking') return { dot: 'working', text: tl(`Linking the environment on ${on} as a temporary machine`) }
  if (c.state === 'cloning') return { dot: 'working', text: tl(`Sending your files and cloning the project into the environment on ${on}`) }
  if (c.state === 'testing') return { dot: 'working', text: tl(`Checking that the environment on ${on} is ready for the project`) }
  if (c.state === 'destroying' && !c.stuck) return { dot: 'working', text: tl(`Removing the environment from ${on}`) }
  if (c.state === 'forgetting') return c.stuck ? { dot: 'blocked', text: tl(`Environment ${c.id} is gone from ${on}, but its machine is still in herdr-core. Next try at ${time(c.next ?? c.at)}.`) } : { dot: 'working', text: tl(`Removed from ${on}, forgetting its machine`) }
  if (c.stuck) return { dot: 'blocked', text: tl(`Environment ${c.id} is not removed from ${on} yet. Next try at ${time(c.next ?? c.at)}.`) }
  const when = `${new Date(c.at).toLocaleDateString()} ${time(c.at)}`
  return c.error ? { dot: 'blocked', text: c.strays?.length ? tl(`Check failed on ${on}, ${when}.`) : tl(`Check failed on ${on}, ${when}. Nothing is left there.`) } : { dot: 'done', text: c.sent ? tl(`Works on ${on}, ${when}: made, linked, ready for the project, removed, gone.`) : tl(`An earlier version of this check passed on ${on}, ${when}: made, listed, removed, gone.`) }
}
const read = () => run('read', () => api<View>(`/api/pm/env-recipes?key=${encodeURIComponent(props.project)}`))
const approve = (r: EnvRecipeView) => run(r.name, () => api<View>('/api/pm/env-approve', { key: props.project, name: r.name, hash: r.hash }))
const lockOff = computed(() => authStatus.value?.enabled === false)
onMounted(() => { refreshAuthStatus(); if (props.auto) { read(); refollow() } })

// A file's lines are in the page only while it is open: what the user did, else what asks for a yes.
const shown = (c?: EnvCheck) => c && { ...c, ...checkText(c) }
// Not gone yet, of a recipe that cannot be read any more.
const others = computed(() => checks.value.filter(c => c.state !== 'gone' && !view.value?.recipes.some(r => r.name === c.recipe)).map(c => shown(c)!))
const opened = reactive(new Map<string, boolean>())
const rows = computed(() => { const left = envBudget(); return view.value?.recipes.map(r => ({
  r, check: shown(checks.value.find(c => c.recipe === r.name && (c.state !== 'gone' || c.hash === r.hash))), files: envDiff(r.files, r.was, left).map(f => ({ ...f, id: `${r.name} ${r.hash} ${r.approved} ${f.path}`, open: !r.approved && f.kind !== 'same' })),
  state: r.errors.length ? { dot: 'unknown', text: tl('Cannot be used') }
    : r.approved ? { dot: 'done', text: tl(`Approved ${new Date(r.approved).toLocaleDateString()}`) }
    : { dot: 'blocked', text: r.was ? tl('Changed since your approval') : tl('Needs your approval') },
})) })
</script>

<template>
  <div class="env-recipes" data-testid="env-recipes">
    <small class="muted">{{ tl('How to make a disposable environment for one task, from .wherdr/environments/ on the base branch. Only Check recipe runs one, once you approved every file of it.') }}</small>
    <div class="env-head">
      <UButton color="neutral" variant="outline" size="lg" class="min-h-[44px]" icon="i-lucide-refresh-cw" :loading="busy === 'read'" :disabled="busy !== ''" data-testid="env-read" @click="read(); refollow()">{{ view || error ? tl('Read again') : tl('Read recipes') }}</UButton>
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
    <p v-if="checksError" class="form-error" role="alert" data-testid="env-check-error">{{ tl('The state of the last checks could not be read. Read again.') }} {{ t(checksError) }}</p>
    <section v-for="c in others" :key="c.id" class="env-recipe" data-testid="env-other">
      <b class="mono">{{ c.recipe }}</b>
      <EnvCheckState :check="c" />
    </section>
    <p v-if="view && !view.recipes.length" class="muted text-[13px]" data-testid="env-none">{{ tl(`No recipe on ${view.base}.`) }}</p>
    <section v-for="{ r, files, state, check: c } in rows" :key="r.name" class="env-recipe" :data-recipe="r.name" data-testid="env-recipe">
      <div class="env-title justify-between">
        <b class="mono">{{ r.name }}</b>
        <span class="env-state"><span class="card-state" :class="state.dot" aria-hidden="true"><i /></span><small class="mono-label" data-testid="env-state">{{ state.text }}</small></span>
      </div>
      <small v-if="r.description">{{ r.description }}</small>
      <ul v-if="r.errors.length" class="form-error m-0 list-none p-0" data-testid="env-errors"><li v-for="(e, i) in r.errors" :key="i">{{ e.path }}: {{ e.message }}</li></ul>
      <details v-for="f in files" v-else :key="f.id" :open="(opened.get(f.id) ?? f.open) || undefined" :data-file="f.path" @toggle="opened.set(f.id, ($event.target as HTMLDetailsElement).open)">
        <summary><span class="mono">{{ f.path }}</span> <small class="mono-label">{{ tl(f.mode) }}<template v-if="f.kind"> · {{ tl(f.kind === 'same' ? 'not changed' : f.kind) }}</template></small></summary>
        <pre v-if="opened.get(f.id) ?? f.open"><span v-for="(d, i) in f.runs" :key="i" :class="d.k">{{ d.t }}
</span></pre>
      </details>
      <UButton v-if="r.hash && !r.approved" color="primary" size="lg" class="min-h-[44px] justify-self-start" :loading="busy === r.name" :disabled="busy !== ''" data-testid="env-approve" @click="approve(r)">{{ r.was ? tl('Approve these changes') : tl('Approve these files') }}</UButton>
      <template v-if="r.approved">
        <UButton color="neutral" variant="outline" size="lg" class="min-h-[44px] justify-self-start" icon="i-lucide-flask-conical" :loading="busy === r.name || (!!c && c.state !== 'gone')" :disabled="busy !== '' || lockOff || envMachine === undefined || !settingsLoaded || (!!c && c.state !== 'gone')" data-testid="env-check" @click="check(r)">{{ tl('Check recipe') }}</UButton>
        <small class="muted" data-testid="env-check-hint">{{ lockOff ? tl('Turn on the passkey lock first: Settings › Security. Only a signed-in user runs a recipe.') : envMachine === undefined ? tl('Choose the computer first: Settings › Projects › Environments run on.') : tl(`Makes an environment, links it as a temporary machine, sends it your files of projects/env-files/${folder} (wherdr's data folder), clones the project, checks that it is ready, removes it and checks that it is gone. Can take several minutes.`) }}</small>
      </template>
      <EnvCheckState v-if="c" :check="c" />
    </section>
  </div>
</template>

<style scoped>
.env-recipes, .env-recipe { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; overflow-wrap: anywhere; }
.env-head, .env-title, .env-state { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.env-recipe { padding: 14px 16px; border: 1px solid var(--line); background: var(--bg-2); }
.env-state { flex-wrap: nowrap; }
.env-recipe summary { min-height: 44px; padding: 10px 0; cursor: pointer; }
.env-recipe pre { margin: 0; padding: 8px; border: 1px solid var(--line); background: var(--bg); font: 12px/1.5 var(--font-mono); font-variant-ligatures: none; white-space: pre-wrap; content-visibility: auto; contain-intrinsic-size: auto 200px; }
.env-recipe pre .add { color: var(--green); }
.env-recipe pre .del { color: var(--rose); }
</style>
