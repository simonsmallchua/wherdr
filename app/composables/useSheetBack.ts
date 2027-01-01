// Phone: the back gesture closes the topmost open window (a sheet, the menu, a
// confirmation, search, the interactive terminal) before it navigates, and never
// leaves the app while one is open. The open windows each hold one history entry
// with the same URL, marked with its depth (1 for the lowest). After every change
// the entries are matched to the windows still open, once per tick: a menu that
// closes as the confirmation it asked for opens keeps one entry, never a back
// racing a push. A pop to a lower depth closes every window above it.
// Keep these pops out of Vue Router: a same-URL navigation can cancel the
// destination the closing window just requested. A navigation started while a
// window closes waits for its entry to be taken back, so it never lands under it.
// The task sheet has its own entry (?task); the image viewer is another window.
import type { Router } from 'vue-router'
import { canGoBack } from '~/utils/viewHistory'

const KEY = 'wherdrSheet'
// A window and its entry once it holds one: the router entry it sits on
// (`position`, Vue Router's) and its depth above it.
type Win = { close: () => void, pos?: number, depth?: number }
const wins: Win[] = []
let sync: { promise: Promise<void>, done: () => void } | null = null
let backing = false
// A window opened or closed while a back is under way: matched once it lands.
let dirty = false
let router: Router | null = null

function depthOf(state: unknown) {
  const entry = state as Record<string, unknown> | null
  // A reload may still carry the old viewer's separate entry above a sheet.
  return Number(entry?.[KEY] ?? 0) + (entry?.wherdrImageViewer ? 1 : 0)
}
const posOf = (state: unknown) => Number((state as { position?: number } | null)?.position ?? 0)

function finish() {
  backing = false
  if (dirty) return void nextTick(reconcile)
  const s = sync
  sync = null
  s?.done()
}

// The windows opened on this router entry take the depths just above those
// still held here (a window opened before a navigation keeps its own entry).
function reconcile() {
  dirty = false
  const pos = posOf(history.state)
  const top = depthOf(history.state)
  const keep = Math.max(0, ...wins.filter(w => w.pos === pos).map(w => w.depth!))
  const fresh = wins.filter(w => w.pos === undefined)
  fresh.forEach((w, i) => { w.pos = pos; w.depth = keep + i + 1 })
  const want = keep + fresh.length
  if (want >= top) {
    for (let d = top + 1; d <= want; d++) history.pushState({ ...history.state, [KEY]: d }, '')
    return finish()
  }
  const steps = top - want
  if (!canGoBack(steps)) {
    // A restored tab can have a marker but no entries beneath it. Remove
    // it from the browser and refresh the router's cached copy in place.
    const { wherdrSheet, wherdrImageViewer, ...state } = history.state
    history.replaceState(state, '')
    const stack = router!.options.history
    stack.replace(stack.location)
    return finish()
  }
  backing = true
  // router.options.ts already keeps window-only pops out of the router.
  history.go(-steps)
  const request = sync
  setTimeout(() => { if (backing && sync === request) finish() }, 500)
}

function schedule() {
  if (sync) {
    dirty = true
    return
  }
  let done = () => {}
  const promise = new Promise<void>((resolve) => { done = resolve })
  sync = { promise, done }
  nextTick(reconcile)
}

function onPop(e: PopStateEvent) {
  if (backing) return finish()
  if (!e.state) return
  const pos = posOf(e.state)
  const depth = depthOf(e.state)
  // Topmost first: every window above the entry the user went back to.
  const above = wins.filter(w => w.pos !== undefined && (w.pos > pos || (w.pos === pos && w.depth! > depth)))
    .sort((a, b) => b.pos! - a.pos! || b.depth! - a.depth!)
  for (const w of above) {
    wins.splice(wins.indexOf(w), 1)
    w.close()
  }
}

function install(r: Router) {
  router = r
  // A native gesture is already under way; close only the windows it left.
  window.addEventListener('popstate', onPop, { capture: true })
  r.beforeEach(async () => {
    if (!wins.length && !sync) return
    await nextTick() // a window closing in the same tick takes its entry back first
    await sync?.promise
  })
}

// Windows are transient, browser entries survive a reload. Unwind orphaned
// entries before another navigation, including a tap during a closing drawer.
export function settleWindows() {
  if (!sync && depthOf(history.state) && !wins.length) schedule()
  return sync?.promise
}

export function hasOpenWindow() {
  return wins.length > 0
}

export function closeTopWindow() {
  const top = wins.pop()
  if (!top) return false
  top.close()
  schedule()
  return true
}

// `active()`: the window is open and takes a back entry (a phone, at open).
export function useSheetBack(active: () => boolean, close: () => void) {
  if (!router) install(useRouter())
  let win: Win | null = null
  let alive = true
  const add = () => {
    const w: Win = {
      close: () => {
        win = null
        close()
        // Kept open (unsaved changes): it takes a new entry.
        nextTick(() => { if (alive && active() && !win) add() })
      },
    }
    win = w
    wins.push(w)
    schedule()
  }
  const remove = () => {
    const i = win ? wins.indexOf(win) : -1
    win = null
    if (i < 0) return
    wins.splice(i, 1)
    schedule()
  }
  watch(active, (v) => {
    if (v && !win) add()
    else if (!v) remove()
  }, { immediate: true })
  onBeforeUnmount(() => { alive = false; remove() })
}
