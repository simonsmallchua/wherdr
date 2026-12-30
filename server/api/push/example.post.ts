import { notificationCopy } from '../../../shared/notificationCopy'
import { NOTIFICATION_EVENTS, type NotificationEvent } from '../../../shared/notificationRules'
import { HerdrError } from '../../utils/herdr'
import { auth, defineApi, reqOf } from '../../utils/http'
import { pushSendExample } from '../../utils/push'

const task = 'DEMO-43'
const taskTitle = 'Update the demo dashboard'
const examples: Record<NotificationEvent, Parameters<typeof notificationCopy>> = {
  ask: ['ask', task, 'Which port should it use?', taskTitle],
  review: ['review', task, 'Review screenshots', taskTitle],
  stuck: ['stopped', task, '', 'Stopped by the coordinator'],
  finished: ['finished', 'Demo dashboard', '', 'Demo agent · demo machine'],
  'task-finished': ['worker-finished', task, '', taskTitle],
  scheduled: ['automation-finished', task, '', taskTitle],
}

// This instance has one owner; all of their sessions share these six buckets.
// One of each can go out immediately, but a type in flight cannot be repeated.
const nextAllowed = new Map<NotificationEvent, number>()
const cooldownMs = 30_000

export default defineApi(async (event, body) => {
  if (!auth.session(reqOf(event))) throw new HerdrError('locked', 'Unlock first')
  const type = NOTIFICATION_EVENTS.find(event => event === body?.type)
  if (!type) throw new HerdrError('bad_notification_type', 'Invalid notification type')
  if ((nextAllowed.get(type) ?? 0) > Date.now()) throw new HerdrError('rate_limited', 'Wait before sending this example again')
  nextAllowed.set(type, Infinity)
  try {
    return await pushSendExample(type, notificationCopy(...examples[type]), auth.generation())
  } finally {
    nextAllowed.set(type, Date.now() + cooldownMs)
  }
})
