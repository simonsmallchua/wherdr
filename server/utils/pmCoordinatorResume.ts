// After a reboot or a herdr-core restart: each coordinator (Alfred too) whose terminal herdr-core
// ended in it (stopped_by_restart, shared/pm/coordinatorResume.ts) takes its last conversation
// up again by itself, as `coordinator start <KEY> --resume` does, once per terminal. A machine
// that cannot run it yet (offline, not ready) is tried again next tick; one the user stopped
// stays stopped. The resume is always logged in the project's log (Alfred's: the log under MAIN), and
// on the restart incident when there is one: an incident exists only when a task's agent ended too.
import { coordinatorUrls, launchAlone, launchCoordinator, serverPort } from './pmCoordinator'
import { keepStopped, stillWoken } from './pmCoordinatorRest'
import { MAIN } from '../../shared/pm/coordinator'
import { HerdrError } from './herdr'
import type { CoreAdminDeps } from './coreCreate'
import type { PmStore } from './pmStore'
import { restartIncident, resumesAfterRestart, type EndedTerminal } from '../../shared/pm/coordinatorResume'

type Deps = CoreAdminDeps & { store: PmStore }
const BY = 'engine'
const TRANSIENT = ['unreachable', 'offline', 'busy']

export async function resumeCoordinators(deps: Deps): Promise<string[]> {
  const { store } = deps
  const resumed: string[] = []
  for (const rec of await store.coordinators()) {
    if (!rec.terminal) continue
    const t = await deps.call<EndedTerminal>('terminal.get', { terminal: rec.terminal }, 3000).catch(() => undefined)
    if (!resumesAfterRestart(rec, t)) continue
    // Alfred has no project: it runs on this computer.
    const machine = rec.project === MAIN ? '' : (await store.projects()).find(p => p.key === rec.project)?.machine
    if (machine === undefined) continue
    const urls = coordinatorUrls(new URL(`http://127.0.0.1:${serverPort()}`))
    const started = await launchAlone(rec.project, async () => {
      // Marked first: a start that fails for any other reason is the user's to retry, never looped.
      // Read again here: the user may have started it, written to it or opened it while this waited.
      const cur = await store.updateCoordinator(rec.project, f => (f?.terminal === rec.terminal && f?.restartResumed !== rec.terminal ? { ...f!, restartResumed: rec.terminal } : null))
      if (!cur) return false
      // Started by a wake before the restart: it still stops again after it.
      const { terminal: _t, userAt: _u, ...by } = cur.wokenBy ?? { what: '', at: 0 }
      try {
        await launchCoordinator(deps, rec.project, { resume: true }, urls, [], stillWoken(cur) ? { ...by, up: Date.now() } : undefined)
        return true
      } catch (e) {
        await keepStopped(store, cur)
        if (e instanceof HerdrError && TRANSIENT.includes(e.code)) await store.updateCoordinator(rec.project, f => f && { ...f, restartResumed: rec.restartResumed })
        else await store.logProject(rec.project, { by: BY, text: `could not resume the coordinator's conversation after a restart: ${(e as Error).message}` }).catch(() => {})
        return false
      }
    })
    if (!started) continue
    const i = restartIncident(await store.incidents(), machine, t?.finished_ms)
    await store.logProject(rec.project, { by: BY, text: `resumed ${rec.project === MAIN ? "Alfred's" : "the coordinator's"} last conversation by itself after a restart (its terminal ended: ${t!.reason}${i ? `; incident ${i.id}` : ''})` }).catch(() => {})
    if (i) await store.resumedIncident(i.id, rec.project)
    resumed.push(rec.project)
  }
  return resumed
}
