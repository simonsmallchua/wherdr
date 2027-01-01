// Mark done's confirmation (the task sheet's and the session pill's): what it does,
// then the tasks waiting on this one that go once it is done (goesWhenDone), on a
// base without its work.
import { goesWhenDone, type Waiter } from '#shared/pm/board'

export function markDoneWaiting(id: string, cards: Waiter[]): string {
  return waitingText(goesWhenDone(id, cards))
}

export interface WaitingTasks { start: string[], merge: string[] }

export function waitingText({ start, merge }: WaitingTasks) {
  const said = [
    start.length ? tl(`${start.join(', ')} will start`) : '',
    merge.length ? tl(`${merge.join(', ')} may merge`) : '',
  ].filter(Boolean)
  return said.length ? tl(`Waiting on it: ${said.join(' and ')}, without its work.`) : ''
}
