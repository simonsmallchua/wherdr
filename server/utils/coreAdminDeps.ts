import { coreInputDeps } from './coreInput'
import { takingTurns } from './terminalTurns'
import { waking } from './wake'
import { getState, heldMessages, poll, transcripts } from './state'
import { staleCoreDocs } from './readCoreState'
import { recentDirs, rememberDir } from './actions'
import type { CoreAdminDeps } from './coreCreate'
import { chatSince } from './chatSince'

// Real dependencies of the creation and machine routes in core mode.
export function coreAdminDeps(): CoreAdminDeps {
  const d = coreInputDeps()
  return {
    // The engine's messages (wakes, reports…) wait for the user's, and the reverse; one wakes a sleeping agent.
    call: takingTurns(waking(d.call)),
    machines: () => getState().machines ?? [],
    panes: () => getState().panes,
    workspaces: () => getState().workspaces,
    // Machine list and documents are cached for a few seconds: drop them so the
    // rename/forget/connect that just ran shows in the pushed state at once.
    settle: () => { staleCoreDocs(); return poll() },
    recent: m => recentDirs({ local: m.local, key: m.key, profileId: null }),
    remember: (dir, m) => rememberDir(dir, { local: m.local, key: m.key, profileId: null }),
    chat: async (pane, since) => since === undefined ? (await transcripts.chat(pane)).items ?? null : chatSince(o => transcripts.chat(pane, o), since),
    openJobs: (pane, since, scheduled) => transcripts.openJobs(pane, since, scheduled),
    ompSession: pane => transcripts.ompSession(pane),
    hold: (pane, text, byHolder) => heldMessages.hold(pane, text, undefined, byHolder),
    handOver: (address, id, typed) => heldMessages.handOver(address, id, typed),
  }
}
