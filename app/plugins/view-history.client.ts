import { isDetailRoute, viewPredecessor } from '~/utils/viewHistory'
import { settleWindows } from '~/composables/useSheetBack'

export default defineNuxtPlugin((app) => {
  const router = useRouter()
  // Search is a sheet: returning restores the screen that hosted it.
  let home: { machine: string | null, scroll: number } | undefined
  let hashEntry: { from: string, to: string } | undefined
  function onPop(event: PopStateEvent) {
    // A new native hash link has no router state. Entries already visited by
    // this app do: leave their back/forward metadata alone on history pops.
    hashEntry = !desk.value && event.state === null ? {
      from: router.currentRoute.value.fullPath,
      to: router.resolve(location.hash.slice(1) || '/').fullPath,
    } : undefined
  }
  router.beforeEach((to, from) => {
    if (!desk.value && from.path === '/' && to.path !== '/') {
      home = { machine: machineBarPick.value, scroll: document.querySelector('#home .scroll')?.scrollTop ?? 0 }
    }
  })
  router.afterEach(async (to, from, failure) => {
    const entry = hashEntry
    hashEntry = undefined
    if (!failure && entry?.to === to.fullPath && entry.from === from.fullPath) {
      // Vue Router normalizes a native hash entry with a null `back`. Keep its
      // actual in-app predecessor so header back traverses rather than replaces.
      router.options.history.replace(to.fullPath, { back: from.fullPath })
    }
    if (!failure && !desk.value && to.path === '/settings' && to.query.section && !to.query.task && viewPredecessor()) {
      ensureSectionList(to.fullPath)
    }
    if (desk.value || to.path !== '/' || !home) return
    if (home.machine !== null) pickMachineBar(home.machine)
    await nextTick()
    document.querySelector('#home .scroll')?.scrollTo({ top: home.scroll })
  })
  // A linked section is open on top of the Settings list, just as when
  // tapped there. Give the gesture the same first stop as the arrow.
  function ensureSectionList(path: string) {
    if (history.state?.back === '/settings') return
    router.options.history.replace('/settings')
    router.options.history.push(path)
  }
  async function restore() {
    if (desk.value || document.hidden) return
    const closing = settleWindows()
    if (closing) await closing
    const route = router.currentRoute.value
    if (!isDetailRoute(route.path) && route.path !== '/board' && route.path !== '/settings' && !route.query.task) return
    const stack = router.options.history
    const back = viewPredecessor()
    // Layer a direct task link over its host, not directly over Home.
    const { task, ...query } = route.query
    const host = task ? router.resolve({ path: route.path, query }).fullPath : route.fullPath
    if (task && back === host) return
    if (!back) {
      stack.replace('/', { back: null })
      if (host !== '/') stack.push(host)
    } else if (task) stack.replace(host)
    if (route.path === '/settings' && query.section) ensureSectionList(host)
    if (task) stack.push(route.fullPath)
  }
  app.hook('app:mounted', () => {
    window.addEventListener('popstate', onPop, { capture: true })
    window.addEventListener('pageshow', restore)
    document.addEventListener('visibilitychange', restore)
    return restore()
  })
})
