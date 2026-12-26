// The Wake button of a sleeping agent (server/utils/wake.ts), in the conversation and the "…" menu.
import type { Pane } from '#shared/types'
import { t } from '~/utils/i18n'
import { restoreDraft } from '~/utils/queuedCancel'
import { api, toast } from './useHerdr'
import { useDraft } from './useDraft'
import { outboxTakenBack } from './useOutbox'

/** Asleep, or stopped on its way up: not one that an earlier version put to sleep. */
export const canWake = (p: Pane | undefined) => !!p?.sleeps && !!p.asleep && (p.asleep !== 'waking' || p.status === 'blocked')

// A message that did not wake it comes back into the field first, then it wakes without it.
export async function wakePane(p: Pane) {
  try {
    const { kept } = await api<{ kept?: string }>('/api/wake', { pane_id: p.id })
    if (kept === undefined) return
    const draft = useDraft(p.id)
    if (!draft.text.includes(kept)) restoreDraft(draft, kept)
    outboxTakenBack(p.id, kept)
    toast(t('Your message is back in the field'))
    await api('/api/wake', { pane_id: p.id, kept })
  } catch (err) { toast((err as Error).message, true) }
}
