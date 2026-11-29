// { project, accept, proposalId? }: the user's answer; name-only proposals require their id.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { answerProposal } from '../../utils/pmCoordinator'
import { pmStore } from '../../utils/pmStore'

export default defineApi((_event, body) => answerProposal({ ...coreAdminDeps(), store: pmStore() }, body.project, body.accept, body.proposalId))
