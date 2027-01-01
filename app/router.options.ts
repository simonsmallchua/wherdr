import type { RouterConfig } from '@nuxt/schema'
import { createWebHashHistory } from 'vue-router'

export default {
  history(base) {
    if (import.meta.server) return
    const stack = createWebHashHistory(base)
    // A window duplicates both the URL and the router position. Filter these
    // pops before the router subscribes, for gestures and scripted closes alike.
    // The history still updates its state, but never starts a navigation that
    // could cancel a pending push. No one-shot pause survives an ignored go().
    const listen = stack.listen.bind(stack)
    stack.listen = callback => listen((to, from, info) => {
      if (to !== from || info.delta !== 0) callback(to, from, info)
    })
    return stack
  },
} satisfies RouterConfig
