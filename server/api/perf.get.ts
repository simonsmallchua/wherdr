// Settings › About › Performance tracking: the choice, and what it sends. No key in full.
import { perf } from '../utils/perfServer'

export default defineApi(() => perf.status())
