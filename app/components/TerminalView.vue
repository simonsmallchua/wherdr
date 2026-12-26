<script setup lang="ts">
// Raw terminal of the pane: xterm.js + touch layer (scrolling with a finger or
// the wheel -> ctl.scroll: xterm's history on herdr-core, or wheel reports to a
// program tracking the mouse, like Claude Code's fullscreen view; never ↑/↓
// sent to the agent; click = keyboard to the terminal, a tap too except on
// iOS: see utils/terminalTapFocus.ts).
import '@xterm/xterm/css/xterm.css'
import { createTerminalTouch, touchPreviewOffset } from '~/utils/terminalTouch'
import { mouseFromTouch, tapFocusesTerminal } from '~/utils/terminalTapFocus'

const props = defineProps<{ ctl: TerminalCtl }>()
const host = ref<HTMLElement | null>(null)

let legacyLastY: number | null = null
let legacyLastX: number | null = null
let legacyAcc = 0
let legacyPendingLines = 0
let legacyRaf = 0
let legacyMoved = false
// Where the wheel or the finger is: a program tracking the mouse gets it there.
let legacyPoint: { x: number, y: number } | null = null
const legacyFlush = () => {
  legacyRaf = 0
  if (!legacyPendingLines) return
  props.ctl.scroll(legacyPendingLines, legacyPoint?.x, legacyPoint?.y)
  legacyPendingLines = 0
}
const legacyQueue = (n: number) => {
  legacyPendingLines += n
  if (!legacyRaf) legacyRaf = requestAnimationFrame(legacyFlush)
}
const tapFocuses = import.meta.client ? tapFocusesTerminal(navigator.vendor) : true
function legacyOnTouchStart(e: TouchEvent) {
  legacyLastY = e.touches[0]!.clientY
  legacyLastX = e.touches[0]!.clientX
  legacyAcc = 0
  legacyMoved = false
}
function legacyOnTouchMove(e: TouchEvent) {
  e.preventDefault()
  if (legacyLastY === null) return
  const y = e.touches[0]!.clientY
  const x = e.touches[0]!.clientX
  const dx = legacyLastX === null ? 0 : x - legacyLastX
  const dy = y - legacyLastY
  legacyLastX = x
  const scroller = host.value?.querySelector('.xterm') as HTMLElement | null
  if (scroller && scroller.scrollWidth > scroller.clientWidth && Math.abs(dx) > Math.abs(dy)) {
    scroller.scrollLeft -= dx
    legacyLastY = y
    legacyMoved = true
    return
  }
  legacyAcc += dy
  legacyLastY = y
  const { lines, rest } = takeLines(legacyAcc, props.ctl.rowHeight())
  legacyAcc = rest
  if (lines) {
    legacyMoved = true
    legacyPoint = { x, y }
    legacyQueue(lines)
  }
}
function legacyOnTouchEnd(e: TouchEvent) {
  const t = e.changedTouches[0]
  legacyLastY = null
  legacyLastX = null
  // A tap on a link opens it; any simple tap closes the keyboard: the
  // terminal stays readable in full.
  if (!legacyMoved) {
    // No keyboard for a link: cancels the mousedown that follows the tap.
    if (t) {
      if (props.ctl.tapLink(t.clientX, t.clientY)) e.preventDefault()
      else props.ctl.tapMouse(t.clientX, t.clientY)
    }
    props.ctl.blur()
    ;(document.activeElement as HTMLElement | null)?.blur?.()
  }
}
// The layer only receives the mouse on a touch screen (main.css): on a
// computer, xterm receives it directly (selection, mouse mode).
function legacyOnMouseDown() { props.ctl.focus() }
// Listened on the whole block, before xterm: on a computer the mouse reaches
// xterm (selection), which would otherwise send the wheel to the program in mouse
// mode. Herdr applies the application's mouse mode itself.
function legacyOnWheel(e: WheelEvent) {
  e.preventDefault()
  e.stopPropagation()
  const scroller = host.value?.querySelector('.xterm') as HTMLElement | null
  if (scroller && scroller.scrollWidth > scroller.clientWidth && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
    scroller.scrollLeft += e.shiftKey ? e.deltaY : e.deltaX
    return
  }
  const h = props.ctl.rowHeight()
  legacyAcc -= wheelPixels(e.deltaY, e.deltaMode, h, props.ctl.pageRows())
  const { lines, rest } = takeLines(legacyAcc, h)
  legacyAcc = rest
  legacyPoint = { x: e.clientX, y: e.clientY }
  if (lines) legacyQueue(lines)
}


// Prediction is restricted to the grid and to one outstanding gesture. Epochs
// in useTerminal prevent late acknowledgements from retiring a newer gesture.
let acc = 0, pendingLines = 0, unconfirmed = 0, momentumAcc = 0
let raf = 0, paintRaf = 0
let settleTimer: ReturnType<typeof setTimeout> | undefined
let scrollX = 0, scrollY = 0
let lastTouchAt = -Infinity
let lastScrollAt = -Infinity
let stoppingScroll = false
let allowTouchFocus = false
let hadScroll = false
const screenEl = () => host.value?.querySelector('.xterm-screen') as HTMLElement | null
const applyOffset = () => {
  const el = screenEl()
  if (!el) return
  const px = smoothTouchScrolling.value ? touchPreviewOffset(acc + (pendingLines + unconfirmed) * props.ctl.rowHeight(), props.ctl.rowHeight()) : 0
  el.style.willChange = px ? 'transform' : ''
  el.style.transform = px ? `translate3d(0, ${px}px, 0)` : ''
}
function expirePreview() {
  if (!hadScroll) return
  clearTimeout(settleTimer)
  // At an edge Herdr may send no frame. Clear once, never animate a spring.
  settleTimer = setTimeout(() => {
    unconfirmed = pendingLines = acc = 0
    cancelAnimationFrame(raf); raf = 0
    props.ctl.cancelTouchScroll()
    applyOffset()
  }, 180)
}
function flush() {
  raf = 0
  if (!pendingLines) return
  const n = pendingLines
  pendingLines = 0
  if (props.ctl.scroll(n, scrollX, scrollY, 0, true)) unconfirmed += n
  else unconfirmed = acc = 0
  applyOffset()
  expirePreview()
}
watch(props.ctl.scrollAck, (value, previous) => {
  const n = value - previous
  if (!n || !smoothTouchScrolling.value) return
  if (Math.sign(n) === Math.sign(unconfirmed))
    unconfirmed -= Math.sign(n) * Math.min(Math.abs(n), Math.abs(unconfirmed))
  cancelAnimationFrame(paintRaf)
  paintRaf = requestAnimationFrame(() => { paintRaf = 0; applyOffset() })
}, { flush: 'sync' })
const scroller = () => host.value?.querySelector('.xterm') as HTMLElement | null
const touch = createTerminalTouch({
  vertical(pixels, point) {
    lastScrollAt = performance.now()
    // Reversal abandons stale prediction and pending commands first.
    if (unconfirmed && Math.sign(pixels) !== Math.sign(unconfirmed)) {
      props.ctl.cancelTouchScroll()
      unconfirmed = pendingLines = acc = 0
    }
    scrollX = point.x; scrollY = point.y
    acc += pixels
    const { lines, rest } = takeLines(acc, props.ctl.rowHeight())
    acc = rest
    pendingLines += lines
    hadScroll = true
    if (lines && !raf) raf = requestAnimationFrame(flush)
    applyOffset()
    expirePreview()
  },
  momentum(pixels, point) {
    lastScrollAt = performance.now()
    momentumAcc += pixels
    const { lines, rest } = takeLines(momentumAcc, props.ctl.rowHeight())
    momentumAcc = rest
    // Momentum has no visual prediction; its acks must not pay finger debt.
    if (lines) props.ctl.scroll(lines, point.x, point.y, 0, true, false)
  },
  horizontal(pixels) { lastScrollAt = performance.now(); const el = scroller(); if (el) el.scrollLeft -= pixels },
  canHorizontal: () => { const el = scroller(); return !!el && el.scrollWidth > el.clientWidth },
  maxMomentum: () => props.ctl.rowHeight() * props.ctl.pageRows() * 1.5,
})
function cancelTouch() {
  touch.cancel()
  cancelAnimationFrame(raf); raf = 0
  cancelAnimationFrame(paintRaf); paintRaf = 0
  clearTimeout(settleTimer)
  pendingLines = unconfirmed = momentumAcc = acc = 0
  if (hadScroll) props.ctl.cancelTouchScroll()
  hadScroll = false
  applyOffset()
}
watch(props.ctl.scrollInputVersion, cancelTouch)
watch(pageVisible, visible => { if (!visible) cancelTouch() })
watch(smoothTouchScrolling, () => {
  cancelTouch()
  cancelAnimationFrame(legacyRaf); legacyRaf = 0
  legacyPendingLines = legacyAcc = 0
  legacyLastX = legacyLastY = null
}, { flush: 'sync' })
function onTouchStart(e: TouchEvent) {
  lastTouchAt = performance.now()
  if (!smoothTouchScrolling.value) return legacyOnTouchStart(e)
  // Retain this across pointerdown cancellation, which precedes touchstart.
  // A tap during or just after scrolling only stops the viewport.
  stoppingScroll = lastTouchAt - lastScrollAt < 700
  allowTouchFocus = false
  cancelTouch()
  if (e.touches.length === 1) touch.start(e.touches[0]!.clientX, e.touches[0]!.clientY)
}
function onTouchMove(e: TouchEvent) {
  if (!smoothTouchScrolling.value) return legacyOnTouchMove(e)
  e.preventDefault()
  if (e.touches.length !== 1) { cancelTouch(); return }
  touch.move(e.touches[0]!.clientX, e.touches[0]!.clientY)
}
function onTouchEnd(e: TouchEvent) {
  lastTouchAt = performance.now()
  if (!smoothTouchScrolling.value) return legacyOnTouchEnd(e)
  const t = e.changedTouches[0]
  const tapped = touch.end()
  allowTouchFocus = tapped && !stoppingScroll
  if (allowTouchFocus) {
    if (t) {
      if (props.ctl.tapLink(t.clientX, t.clientY)) { allowTouchFocus = false; e.preventDefault() }
      else props.ctl.tapMouse(t.clientX, t.clientY)
    }
    props.ctl.blur()
    ;(document.activeElement as HTMLElement | null)?.blur?.()
  } else e.preventDefault()
  expirePreview()
}
// The layer only receives the mouse on a touch screen (main.css): on a
// computer, xterm receives it directly (selection, mouse mode).
function onMouseDown(e: MouseEvent) {
  const fromTouch = mouseFromTouch((e as MouseEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities?.firesTouchEvents, performance.now() - lastTouchAt)
  // On iOS a tap never opens the keyboard: the composer or the key bar does.
  if (fromTouch && !tapFocuses) { allowTouchFocus = false; return }
  if (!smoothTouchScrolling.value) return legacyOnMouseDown()
  // Preserve keyboard access for an intentional tap, but never refocus after
  // a drag, a link, or the tap that stopped inertia.
  if (fromTouch && !allowTouchFocus) return
  allowTouchFocus = false
  props.ctl.focus()
}
// Listened on the whole block, before xterm: on a computer the mouse reaches
// xterm (selection), which would otherwise send the wheel to the program in mouse
// mode. Herdr applies the application's mouse mode itself.
function onWheel(e: WheelEvent) {
  if (smoothTouchScrolling.value) cancelTouch()
  legacyOnWheel(e)
}

let fitTimer: ReturnType<typeof setTimeout> | undefined
let fitSettleTimer: ReturnType<typeof setTimeout> | undefined
// The quiet the viewport needs before a moving fit lands: roughly the
// keyboard's slide animation, restarted by each new frame of it.
const VIEWPORT_SETTLE_MS = 280
// Throttle rather than debounce: long divider drags must keep fitting while
// the pointer moves, without sending every intermediate pixel to Herdr.
// A viewport still moving (the keyboard animating, a pinch) wants the
// opposite: one fit once it settles, not a pane resize per animation frame.
function scheduleFit() {
  if (smoothTouchScrolling.value) cancelTouch()
  if (viewportMoving(VIEWPORT_SETTLE_MS)) {
    clearTimeout(fitSettleTimer)
    fitSettleTimer = setTimeout(() => {
      fitSettleTimer = undefined
      props.ctl.fitNow(true)
    }, VIEWPORT_SETTLE_MS)
    return
  }
  if (fitTimer) return
  fitTimer = setTimeout(() => {
    fitTimer = undefined
    props.ctl.fitNow(true)
  }, 50)
}
watch(layoutTick, scheduleFit)
watch(() => props.ctl.kbdOn?.value, (on) => { if (on) scheduleFit() })
let ro: ResizeObserver | null = null
onMounted(() => {
  document.addEventListener('pointerdown', cancelTouch, true)
  // xterm is downloaded on the first terminal shown (utils/xtermLoader.ts):
  // the first fit and the connection wait for it.
  void props.ctl.mount(host.value!).then((ready) => {
    if (!ready) return
    nextTick(() => {
      props.ctl.fitNow(false)
      if (!props.ctl.hasBanner()) props.ctl.connect(false)
    })
  })
  ro = new ResizeObserver(scheduleFit)
  ro.observe(host.value!)
})
onUnmounted(() => {
  document.removeEventListener('pointerdown', cancelTouch, true)
  cancelTouch()
  ro?.disconnect()
  clearTimeout(fitTimer)
  clearTimeout(fitSettleTimer)
  cancelAnimationFrame(legacyRaf)
  props.ctl.dispose()
})
</script>

<template>
  <div id="termWrap" :class="{ 'smooth-touch': smoothTouchScrolling }" @wheel.capture="onWheel">
    <div id="term" ref="host" />
    <div
      id="touch" aria-hidden="true"
      @touchstart.passive="onTouchStart" @touchmove="onTouchMove" @touchend="onTouchEnd" @touchcancel="cancelTouch"
      @mousedown.prevent="onMouseDown"
    />
    <ConnectingTag />
    <div v-if="ctl.loading.value" class="term-loading"><span class="spinner" /></div>
    <div v-if="ctl.selectionHint.visible.value" class="terminal-selection-hint">
      {{ tl('Shift + drag to select', 'Shift + glisser pour sélectionner') }}
      <button type="button" :aria-label="t('Hide')" @click="ctl.selectionHint.dismiss()">×</button>
    </div>
  </div>
</template>
