// ?of=sentry|other: forget that saved address and its key.
import { perf } from '../utils/perfServer'

export default defineApi(event => perf.forget(getQuery(event).of))
