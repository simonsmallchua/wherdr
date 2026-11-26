// Tasks to review (ReviewCard.vue, ReviewSheet.vue): the sheet open or not, and the project
// it was opened for (`reviewContext`, a project key, null for none). The sheet's filter is
// its own and never kept: each opening starts on All, or on the context's project, so a
// project picked in an earlier opening never comes back by itself.
import { waitsOnYou, type Card } from '#shared/pm/board'
import type { SummaryCard } from '#shared/pm/boardSummary'

export const REVIEW_ALL = 'all'
export const reviewOpen = ref(false)
export const reviewContext = ref<string | null>(null)
export const showReview = (v = true, project?: string) => { reviewContext.value = v && project ? project : null; reviewOpen.value = v }
// A card the sheet lists (before what it handled itself): the board's To review counts the same, as
// Home's card and the coordinators' rows do (waitsOnYou): not what the user snoozed or dismissed, nor
// a task whose agent works.
export const reviewWaits = (c: Card) => waitsOnYou(c, taskAgentWorking)
// The same rule on the board's summary card, which says needsPerson itself.
export const reviewWaitsSummary = (c: SummaryCard) => !!c.yourTurn && !c.state?.done && !c.hidden && (!taskAgentWorking(c.id) || !!c.needsPerson)

// Whether a project's tasks show under that filter: every project (`all`) or one (`p:KEY`).
export const reviewShows = (pick: string, project: string) => pick === REVIEW_ALL || pick === `p:${project}`

// What happened to a task that left the open list elsewhere (`was` as last shown,
// `now` as the board reads it, undefined once off the board): the muted
// *Handled elsewhere* line that keeps it on screen.
export function handledElsewhere(was: Card, now: Card | undefined) {
  if (!now) return 'removed from the board'
  if (now.state?.done) return 'done'
  if (now.stopped) return 'stopped'
  if (now.yourTurn) return 'no longer under this filter'
  if (was.asks?.kind === 'question') return 'question answered'
  return `moved on to ${now.column}`
}
