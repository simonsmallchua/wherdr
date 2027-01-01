// Live chat rows, agent pills and stopped-agent questions need just one task.
// No id (no stopped question): no subscription. Undefined while loading, null
// for a task the server could not find.
import type { Card } from '#shared/pm/board'

export function useBoardCard(id: MaybeRefOrGetter<string | undefined>) {
  const card = useArchivedCard(() => toValue(id) || null, () => true, true)
  return computed<Card | null | undefined>(() => {
    const v = toValue(id)
    return v && cardRead(v) ? card.value : undefined
  })
}
