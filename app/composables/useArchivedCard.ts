// A task's whole card, by any key its project had, archived tasks too. Keep the
// last answer visible on refresh; only tasks currently in use get refreshed.
import type { Card } from '#shared/pm/board'

const known = shallowReactive(new Map<string, Card | null>())
const active = new Map<string, { users: number, polls: number, stop?: () => void }>()
const asking = new Map<string, { again: boolean, tick: number }>()

// A poll or a second reader can share the pending read. An action invalidates
// that answer: coalesce any changes into one fresh read after it finishes.
async function ask(id: string) {
  if (asking.has(id)) return
  const tick = taskSheetTick.value
  const request = { again: false, tick }
  asking.set(id, request)
  try {
    const { card } = await api<{ card: Card | null }>(`/api/pm/archived?id=${encodeURIComponent(id)}`)
    if (asking.get(id) === request && tick === taskSheetTick.value) known.set(id, card)
  } catch {
    if (asking.get(id) === request && tick === taskSheetTick.value && !known.has(id)) known.set(id, null)
  } finally {
    if (asking.get(id) === request) {
      asking.delete(id)
      if (request.again && active.has(id)) ask(id)
    }
  }
}

export function readCard(id: string) {
  const request = asking.get(id)
  if (request) request.again = true
  else ask(id)
}
export const cardRead = (id: string) => known.has(id)
// An archived row picked while an older read is still pending wins.
export function keepArchivedCard(c: Card) {
  asking.delete(c.id)
  known.set(c.id, c)
}

// The summary's title, id and badge while a sheet loads, or just the id for a
// link without a summary. Once read, null means the task wasn't found.
type Head = Pick<Card, 'id' | 'shown' | 'project' | 'title' | 'color' | 'column' | 'phase' | 'holder' | 'tags' | 'links'>
export function cardHead(id: string, cards: Head[] | undefined, stored = id): Card | null {
  if (known.has(id)) return null
  const c: Head = cards?.find(x => x.id === stored || x.shown === id) ?? { id: stored, shown: id, project: '', title: '', column: '', phase: 'todo', holder: 'none', tags: [], links: [] }
  return { id: c.id, shown: c.shown, project: c.project, title: c.title, color: c.color, column: c.column, phase: c.phase, holder: c.holder, tags: c.tags, links: c.links, description: '', log: [], plan: [] }
}

// Chats share one visible-page timer per id. A sheet polls with its own lanes.
export function useArchivedCard(id: () => string | null, missing: () => boolean, poll = false) {
  const current = computed(() => missing() ? id() : null)
  watch(current, (v, _, cleanup) => {
    if (!v) return
    let entry = active.get(v)
    if (!entry) {
      entry = { users: 0, polls: 0 }
      active.set(v, entry)
      ask(v)
    }
    entry.users++
    if (poll && !entry.polls++) {
      const timer = setInterval(() => { if (!document.hidden) ask(v) }, 15_000)
      entry.stop = () => clearInterval(timer)
    }
    cleanup(() => {
      if (poll && !--entry.polls) entry.stop?.()
      if (!--entry.users) {
        active.delete(v)
        asking.delete(v)
      }
    })
  }, { immediate: true })
  watch(taskSheetTick, (tick) => {
    const v = current.value
    if (v && asking.get(v)?.tick !== tick) readCard(v)
  })
  return computed(() => current.value ? known.get(current.value) ?? null : null)
}
