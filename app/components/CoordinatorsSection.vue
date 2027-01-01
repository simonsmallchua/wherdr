<script setup lang="ts">
// The COORDINATORS section under Alfred (AlfredRow, which coordinates all projects) at
// the top of the agent list. All shows running, stopped and never started (Start)
// conversations; a machine or group only shows those running there. One tap opens a conversation,
// or asks whether to resume the stopped one or start a new one (one stopped for being idle resumes at once). Its menu (right click, or long
// press on a touch screen) opens its board, its settings or autopilot tab,
// renames it inline, mutes it, restarts it with another agent (which becomes
// its default) or stops it. Hidden while project management is off.
// A workspace's coordinator (workspaces.md) shows as its workspace's row:
// its members' tasks working and waiting for the user, and their
// key badges (a small square on one with a task waiting), which a tap expands into
// the list (one tap opens a member's board), each member with its own counts.
// Every row, stopped or not started too, says after its state how many of its tasks need the user
// ("2 need you"), then, but on a workspace's, how many work, then the memory and processor cores
// it and its tasks use, each where the line has room. That first link leads to the waiting task
// (openWaiting), those figures to their detail (CoordinatorUsageSheet).
// Their order is the user's (drag a row by its handle, or long press it on a
// phone), and Move to hidden (or a drop on the group) puts one in the Hidden
// group at the end, collapsed; one there that needs the user shows above.
// Show, on the header (this device): all of them, the active ones, or those working
// (coordinatorActivity.ts), and in a workspace such members.
import { canResume, liveCounts, type CoordinatorAgent, type CoordinatorView } from '#shared/pm/coordinator'
import type { Pane } from '#shared/types'
import { coordinatorShown, memberShown, type CoordinatorShow } from '#shared/pm/coordinatorActivity'
import { HIDDEN_MARK, dropSlots, orderKeys } from '#shared/pm/coordinatorOrder'
import { stopsWoken } from '#shared/pm/autopilot'
import { AGY_MODELS, validModel } from '#shared/pm/workflow'
import { paneGroup } from '#shared/spaces'
import { machineOnTab } from '~/utils/projectTabs'

const busy = ref('')
const error = ref('')
const rows = computed(() => {
  const selection = machineBarSelection.value
  return projectCoordinators.value.filter((c) => {
    const p = coordinatorPane(c)
    return machineOnTab(livePaneBase(p), selection) && (!!p || coordinatorStopped(c) || coordinatorNotStarted(c))
  })
})

// The user's order, and the Hidden group (collapsed by default, this device).
const sorted = computed(() => {
  const by = new Map(rows.value.map(c => [c.project, c]))
  return orderKeys([...by.keys()], coordinatorOrder.value).map(k => by.get(k)!)
})
// Show: the projects whose task agents work or wait now, then the rows and members it keeps.
const SHOW: Record<CoordinatorShow, { label: string, tip: string, none?: string }> = {
  all: { label: tl('All'), tip: tl('Every coordinator, stopped ones too') },
  active: { label: tl('Active'), tip: tl('Coordinators that are running, even if idle'), none: tl('No active coordinators') },
  working: { label: tl('Working'), tip: tl('A coordinator at work now, or with a task working or waiting for you'), none: tl('No coordinators working') },
}
const showItems = computed(() => (Object.keys(SHOW) as CoordinatorShow[]).map(s => ({
  label: SHOW[s].label, tip: SHOW[s].tip, type: 'checkbox' as const, checked: coordinatorsShow.value === s, onUpdateChecked: () => { coordinatorsShow.value = s },
})))
const atWork = computed(() => new Set((herdrState.value?.panes ?? []).filter(p => p.task && !paneStale(p) && ['working', 'blocked'].includes(paneGroup(p))).map(p => p.task!.replace(/-\d+$/, ''))))
const visible = computed(() => sorted.value.filter((c) => {
  const p = coordinatorPane(c)
  return coordinatorShown(coordinatorsShow.value, c, { running: !!p, status: p && !paneOfflineLabel(p) ? statusKey(p) : undefined, atWork: atWork.value })
}))
const membersShown = (c: CoordinatorView) =>
  (c.workspace?.members ?? []).filter(m => memberShown(coordinatorsShow.value, m, { running: !!coordinatorPane(c), atWork: atWork.value }))
const isHidden = (c: CoordinatorView) => coordinatorsHidden.value.includes(c.project)
const needsYou = (c: CoordinatorView) => { const p = coordinatorPane(c); return !!p && paneGroup(p) === 'blocked' }
const hiddenRows = computed(() => visible.value.filter(c => isHidden(c) && !needsYou(c)))
const groups = computed(() => [
  { key: 'main', list: visible.value.filter(c => !hiddenRows.value.includes(c)) },
  { key: 'hidden', list: hiddenRows.value },
])
const hiddenOpen = ref(false)
const setHidden = (c: CoordinatorView, on: boolean) => {
  coordinatorsHidden.value = [...coordinatorsHidden.value.filter(k => k !== c.project), ...(on ? [c.project] : [])]
}
const list = ref<HTMLElement | null>(null)
const dnd = useDragOrder(list, (slots, moved) => {
  const shownHidden = sorted.value.filter(c => isHidden(c) && needsYou(c)).map(c => c.project)
  const next = dropSlots(slots, hiddenOpen.value ? [] : hiddenRows.value.map(c => c.project), { order: coordinatorOrder.value, hidden: coordinatorsHidden.value }, shownHidden, moved)
  coordinatorOrder.value = next.order
  coordinatorsHidden.value = next.hidden
})

const checking = ref(false)
async function run(c: CoordinatorView, fn: () => Promise<unknown>, checkOnly = false) {
  busy.value = c.project
  checking.value = checkOnly
  error.value = ''
  try { await fn() }
  catch (e) { showError(c, e) }
  finally { busy.value = '' }
}
const checkDelivery = (c: CoordinatorView) => run(c, async () => {
  try {
    const r = await api<{ unconfirmed?: number }>('/api/pm/coordinator-check', { project: c.project })
    if (r.unconfirmed) error.value = tl('Still not confirmed: read its conversation before writing it again. Nothing was sent.')
  } finally { await loadCoordinators() }
}, true)
const sendAgain = (c: CoordinatorView) => run(c, async () => {
  await api('/api/pm/coordinator-start', { project: c.project, resend: true })
  await loadCoordinators()
})
// A failed start is said on its row, not a second time under the list.
const showError = (c: CoordinatorView, e: unknown) => {
  const message = (e as Error).message
  if (coordinatorStartErrors.value[c.project] !== message) error.value = message
}
function open(c: CoordinatorView) {
  if (busy.value || rowMenu.swallowClick() || dnd.swallowClick()) return
  if (coordinatorStopped(c)) {
    if (c.idleStopped && c.ran?.program !== 'agy') startStopped(c, 'resume')
    else stopped.value = c
    return
  }
  // Running, it only opens: nothing starts, so no row changes under the click.
  if (coordinatorPane(c)) { error.value = ''; void openCoordinator(c).catch(e => showError(c, e)); return }
  void run(c, () => openCoordinator(c))
}

// A stopped conversation: resume it (with the agent that ran it), or a new one.
const stopped = ref<CoordinatorView | null>(null)
const stoppedOpen = computed({ get: () => !!stopped.value, set: (v) => { if (!v) stopped.value = null } })
function restartStopped(how: 'resume' | 'new') {
  const c = stopped.value
  if (!c || busy.value || (how === 'resume' && c.ran?.program === 'agy')) return
  stopped.value = null
  startStopped(c, how)
}
function startStopped(c: CoordinatorView, how: 'resume' | 'new') {
  void run(c, async () => {
    const p = await launchCoordinator(c.project, how === 'resume' ? 'resume' : coordinatorAgent(c))
    if (p) await navigateTo(panePath(p.id))
  })
}

// Its conversation is the one open: the same selected style as agent cards.
const selected = (c: CoordinatorView) => { const id = coordinatorPane(c)?.id; return !!id && id === curPane.value }
// Its machine offline: a muted dot and "Offline · mac-mini" in place of its last state,
// before an undelivered first message (Send again cannot reach it until the machine is back).
const sub = (c: CoordinatorView) => {
  const p = coordinatorPane(c)
  const program = kindLabel((c.ran ?? coordinatorAgent(c))?.program)
  if (!p && startError(c)) return `${tl('Did not start')}: ${startError(c)}`
  if (p && paneOfflineLabel(p)) return paneOfflineLabel(p)
  if (c.undelivered) return c.undelivered.unsure ? tl('First message not confirmed: Check delivery in its menu') : tl('First message not delivered: Send again in its menu')
  if (p) return `${program} · ${statusLabel(p)}`
  if (coordinatorStopped(c)) return `${program} · ${c.idleStopped ? tl('Stopped while idle') : tl('Stopped')}`
  return `${program} · ${tl('Not started')}`
}
const state = (c: CoordinatorView) => busy.value !== c.project ? sub(c) : checking.value ? tl('Checking delivery…') : tl('Starting…', 'Lancement…')
const failed = (c: CoordinatorView) => !coordinatorPane(c) && !!startError(c)
// Its counts go on its state's line, in a layer over the row (.coord-over): the row is a button, which
// cannot hold their link. The row keeps the same words, unseen, so both have the same height.
const counted = (c: CoordinatorView) => !!live(c).waiting.length || (!c.workspace && !!live(c).working)
const needs = (c: CoordinatorView) => { const { working, waiting } = live(c); return waiting.length ? tl(`${waiting.length} ${waiting.length === 1 ? 'needs' : 'need'} you`) : tl(`${working} working`) }
// Its memory and CPU figures (none while the setting is off) and the sheet behind it.
const usageOf = (c: CoordinatorView) => (coordinatorUsage.value ? c.usage : undefined)
// While a history is kept, a row with nothing running still leads to it.
const pastOnly = (c: CoordinatorView) => !c.main && !usageOf(c) && coordinatorUsage.value && !!usageHistoryDaysSetting.value
const usable = (c: CoordinatorView) => !!usageOf(c) || pastOnly(c)
const lined = (c: CoordinatorView) => counted(c) || usable(c)
const coresOf = (c: CoordinatorView) => { const cores = usageOf(c)?.cores; return cores === undefined ? '' : coresText(cores) }
const usageLabel = (c: CoordinatorView) => (pastOnly(c) ? tl(`Show memory and CPU history of ${coordinatorName(c)}`) : tl(`Show memory and CPU use of ${coordinatorName(c)}: ${[usageText(usageOf(c)!), coresOf(c)].filter(Boolean).join(', ')}`))
// In two short lines: the memory, then the machines left out, else the cores.
const figureLines = (c: CoordinatorView): { is: string, far?: string, text: string }[] => {
  if (pastOnly(c)) return [{ is: 'memory', text: tl('History') }]
  const { mb, offline } = usageOf(c)!, off = offline?.length ? offline.join(', ') : ''
  return [
    ...(mb !== undefined || !off ? [{ is: 'memory', text: usageText({ mb }) }] : []),
    ...(off ? [{ is: 'offline', far: off, text: tl('offline') }] : coresOf(c) ? [{ is: 'cores', text: coresOf(c) }] : []),
  ]
}
const usageFor = ref('')
const usagePast = ref(false)
function openUsage(c: CoordinatorView) {
  usagePast.value = pastOnly(c)
  usageFor.value = c.project
}
const usageOpen = computed({ get: () => !!usageFor.value && coordinatorUsage.value, set: (v) => { if (!v) usageFor.value = '' } })
watch(coordinatorUsage, (v) => { if (!v) usageFor.value = '' })
const startError = (c: CoordinatorView) => coordinatorStartErrors.value[c.project]
// "n need you" tapped: one task opens its sheet; several, a project's (a member's too) open
// Tasks to review on that project, a workspace's its board (Tasks to review has no workspace filter).
function openWaiting(ids: string[], project: string, member: boolean) {
  if (dnd.swallowClick()) return
  if (ids.length === 1) return openTaskSheet(ids[0]!)
  if (!member) return navigateTo(coordinatorBoardPath(project))
  showReview(true, project)
}
// Its project's counts, whatever its coordinator's state (a workspace's: its members' and its own features').
const countsOf = (c: CoordinatorView) => c.workspace ?? c.work
const live = (c: CoordinatorView) => { const w = countsOf(c); return w ? liveCounts(w, taskAgentWorking) : { working: 0, waiting: [] } }
// Under a workspace's row: its members' badges and how many tasks work.
const hasStrip = (c: CoordinatorView) => !!c.workspace && (!!membersShown(c).length || !!live(c).working)
// The workspace whose members are listed (one at a time).
const membersOpen = ref('')
function toggleMembers(c: CoordinatorView) {
  if (dnd.swallowClick()) return
  membersOpen.value = membersOpen.value === c.project ? '' : c.project
}

// Restart with…: the offered agents that can run this project's coordinator.
const rowMenu = useRowMenu()
const restarting = ref<CoordinatorView | null>(null)
const pick = ref('')
const agyModel = ref('')
const model = computed(() => agyModel.value.trim())
const restartError = ref('')
const choices = computed(() => restarting.value ? offerCoordinatorRestarts(restarting.value) : [])
const picked = computed(() => choices.value.find(p => p === pick.value))
const invalidModel = computed(() => picked.value === 'agy' && !validModel('agy', model.value))
watch([pick, agyModel], () => { restartError.value = '' })
const menu = (c: CoordinatorView) => (): MenuItem[] => {
  const p = coordinatorPane(c)
  return [
    // Its first message never reached its session (coordinatorFirst.ts): typed again once it is
    // ready; its session ended: a new conversation that gets it. Maybe typed: only looked for.
    ...(c.undelivered ? [
      c.undelivered.unsure
        ? { label: tl('Check delivery'), icon: 'i-lucide-search-check', run: () => checkDelivery(c) }
        : { label: tl('Send again'), icon: 'i-lucide-send', run: () => sendAgain(c) },
      { kind: 'separator' as const },
    ] : []),
    ...coordinatorPlaceItems(c),
    { kind: 'separator' },
    { label: t('Rename…'), icon: 'i-lucide-pencil', run: () => startRename(c) },
    // The conversation header's mute: a coordinator's exception, kept across its restarts.
    ...(p ? [notificationMenuItem({ ...p, title: coordinatorName(c) }, true)] : []),
    isHidden(c)
      ? { label: t('Move back'), icon: 'i-lucide-eye', run: () => setHidden(c, false) }
      : { label: t('Move to hidden'), icon: 'i-lucide-eye-off', run: () => setHidden(c, true) },
    { kind: 'separator' },
    { label: tl('Restart with…', 'Relancer avec…'), icon: 'i-lucide-refresh-cw', run: () => choose(c) },
    ...(p ? [{ label: t('Stop the coordinator'), icon: 'i-lucide-square', danger: true, run: () => stop(c, p) }] : []),
  ]
}

// Rename…: its name in place, empty = the project's.
const renaming = ref('')
const newName = ref('')
function startRename(c: CoordinatorView) {
  renaming.value = c.project
  newName.value = c.coordinatorName ?? ''
  nextTick(() => (document.querySelector('[data-testid="coordinator-rename"] input') as HTMLInputElement | null)?.select())
}
function rename(c: CoordinatorView) {
  if (renaming.value !== c.project) return
  renaming.value = ''
  const v = newName.value.trim()
  if (v === (c.coordinatorName ?? '')) return
  void run(c, async () => { await api('/api/pm/project-update', { key: c.project, coordinatorName: v === c.name ? '' : v }); await loadCoordinators() })
}

// Stop: its agent ends. Its wakes start it again only when the user chose so (stopsWoken).
async function stop(c: CoordinatorView, p: Pane) {
  const then = (!c.ran || canResume(c.ran.program)) && stopsWoken(c.autopilot, flag.write(stopWokenCoordinators.value)) ? 'The next wake starts it again, then it stops once there is nothing to coordinate.' : 'Its wakes do not start it again.'
  if (!(await askConfirm(tl(`Stop ${coordinatorName(c)}? ${then}`), t('Stop')))) return
  void run(c, async () => {
    await api('/api/close', { pane_id: p.id })
    if (curPane.value === p.id) await navigateTo('/')
  })
}
function choose(c: CoordinatorView) {
  restarting.value = c
  const now = (c.ran ?? coordinatorAgent(c))?.program
  pick.value = now && choices.value.includes(now) ? now : now === 'agy' ? '' : defaultProjectChoice(choices.value)
  const configured = c.agent?.program === 'agy' ? c.agent.model : undefined
  const previous = c.ran?.program === 'agy' ? c.ran.model : undefined
  agyModel.value = configured ?? previous ?? AGY_MODELS[0].value
  restartError.value = ''
}
async function restart() {
  const c = restarting.value
  const program = picked.value
  if (!c || !program || busy.value || invalidModel.value) return
  if (program !== 'agy') restarting.value = null
  busy.value = c.project
  error.value = ''
  restartError.value = ''
  try {
    let how: CoordinatorAgent | 'resume'
    if (program === 'agy') {
      // The server saves this default only after the new session starts.
      how = { program, model: model.value }
    } else {
      // The same program keeps its model, and can carry on its conversation.
      const agent = c.agent?.program === program ? c.agent : { program }
      await api('/api/pm/coordinator-agent', { project: c.project, ...agent })
      how = c.ran?.program === program && canResume(program) ? 'resume' : agent
    }
    const p = await launchCoordinator(c.project, how)
    if (program === 'agy' && restarting.value === c) restarting.value = null
    if (p) await navigateTo(panePath(p.id))
  }
  catch (e) {
    // The Antigravity sheet stays open and shows its own failure (model unknown, CLI missing).
    if (program === 'agy' && restarting.value === c) restartError.value = (e as Error).message
    else showError(c, e)
  }
  finally { busy.value = '' }
}
const sheetOpen = computed({ get: () => !!restarting.value, set: (v) => { if (!v) restarting.value = null } })

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => { loadCoordinators(); timer = setInterval(loadCoordinators, 30_000) })
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <section v-if="rows.length" class="agent-group coord-list" data-testid="coordinators">
    <h2 class="group-title coord-title">
      <span>{{ tl('Coordinators', 'Coordinateurs') }}</span>
      <span class="count" data-testid="coordinators-count">{{ coordinatorsShow === 'all' ? rows.length : tl(`${visible.length} of ${rows.length}`) }}</span>
      <UDropdownMenu :items="showItems" :content="{ align: 'end' }" :ui="{ content: 'hw-dropdown fit' }">
        <UButton :label="`${tl('Show')}: ${SHOW[coordinatorsShow].label}`" trailing-icon="i-lucide-chevron-down" color="neutral" variant="ghost" size="xs" class="group-pick" data-testid="coordinators-show" />
        <template #item-label="{ item }"><UTooltip :text="item.tip" :content="{ side: 'right' }"><span class="pick-option">{{ item.label }}</span></UTooltip></template>
      </UDropdownMenu>
    </h2>
    <p v-if="!visible.length" class="muted coord-none" data-testid="coordinators-none">{{ SHOW[coordinatorsShow].none }} <UButton v-if="rows.some(pastOnly)" color="neutral" variant="link" class="coord-past" data-testid="coordinators-history" @click="openUsage(rows.find(pastOnly)!)">{{ tl('Usage history') }}</UButton></p>
    <div v-else ref="list" :class="{ dragging: !!dnd.drag.value }">
      <UCollapsible v-for="g in groups" :key="g.key" :open="g.key === 'main' || hiddenOpen" :ui="{ content: 'coord-fold' }" @update:open="v => (hiddenOpen = v)">
        <template v-if="g.key === 'hidden'" #default>
          <button
            type="button" class="coord-hidden-link" :class="{ empty: !g.list.length }" :data-order-id="HIDDEN_MARK" :style="{ transform: dnd.shift(HIDDEN_MARK) }"
            :aria-hidden="!g.list.length || undefined" :tabindex="g.list.length ? undefined : -1" data-testid="coordinators-hidden-toggle"
          >
            {{ !g.list.length ? t('Drop here to hide') : hiddenOpen ? t('Hide') : tl(`Show hidden (${g.list.length})`) }}
          </button>
        </template>
        <template #content>
          <div
            v-for="c in g.list" :key="c.project" class="coord-item press-row" :class="{ moving: dnd.drag.value?.id === c.project }" :data-order-id="c.project"
            :style="{ transform: dnd.shift(c.project) }" @pointerdown="dnd.hold(c.project, $event)"
          >
            <div class="coord-main">
            <UContextMenu :disabled="sheetMenus" :items="rowMenu.dropdown(menu(c))" :press-open-delay="700" :ui="{ content: 'hw-dropdown' }" @update:open="rowMenu.opened">
            <form v-if="renaming === c.project" class="coord-row coord-rename" data-testid="coordinator-rename" @submit.prevent="rename(c)">
              <i class="coord-dot" aria-hidden="true" />
              <UInput v-model="newName" autofocus size="lg" class="w-full" maxlength="80" :placeholder="c.name" :aria-label="t('Coordinator name')" @blur="rename(c)" @keydown.esc.prevent="renaming = ''" />
            </form>
            <button
              v-else type="button" class="coord-row" :class="{ on: !!coordinatorPane(c) && !paneOfflineLabel(coordinatorPane(c)), sel: selected(c), aside: g.key === 'hidden', joined: hasStrip(c), lined: lined(c) }" :aria-current="selected(c) ? 'page' : undefined"
              :disabled="!!busy" data-testid="coordinator-row" :title="c.main ? undefined : tl(`Coordinator of ${c.name}`)" v-on="rowMenu.on(menu(c), coordinatorName(c))" @click="open(c)"
            >
              <i class="coord-dot" aria-hidden="true" />
              <span class="coord-text"><b v-if="c.main">{{ coordinatorName(c) }}</b><b v-else class="coord-name"><ProjectBadge :text="c.label ?? c.project" :color="c.color" /><span data-testid="coordinator-name">{{ coordinatorName(c) }}</span></b><small :class="{ failed: failed(c), under: lined(c) }" :title="coordinatorPane(c) ? undefined : startError(c)">{{ state(c) }}{{ counted(c) ? ` · ${needs(c)}` : '' }}</small></span>
              <span v-if="usable(c)" class="coord-usage" aria-hidden="true"><span v-for="l in figureLines(c)" :key="l.is" :class="l.is"><span v-if="l.far" class="far">{{ l.far }}&nbsp;</span>{{ l.text }}</span></span>
              <span v-if="coordinatorNotStarted(c)" class="coord-start" data-testid="coordinator-start"><UIcon name="i-lucide-play" />{{ startError(c) ? tl('Start again') : tl('Start') }}</span>
              <UIcon v-else :name="coordinatorPane(c) ? 'i-lucide-chevron-right' : 'i-lucide-play'" class="coord-go" />
            </button>
            </UContextMenu>
            <div v-if="lined(c) && renaming !== c.project" class="coord-over" :class="{ aside: g.key === 'hidden', joined: hasStrip(c), failed: failed(c) }" data-testid="coordinator-line">
              <span class="coord-text"><b aria-hidden="true">&nbsp;</b><span class="coord-line">
                <span class="coord-part"><span class="coord-state" aria-hidden="true">{{ state(c) }}</span><span v-if="counted(c)" class="coord-sep" aria-hidden="true"> · </span></span>
                <span v-if="live(c).waiting.length" class="coord-part"><WorkspaceCounts :counts="countsOf(c)!" only="waiting" @open="ids => openWaiting(ids, c.project, !c.workspace)" /><span v-if="!c.workspace && live(c).working" class="coord-sep" aria-hidden="true"> · </span></span>
                <span v-if="!c.workspace && live(c).working" class="coord-part"><WorkspaceCounts :counts="countsOf(c)!" only="working" /></span>
              </span></span>
              <button v-if="usable(c)" type="button" class="coord-usage" data-testid="coordinator-usage" :aria-label="usageLabel(c)" @pointerdown.stop @click="openUsage(c)"><span v-for="l in figureLines(c)" :key="l.is" :class="l.is"><span v-if="l.far" class="far">{{ l.far }}&nbsp;</span>{{ l.text }}</span></button>
              <span v-if="coordinatorNotStarted(c)" class="coord-start" aria-hidden="true"><UIcon name="i-lucide-play" />{{ startError(c) ? tl('Start again') : tl('Start') }}</span>
              <UIcon v-else name="i-lucide-play" class="coord-go" />
            </div>
            </div>
            <template v-if="c.workspace && hasStrip(c)">
              <div class="ws-strip" :class="{ aside: g.key === 'hidden' }">
              <button
                v-if="membersShown(c).length" type="button" class="ws-members" :aria-expanded="membersOpen === c.project"
                :aria-label="tl(`Members of ${coordinatorName(c)}`)" data-testid="workspace-members" @click="toggleMembers(c)"
              >
                <span v-for="m in membersShown(c)" :key="m.key" class="ws-badge" :class="{ waits: liveCounts(m, taskAgentWorking).waiting.length }"><ProjectBadge :text="m.label ?? m.key" :color="m.color" /></span>
                <UIcon name="i-lucide-chevron-down" class="ws-chevron" :class="{ open: membersOpen === c.project }" />
              </button>
              <WorkspaceCounts :counts="c.workspace" only="working" class="ws-counts" />
              </div>
              <ul v-if="membersOpen === c.project" class="ws-member-list" data-testid="workspace-member-list">
                <li v-for="m in membersShown(c)" :key="m.key" class="ws-member-row" data-testid="workspace-member">
                  <NuxtLink :to="coordinatorBoardPath(m.key)" class="ws-member"><ProjectBadge :text="m.label ?? m.key" :color="m.color" /><span>{{ m.name }}</span></NuxtLink>
                  <WorkspaceCounts :counts="m" class="ws-member-counts" @open="ids => openWaiting(ids, m.key, true)" />
                </li>
              </ul>
            </template>
            <button
              type="button" data-grip class="coord-grip" :aria-label="tl(`Move ${coordinatorName(c)}: up and down arrows`)" :title="t('Drag to reorder')"
              @pointerdown.stop="dnd.grab(c.project, $event)" @keydown="dnd.key(c.project, $event)"
            >⠿</button>
          </div>
        </template>
      </UCollapsible>
    </div>
    <p v-if="error" class="error coord-error">{{ error }}</p>
  </section>

  <CoordinatorUsageSheet v-model:open="usageOpen" :project="usageFor" :name="coordinatorNameOf(usageFor)" :past="usagePast" />

  <AppSheet v-model:open="stoppedOpen" :title="stopped ? coordinatorName(stopped) : ''">
    <div class="sheet-form coord-stopped" data-testid="coordinator-stopped">
      <p class="coord-note">{{ tl('Its conversation stopped (its terminal ended, for example when its machine restarted).') }}</p>
      <UButton v-if="stopped?.ran?.program !== 'agy'" block size="xl" color="primary" icon="i-lucide-history" data-testid="coordinator-stopped-resume" @click="restartStopped('resume')">{{ tl('Resume the conversation') }}</UButton>
      <UButton block size="xl" color="neutral" variant="outline" icon="i-lucide-plus" data-testid="coordinator-stopped-new" @click="restartStopped('new')">{{ tl('New conversation') }}</UButton>
    </div>
  </AppSheet>

  <AppSheet v-model:open="sheetOpen" :title="restarting ? tl(`Restart ${coordinatorName(restarting)} with…`, `Relancer ${coordinatorName(restarting)} avec…`) : ''">
    <form id="coordinator-restart-form" class="sheet-form" data-testid="coordinator-sheet" @submit.prevent="restart">
      <p class="coord-note">{{ tl('Its folder and memory stay; the current session stops. The agent you pick becomes its default.', 'Son dossier et sa mémoire restent ; la session en cours s’arrête. L’agent choisi devient son défaut.') }}</p>
      <label class="field-label">{{ tl('Agent', 'Agent') }}</label>
      <AgentPicker v-model="pick" :programs="choices" />
      <template v-if="picked === 'agy'">
        <label class="field-label" for="coordinator-model">{{ tl('Exact model ID', 'Identifiant exact du modèle') }}</label>
        <UInput id="coordinator-model" v-model="agyModel" size="xl" class="w-full mono" autocapitalize="none" autocorrect="off" :spellcheck="false" aria-describedby="coordinator-model-help" :aria-invalid="invalidModel || undefined" :disabled="!!busy" />
        <p id="coordinator-model-help" class="muted mt-2 text-sm">{{ tl('List exact model IDs on the project’s home machine:', 'Lister les identifiants exacts sur la machine principale du projet :') }} <code>agy models</code></p>
        <p v-if="invalidModel" class="form-error">{{ tl('Enter a valid model ID.', 'Saisis un identifiant de modèle valide.') }}</p>
      </template>
    </form>
    <template #footer>
      <div class="sheet-form">
        <p v-if="restartError" class="form-error" role="alert">{{ restartError }}</p>
        <UButton type="submit" form="coordinator-restart-form" block size="xl" color="primary" class="hw-cta" icon="i-lucide-play" :disabled="!picked || invalidModel" :loading="!!busy" data-testid="coordinator-restart">
          {{ tl('Restart', 'Relancer') }}
        </UButton>
      </div>
    </template>
  </AppSheet>
</template>

<style scoped>
.coord-list { display: grid; }
/* One line down to a 320 px screen: the count and Show set tighter than the title, its rule gives way first. */
.coord-title { gap: 8px; white-space: nowrap; }
.coord-title::before { flex: 0 1 18px; }
.coord-title .count { letter-spacing: .04em; }
.coord-none { margin: 0; font-size: 13px; }
.coord-past { min-height: 44px; }
.coord-row { position: relative; display: flex; align-items: center; gap: 10px; width: 100%; min-height: 48px; padding: 8px 12px; border: 1px solid var(--line); border-top-width: 0; background: var(--surface); color: var(--text); text-align: left; cursor: pointer; }
.coord-row::before { content: ''; position: absolute; left: -1px; top: -1px; bottom: -1px; width: 2px; background: transparent; }
.coord-row.sel { background: var(--surface-2); }
.coord-row.sel::before { background: var(--mauve); }
.coord-item:first-child .coord-row { border-top-width: 1px; }
.coord-item { position: relative; }
.dragging .coord-item, .dragging .coord-hidden-link { transition: transform .15s; }
.coord-item.moving { z-index: 1; transition: none; box-shadow: 0 4px 12px rgb(0 0 0 / .25); }
.coord-row.aside { opacity: .7; }
.coord-grip { position: absolute; left: 0; top: 1px; bottom: 1px; width: 22px; border: 0; background: var(--surface-2); color: var(--dim); cursor: grab; opacity: 0; touch-action: none; }
.coord-item:hover .coord-grip, .coord-grip:focus-visible { opacity: 1; }
.coord-grip:focus-visible { outline: 1px solid var(--mauve); outline-offset: -1px; }
.dragging .coord-grip { cursor: grabbing; }
@media (hover: none) { .coord-grip { display: none; } }
.coord-hidden-link { display: block; padding: 8px 12px; border: 0; background: none; color: var(--muted); font: 12px/1.4 var(--mono); cursor: pointer; }
.coord-hidden-link:hover { color: var(--text-2); }
.coord-hidden-link.empty { height: 0; padding: 0; overflow: hidden; }
.dragging .coord-hidden-link.empty { height: auto; padding: 8px 12px; border: 1px dashed var(--line); width: 100%; }
@media (prefers-reduced-motion: reduce) {
  .dragging .coord-item, .dragging .coord-hidden-link, .ws-chevron { transition: none; }
  :deep(.coord-fold) { animation: none !important; }
}
.coord-row:hover:not(:disabled) { background: var(--surface-2); }
.coord-row:disabled { cursor: progress; }
.coord-row:focus-visible { outline: 1px solid var(--mauve); outline-offset: -1px; }
.coord-dot { flex: none; width: 8px; height: 8px; background: var(--dim); }
.coord-row.on .coord-dot { background: var(--green); }
.coord-text { display: grid; flex: 1; min-width: 0; }
.coord-text b { min-height: 20px; font: 600 14px/1.3 var(--display); }
.coord-name { display: flex; align-items: center; gap: var(--badge-gap); min-width: 0; }
.coord-name > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.coord-text small { overflow: hidden; color: var(--muted); font: 12px/1.4 var(--mono); text-overflow: ellipsis; white-space: nowrap; }
.coord-text small.failed { color: var(--blocked); white-space: normal; overflow-wrap: anywhere; }
.coord-text small.under { opacity: 0; }
/* The state and its counts, over the row's own line, and the figures: same box, same columns, only the
   links take the pointer. What does not fit on the line goes to a next one, and the row grows. */
.coord-main { display: grid; grid-template-columns: minmax(0, 1fr); container-type: inline-size; }
.coord-main > * { grid-area: 1 / 1; }
.coord-over { position: relative; --above: 8px; --below: 9px; display: flex; align-items: flex-start; gap: 10px; min-width: 0; padding: var(--above) 13px var(--below) 31px; pointer-events: none; }
.coord-item:first-child .coord-over { --above: 9px; }
.coord-over.joined { --below: 2px; }
.coord-row.lined .coord-text { align-self: flex-start; }
.coord-over.aside { opacity: .7; }
.coord-over > .coord-start, .coord-over > .coord-go { visibility: hidden; }
.coord-over :deep(button) { pointer-events: auto; }
.coord-line { display: flex; flex-wrap: wrap; min-width: 0; color: var(--muted); font: 12px/1.4 var(--mono); white-space: pre; }
.coord-state { overflow: hidden; text-overflow: ellipsis; }
.coord-sep { flex: none; }
.coord-part { display: flex; min-width: 0; max-width: 100%; }
/* A column of its own, as high as the row: its hit area never covers the name. The cores go first. */
.coord-usage { display: grid; flex: none; align-content: center; justify-items: end; min-width: 44px; color: var(--muted); font: 12px/1.4 var(--mono); white-space: nowrap; }
button.coord-usage { align-self: stretch; margin: calc(-1 * var(--above)) 0 calc(-1 * var(--below)); padding: 0; border: 0; background: none; text-decoration: underline dotted; text-underline-offset: 3px; cursor: pointer; }
.coord-row > .coord-usage { visibility: hidden; }
.coord-usage .far { display: inline-block; max-width: 24ch; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; }
@container (max-width: 419px) { .coord-usage .far { display: none; } }
@container (max-width: 299px) { .coord-usage .cores { display: none; } }
button.coord-usage:hover { color: var(--text); }
button.coord-usage:focus-visible { outline: 1px solid var(--mauve); outline-offset: -2px; }
.coord-over.failed .coord-part { flex-wrap: wrap; }
.coord-over.failed .coord-state { color: var(--blocked); white-space: normal; overflow-wrap: anywhere; }
.coord-go { flex: none; color: var(--dim); }
.coord-start { display: inline-flex; flex: none; align-items: center; gap: 4px; color: var(--text-2); font: 12px/1.4 var(--mono); }
.coord-rename { cursor: default; }
/* A workspace's members: badges under its name, inside the row's box. */
.coord-row.joined { border-bottom-width: 0; padding-bottom: 2px; }
.ws-strip { display: flex; flex-wrap: wrap; align-items: flex-start; border: 1px solid var(--line); border-top-width: 0; background: var(--surface); }
.ws-members { display: flex; flex: 1 1 auto; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; padding: 0 0 8px 30px; border: 0; background: none; cursor: pointer; }
/* A member with a task waiting for the user: a small square on its badge, seen collapsed. */
.ws-badge { position: relative; display: inline-flex; }
.ws-badge.waits::after { content: ''; position: absolute; top: -2px; right: -2px; width: 5px; height: 5px; background: var(--blocked); box-shadow: 0 0 0 1px var(--surface); }
.ws-strip.aside { opacity: .7; }
@media (hover: hover) { .ws-strip:has(.ws-members:hover) { background: var(--surface-2); } }
/* Beside the strip's button, which cannot hold the link. */
.ws-counts { flex: none; margin-left: auto; padding: 0 12px 8px 8px; line-height: 20px; }
.ws-members:focus-visible { outline: 1px solid var(--mauve); outline-offset: -1px; }
.ws-chevron { color: var(--dim); transition: transform .15s; }
.ws-chevron.open { transform: rotate(180deg); }
.ws-member-list { margin: 0; padding: 0 0 4px; list-style: none; border: 1px solid var(--line); border-top-width: 0; background: var(--surface); }
.ws-member-row { display: flex; align-items: center; }
@media (hover: hover) { .ws-member-row:hover { background: var(--surface-2); } }
.ws-member-counts { flex: none; padding-right: 12px; }
.ws-member { display: flex; flex: 1; align-items: center; gap: var(--badge-gap); min-width: 0; min-height: 40px; padding: 4px 12px 4px 30px; color: var(--text-2); font-size: 13px; }
.ws-member > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-member:hover { color: var(--text); }
.coord-error { margin: 6px 0 0; }
.coord-stopped { display: grid; gap: 10px; }
.coord-stopped .coord-note { margin-bottom: 4px; }
.coord-note { margin: 0 2px 14px; color: var(--text-2); font-size: 14px; }
</style>
