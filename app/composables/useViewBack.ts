import { viewPredecessor } from '~/utils/viewHistory'
import { closeTopWindow, settleWindows } from './useSheetBack'

// A fast second touch can land on the next view's button after the first
// navigation has already finished. Keep the touch sequence across mounts.
let lastTouch = -Infinity

export function useViewBack() {
  const router = useRouter()
  const pending = ref(false)
  async function back(event?: MouseEvent) {
    if (pending.value) return
    if (event && !desk.value && event.detail) {
      if (event.timeStamp - lastTouch < 300) return
      lastTouch = event.timeStamp
    }
    if (closeTopWindow()) return
    pending.value = true
    const from = router.currentRoute.value
    const closing = settleWindows()
    if (closing) await closing
    if (closing && (router.currentRoute.value !== from || closeTopWindow())) {
      pending.value = false
      return
    }
    if (!viewPredecessor()) {
      try { await router.replace('/') } finally { pending.value = false }
      return
    }
    // back() returns void. Keep the spinner until the router finishes, not
    // just until popstate (the next view's chunk may still be downloading).
    function finish() {
      offAfter()
      offError()
      pending.value = false
    }
    const offAfter = router.afterEach(finish)
    const offError = router.onError(finish)
    router.back()
  }
  return { back, pending }
}
