import { computed, onMounted, onScopeDispose, watch, type Ref } from 'vue'
import { trayOccurrenceKey, type TrayView } from '#shared/pushTray'
import type { TrayBinding, TrayViewAck } from '../service-worker/notificationTray'

// All page signals use the same worker path; the worker owns notifications and
// decides whether there is anything worth reading from the server.
let queued = false
let recovery = 0
export function refreshNotificationTray() {
  if (queued || typeof navigator === 'undefined' || !navigator.serviceWorker?.controller) return
  queued = true
  queueMicrotask(() => {
    queued = false
    recovery++
    if (checks.size) checkViews()
    navigator.serviceWorker.controller?.postMessage({ type: 'push-tray-changed' })
  })
}

type Receipt = {
  key: string
  binding?: TrayBinding
  done?: boolean
  worker?: ServiceWorker
  recovery?: number
  attempt?: Attempt
}
type Attempt = {
  receipt: Receipt
  current: () => TrayView | undefined
  cancel?: () => void
}
const pendingViews = new Set<Attempt>()

function request<T>(
  worker: ServiceWorker, message: object, attempts: Attempt[], receive: (value: T, live: Set<Attempt>) => void,
) {
  const channel = new MessageChannel()
  const live = new Set(attempts)
  for (const attempt of attempts) attempt.cancel = () => {
    live.delete(attempt)
    if (!live.size) channel.port1.close()
  }
  channel.port1.onmessage = ({ data }: MessageEvent<T>) => {
    channel.port1.close()
    for (const attempt of live) attempt.cancel = undefined
    if (worker === navigator.serviceWorker.controller) receive(data, live)
  }
  try { worker.postMessage(message, [channel.port2]) }
  catch { channel.port1.close(); channel.port2.close() }
}

function sendViews(worker: ServiceWorker, attempts: Attempt[]) {
  // Verify the current registration before sending even a previously displayed
  // view. The server also checks the expected scope in case it changes in flight.
  request<TrayBinding | undefined>(worker, { type: 'push-tray-binding' }, attempts, (binding, live) => {
    if (!binding) return
    const rows = new Map<string, { view: TrayView; attempts: Attempt[] }>()
    for (const attempt of live) {
      const { receipt } = attempt
      if (receipt.binding && (receipt.binding.scope !== binding.scope || receipt.binding.subscription !== binding.subscription)) {
        receipt.done = true
        continue
      }
      const view = attempt.current()
      if (!view) continue
      receipt.binding = binding
      const row = rows.get(receipt.key)
      if (row) row.attempts.push(attempt)
      else rows.set(receipt.key, { view, attempts: [attempt] })
    }
    if (!rows.size) return
    const batch = [...rows.values()]
    request<TrayViewAck>(worker, { type: 'push-tray-viewed', binding, views: batch.map(row => row.view) },
      batch.flatMap(row => row.attempts), (ack, live) => {
        if (ack?.stale) for (const attempt of live) attempt.receipt.done = true
        else for (const index of ack?.accepted ?? []) for (const attempt of batch[index]?.attempts ?? []) {
          if (live.has(attempt)) attempt.receipt.done = true
        }
      })
  })
}

function sendView(attempt: Attempt) {
  if (!pendingViews.size) queueMicrotask(() => {
    const worker = navigator.serviceWorker.controller
    const current = [...pendingViews].filter(attempt => attempt.current())
    pendingViews.clear()
    if (worker && current.length) sendViews(worker, current)
  })
  pendingViews.add(attempt)
}

const dialogs = '[role="dialog"], [role="alertdialog"], dialog, .lock-screen'
const openDialogs = '[role="dialog"], [role="alertdialog"], dialog[open], .lock-screen'
const cover = '.lock-screen, .global-search[aria-modal="true"], .lightbox[aria-modal="true"]'
const blocked = '[aria-hidden="true"], [inert], [hidden]'
function foreground(el: HTMLElement) {
  if (!el.isConnected || document.hidden || !document.hasFocus() || el.closest(blocked)) return false
  // These full-app overlays can sit above sheets irrespective of portal order.
  const top = document.querySelector(cover)
  if (top && !top.contains(el)) return false
  const modals = document.querySelectorAll(openDialogs)
  for (let i = modals.length - 1; i >= 0; i--) {
    const modal = modals[i]!
    if (!modal.closest(blocked) && getComputedStyle(modal).display !== 'none') return modal.contains(el)
  }
  return true
}

const checks = new Set<() => void>()
let frame = 0
let overlays: MutationObserver | undefined
function checkViews() {
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0
    for (const check of checks) check()
  })
}
function modalNode(node: Node) {
  return node instanceof Element && (node.matches(dialogs) || node.querySelector(dialogs))
}
function watchVisibility(check: () => void) {
  if (!checks.size) {
    overlays = new MutationObserver(records => {
      if (records.some(r => r.type === 'attributes'
        ? r.attributeName === 'aria-hidden' || r.attributeName === 'inert' || r.attributeName === 'hidden' || (r.target as Element).matches(dialogs)
        : Array.from(r.addedNodes).some(modalNode) || Array.from(r.removedNodes).some(modalNode))) checkViews()
    })
    overlays.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-hidden', 'inert', 'hidden', 'data-state', 'open'] })
    document.addEventListener('visibilitychange', checkViews)
    window.addEventListener('focus', checkViews)
    window.addEventListener('blur', checkViews)
    navigator.serviceWorker?.addEventListener('controllerchange', checkViews)
  }
  checks.add(check)
  return () => {
    if (!checks.delete(check) || checks.size) return
    overlays?.disconnect()
    document.removeEventListener('visibilitychange', checkViews)
    window.removeEventListener('focus', checkViews)
    window.removeEventListener('blur', checkViews)
    navigator.serviceWorker?.removeEventListener('controllerchange', checkViews)
    cancelAnimationFrame(frame)
    frame = 0
  }
}

// Bind an exact occurrence to the element that renders it, not the route that
// fetched it. Intersection also accounts for scrolling inside the sheet/chat.
export function useTrayView<T extends TrayView>(
  element: Ref<HTMLElement | null | undefined>,
  getView: () => T | undefined,
  onDisplay?: (view: T) => void,
) {
  const candidate = computed(getView)
  let observer: IntersectionObserver | undefined
  let stopVisibility: (() => void) | undefined
  let intersects = false
  let shownKey: string | undefined
  let receipt: Receipt | undefined
  function isVisible() {
    const el = element.value
    const latest = observer?.takeRecords().at(-1)
    if (latest && latest.target === el) intersects = latest.isIntersecting
    return intersects && el && foreground(el)
  }
  onMounted(() => {
    if (typeof IntersectionObserver === 'undefined') return
    stopVisibility = watchVisibility(() => {
      const view = candidate.value
      const key = view && trayOccurrenceKey(view)
      if (receipt && receipt.key !== key) {
        receipt.attempt?.cancel?.()
        receipt = undefined
      }
      if (!view || !key || !isVisible()) { shownKey = undefined; return }
      if (key !== shownKey) {
        shownKey = key
        onDisplay?.(view)
      }
      const worker = navigator.serviceWorker?.controller
      const current = receipt ??= { key }
      if (!worker || current.done || (current.worker === worker && current.recovery === recovery)) return
      current.attempt?.cancel?.()
      current.worker = worker
      current.recovery = recovery
      const attempt: Attempt = {
        receipt: current,
        current: () => {
          const view = candidate.value
          if (receipt === current && current.attempt === attempt && !current.done
            && worker === navigator.serviceWorker?.controller && view && trayOccurrenceKey(view) === key && isVisible()) return view
        },
      }
      current.attempt = attempt
      sendView(attempt)
    })
    watch(element, (el) => {
      observer?.disconnect()
      intersects = false
      if (el) {
        observer = new IntersectionObserver(([entry]) => {
          if (!entry || entry.target !== element.value) return
          intersects = entry.isIntersecting
          checkViews()
        })
        observer.observe(el)
      }
      checkViews()
    }, { immediate: true, flush: 'post' })
    watch(candidate, checkViews, { flush: 'post' })
  })
  onScopeDispose(() => {
    receipt?.attempt?.cancel?.()
    receipt = undefined
    observer?.disconnect()
    stopVisibility?.()
  })
}
