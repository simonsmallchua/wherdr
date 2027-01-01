<script setup lang="ts">
// The board: Your turn first, then the columns of the project's template
// (To do / Working / Done for all projects, with the step on the card). A
// card's indicator is the live state of the agent holding its step. The lanes read
// the board's summary (boardSummary.ts); a card's sheet reads its whole card on its own.
import { featureCard, featureView, withFeatures } from '#shared/pm/featureCard'
import { asker, boardLanes, boardTags, canStart, canStop, linkLabel, mainLink, statusText, waitsFor, type BoardMachine, type Card } from '#shared/pm/board'
import type { BoardSummary, SummaryCard } from '#shared/pm/boardSummary'
import type { Task } from '#shared/pm/run'
import { RESUMES } from '#shared/pm/stop'
import { cardTime } from '#shared/pm/times'
import { shownTaskId, storedTaskId } from '#shared/pm/projectKey'
import type { Pane } from '#shared/types'
import { PHONE_QUERY } from '~/utils/layoutMode'
import { projectOption } from '~/utils/projectOption'
import type { FunctionalComponent } from 'vue'

const { back, pending } = useViewBack()

// Two summary reads: the active cards first (every lane but Done), so they paint at once, then the
// done ones, in a read of their own once those painted. Archived tasks are only counted.
// The last summary is kept (useBoard): going back to the board paints it at once, then reads again.
const { active, done } = useBoard()
const data = computed(() => {
  const a = active.value, ids = new Set(a?.cards.map(c => c.id))
  return a && { ...a, cards: [...a.cards, ...done.value.filter(c => !ids.has(c.id))] } // a card that just left Done once
})
const error = ref('')
// Keep cached lanes visible on return, but distinguish them from a fresh read.
const opening = ref(true)
function retry() {
  error.value = ''
  opening.value = true
  load()
}
const loadFailed = ref(false)
// The filters, also from an in-app link (/board?project=CO&tag=ui,
// shared/appLinks.ts), read again when the board is already open.
const route = useRoute()
const router = useRouter()
const queried = (v: unknown) => (typeof v === 'string' ? v : '')
// The project picker: Follow machine tab (the projects the home tab picked
// shows, projectOnBar), All projects, or one project. The user's pick follows
// them across devices; never picked, it is Follow once machine groups exist.
// A link's project shows without replacing it.
const linked = ref(queried(route.query.project).toUpperCase())
watch(() => queried(route.query.project), (p) => { linked.value = p.toUpperCase() })
const known = (key: string) => !data.value || data.value.projects.some(p => p.key === key)
const boardPick = computed(() => {
  const saved = linked.value || boardProject.value
  return saved && (saved === BOARD_FOLLOW || saved === BOARD_ALL || known(saved)) ? saved : machineGroups.value.length ? BOARD_FOLLOW : BOARD_ALL
})
const project = computed(() => (boardPick.value === BOARD_FOLLOW || boardPick.value === BOARD_ALL ? '' : boardPick.value)) // '' = several projects
// A workspace picked: its features and all its members' tasks, in the phases' columns.
const workspace = computed(() => (data.value?.projects.find(p => p.key === project.value)?.kind === 'workspace' ? project.value : ''))
const inWorkspace = (key: string) => key === workspace.value || data.value?.projects.find(p => p.key === key)?.workspace === workspace.value
const shownProject = (key: string) => (workspace.value ? inWorkspace(key) : project.value ? key === project.value : boardPick.value !== BOARD_FOLLOW || projectOnBar(key))
const projectPick = computed({ get: () => boardPick.value, set: (v: string) => { linked.value = ''; boardProject.value = v } })
const tag = ref(queried(route.query.tag)) // '' = every tag
watch(() => queried(route.query.tag), (g) => { tag.value = g })
// Phone cards and links use ?task as the sheet's only history entry.
// A gesture removes it without asking the router to go back again.
const open = ref<string | null>(typeof route.query.task === 'string' ? route.query.task : null)
type TaskAction = 'stop' | 'check' | 'report'
const action = ref<TaskAction>()
watch(() => route.query.task, (id) => {
  if (open.value || typeof id !== 'string') action.value = undefined
  open.value = typeof id === 'string' ? id : null
})
function show(id: string, initialAction?: TaskAction) {
  action.value = initialAction
  if (matchMedia(PHONE_QUERY).matches) void openTaskSheet(id)
  else open.value = id
}
function closeTask() {
  open.value = null
  action.value = undefined
  closeTaskSheet()
}

let reading = 0 // board reads in flight
let latest = 0 // the newest read: an older one answering late (a poll's, before a delete) is dropped
const { refreshing, refreshed } = useViewRefresh(load)
let stored: { active?: BoardSummary, done?: SummaryCard[] } = {} // what this view stored last
async function load() {
  const n = ++latest
  reading++
  try {
    const a = await api<BoardSummary>('/api/pm/board?view=summary&cards=active')
    if (n !== latest) return
    active.value = a; error.value = ''; loadFailed.value = false; loadCoordinators()
    await nextTick()
    const d = (await api<BoardSummary>('/api/pm/board?view=summary&cards=done')).cards
    if (n !== latest) return
    // An unchanged read (304) returns the same objects: nothing to store again.
    if (active.value !== stored.active || d !== stored.done) storeBoard(stored = { active: active.value!, done: d })
    done.value = d
    refreshed()
  }
  catch (e) {
    if (n === latest) {
      loadFailed.value = true
      error.value = (e as Error).message
    }
  }
  finally {
    reading--
    if (n === latest) opening.value = false
  }
}
let timer: ReturnType<typeof setInterval> | undefined
// A poll tick skips while a read is still in flight: a slow link never runs two at once.
// A tick also reads the open sheet's card again.
const poll = () => { if (reading) return; if (open.value) readCard(open.value); load() }
onMounted(() => { load(); timer = setInterval(poll, 10_000) })
onBeforeUnmount(() => { latest++; clearInterval(timer) })
watch(taskSheetTick, load) // an action in a task's sheet, also read by Tasks to handle

// An agent asking a question or a permission puts its card in Your turn too.
type Lite = Pick<Card, 'holder' | 'terminal' | 'yourTurn'> & { state?: { done?: boolean }, updating?: true }
const waitsForYou = (c: Lite) => { const p = paneOf(c); return !!p && hasAgent(c) && statusKey(p) === 'blocked' }
const agentTurn = <C extends Lite>(c: C): C => (!c.yourTurn && waitsForYou(c) ? { ...c, yourTurn: tl('Answer the agent', 'Réponds à l’agent'), updating: undefined } : c)
const fullCards = computed(() => (data.value?.cards ?? [])
  .filter(c => shownProject(c.project) && (!tag.value || c.tags.includes(tag.value)))
  .map(agentTurn))
// Its agent works (the user replied to it, or it redoes something): the card shows it working with its
// agent, not Your turn, until it is idle again, unless it needs a person (needsPerson). Only what the
// lanes show: the task keeps its step, and its sheet keeps the full card (fullCards).
const shownCards = computed(() => fullCards.value
  .map(c => (c.yourTurn && !c.hidden && taskAgentWorking(c.id) && !c.needsPerson ? { ...c, yourTurn: undefined } : c)))
// Each feature placed by its sub-tasks; with a workspace picked, its sub-tasks
// fold into its card unless the switch shows them in their columns too.
const unfold = ref(false)
const cards = computed(() => withFeatures(shownCards.value, !!workspace.value && !unfold.value))
const featureOf = (c: SummaryCard) => featureView(c, shownCards.value)
const tagPick = noneModel(tag)
const projectItems = computed(() => [{ label: tl('Follow machine tab'), value: BOARD_FOLLOW }, { label: tl('All projects', 'Tous les projets'), value: BOARD_ALL }, ...(data.value?.projects ?? []).map(p => projectOption(p))])
const tagItems = computed(() => [{ label: tl('Tags', 'Étiquettes'), value: NONE }, ...tags.value.map(x => ({ label: x, value: x }))])
const tags = computed(() => boardTags((data.value?.cards ?? []).filter(c => shownProject(c.project))))
// The header's coordinator button: the project's; none on All projects (Alfred has no autopilot).
const coordinator = computed(() => (project.value ? coordinators.value.find(c => c.project === project.value) : undefined))
// The project's Machines view (its sheet, General tab); with several projects, the list.
const machinesLink = computed(() => (project.value ? `/settings?section=projects&project=${encodeURIComponent(project.value)}&tab=general&target=project.machines` : '/settings?section=projects'))
const columns = computed(() => (project.value && !workspace.value ? data.value?.projects.find(p => p.key === project.value)?.columns ?? [] : null))
// Your turn's call, as turnText words it (the server's when it differs from yourTurn).
const turnOf = (c: SummaryCard) => c.yourTurn && (c.turn ?? c.yourTurn)
const lanes = computed(() => boardLanes(cards.value, columns.value, c => (!!turnOf(c) || c.mergeStuck !== undefined) && !c.updating))
// Before the first read: lanes of shapes, not empty lanes counting 0 (nor the
// default lanes before a project's own columns); none for a short read.
const skeleton = useDelayedFlag(computed(() => !data.value && !error.value))
const PHASE_LABEL: Record<string, string> = { 'your-turn': 'Your turn', 'todo': 'To do', 'working': 'Working', 'done': 'Done' }
const laneLabel = (id: string) => (columns.value && id !== 'your-turn' ? id : t(PHASE_LABEL[id]!))
// Where its PR and merge stand, one line: 'PR open · waiting for checks (smoke)', 'merged 14:05'.
// The card's branch line, only for a task that goes elsewhere than its project's working branch.
const baseOf = (c: Pick<Card, 'project'>) => data.value?.projects.find(p => p.key === c.project)?.base
const branchOf = (c: SummaryCard) => { const b = baseOf(c), l = c.line; return b && l && l.base !== b ? l : undefined }
const statusOf = (c: SummaryCard) => { const s = c.status; return s && { ...s, text: tl(statusText(s, at => fmtWhen(new Date(at).toISOString()))) } }
const showStep = (c: SummaryCard, lane: string) => c.step && (!columns.value || lane === 'your-turn')
// '12 min in review' while it works (the step in it), '42 min' from start to done.
const timeOf = (c: SummaryCard) => cardTime(c, Date.now())

// The holder's pane, by its herdr-core address; none for holder: none.
const hasAgent = (c: Lite) => c.holder !== 'none' && !c.state?.done
const paneOf = (c: Pick<Card, 'terminal'>): Pane | undefined => (c.terminal ? herdrState.value?.panes.find(p => p.coreAddress === c.terminal) : undefined)
const live = (c: SummaryCard) => {
  const p = paneOf(c)
  return p ? { key: statusKey(p), label: `${t(c.holder === 'reviewer' ? 'Reviewer' : 'Worker')}: ${statusLabel(p)}` } : { key: 'inactive', label: tl('No agent running', 'Aucun agent lancé') }
}
// The card's menu: Start for a task to do (not one waiting for others: its
// card says which), Start on… another machine the project allows, Stop (confirmed in the task's sheet), how a stopped task
// goes on, Check on GitHub for a task at its merge step or archived with a PR
// (its sheet opens with the result), or Delete for a task never started (confirmed). It opens on right
// click and long press of the card; its ••• button shows only when the menu
// has more than Open (a tap already opens the task).
const cardMenu = useRowMenu()
const tap = (c: SummaryCard) => { if (cardMenu.swallowClick()) return; const p = askingPane(c); if (p) navigateTo(panePath(p.id)); else show(c.id) }
// A tap goes where the user acts: the conversation of the agent that asks (a
// question, a permission) when it is on screen here; else the task's sheet, on
// its To do tab when it waits for the user. The sheet stays in the menu.
const askingPane = (c: SummaryCard) => (c.yourTurn && (asker(c) || waitsForYou(c)) ? paneOf(c) : undefined)
const act = (fn: () => Promise<unknown>) => fn().then(load, (e: Error) => { error.value = e.message })
const menuOf = (c: SummaryCard): MenuItem[] => (c.kind === 'feature' ? [] : [
  ...(askingPane(c) ? [{ label: c.holder === 'reviewer' ? tl('Open the reviewer', 'Ouvrir le relecteur') : tl('Open the agent', 'Ouvrir l’agent'), icon: 'i-lucide-terminal', run: () => navigateTo(panePath(askingPane(c)!.id)) }] : []),
  { label: askingPane(c) ? tl('Open the task') : tl('Open', 'Ouvrir'), icon: 'i-lucide-panel-right-open', run: () => show(c.id) },
  ...(canStart(c) && !waiting(c).length ? [{ label: c.sameFiles ? tl('Start anyway') : tl('Start', 'Lancer'), icon: 'i-lucide-play', run: () => act(() => startTaskApi(c.id, undefined, c.sameFiles ? true : undefined)) }] : []),
  ...(canStart(c) && !waiting(c).length && machinesOf(c) ? [{ label: tl('Start on…'), icon: 'i-lucide-server', run: () => openMenu(startOn(c), tl('Start on')) }] : []),
  ...(c.yourTurn && !c.state?.done && !c.report ? [{ label: tl('Report a problem…'), icon: 'i-lucide-flag', run: () => show(c.id, 'report') }] : []),
  ...(canStop(c) ? [{ label: tl('Stop…', 'Arrêter…'), icon: 'i-lucide-square', danger: true, run: () => show(c.id, 'stop') }] : []),
  ...(c.checkable ? [{ label: tl('Check on GitHub'), icon: 'i-lucide-refresh-cw', run: () => show(c.id, 'check') }] : []),
  ...(c.stopped ? RESUMES.map(how => ({ label: tl(...RESUME_LABEL[how]), danger: how === 'archive', run: () => act(() => resumeTaskApi(c.id, how)) })) : []),
  ...(c.removable ? [{ label: tl('Delete…', 'Supprimer…'), icon: 'i-lucide-trash-2', danger: true, run: () => act(() => removeTaskApi(c.id)) }] : []),
])
// A project that allows other machines: Start on one of them (Start alone: its own).
const machinesOf = (c: Pick<Card, 'project'>) => data.value?.projects.find(p => p.key === c.project)?.machines
const startNote = (m: BoardMachine, home: boolean) => (m.online && home ? tl('The project\'s own machine') : machineNote(m, tl('Checked when the task starts')))
const startOn = (c: SummaryCard): MenuItem[] => (machinesOf(c) ?? []).map((m, i) => ({
  label: m.label, desc: startNote(m, i === 0), disabled: !m.online, run: () => act(() => startTaskApi(c.id, m.key, c.sameFiles ? true : undefined)),
}))
const waiting = (c: Pick<Card, 'phase' | 'after'>) => (c.phase === 'todo' ? waitsFor(c, data.value?.cards ?? []) : [])

// Add a task: the board's project preselected; the board is read again at
// once; a refused Start now is said on the board, the task stays added.
// ?add=1 (the ⌘K palette's New task): the Add a task sheet opens.
const adding = ref(false)
watch(() => route.query.add, (a) => { if (a === '1') { adding.value = true; router.replace({ query: { ...route.query, add: undefined } }) } }, { immediate: true })
function added(task: Task, refused?: string) {
  load().then(() => { if (refused) error.value = `${shownTaskId(data.value?.projects ?? [], task.id)}: ${refused}` })
}
// By any key its project had, in any case (a link may name a former key: /board?task=WHR-5 after WHR became WD).
const openId = computed(() => storedTaskId(data.value?.projects ?? [], open.value) ?? open.value)
// The sheet's card, read on its own when it opens (GET /api/pm/archived?id=, any task: archived, or
// not among the shown cards): whole, with its Your turn even while its agent works (its actions, Report a problem).
const whole = useArchivedCard(() => open.value, () => true)
// Until it is read, the sheet opens at once on the summary's title, id and badge (cardHead).
const head = computed(() => (open.value ? cardHead(open.value, data.value?.cards, openId.value!) : null))
const selected = computed(() => {
  const c = whole.value && agentTurn(whole.value)
  return c?.kind === 'feature' ? featureCard(c, fullCards.value) : c || head.value
})
// The Done column's footer: how many tasks of the shown projects are archived; it opens their list.
const doneLane = computed(() => (columns.value ? columns.value.at(-1) : 'done'))
const shownKeys = computed(() => (data.value?.projects ?? []).map(p => p.key).filter(shownProject))
const archivedCount = computed(() => shownKeys.value.reduce((n, k) => n + (data.value?.archived?.[k] ?? 0), 0))
const archiveOpen = ref(false)
// Done draws its 20 newest cards (the server sends them newest first); its N more button the rest.
const DONE_SHOWN = 20
const doneAll = ref(false)
const laneCards = (l: { id: string, cards: SummaryCard[] }) => (l.id === doneLane.value && !doneAll.value ? l.cards.slice(0, DONE_SHOWN) : l.cards)
// A card's menus (UContextMenu, UDropdownMenu) mount only on the card the pointer or focus is on:
// none for every card up front. On a touch screen the long press opens the sheet (useRowMenu): none at all.
const armed = ref<string | null>(null)
const UContextMenu = resolveComponent('UContextMenu')
const Plain: FunctionalComponent = (_, { slots }) => slots.default?.()
Plain.inheritAttrs = false
const menuShell = (id: string) => (!sheetMenus.value && armed.value === id ? UContextMenu : Plain)
// Arming redraws the card inside its menu: a keyboard focus moves to the redrawn button.
function arm(id: string, e?: FocusEvent) {
  if (armed.value === id) return
  armed.value = id
  const wrap = e?.currentTarget as HTMLElement | undefined, testid = (e?.target as HTMLElement | undefined)?.dataset?.testid
  if (wrap && testid && !sheetMenus.value) nextTick(() => wrap.querySelector<HTMLElement>(`[data-testid="${testid}"]`)?.focus())
}
const openArchived = (c: Card) => { keepArchivedCard(c); show(c.id) }
// To review opens on the board's project when one is picked (a workspace: its own key, no chip, so All); the button counts what it opens on.
const reviewProject = computed(() => (project.value && !workspace.value ? project.value : undefined))
const toReview = computed(() => (data.value?.cards ?? []).filter(c => reviewWaitsSummary(c) && (!reviewProject.value || c.project === reviewProject.value)).length)
</script>

<template>
  <section id="board" data-wherdr="board" class="view board" data-testid="board">
    <header class="board-top">
      <UButton icon="i-lucide-chevron-left" color="neutral" variant="ghost" size="lg" class="icon-btn back" :aria-label="t('Back')" data-testid="board-back" :loading="pending" @click="back" />
      <h1 class="display">{{ tl('Board', 'Tableau') }}</h1>
      <SetupButton />
      <UButton :color="toReview ? 'warning' : 'neutral'" :variant="toReview ? 'solid' : 'outline'" size="lg" data-testid="board-review" @click="showReview(true, reviewProject)">
        {{ tl('To review') }}<span v-if="toReview" class="mono-label board-review-n" data-testid="board-review-n">· {{ toReview }}</span>
      </UButton>
      <UButton icon="i-lucide-plus" color="neutral" variant="outline" size="lg" class="board-add" :aria-label="tl('Add a task', 'Ajouter une tâche')" :disabled="!data?.projects.length" data-testid="board-add" @click="adding = true">
        <span class="board-add-label">{{ tl('Add task', 'Ajouter') }}</span>
      </UButton>
      <ProjectSelect v-model="projectPick" :items="projectItems" size="lg" class="board-select" :aria-label="tl('Project', 'Projet')" data-testid="board-project" />
      <USelect v-if="tags.length || tag" v-model="tagPick" :items="tagItems" size="lg" class="board-select" :aria-label="tl('Tag', 'Étiquette')" data-testid="board-tag" />
      <UButton icon="i-lucide-server" color="neutral" variant="ghost" size="lg" class="icon-btn" :to="machinesLink" :aria-label="tl('Machines')" :title="tl('Machines')" data-testid="board-machines" />
      <CoordinatorButton v-if="coordinator" :c="coordinator" open />
    </header>
    <OfflineNote v-if="netDown" :label="data ? t('Offline · Showing older cards') : t('Offline')" />
    <ConnectingTag view="board" :kept="!!data" :refreshing="refreshing" />
    <div class="board-body">
    <label v-if="workspace" class="board-unfold muted"><USwitch v-model="unfold" size="lg" data-testid="board-unfold" />{{ tl('Sub-tasks in their columns too') }}</label>
    <p v-if="error && !netDown" class="error board-note">{{ error }} <UButton v-if="loadFailed" color="neutral" variant="link" @click="retry">{{ t('Try again') }}</UButton></p>
    <!-- The connection status speaks for a disrupted read. -->
    <p v-else-if="opening && !refreshing" class="muted board-note board-loading" role="status" data-testid="board-loading">
      <UIcon name="i-lucide-loader-circle" class="spin" aria-hidden="true" />{{ t('Loading board…') }}
    </p>
    <p v-else-if="data && !data.cards.length" class="muted board-note">{{ tl('No task yet.', 'Aucune tâche pour l’instant.') }}</p>
    <div v-if="!data && skeleton" class="board-lanes" role="status" :aria-label="tl('Loading')" aria-busy="true" data-testid="board-skeleton">
      <section v-for="n in 3" :key="n" class="board-lane" aria-hidden="true">
        <h2 class="mono-label"><USkeleton as="i" class="board-skel-title" :style="{ width: `${90 - n * 12}px` }" /></h2>
        <div v-for="m in 4 - n" :key="m" class="board-card"><USkeleton as="i" class="board-skel-line" :style="{ width: `${78 - m * 12}%` }" /><USkeleton as="i" class="board-skel-line small" style="width: 30%" /></div>
      </section>
    </div>
    <div v-else-if="data" class="board-lanes">
      <section v-for="l in lanes" :key="l.id" class="board-lane" :class="{ mine: l.id === 'your-turn' }" :data-lane="l.id" data-testid="board-lane">
        <h2 class="mono-label">{{ laneLabel(l.id) }} <span>{{ l.cards.length }}</span></h2>
        <div v-for="c in laneCards(l)" :key="c.id" class="board-card-wrap" :class="{ 'has-menu': menuOf(c).length > 1 }" @pointerenter="arm(c.id)" @focusin="arm(c.id, $event)">
        <FeatureCard v-if="c.kind === 'feature'" :card="c" :view="featureOf(c)" @open="show" />
        <component :is="menuShell(c.id)" v-else :disabled="sheetMenus" :items="cardMenu.dropdown(() => menuOf(c))" :press-open-delay="700" :ui="{ content: 'hw-dropdown' }" @update:open="cardMenu.opened">
        <button type="button" class="board-card" data-testid="board-card" :data-task="c.id" v-on="cardMenu.on(() => menuOf(c), c.title)" @click="tap(c)">
          <span class="board-card-head">
            <span v-if="hasAgent(c)" class="card-state" :class="live(c).key" role="img" :aria-label="live(c).label" :title="live(c).label" data-testid="holder-state"><i /></span>
            <b>{{ c.title }}</b>
          </span>
          <small class="mono-label board-card-id"><ProjectBadge :text="c.shown" :color="c.color" copy /><template v-if="c.machine"> · <span data-testid="board-machine">{{ c.machine }}</span></template><template v-if="timeOf(c)"> · <span data-testid="board-time">{{ timeOf(c) }}</span></template><template v-else-if="showStep(c, l.id)"> · {{ c.step }}</template></small>
          <small v-if="statusOf(c)" class="board-status" :class="statusOf(c)!.tone" :title="tl(statusOf(c)!.text)" data-testid="board-status">{{ tl(statusOf(c)!.text) }}</small>
          <BranchLine v-if="branchOf(c)" :line="branchOf(c)!" compact />
          <SetupFallbackNote v-if="c.setupFallback" :reason="c.setupFallback" />
          <!-- A merge stuck on its worker (even in Your turn): no spinner, the sheet's Start the worker. -->
          <span v-if="c.mergeStuck" class="board-badge" :title="tl(c.mergeStuck)" data-testid="board-merge-stuck"><UIcon name="i-lucide-triangle-alert" aria-hidden="true" />{{ tl('Merge waits for its worker') }}</span>
          <span v-else-if="turnOf(c)" class="board-badge" data-testid="board-badge">{{ turnOf(c) }}</span>
          <!-- An accepted merge on its way: Merging until it ends, what it waits for on the status line above (none while its checks are red). -->
          <span v-else-if="c.merging" class="board-badge board-merging" role="status" :aria-label="`${tl('Merging')}: ${c.merging}`" data-testid="board-merging"><UIcon name="i-lucide-loader-circle" class="spin" aria-hidden="true" />{{ tl('Merging') }}</span>
          <small v-if="c.report" class="board-status wait" :title="c.report.text" data-testid="board-report">{{ tl('Problem reported') }} {{ fmtTime(c.report.at) }}</small>
          <small v-else-if="c.parked?.room" class="muted" :title="c.parked.need" data-testid="board-parked">{{ tl(`Paused: waiting for room on ${c.parked.room}`) }}</small>
          <small v-else-if="c.parked" class="muted" :title="c.parked.need" data-testid="board-parked">{{ tl('Waits for', 'Attend') }} {{ shownTaskId(data?.projects ?? [], c.parked.on) }}: {{ c.parked.need }}</small>
          <small v-else-if="waiting(c).length" class="muted" data-testid="board-waits">{{ tl('Waits for', 'Attend') }} {{ waiting(c).map(id => shownTaskId(data?.projects ?? [], id)).join(', ') }}</small>
          <!-- Stalled, the machine may still fix it: a warning only; after 30 min it is Your turn. -->
          <small v-if="c.stall && !c.yourTurn" class="board-stall" :title="c.stall.reason" data-testid="board-stall"><UIcon name="i-lucide-triangle-alert" aria-hidden="true" />{{ t(c.stall.reason) }}</small>
          <span v-if="c.tags.length || c.links.length" class="board-tags">
            <span v-for="tag in c.tags.slice(0, 2)" :key="tag" class="board-chip">{{ tag }}</span>
            <span v-if="c.tags.length > 2" class="board-chip">+{{ c.tags.length - 2 }}</span>
            <a v-if="mainLink(c)" :href="mainLink(c)!.url" target="_blank" rel="noopener" class="board-chip" data-testid="board-link" @click.stop>{{ linkLabel(mainLink(c)!) }}</a>
          </span>
        </button>
        </component>
        <template v-if="menuOf(c).length > 1">
        <UDropdownMenu v-if="!sheetMenus && armed === c.id" :items="toDropdown(menuOf(c))" :content="{ align: 'end', sideOffset: 4 }" :ui="{ content: 'hw-dropdown' }">
          <UButton icon="i-lucide-ellipsis" color="neutral" variant="ghost" size="lg" class="icon-btn board-card-menu" :aria-label="tl('Task menu', 'Menu de la tâche')" data-testid="card-menu" />
        </UDropdownMenu>
        <UButton v-else-if="sheetMenus" icon="i-lucide-ellipsis" color="neutral" variant="ghost" size="lg" class="icon-btn board-card-menu" :aria-label="tl('Task menu', 'Menu de la tâche')" data-testid="card-menu" @click="openMenu(menuOf(c), c.title)" />
        <UButton v-else icon="i-lucide-ellipsis" color="neutral" variant="ghost" size="lg" class="icon-btn board-card-menu" :aria-label="tl('Task menu', 'Menu de la tâche')" data-testid="card-menu" />
        </template>
        </div>
        <button v-if="l.id === doneLane && !doneAll && l.cards.length > DONE_SHOWN" type="button" class="board-archived muted" data-testid="board-done-more" @click="doneAll = true">
          {{ l.cards.length - DONE_SHOWN }} {{ tl('more') }} · <span>{{ tl('show') }}</span>
        </button>
        <button v-if="l.id === doneLane && archivedCount" type="button" class="board-archived muted" data-testid="board-archived" @click="archiveOpen = true">
          {{ archivedCount }} {{ tl('archived') }} · <span>{{ tl('show') }}</span>
        </button>
      </section>
    </div>
    </div>
    <ArchivedSheet v-if="archiveOpen" :projects="shownKeys" @pick="openArchived" @closed="archiveOpen = false" />
    <AddTaskSheet v-if="adding && data" v-model:open="adding" :projects="data.projects" :cards="data.cards" :project="project" @added="added" />
    <TaskSheet v-if="selected" :key="`${selected.id}:${action}`" :card="selected" :loading="!whole" :waits-for="waiting(selected)" :cards="data?.cards" :pane="paneOf(selected)" :project-base="baseOf(selected)" :stopping="action === 'stop'" :checking="action === 'check'" :reporting="action === 'report'" @closed="closeTask" @changed="taskChanged" />
  </section>
</template>

<style scoped>
.board { color: var(--text); }
.board-top { flex: none; display: flex; align-items: center; gap: 8px; min-height: calc(44px + var(--safe-top, 0px)); padding: var(--safe-top, 0px) 8px 0; border-bottom: 1px solid var(--line); }
.board-top h1 { flex: 1; margin: 0; font-size: 20px; }
.board-review-n { margin-left: 6px; color: inherit; }
.board-top [data-testid="board-review"] { flex: none; white-space: nowrap; }
/* Phone: Add is an icon, and the heading is for screen readers only, so the project picker keeps its room. */
@media (max-width: 899px) {
  .board-add { width: 44px; justify-content: center; }
  .board-add-label { display: none; }
  .board-top h1 { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .board-top [data-testid="board-review"] { margin-right: auto; }
  /* A picked project (its badge, then its name, cut with an ellipsis) and Autopilot crowd the
     header: it wraps to a second row instead of running off the screen. */
  .board-top:has(.project-select-value) { flex-wrap: wrap; row-gap: 4px; padding-bottom: 4px; }
}
.board-top :deep(.board-select) { min-width: 0; flex: 0 1 auto; }
.board-note { padding: 12px 16px; }
/* A short read says nothing and moves nothing: the line takes its room after 300 ms. */
.board-loading { display: flex; align-items: center; gap: 8px; animation: board-late 0s .3s backwards; }
@keyframes board-late { from { height: 0; padding-block: 0; overflow: hidden; opacity: 0; } }
.board-unfold { flex: none; display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 16px; border-bottom: 1px solid var(--line); font-size: 13px; cursor: pointer; }
.board-body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow-y: auto; overscroll-behavior: contain; }
.board-lanes { flex: 1 0 auto; min-height: 0; display: flex; flex-direction: column; overflow-y: auto; overscroll-behavior: contain; padding-bottom: var(--safe-bottom, 0px); }
.board-lane { flex: none; border-bottom: 1px solid var(--line); padding: 12px 16px; display: flex; flex-direction: column; gap: 8px; }
.board-lane h2 { margin: 0; display: flex; justify-content: space-between; color: var(--muted); }
.board-lane.mine h2 { color: var(--blocked); }
.board-card-wrap { position: relative; display: flex; flex-direction: column; }
.board-card-menu { position: absolute; top: 0; right: 0; }
.board-card-wrap.has-menu .board-card-head { padding-right: 36px; }
.board-archived { align-self: flex-start; min-height: 44px; padding: 0; border: 0; background: none; font-size: 12px; text-align: left; cursor: pointer; }
.board-archived span { text-decoration: underline; text-underline-offset: 3px; }
.board-card { display: flex; flex-direction: column; gap: 4px; text-align: left; padding: 10px 12px; min-height: 44px; border: 1px solid var(--line); background: var(--surface); color: var(--text); }
.board-card:active { background: var(--surface-2); }
/* Skeleton lines at the heights of a card's title and id lines. */
.board-skel-title { height: 10px; }
.board-skel-line { height: 14px; margin: 2px 0; }
.board-skel-line.small { height: 11px; margin: 4px 0 2px; }
.board-card-head { display: flex; align-items: center; gap: 8px; }
.board-status { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--muted); }
.board-status.wait { color: var(--working); }
.board-merging { display: inline-flex; align-items: center; gap: 4px; border-color: var(--working); color: var(--working); }
.board-merging .spin { animation: spin .8s linear infinite; }
.board-status.bad { color: var(--danger); }
.board-status.ok { color: var(--done); }
.board-stall { display: flex; align-items: center; gap: 4px; min-width: 0; font-size: 12px; color: var(--blocked); }
.board-stall span { flex: none; }
@media (min-width: 900px) {
  .board-body { overflow-y: hidden; }
  .board-lanes { flex: 1; flex-direction: row; align-items: stretch; overflow-x: auto; }
  .board-lane { flex: 1 0 220px; max-width: 360px; border-bottom: 0; border-right: 1px solid var(--line); }
}
</style>
