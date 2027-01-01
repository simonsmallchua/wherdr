import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'

// A socket can be back long before the view's own data. Keep one continuous
// wait across both, and only announce recovery from a visible interruption.
export function useConnectionNotice(refreshing?: Ref<boolean>) {
  const waiting = computed(() => connecting.value || reconnecting.value || !!refreshing?.value)
  const shown = useDelayedFlag(waiting, CONNECTING_TAG_MS, 0)
  const recovered = ref(false)
  let announced = false
  let timer: ReturnType<typeof setTimeout> | undefined
  watch([waiting, shown, netDown], ([busy, visible, offline]) => {
    if (offline || (visible && (reconnecting.value || refreshing?.value))) announced = true
    if (busy || offline) {
      clearTimeout(timer)
      recovered.value = false
    } else if (announced) {
      announced = false
      recovered.value = true
      timer = setTimeout(() => { recovered.value = false }, 1800)
    }
  }, { immediate: true })
  onScopeDispose(() => clearTimeout(timer))
  return { shown, recovered }
}

// How many views still show what they had before a break. Performance tracking's
// reconnect time ends once there is none (plugins/perf.client.ts).
export const viewsBehind = ref(0)

// A successful read started before the break cannot vouch for the current view.
// The caller supersedes in-flight reads when the connection comes back.
export function useViewRefresh(reload: () => void) {
  const interrupted = computed(() => connecting.value || reconnecting.value || netDown.value)
  const refreshing = ref(interrupted.value)
  watch(refreshing, (behind, was) => { if (behind !== Boolean(was)) viewsBehind.value += behind ? 1 : -1 }, { immediate: true, flush: 'sync' })
  onScopeDispose(() => { if (refreshing.value) viewsBehind.value-- })
  watch(interrupted, (down) => {
    if (down) refreshing.value = true
    else reload()
  })
  function refreshed() {
    if (!interrupted.value) refreshing.value = false
  }
  return { refreshing, refreshed }
}
