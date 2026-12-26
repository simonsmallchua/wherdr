// { key, name?, base?, prefs?, worktree?, preferredMachine?, offlineFallback? }: the project's General settings.
// onStateChange: the user's only, never with a token.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { updateProject } from '../../utils/pmProject'
import { pmStore } from '../../utils/pmStore'

export default defineApi((event, body) => updateProject(pmStore(), body.key, body, getRequestHeader(event, 'authorization'), body.preferredMachine === undefined && body.machines === undefined ? undefined : coreAdminDeps()))
