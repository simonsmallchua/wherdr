import { parseTrayRequest } from '../../../shared/pushTray'
import { HerdrError } from '../../utils/herdr'
import { auth, defineApi, reqOf } from '../../utils/http'
import { reconcilePushTray } from '../../utils/push'
import { createTrayResolver } from '../../utils/pushTrayPolicy'

export default defineApi((event, body) => {
  // A lock can rotate while the guarded request body is being read.
  if (!auth.isUnlocked(reqOf(event))) throw new HerdrError('locked', 'App is locked')
  const request = parseTrayRequest(body)
  if (!request) throw new HerdrError('bad_tray', 'Invalid notification tray request')
  return reconcilePushTray(request.endpoint, request.items, createTrayResolver, request.views, request.expectedScope)
})
