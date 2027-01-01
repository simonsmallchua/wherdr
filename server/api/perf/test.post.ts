// One test event to the destination in use, with the exact text that was sent.
import { perf } from '../../utils/perfServer'

export default defineApi(() => perf.test())
