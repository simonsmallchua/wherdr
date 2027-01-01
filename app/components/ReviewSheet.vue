<script setup lang="ts">
// Tasks to review, one at a time (a sheet on the phone, a window on a computer):
// what waits for the user on the board (Your turn), under the filter at the top
// (useReview.ts). A task to approve shows its key, title and project, its TL;DR
// (TaskTldr), what to review under it (TaskReview: its links and files, no screenshots chip above the
// gallery, not its PR), its newest screenshots (TaskShots, the task sheet's viewer), its PR
// and the review's verdict in one line, then Approve (the To do tab's Accept: it
// leaves the list, the engine merges it in its own order) and Reject (ReviewReject:
// a note and screenshots back to its worker; it leaves the list too). Anything
// else that waits (a question, a failure, a decision, another step of the user's)
// shows its To do tab's answers (TaskTodo, the same actions as the task's sheet,
// useTaskActions), Try again for a failed action, and Open the task. An agent's
// question (ReviewQuestion, with its TaskReview) is answered here; a block its worker could fix has Ask
// the agent to fix it (TaskTodo, Try again then secondary; Try again first when the failure may be outside the code, none when it is): it leaves with The agent is
// fixing it, back only once its badge changes (the agent's question, a new failure);: its choices or another answer go
// to the agent (POST /api/pm/answer), it leaves the list like an approved one;
// Open the task stays. Open the agent (AgentButton) is on every task, whatever
// its step, disabled once its agent ended. Answered elsewhere (a coordinator's
// tell, the agent's conversation): read again as the agent works (watchTaskAgents). "3 of 12"
// with previous and next (a task passed over stays in the list); on a computer
// → next, ← previous, A approve, R reject. After the last one: All done.
// Approve and Send back say so on their button for a moment (DONE_MS), then the
// next task slides in from the right (the arrows slide too, in their direction;
// a fade under prefers-reduced-motion, and into All done). A failure stays put.
// On a computer: one fixed size, only the task's content scrolls. While open,
// the list keeps its order: what arrives goes at the end, and the task on screen
// never changes by itself (handled elsewhere, it stays with a muted line).
// The list reads the board's summary (boardSummary.ts); only the task on screen
// reads its whole card, and shows no action until that card agrees with the list.
// Snooze (a clock: 1 hour, 4 hours, until tomorrow) and Dismiss (an eye) hide an
// item for the user only, never the task, its step or its agent: kept on the
// server (POST /api/pm/review-hide), so the counts and every device follow. A
// snooze ends at its time; a dismissal until something new happens on the task.
// Under the filter, "N hidden: Show" brings them all back.
// The ⋯ menu, last in the footer, has the task's other actions, as its sheet does (taskEndings):
// Stop and Mark done, confirmed here (TaskEnd), Resume now on one paused for room, Open the task.
import { linkLabel, mayAccept, prLink, type Card } from '#shared/pm/board'
import type { BoardSummary, SummaryCard } from '#shared/pm/boardSummary'
import { reviewLine, reviewNote, workerNote } from '#shared/pm/report'
import { shotMode } from '#shared/pm/shots'
import type { MenuItem } from '~/composables/useUi'
import type { TaskEnding } from '~/utils/pmStop'
import { projectOption, type ProjectOption } from '~/utils/projectOption'
import { projectColorVar } from '~/utils/projectColor'
import { useTrayView } from '~/utils/notificationTray'

const emit = defineEmits<{ closed: [] }>()
const open = ref(true)
// Its own content, to tell its window from another one open over it (onKey).
const sheet = ref<HTMLElement>()
const data = ref<BoardSummary | null>(null)
// Whole cards read while open, by id, and those whose last read failed.
const full = shallowRef<Record<string, Card>>({})
const unread = ref<Record<string, boolean>>({})
// Reads numbered as asked: a late reply never replaces a newer one.
let reads = 0, boardRead = 0
const cardReads: Record<string, number> = {}
const askCard = (id: string) => {
  const n = ++reads
  return api<{ card: Card | null }>(`/api/pm/archived?id=${encodeURIComponent(id)}`)
    .then(r => ({ id, n, card: r.card }), () => ({ id, n, card: undefined }))
}
// What the summary and a whole card must agree on before the card's actions show.
const stamp = (c: Card | SummaryCard) => JSON.stringify([c.yourTurn, c.column, c.step, !!c.state?.done, !!c.stopped, c.terminal, c.asks?.kind])
// Kept only as the list has it now: one handled elsewhere stays as last read.
function keep({ id, n, card }: Awaited<ReturnType<typeof askCard>>) {
  if (n < (cardReads[id] ?? 0)) return
  cardReads[id] = n
  unread.value[id] = !card
  const listed = live.value.find(c => c.id === id)
  if (card && listed && stamp(card) === stamp(listed)) full.value = { ...full.value, [id]: card }
}
const readFull = (id: string) => askCard(id).then(keep)
// The list and the card on screen, applied together so the two agree.
async function load() {
  const n = ++reads
  const id = held.value ? undefined : item.value?.id
  const [board, read] = await Promise.all([
    api<BoardSummary>('/api/pm/board?view=summary').catch(() => null),
    id ? askCard(id) : undefined,
  ])
  if (board && n > boardRead) { boardRead = n; data.value = board }
  if (read) keep(read)
}
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => { load(); timer = setInterval(() => { if (!document.hidden) load() }, 10_000); addEventListener('keydown', onKey) })
onBeforeUnmount(() => { clearInterval(timer); removeEventListener('keydown', onKey) })
watch(taskSheetTick, load)

const projects = computed(() => data.value?.projects ?? [])
// The filter row: All, then a chip per project that has something waiting (counts of the
// list's own cards, before the filter), in the board's order.
const chips = computed<ProjectOption[]>(() => [
  { label: tl('All'), value: REVIEW_ALL, count: waiting.value.length },
  ...projects.value.map(p => ({ ...projectOption(p, `p:${p.key}`), count: waiting.value.filter(c => c.project === p.key).length })).filter(o => o.count),
])
// Opened for a project: its chip, All one tap away. Never kept from an earlier opening. A
// project with nothing waiting (before the board loads it stays; once loaded, or once emptied) shows All.
const picked = ref(reviewContext.value ? `p:${reviewContext.value}` : REVIEW_ALL)
const filter = computed({
  get: () => (picked.value === REVIEW_ALL || !data.value || chips.value.some(c => c.value === picked.value) ? picked.value : REVIEW_ALL),
  set: (v: string) => { picked.value = v },
})

// Approved or rejected here: off the list at once, before the board says so.
const handled = ref<string[]>([])
// Handed to its agent here (Ask the agent to fix it): its badge then, off the list until it changes.
const fixing = ref<Record<string, string>>({})
// Answered here from its To do (Try again, a choice): it leaves as the board says, not as handled
// elsewhere. Only the task on screen, after an action that went through (a refusal clears it).
let acted = ''
// Tasks that need the user now (a login, a payment… NeedsYouCard) come first, the rest keep the board's order.
const waiting = computed(() => (data.value?.cards ?? []).filter(c => reviewWaitsSummary(c) && !handled.value.includes(c.id) && fixing.value[c.id] !== c.yourTurn).sort((a, b) => +!!b.needsHuman - +!!a.needsHuman))
const live = computed(() => waiting.value.filter(c => reviewShows(filter.value, c.project)))
// What the user hid under this filter (Card.hidden): off the list and the counts, one tap to bring back.
const hiddenCards = computed(() => (data.value?.cards ?? []).filter(c => c.yourTurn && !c.state?.done && c.hidden && reviewShows(filter.value, c.project)))
// The list while the sheet is open, in a stable order (the board's again once
// closed): a task that arrives goes at the end, one that leaves drops out, but
// the one on screen stays, as last read, with its Handled elsewhere line until
// the user moves on.
const order = ref<string[]>([])
const seen = shallowRef<Record<string, SummaryCard>>({})
const items = computed(() => order.value.map(id => seen.value[id]!))
// items.length: past the last one, All done.
const at = ref(0)
const index = computed(() => Math.min(at.value, items.value.length))
function sync() {
  const cur = items.value[index.value]?.id
  const ids = new Set(live.value.map(c => c.id))
  const next = order.value.filter(id => !handled.value.includes(id) && (ids.has(id) || (id === cur && id !== acted)))
  for (const c of live.value) if (!next.includes(c.id)) next.push(c.id)
  seen.value = { ...seen.value, ...Object.fromEntries(live.value.map(c => [c.id, c])) }
  // One that left the list takes its pending action's state with it.
  for (const id of order.value) if (!next.includes(id)) forget(id)
  order.value = next
  const i = cur ? next.indexOf(cur) : -1
  at.value = i >= 0 ? i : Math.min(at.value, next.length)
}
watch(live, sync)
// Approved or sent back: kept on screen with its confirmation, whatever the board reads meanwhile.
const held = ref<Card>()
const done = ref<'' | 'approved' | 'sent' | 'answered' | 'fixing'>('')
const heldAt = ref('')
const item = computed(() => items.value[index.value])
// The one on screen as the list tells it (its header), then its whole card (the rest).
const top = computed<Card | SummaryCard | undefined>(() => held.value ?? item.value)
const card = computed<Card | undefined>(() => {
  if (held.value) return held.value
  const c = item.value, whole = c && full.value[c.id]
  return c && whole && stamp(whole) === stamp(c) ? whole : undefined
})
// Read when another task shows, or the list says this one changed.
watch([() => held.value ? undefined : item.value?.id, () => item.value && stamp(item.value)], ([id, now], [was]) => {
  if (id && (id !== was || !full.value[id] || stamp(full.value[id]) !== now)) readFull(id)
})
// What happened to the one on screen, once it left the list elsewhere.
const gone = computed(() => {
  const c = held.value ? undefined : item.value
  return c && !live.value.some(x => x.id === c.id) ? handledElsewhere(c, data.value?.cards.find(x => x.id === c.id)) : ''
})
// Another filter, or another home tab followed: the list again, from its first one.
watch([filter, machineBarPick], () => { order.value = []; at.value = 0; sync() })
const dir = ref(1)
const go = (step: number) => {
  if (done.value) return
  dir.value = step
  at.value = Math.max(0, Math.min(index.value + step, items.value.length))
  sync()
}
const progress = computed(() => (held.value ? heldAt.value : tl(`${index.value + 1} of ${items.value.length}`)))
const still = ref(false)
onMounted(() => { still.value = matchMedia('(prefers-reduced-motion: reduce)').matches })
const motion = computed(() => (still.value || !top.value ? 'review-fade' : dir.value > 0 ? 'review-slide-next' : 'review-slide-prev'))

const kind = computed(() => (card.value ? taskTodo(card.value) : undefined))
// Only a merge to accept: another step of the user's (Create these tasks…) keeps its own button, in the task's sheet.
const approves = computed(() => !!card.value && (kind.value === 'merge' || kind.value === 'step') && mayAccept(card.value))
const fixes = computed(() => !!card.value && fixFirst(card.value, kind.value))
const acts = computed(() => approves.value && !gone.value)
const approvalDetail = ref<HTMLElement>()
useTrayView(approvalDetail, () => {
  const key = card.value?.decisionViews?.step
  if (open.value && acts.value && !done.value && key) return { kind: 'decision', key }
})
const needsHumanDetail = ref<HTMLElement>()
useTrayView(needsHumanDetail, () => {
  const current = card.value
  if (open.value && !gone.value && !done.value && current?.needsHuman) {
    return { kind: 'needs-human', key: current.id, occurrence: String(current.needsHuman.at) }
  }
})
const shotStep = computed(() => (card.value ? shotSteps(card.value)[0] : undefined))
const shots = computed(() => (shotStep.value ? card.value!.state!.shots![shotStep.value.id]! : []))
const pr = computed(() => (card.value ? prLink(card.value) : undefined))
const state = computed(() => card.value?.state)
const verdict = computed(() => (card.value && state.value ? reviewLine(card.value.plan, state.value.at, state.value.rounds) : undefined))
const notes = computed(() => (card.value && state.value ? { worker: workerNote(card.value.plan, state.value), review: reviewNote(card.value.plan, state.value) } : {}))

const pane = computed(() => (card.value?.terminal ? herdrState.value?.panes.find(p => p.coreAddress === card.value!.terminal) : undefined))
// Each task's own busy, error and refusal: an action still running on one never shows on the next.
const { busy, error, pressing, refused, failed, forget, press, start, resume, decide, sendBack, restartReview, startWorker, askCoordinator, askFix, stop, markDone } = useTaskActions(() => card.value, (id) => { acted = !failed(id) ? id : ''; taskChanged() })
const rejecting = ref(false)
// Stop or Mark done picked in the ⋯ menu: its confirmation shown.
const ending = ref<TaskEnding>()
watch(() => top.value?.id, () => { rejecting.value = false; ending.value = undefined; acted = '' })
// Done with the current one: its confirmation, then off the list, the next one shows.
async function leave(c: Card, how: 'approved' | 'sent' | 'answered' | 'fixing') {
  if (failed(c.id)) return
  heldAt.value = progress.value
  held.value = c
  done.value = how
  // The agent at work: a sentence to read, not a button's word.
  await new Promise(r => setTimeout(r, how === 'fixing' ? 3 * DONE_MS : DONE_MS))
  dir.value = 1
  if (how === 'fixing') fixing.value = { ...fixing.value, [c.id]: c.yourTurn ?? '' }
  else handled.value = [...handled.value, c.id]
  held.value = undefined
  done.value = ''
}
async function approve() {
  const c = card.value
  if (!c || !acts.value || ending.value || busy.value || done.value) return
  await press()
  await leave(c, 'approved')
}
async function reject(note: string, shots: string[]) {
  const c = card.value
  if (!c || busy.value || done.value) return
  await sendBack(note, shots)
  if (!error.value) rejecting.value = false
  await leave(c, 'sent')
}
// How the one on screen may end now: read again with the board, so a question whose
// task was stopped or finished meanwhile goes away, and its answer is never sent.
const endings = computed(() => (card.value && !gone.value ? taskEndings(card.value) : []))
watch(endings, (e) => { if (ending.value && !e.includes(ending.value)) ending.value = undefined })
// The task's other actions: none while one runs, or once it was handled elsewhere (but its sheet).
const more = (): MenuItem[] => {
  const c = card.value
  if (!c) return []
  const can = busy.value || done.value || answering.value ? [] : endings.value
  const ask = (how: TaskEnding) => () => { if (card.value?.id === c.id && endings.value.includes(how)) { rejecting.value = false; ending.value = how } }
  return [
    ...(can.includes('done') ? [{ label: tl('Mark done'), icon: 'i-lucide-check', run: ask('done') }] : []),
    ...(can.length && c.parked?.room ? [{ label: tl('Resume now'), icon: 'i-lucide-play', run: () => resume('continue') }] : []),
    { label: tl('Open the task'), icon: 'i-lucide-square-arrow-out-up-right', run: answer },
    ...(can.includes('stop') ? [{ label: tl('Stop'), icon: 'i-lucide-square', danger: true, run: ask('stop') }] : []),
  ]
}
async function end(act: () => Promise<void>) {
  if (!ending.value || !endings.value.includes(ending.value) || busy.value || done.value) return
  await act()
  if (!error.value) ending.value = undefined
}
// Snooze or dismiss the one on screen: off the list at once, the server keeps it.
const hiding = ref(false)
function tomorrow() {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(8, 0, 0, 0)
  return d.getTime()
}
const snoozes = [
  { label: tl('1 hour'), until: () => Date.now() + 3_600_000 },
  { label: tl('4 hours'), until: () => Date.now() + 4 * 3_600_000 },
  { label: tl('Until tomorrow'), until: tomorrow },
]
const snoozeItems = (): MenuItem[] => snoozes.map(s => ({ label: s.label, icon: 'i-lucide-alarm-clock', run: () => hide({ until: s.until() }) }))
async function hide(how: { until: number } | { dismiss: true }) {
  const c = card.value
  if (!c || hiding.value || busy.value || done.value || answering.value) return
  hiding.value = true
  error.value = ''
  try {
    await api('/api/pm/review-hide', { id: c.id, ...how })
    dir.value = 1
    handled.value = [...handled.value, c.id]
    taskChanged()
  }
  catch (e) { error.value = (e as Error).message }
  finally { hiding.value = false }
}
async function showHidden() {
  const list = hiddenCards.value
  try {
    await Promise.all(list.map(c => api('/api/pm/review-hide', { id: c.id, show: true })))
    handled.value = handled.value.filter(id => !list.some(c => c.id === id))
  }
  catch (e) { error.value = (e as Error).message }
  taskChanged()
}
async function fix() {
  const c = card.value
  if (!c || busy.value || done.value || gone.value) return
  await askFix()
  await leave(c, 'fixing')
}

// An agent's question answered here: typed to the agent, then the next one.
const asked = computed(() => card.value?.asks?.kind === 'question')
const answering = ref(false)
const answered = ref<string>()
async function reply(text: string) {
  const c = card.value
  if (!c || answering.value || done.value || gone.value) return
  answering.value = true
  error.value = ''
  try {
    await api('/api/pm/answer', { id: c.id, text })
    answered.value = text
    taskChanged()
  }
  catch (e) { error.value = (e as Error).message }
  finally { answering.value = false }
  await leave(c, 'answered')
  answered.value = undefined
}

// Where the user answers anything else: the task's sheet.
function answer() {
  const c = top.value
  if (!c) return
  open.value = false
  openTaskSheet(c.id)
}

function onKey(e: KeyboardEvent) {
  // A window open over it (the screenshot viewer with its ← →, a task's file in the Files
  // view, a confirmation) has its own keys: never an approval or a next task behind it.
  const covered = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(d => !d.contains(sheet.value ?? null))
  if (e.defaultPrevented || lightboxSrc.value || covered || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable="true"], [role="listbox"], [role="menu"]')) return
  const k = e.key.toLowerCase()
  if (k === 'arrowright') go(1)
  else if (k === 'arrowleft') go(-1)
  else if (k === 'a') approve()
  else if (k === 'r' && acts.value && !ending.value && !done.value) rejecting.value = true
  else return
  e.preventDefault()
}
</script>

<template>
  <AppSheet v-model:open="open" :title="tl('Tasks to review')" tall @closed="emit('closed')">
    <div ref="sheet" class="review review-sheet" data-testid="review-sheet">
      <div class="review-filter" role="radiogroup" :aria-label="tl('Tasks shown')" data-testid="review-filter">
        <template v-for="c in chips" :key="c.value">
          <UButton v-if="c.value === REVIEW_ALL" type="button" role="radio" color="neutral" variant="outline" size="lg" class="review-all" :class="{ on: filter === c.value }" :aria-checked="filter === c.value" :data-value="c.value" data-testid="review-chip" @click="filter = c.value">
            <span class="review-chip-label">{{ c.label }}</span>
            <span class="review-chip-n" data-testid="review-chip-n">{{ c.count }}</span>
          </UButton>
          <button v-else type="button" role="radio" class="review-chip" :class="{ on: filter === c.value }" :aria-checked="filter === c.value" :style="c.badge?.color ? { '--chip-c': projectColorVar(c.badge.color) } : undefined" :data-value="c.value" data-testid="review-chip" @click="filter = c.value">
            <ProjectBadge v-if="c.badge" :text="c.badge.text" :color="c.badge.color" />
            <span class="review-chip-label">{{ c.label }}</span>
            <span class="review-chip-n" data-testid="review-chip-n">{{ c.count }}</span>
          </button>
        </template>
      </div>

      <p v-if="hiddenCards.length" class="muted review-hidden" data-testid="review-hidden">
        <span>{{ tl(`${hiddenCards.length} hidden`) }}</span>
        <UButton color="neutral" variant="link" size="lg" data-testid="review-show-hidden" @click="showHidden">{{ tl('Show') }}</UButton>
      </p>

      <div class="review-stage" :data-motion="still ? 'fade' : 'slide'" data-testid="review-stage">
        <Transition :name="motion" @before-leave="el => el.setAttribute('inert', '')">
      <article v-if="top" :key="top.id" class="review-item" :data-task="top.id" :data-kind="card ? (approves ? 'approve' : 'answer') : undefined" :aria-busy="!card && !unread[top.id]" data-testid="review-item">
        <header class="review-head">
          <ProjectBadge :text="top.shown" :color="top.color" copy />
          <h3>{{ top.title }}</h3>
          <SpaceMenu v-if="card && !gone" :items="snoozeItems" :title="tl('Snooze')" icon="i-lucide-alarm-clock" :label="tl('Snooze')" size="lg" data-testid="review-snooze" />
          <UButton v-if="card && !gone" icon="i-lucide-eye-off" color="neutral" variant="ghost" size="lg" class="icon-btn" :disabled="hiding" :aria-label="tl('Dismiss')" :title="tl('Dismiss until something new happens')" data-testid="review-dismiss" @click="hide({ dismiss: true })" />
        </header>
        <p v-if="gone" class="muted review-gone" data-testid="review-gone">{{ tl(`Handled elsewhere: ${gone}`) }}</p>
        <p v-if="card?.needsHuman" ref="needsHumanDetail" class="review-needs" data-testid="review-needs">
          <b>{{ tl(`Needs you now: ${card.needsHuman.kind}`) }}</b>
          <a v-if="/^https?:\/\//.test(card.needsHuman.url ?? '')" :href="card.needsHuman.url" target="_blank" rel="noopener" data-testid="review-needs-url">{{ card.needsHuman.url }}</a>
        </p>
        <div v-if="card" class="review-scroll">
        <TaskReplied v-if="card.replied" :replied="card.replied" />
        <TaskUpdates v-if="open && !gone && (card.stall || card.planUpdate)" :card="card" />
        <template v-if="approves">
          <p v-if="card.decisionViews?.step && card.yourTurn" ref="approvalDetail" class="muted">{{ stepRefusalText(card.yourTurn) }}</p>
          <LookAgainBanner v-if="card.state?.lookAgain" :look="card.state.lookAgain" />
          <TaskTldr :card="card" :worker="notes.worker" :review="notes.review" @comments="answer()">
            <template #review><TaskReview :card="card" :gallery="!!(shots.length && shotStep)" /></template>
            <ShotsSince v-if="shotStep" :task="card.id" :state="state" :step="shotStep.id" />
            <TaskShots v-if="shots.length && shotStep" :task="card.id" :shots="shots" :mode="shotMode(shotStep)" :head="state?.shotsHead?.[shotStep.id]" />
          </TaskTldr>
          <p class="review-meta">
            <a v-if="pr" :href="pr.url" target="_blank" rel="noopener" data-testid="review-pr">{{ linkLabel(pr) }}</a>
            <span v-if="verdict" data-testid="review-verdict">{{ tl(verdict) }}</span>
          </p>
        </template>
        <ReviewQuestion v-else-if="asked && !gone" :card="card" :busy="answering" :sent="answered" @send="reply" />
        <TaskTodo v-else-if="kind && !asked && !gone" :card="card" :kind="kind" :pane="pane" :busy="busy" :pressing="pressing" :refused="refused" :failed="!!error || !!refused"
          @press="press" @start="start" @resume="resume" @decide="decide" @back="reject($event, [])" @review="restartReview" @worker="startWorker" @ask="askCoordinator" @fix="fix" @comments="answer()" />
        <ReviewReject v-if="acts && rejecting" :card="card" :busy="busy" @send="reject" @cancel="rejecting = false" />
        <TaskEnd v-if="ending && endings.includes(ending)" :key="ending" :card="card" :how="ending" :busy="busy" :cards="data?.cards" @stop="why => end(() => stop(why))" @done="end(markDone)" @cancel="ending = undefined" />
        <p v-if="error && !gone" class="error" role="alert" data-testid="review-error">{{ error }}</p>
        <p v-if="approves && refused && !gone" class="error" role="alert" data-testid="review-refused">{{ stepRefusalText(refused) }}</p>
        </div>
        <p v-else-if="unread[top.id]" class="error review-unread" role="alert" data-testid="review-unread">
          <span>{{ tl('This task could not be read.') }}</span>
          <UButton color="neutral" variant="link" size="lg" data-testid="review-reread" @click="readFull(top.id)">{{ tl('Try again') }}</UButton>
        </p>
        <USkeleton v-else-if="!gone" class="review-skel" role="status" :aria-label="tl('Loading')" data-testid="review-loading" />
      </article>

      <div v-else-if="data" key="done" class="review-done" data-testid="review-done">
        <UIcon name="i-lucide-check-check" class="review-done-icon" />
        <p><b>{{ tl('All done') }}</b></p>
        <p class="muted">{{ items.length ? tl(`${items.length} passed over, still in the list.`) : tl('The engine takes over: approved tasks merge in their own order.') }}</p>
        <UButton v-if="items.length" color="neutral" variant="outline" size="xl" icon="i-lucide-rotate-ccw" data-testid="review-restart" @click="at = 0">{{ tl('Back to the first') }}</UButton>
      </div>
        </Transition>
      </div>
    </div>

    <template #footer>
      <div v-if="top" class="review-foot">
        <p v-if="done === 'fixing'" class="muted review-fixing" role="status" data-testid="review-fixing">{{ tl('The agent is fixing it') }}</p>
        <div class="review-buttons">
          <div class="review-choices" aria-live="polite">
            <template v-if="acts">
              <UButton color="primary" size="xl" :icon="done === 'approved' ? 'i-lucide-check-check' : 'i-lucide-check'" :class="{ confirmed: done === 'approved' }" :loading="busy && !rejecting && !ending" :disabled="rejecting || !!ending || done === 'sent'" data-testid="review-approve" @click="approve">{{ done === 'approved' ? tl('Approved') : tl('Approve') }}</UButton>
              <UButton color="error" variant="outline" size="xl" :icon="done === 'sent' ? 'i-lucide-check' : 'i-lucide-undo-2'" :class="{ confirmed: done === 'sent' }" :disabled="busy || rejecting || !!ending || done === 'approved'" data-testid="review-reject-open" @click="!done && (rejecting = true)">{{ done === 'sent' ? tl('Sent back') : tl('Reject') }}</UButton>
            </template>
            <template v-else>
              <UButton v-if="kind === 'refused' && !gone" :color="fixes ? 'neutral' : 'primary'" :variant="fixes ? 'outline' : 'solid'" size="xl" icon="i-lucide-rotate-ccw" :loading="pressing" :disabled="busy" data-testid="review-retry" @click="press">{{ tl('Try again') }}</UButton>
              <UButton color="neutral" variant="outline" size="xl" icon="i-lucide-square-arrow-out-up-right" data-testid="review-answer" @click="answer()">{{ tl('Open the task') }}</UButton>
            </template>
            <AgentButton v-if="card" :card="card" @opened="open = false" />
          </div>
          <span v-if="card" class="review-more" data-testid="review-more"><SpaceMenu :items="more" :title="card.title" :label="tl('More actions')" size="lg" /></span>
        </div>
        <nav class="review-nav" :aria-label="tl('Progress')">
          <UButton icon="i-lucide-chevron-left" color="neutral" variant="ghost" size="lg" class="icon-btn" :disabled="index === 0 || !!done" :aria-label="tl('Previous')" data-testid="review-prev" @click="go(-1)" />
          <span class="mono-label" data-testid="review-progress">{{ progress }}</span>
          <UButton icon="i-lucide-chevron-right" color="neutral" variant="ghost" size="lg" class="icon-btn" :disabled="!!done" :aria-label="tl('Next')" data-testid="review-next" @click="go(1)" />
        </nav>
      </div>
    </template>
  </AppSheet>
</template>

<style scoped>
.review { display: flex; flex-direction: column; gap: 12px; flex: 1 0 auto; min-width: 0; padding: 0 16px; }
.review p { margin: 0; }
.review-filter { display: flex; flex-wrap: wrap; gap: 6px; }
.review-all.on { background: var(--surface-2); color: var(--text); font-weight: 600; }
@media (pointer: coarse) { .review-all { min-height: 44px; } }
.review-chip { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; min-height: 32px; padding: 2px 10px; border: 1px solid var(--line-strong); background: transparent; color: var(--text-2); font: 13px/1.3 var(--mono); cursor: pointer; }
.review-chip { --chip-c: var(--text); }
.review-chip:hover { border-color: var(--chip-c); background: color-mix(in srgb, var(--chip-c) 8%, transparent); color: var(--text); }
.review-chip.on { border-color: var(--chip-c); background: color-mix(in srgb, var(--chip-c) 14%, transparent); color: var(--text); font-weight: 600; }
.review-chip-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.review-chip-n { flex: none; font-variant-numeric: tabular-nums; opacity: .85; }
@media (pointer: coarse) { .review-chip { min-height: 44px; } }
.review-stage { display: grid; min-width: 0; overflow-x: clip; }
.review-stage > * { grid-area: 1 / 1; min-width: 0; }
.review-item, .review-scroll { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.review-scroll > * { flex: none; }
/* The next task slides in, the current one out (prev: the other way). */
.review-slide-next-enter-active, .review-slide-next-leave-active, .review-slide-prev-enter-active, .review-slide-prev-leave-active { transition: transform .25s cubic-bezier(.2, .8, .2, 1); }
.review-fade-enter-active, .review-fade-leave-active { transition: opacity .15s ease-out; }
.review-slide-next-leave-active, .review-slide-prev-leave-active, .review-fade-leave-active { pointer-events: none; }
.review-slide-next-enter-from, .review-slide-prev-leave-to { transform: translateX(100%); }
.review-slide-next-leave-to, .review-slide-prev-enter-from { transform: translateX(-100%); }
.review-fade-enter-from, .review-fade-leave-to { opacity: 0; }
.review-choices .confirmed { pointer-events: none; border-color: var(--done); background: var(--done); color: var(--bg); }
.review-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.review-head h3 { flex: 1; min-width: 0; margin: 0; font: 600 16px/1.3 var(--display); overflow-wrap: anywhere; }
.review-unread { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
.review-skel { width: 100%; height: 96px; }
.review-gone { font: 12px/1.4 var(--mono); }
.review-head .icon-btn { flex: none; }
@media (pointer: coarse) { .review-head .icon-btn { width: 44px; height: 44px; } .review-hidden button { min-height: 44px; min-width: 44px; } }
.review-hidden { display: flex; align-items: center; justify-content: space-between; gap: 8px; font: 12px/1.4 var(--mono); }
.review-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--muted); font: 12px/1.4 var(--mono); }
.review-needs { display: flex; flex-wrap: wrap; gap: 4px 12px; min-width: 0; color: var(--blocked); font: 12px/1.4 var(--mono); overflow-wrap: anywhere; }
.review-needs a { color: var(--accent); }
.review-meta a { color: var(--accent); }
/* All done: icon, title, line and button grouped, centred in the body; the button at its own size. */
.review-done { display: flex; flex-direction: column; align-items: center; justify-content: center; align-self: center; gap: 8px; padding: 32px 0; text-align: center; }
.review-done > * { flex: none; }
.review:has(> .review-stage > .review-done) { min-height: 100%; }
.review-stage:has(> .review-done) { flex: 1 0 auto; }
.review-done .review-restart { margin-top: 4px; }
.review-done-icon { width: 32px; height: 32px; color: var(--done); }
.review-foot { display: grid; gap: 8px; padding: 12px 16px 0; border-top: 1px solid var(--line-soft); }
/* The ⋯ menu beside the buttons, never alone on a line of its own when they wrap (phone). */
.review-buttons { display: flex; align-items: flex-start; gap: 8px; }
.review-choices { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; min-width: 0; }
.review-fixing { margin: 0; }
.review-nav { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
@media (max-width: 699px) {
  .review-choices > * { flex: 1 1 auto; justify-content: center; }
  .review-buttons > .review-choices { flex: 1; }
  /* A field typed in (Reject's note, AppSheet `.typing`): the pinned choices
     hide, so they never cover the text; Send back stays under its field. */
  :global(.hw-sheet:has(> .typing) > [data-slot="footer"]:has(.review-foot)) { display: none; }
}
</style>
