// { id, machine?, anyway? }: starts the task's worker, on `machine` (a key its project
// allows) for a task that never started, else where placement puts it; a
// started task goes back to its own. Answers with the task: 'working', or
// 'waiting' with the reason it could not start, or 'todo' behind a started task
// that touches its files (sameFiles), unless `anyway`. The user's start can
// go past ordinary room (`memory` says so), but offline and throttle holds wait.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { HerdrError } from '../../utils/herdr'
import { startTask } from '../../utils/pmLaunch'
import { forgetMemory } from '../../utils/pmMemory'
import { goesTo, holdStart, placeFor } from '../../utils/pmPlace'
import { pmStore } from '../../utils/pmStore'
import { startQueuedRevive } from '../../utils/pmRelease'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (event, body) => {
  if (body.attempt !== undefined || body.attempts !== undefined || body.with !== undefined) throw new HerdrError('bad_input', 'Unsupported task start options')
  const deps = { ...coreAdminDeps(), store: pmStore(), origin: getRequestURL(event).origin }
  const before = await deps.store.task(body.id)
  const asked = typeof body.machine === 'string' ? body.machine : undefined
  // Its released worker's restart is queued: this start is that restart, with the request queued for it.
  const revived = before && await startQueuedRevive(deps, before)
  if (revived) return { task: publicTask(revived) }
  const placed = before && before.state !== 'working' && before.kind !== 'feature' ? await placeFor(deps, before, { asked }) : undefined
  if (placed && 'hold' in placed && placed.waitFor !== undefined)
    return { task: publicTask(await holdStart(deps.store, before!, 'user', placed.hold, { asked, retry: placed.waitFor, anyway: body.anyway === true ? true : undefined })) }
  const { on, short } = placed ? goesTo(placed) : { on: undefined, short: undefined }
  let task = await startTask(deps, body.id, { by: 'user', on, startOn: asked, ...(body.anyway === true ? { anyway: true } : {}) })
  if (on !== undefined) forgetMemory(on)
  if (body.anyway === true && before?.sameFiles && task.state === 'working') task = await deps.store.logTask(task, 'user', `started anyway, beside ${before.sameFiles} (same files)`)
  if (short && task.state === 'working') task = await deps.store.logTask(task, 'user', `${short}: started anyway, as the user asked`)
  return { task: publicTask(task), ...(short ? { memory: `${short}: started anyway` } : {}) }
})
