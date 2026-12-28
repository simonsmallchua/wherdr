import { TRAY_BATCH_MAX, trayTag, validTrayAlert, validTraySummary, type TrayAlert, type TrayItem, type TrayStatus, type TraySummary } from '../../shared/pushTray'
import { decisionPushTitle } from '../../shared/pm/decisions'

export const TRAY_CACHE = 'wherdr-notification-tray-v1'
// Web Push can deliver for an hour after the server sent it. Keep opaque
// delivery orders even after dismissal and worker termination, never text or tickets.
const DELIVERY_TTL = 3_600_000
const MAX_DELIVERIES = 512
const ICON = '/icons/icon-192.png?v=5'
// Android's status bar uses only the image's alpha channel.
const BADGE = '/icons/badge-96.png'
const PRIVATE_BODY = 'An agent needs you'
const LEGACY_TAG = /^(pane-|pm-(stall|plan|wake)-)[a-zA-Z0-9_.:%~-]{1,256}$/
type Status = TrayStatus & { private?: true }
const UNKNOWN: Status = { state: 'unknown' }

type TrayRegistration = Pick<ServiceWorkerRegistration, 'getNotifications' | 'showNotification' | 'pushManager'>
type NoticeData = { url: string; alert?: TrayAlert; summary?: TraySummary; private?: true; delivery?: string }
type TrayNotification = Notification & { timestamp?: number }
type Visible = { notice: TrayNotification; item: TrayItem }
type Mark = { issued: number; expires: number }

export function notificationUrl(value: unknown, origin: string) {
  if (typeof value !== 'string') return null
  try {
    const u = new URL(value, origin)
    if (u.origin === origin && (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && !u.pathname.startsWith('//')) {
      return u.pathname + u.search + u.hash
    }
  } catch { /* invalid target */ }
  return null
}

function redacted(title: unknown, body: unknown, url: string) {
  return title === 'wherdr' && body === PRIVATE_BODY && url === '/'
}

function legacyItem(tag: string, url: string, hidden: boolean): TrayItem | null {
  // Only the grouped decisions alert can be identified without an occurrence
  // ticket. The older per-pane and task tags are still used for legacy delivery.
  return tag === 'pm-decisions' && (url === '/#/review' || url === '/#/decisions' || (url === '/' && hidden)) ? { tag, url } : null
}

function legacyDeliveryTag(tag: string, url: string, hidden: boolean) {
  if (!LEGACY_TAG.test(tag)) return false
  if (hidden) return true
  const task = /^pm-(stall|plan)-(.+)$/.exec(tag)
  if (task) return url === `/#/board?task=${encodeURIComponent(task[2]!)}`
  if (tag.startsWith('pane-')) return url === `/#/a/${encodeURIComponent(tag.slice(5))}`
  return url === '/#/board'
}

function inspect(notice: Notification, origin: string): Visible | null {
  const url = notificationUrl(notice.data?.url, origin)
  if (!url) return null
  const alert: unknown = notice.data?.alert
  if (validTrayAlert(alert) && trayTag(alert) === notice.tag) return { notice, item: { alert } }
  const item = legacyItem(notice.tag, url, notice.data?.private === true || redacted(notice.title, notice.body, url))
  return item && { notice, item }
}

function sameNotice(a: TrayNotification, b: TrayNotification) {
  // getNotifications() creates fresh wrappers. Compare the delivery and the
  // existing display instead of relying on JS object identity.
  return a.timestamp === b.timestamp && a.data?.delivery === b.data?.delivery && a.title === b.title && a.body === b.body && a.data?.url === b.data?.url
    && a.data?.alert?.issued === b.data?.alert?.issued && a.data?.alert?.token === b.data?.alert?.token
    && a.data?.summary?.revision === b.data?.summary?.revision && a.data?.summary?.count === b.data?.summary?.count
    && a.data?.private === b.data?.private
}

function readStatus(value: unknown): Status {
  if (typeof value !== 'object' || value === null || !('state' in value)) return UNKNOWN
  const { state } = value
  if (state === 'active' || state === 'resolved' || state === 'foreign') return { state }
  if (state !== 'summary') return UNKNOWN
  if ('count' in value && value.count === 0 && 'revision' in value && typeof value.revision === 'string' && value.revision) return { state: 'resolved' }
  return validTraySummary(value) ? {
    state, count: value.count, revision: value.revision, ...('private' in value && value.private === true ? { private: true } : {}),
  } : UNKNOWN
}

function options(tag: string, body: string, data: NoticeData, correction = false): NotificationOptions & { renotify: boolean } {
  return { tag, body, data, icon: ICON, badge: BADGE, renotify: !correction, ...(correction ? { silent: true } : {}) }
}

export function createNotificationTray(reg: TrayRegistration, origin: string, navigator: { setAppBadge?: (n: number) => Promise<void> }) {
  let orders: Map<string, Mark> | undefined
  const ledgerUrl = `${origin}/.wherdr-notification-orders`
  async function getOrders() {
    if (orders) return orders
    orders = new Map()
    try {
      const stored: unknown = await (await (await caches.open(TRAY_CACHE)).match(ledgerUrl))?.json()
      if (Array.isArray(stored)) for (const [tag, mark] of stored as [string, Mark][]) {
        if (mark.expires > Date.now()) orders.set(tag, mark)
      }
    } catch { /* unavailable storage: continue with the visible tray and in-memory watermark */ }
    return orders
  }

  async function remember(tag: string, alert: TrayAlert, seen: Map<string, Mark>) {
    const now = Date.now()
    for (const [key, mark] of seen) if (mark.expires <= now) seen.delete(key)
    seen.delete(tag)
    seen.set(tag, { issued: alert.issued, expires: now + DELIVERY_TTL })
    if (seen.size > MAX_DELIVERIES) seen.delete(seen.keys().next().value!)
    try { await (await caches.open(TRAY_CACHE)).put(ledgerUrl, Response.json(Array.from(seen))) }
    catch { /* storage unavailable */ }
  }

  const visible = async (tag?: string) => {
    try { return await reg.getNotifications(tag ? { tag } : undefined) } catch { return [] }
  }
  const subscription = async () => { try { return (await reg.pushManager.getSubscription())?.endpoint } catch { return undefined } }
  async function lookup(items: TrayItem[]): Promise<{ statuses: Status[]; blocked?: true }> {
    if (!items.length) return { statuses: [] }
    const endpoint = await subscription()
    if (!endpoint) return { statuses: [], blocked: true }
    const statuses: Status[] = []
    for (let i = 0; i < items.length; i += TRAY_BATCH_MAX) {
      const batch = items.slice(i, i + TRAY_BATCH_MAX)
      let results: unknown[] = []
      try {
        const response = await fetch(`${origin}/api/push/tray`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', cache: 'no-store',
          body: JSON.stringify({ endpoint, items: batch }), signal: AbortSignal.timeout(2500),
        })
        if (response.status === 401 || response.status === 403) return { statuses: [], blocked: true }
        if (response.ok) {
          const data = await response.json()
          if (Array.isArray(data?.items) && data.items.length === batch.length) results = data.items
        }
      } catch { /* offline or unreadable: no status is conclusive */ }
      for (let j = 0; j < batch.length; j++) statuses.push(readStatus(results[j]))
    }
    // A replacement subscription cannot use a decision made for the old one.
    return await subscription() === endpoint ? { statuses } : { statuses: [], blocked: true }
  }

  async function apply(entries: Visible[], statuses: Status[], replacing?: string, migrateSummary = false) {
    for (let i = 0; i < entries.length; i++) {
      const { notice, item } = entries[i]!
      if (notice.tag === replacing || (migrateSummary && notice.tag === 'pm-decisions' && statuses[i]?.state === 'summary')) continue
      const status = statuses[i]
      if (!status || (status.state !== 'resolved' && status.state !== 'summary')) continue
      const [current] = await visible(notice.tag)
      if (!current || !sameNotice(notice, current)) continue
      if (status.state !== 'summary') {
        current.close()
        continue
      }
      // A private notification stays redacted, even if the setting has since
      // been turned off. A newly enabled setting also redacts existing summaries.
      if (current.data.private === true || redacted(current.title, current.body, current.data.url)) continue
      if (!status.private && current.data.summary?.count === status.count && current.data.summary?.revision === status.revision) continue
      const data: NoticeData = { url: status.private ? '/' : current.data.url }
      if ('alert' in item) data.alert = item.alert
      else data.delivery = crypto.randomUUID()
      if (status.private) data.private = true
      else data.summary = { count: status.count, revision: status.revision }
      const title = status.private ? 'wherdr' : decisionPushTitle(status.count, / t’attend(?:ent)?$/.test(current.title) ? 'fr' : 'en')
      await reg.showNotification(title, options(current.tag, status.private ? PRIVATE_BODY : '', data, true)).catch(() => {})
    }
  }

  async function update(payload?: Record<string, unknown>) {
    const entries = (await visible()).flatMap(n => inspect(n, origin) ?? [])
    const items = entries.map(entry => entry.item)
    let incoming: TrayItem | null = null
    let alert: TrayAlert | undefined
    let marks: Map<string, Mark> | undefined
    let tag = 'herdr'
    let url = '/'
    let hidden = false
    if (payload) {
      url = notificationUrl(payload.url, origin) ?? '/'
      hidden = payload.private === true || redacted(payload.title, payload.body, url)
      if (hidden) url = '/'
      if (validTrayAlert(payload.alert)) {
        alert = payload.alert
        tag = trayTag(alert)
        marks = await getOrders()
        const order = marks.get(tag)
        const current = entries.find(e => e.notice.tag === tag)
        const shownOrder = current && 'alert' in current.item ? current.item.alert.issued : 0
        if (alert.issued > shownOrder && (!order || order.expires <= Date.now() || alert.issued > order.issued)) incoming = { alert }
        else payload = undefined
      } else if (payload.alert !== undefined) {
        payload = undefined
      } else {
        if (typeof payload.tag === 'string') {
          incoming = legacyItem(payload.tag, url, hidden)
          if (incoming || payload.tag === 'test' || legacyDeliveryTag(payload.tag, url, hidden)) tag = payload.tag
        }
      }
    }
    if (incoming) items.push(incoming)
    const { statuses, blocked } = await lookup(items)
    const status = incoming ? statuses[items.length - 1] : undefined
    const summary = validTraySummary(payload?.summary) ? payload.summary : undefined
    const relevant = !blocked && status?.state !== 'resolved' && status?.state !== 'foreign'
      && (status?.state !== 'summary' || (hidden
        ? payload?.summaryRevision === status.revision
        : summary?.revision === status.revision && summary.count === status.count))
    const migrate = !!(payload && relevant && alert && status?.state === 'summary')
    await apply(entries, statuses, payload && relevant ? tag : undefined, migrate)
    if (!payload || blocked || status?.state === 'foreign') return
    if (alert && marks) await remember(tag, alert, marks)
    if (!relevant) return
    if (alert) {
      // Another version of the service worker may have replaced this alert
      // while the request was in flight. Do not regress it or resurrect a repeat.
      const [current] = await visible(tag)
      if (current?.data?.alert?.issued >= alert.issued) return
    }
    hidden ||= status?.private === true
    const data: NoticeData = { url: hidden ? '/' : url }
    if (alert) data.alert = alert
    else data.delivery = crypto.randomUUID()
    if (hidden) data.private = true
    else if (summary) data.summary = summary
    const title = !hidden && typeof payload.title === 'string' && payload.title ? payload.title : 'wherdr'
    const body = hidden ? PRIVATE_BODY : typeof payload.body === 'string' ? payload.body : ''
    await reg.showNotification(title, options(tag, body, data))
    if (migrate) {
      // An old grouped notification and its scoped successor refer to the
      // same summary only when both are confirmed by this subscription.
      const legacy = entries.find((entry, i) => entry.notice.tag === 'pm-decisions' && statuses[i]?.state === 'summary')
      if (legacy) {
        const current = await visible()
        if (current.some(n => n.tag === tag && n.data?.alert?.issued === alert?.issued)) {
          current.find(n => n.tag === legacy.notice.tag && sameNotice(n, legacy.notice))?.close()
        }
      }
    }
    try {
      if (!hidden && typeof payload.badge === 'number') {
        if (alert && marks) for (const [key, mark] of marks) {
          if (key.startsWith(`wherdr-${alert.scope}-`) && mark.issued > alert.issued) return
        }
        await navigator.setAppBadge?.(payload.badge)
      }
    } catch { /* not supported */ }
  }

  let queue = Promise.resolve()
  function enqueue(work: () => Promise<void>) {
    queue = queue.then(work).catch(() => {})
    return queue
  }
  let pending: Promise<void> | undefined
  return {
    push: (payload: Record<string, unknown>) => enqueue(() => update(payload)),
    reconcile() {
      // Collapse bursts while queued, but once a request starts a change may
      // require one more snapshot (the in-flight response can already be old).
      return pending ??= enqueue(() => { pending = undefined; return update() })
    },
  }
}
