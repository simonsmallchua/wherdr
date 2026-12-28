// All page signals use the same worker path; the worker owns notifications and
// decides whether there is anything worth reading from the server.
let queued = false
export function refreshNotificationTray() {
  if (queued || typeof navigator === 'undefined' || !navigator.serviceWorker?.controller) return
  queued = true
  queueMicrotask(() => {
    queued = false
    navigator.serviceWorker.controller?.postMessage({ type: 'push-tray-changed' })
  })
}
