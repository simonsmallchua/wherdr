// Performance tracking in the page (app/utils/perfProbe.ts): its errors, and its
// load, from the start of the navigation to the first view drawn, and the time to
// be up to date again after the connection was lost or the page came back: the live
// state is in, and the open conversation or board has been read again.
import { viewsBehind } from '../composables/useConnectionNotice'
import { connecting, eventsOpen, herdrState, netDown, reconnecting } from '../composables/useHerdr'
import { perfStart, watchPage } from '../utils/perfProbe'

export default defineNuxtPlugin((nuxtApp) => {
  watchPage((fn) => { nuxtApp.hook('vue:error', fn) })
  nuxtApp.hook('app:suspense:resolve', perfStart('page_load', 0))

  let met = false
  let needsState = false
  let back: (() => void) | undefined
  const live = () => eventsOpen.value && !connecting.value && !reconnecting.value && !netDown.value
  watch([live, eventsOpen, herdrState, viewsBehind], ([now, open, state, behind], [, , before]) => {
    // The first connection is the page load's.
    if (!met) { met = now; return }
    if (!now) back ??= perfStart('reconnect')
    if (!open) needsState = true
    else if (state !== before) needsState = false
    if (back && now && !needsState && !behind) { back(); back = undefined }
  }, { flush: 'sync' })
  // Cut while hidden: counted from the return.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && back) back = perfStart('reconnect') })
})
