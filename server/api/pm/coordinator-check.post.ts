// A stale Check delivery menu must never send a replacement message or start a session.
import { checkFirst } from '../../utils/coordinatorFirst'
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { pmStore } from '../../utils/pmStore'

export default defineApi((_event, body) => checkFirst({ ...coreAdminDeps(), store: pmStore() }, String(body.project)))
