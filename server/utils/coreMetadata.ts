// Session-attributed metadata is read off the poll's critical path. Never use
// configuration defaults or a transcript located only by directory recency.
import type { ModelInfo, Pane } from '../../shared/types'

const INTERVAL = 2000
const MAX_BUSY = 4

export function createCoreMetadata(deps: { model: (pane: Pane) => Promise<ModelInfo | null>, wake: () => void, now?: () => number }) {
  const now = deps.now ?? Date.now
  const cache = new Map<string, { key: string, at: number, model: ModelInfo | null }>()
  const busy = new Set<string>()
  let live = new Map<string, string>()
  return {
    apply(panes: Pane[]) {
      live = new Map(panes.filter(p => p.coreAddress && p.agent).map(p => [p.id, JSON.stringify([p.coreAddress, p.agent, p.agentSession, p.cwd, p.bornAt])]))
      for (const id of cache.keys()) if (!live.has(id)) cache.delete(id)
      for (const p of panes) {
        const key = live.get(p.id)
        if (!key) continue
        const hit = cache.get(p.id)
        if (hit?.key === key && hit.model) p.model = hit.model
        if (busy.has(p.id) || busy.size >= MAX_BUSY || (hit?.key === key && now() - hit.at < INTERVAL)) continue
        busy.add(p.id)
        void deps.model(p).then(model => {
          if (live.get(p.id) !== key) return
          cache.set(p.id, { key, at: now(), model })
          if (JSON.stringify(model) !== JSON.stringify(hit?.key === key ? hit.model : null)) deps.wake()
        }).catch(() => {
          if (live.get(p.id) === key) cache.set(p.id, { key, at: now(), model: hit?.key === key ? hit.model : null })
        }).finally(() => { busy.delete(p.id); deps.wake() })
      }
    },
  }
}
