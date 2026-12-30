import { TRAY_BATCH_MAX, trayTag, validTrayAlert, validTrayId, validTraySummary, validTrayView, type TrayAlert, type TrayStatus, type TraySummary, type TrayView } from '../../shared/pushTray'
import { decisionPushTitle } from '../../shared/pm/decisions'
import { NOTIFICATION_EVENTS } from '../../shared/notificationRules'

export const TRAY_CACHE = 'wherdr-notification-tray-v1'
// Web Push can deliver for an hour after the server sent it. Keep opaque
// delivery orders even after dismissal and worker termination, never text or tickets.
const DELIVERY_TTL = 3_600_000
const MAX_DELIVERIES = 512
const ICON = '/icons/icon-192.png?v=5'
// Android's status bar uses only the image's alpha channel.
const BADGE = '/icons/badge-96.png'
const PRIVATE_BODY = 'An agent needs you'
const EXAMPLE_URL = '/#/settings?section=notifications'
const EXAMPLE_TAGS = new Set<string>(NOTIFICATION_EVENTS.map(type => `example-${type}`))
const LEGACY_TAG = /^(pane-|pm-(stall|plan|wake)-)[a-zA-Z0-9_.:%~-]{1,256}$/
const UNKNOWN: TrayStatus = { state: 'unknown' }

export type TrayBinding = { scope: string; subscription: string }
export type TrayViewAck = { accepted?: number[]; stale?: true }
type ViewBatch = { binding: TrayBinding; views: TrayView[]; ack: TrayViewAck }
type Lookup = TrayViewAck & { statuses: TrayStatus[]; scope?: string; viewed?: string[]; blocked?: true; binding?: TrayBinding }

type TrayRegistration = Pick<ServiceWorkerRegistration, 'getNotifications' | 'showNotification' | 'pushManager'>
type NoticeData = {
  url: string; alert?: TrayAlert; summary?: TraySummary; summaryRevision?: string; private?: true; delivery?: string
  // A full notice follows the current queue; a partial one only carries
  // decisions proved by delivered batches. Both record the actual display.
  summaryFull?: true
  summarySubset?: string[]
}
type TrayNotification = Notification & { timestamp?: number; data: NoticeData }
type Visible = { notice: TrayNotification; alert: TrayAlert }
type Mark = { issued: number; expires: number }
type SummaryStatus = Extract<TrayStatus, { state: 'summary' }>
type Displayed = Map<string, string[] | null>
type Evidence = { viewed: Set<string>; displayed: Displayed }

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

function legacyDeliveryTag(tag: string, url: string, hidden: boolean) {
  if (tag === 'pm-decisions') return url === '/#/review' || url === '/#/decisions' || (url === '/' && hidden)
  if (!LEGACY_TAG.test(tag)) return false
  if (hidden) return true
  const task = /^pm-(stall|plan)-(.+)$/.exec(tag)
  if (task) return url === `/#/board?task=${encodeURIComponent(task[2]!)}`
  if (tag.startsWith('pane-')) return url === `/#/a/${encodeURIComponent(tag.slice(5))}`
  return url === '/#/board'
}

function inspect(notice: TrayNotification, origin: string): Visible | null {
  const alert: unknown = notice.data?.alert
  // A legacy tag does not prove the notice belongs to this registration.
  return validTrayAlert(alert) && trayTag(alert) === notice.tag && notificationUrl(notice.data?.url, origin)
    ? { notice, alert } : null
}

function sameNotice(a: TrayNotification, b: TrayNotification) {
  // getNotifications() creates fresh wrappers. Compare the delivery and the
  // existing display instead of relying on JS object identity.
  return a.timestamp === b.timestamp && a.data?.delivery === b.data?.delivery && a.title === b.title && a.body === b.body && a.data?.url === b.data?.url
    && a.data?.alert?.issued === b.data?.alert?.issued && a.data?.alert?.token === b.data?.alert?.token
    && a.data?.summary?.revision === b.data?.summary?.revision && a.data?.summary?.count === b.data?.summary?.count
    && a.data?.summaryRevision === b.data?.summaryRevision && a.data?.private === b.data?.private
}

function ids(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(validTrayId) ? value : undefined
}

function readStatus(value: unknown, scoped: boolean): TrayStatus {
  if (typeof value !== 'object' || value === null || !('state' in value)) return UNKNOWN
  const { state } = value
  if (state === 'foreign') return { state }
  if (!scoped) return UNKNOWN
  if (state === 'active' || state === 'resolved') return {
    state, ...('occurrence' in value && validTrayId(value.occurrence) ? { occurrence: value.occurrence } : {}),
  }
  if (state !== 'summary') return UNKNOWN
  if ('count' in value && value.count === 0 && 'revision' in value && typeof value.revision === 'string' && value.revision) return { state: 'resolved' }
  return validTraySummary(value) ? {
    state, count: value.count, revision: value.revision,
    ...('private' in value && value.private === true ? { private: true } : {}),
    members: 'members' in value ? ids(value.members) : undefined,
    batchMembers: 'batchMembers' in value ? ids(value.batchMembers) : undefined,
    batchSize: 'batchSize' in value && typeof value.batchSize === 'number' ? value.batchSize : undefined,
  } : UNKNOWN
}

const revisionKey = (tag: string, revision: string) => `${tag}:${revision}`
const viewKey = (scope: string, occurrence: string) => `${scope}:${occurrence}`
const decisionTitle = (count: number, title: unknown) => decisionPushTitle(count, typeof title === 'string' && / t’attend(?:ent)?$/.test(title) ? 'fr' : 'en')

// With no batch restriction, all unseen members are eligible. A partial
// reconciliation without a verified batch can only retain visible members.
function eligibleMembers(status: SummaryStatus, tag: string, scope: string, evidence: Evidence, prior: NoticeData | undefined, additions?: string[] | false) {
  const covered = new Set<string>()
  if (additions !== false) {
    const tagPrefix = `${tag}:`
    for (const [key, members] of evidence.displayed) {
      if (members && key.startsWith(tagPrefix)) for (const member of members) covered.add(member)
    }
  }
  const priorRevision = prior?.summary?.revision ?? prior?.summaryRevision
  const carried = new Set(prior?.summarySubset ?? (priorRevision === status.revision ? status.members : undefined))
  const allowed = additions && new Set(additions)
  const members: string[] = []
  let fresh = 0
  for (const member of status.members ?? []) {
    if (evidence.viewed.has(viewKey(scope, member))) continue
    if (carried.has(member)) members.push(member)
    else if (allowed !== false && !covered.has(member) && (!allowed || allowed.has(member))) {
      members.push(member)
      fresh++
    }
  }
  return { members, fresh }
}

function summaryDelivery(status: SummaryStatus, summary: TraySummary | undefined, revision: unknown, tag: string, alert: TrayAlert, evidence: Evidence, prior: TrayNotification | undefined, older: boolean) {
  const exact = revision === status.revision && (!summary || summary.count === status.count)
  // The queued payload can already have been covered by a correction under
  // its own revision, even when the server now reports a smaller summary.
  const incoming = typeof revision === 'string' ? evidence.displayed.get(revisionKey(tag, revision)) : undefined
  const rebased = evidence.displayed.get(revisionKey(tag, status.revision))
  if (incoming === null || rebased === null) return
  if (!status.members) {
    if (!older && exact && !incoming && !rebased && !status.batchMembers) return { summary: { count: status.count, revision: status.revision }, full: true }
    return
  }
  const batch = status.batchMembers ?? (!older && exact ? status.members : undefined)
  if (!batch?.length) return

  const { members: subset, fresh } = eligibleMembers(status, tag, alert.scope, evidence, prior?.data, batch)
  // Previously shown decisions can survive a replacement, but cannot trigger
  // it or reappear after dismissal. Only this push's fresh members can do that.
  if (!fresh) return
  const full = subset.length === status.count
  return {
    summary: { count: subset.length, revision: status.revision },
    subset, full, corrected: older || !exact || !full || fresh !== batch.length,
  }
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

  let evidence: Evidence | undefined
  const evidenceUrl = `${origin}/.wherdr-notification-views`
  async function getEvidence() {
    if (evidence) return evidence
    evidence = { viewed: new Set(), displayed: new Map() }
    try {
      const stored = await (await (await caches.open(TRAY_CACHE)).match(evidenceUrl))?.json()
      if (Array.isArray(stored?.viewed)) evidence.viewed = new Set(stored.viewed)
      if (Array.isArray(stored?.displayed)) evidence.displayed = new Map(stored.displayed)
    } catch { /* unavailable storage: keep evidence for this worker's lifetime */ }
    return evidence
  }

  async function saveEvidence({ viewed, displayed }: Evidence) {
    while (viewed.size > MAX_DELIVERIES) viewed.delete(viewed.values().next().value!)
    while (displayed.size > MAX_DELIVERIES) displayed.delete(displayed.keys().next().value!)
    try { await (await caches.open(TRAY_CACHE)).put(evidenceUrl, Response.json({ viewed: [...viewed], displayed: [...displayed] })) }
    catch { /* storage unavailable */ }
  }

  async function recordDisplay(tag: string, revision: string, subset: string[] | undefined, evidence: Evidence) {
    // Record what actually reached the tray, not the ticket's original revision
    // or a close event: not every platform reports a user's dismissal.
    const key = revisionKey(tag, revision)
    const previous = evidence.displayed.get(key)
    if (previous === null || (subset && previous && subset.every(id => previous.includes(id)))) return
    evidence.displayed.delete(key)
    evidence.displayed.set(key, subset ? previous ? [...new Set([...previous, ...subset])] : subset : null)
    await saveEvidence(evidence)
  }

  const visible = async (tag?: string): Promise<TrayNotification[]> => {
    try { return await reg.getNotifications(tag ? { tag } : undefined) } catch { return [] }
  }
  async function subscription() {
    try {
      const sub = await reg.pushManager.getSubscription()
      if (!sub) return null
      const p256dh = sub.getKey('p256dh'), auth = sub.getKey('auth')
      if (!p256dh || !auth) return null
      const identity = JSON.stringify([sub.endpoint, btoa(String.fromCharCode(...new Uint8Array(p256dh))),
        btoa(String.fromCharCode(...new Uint8Array(auth)))])
      return { endpoint: sub.endpoint, identity }
    } catch { return undefined }
  }

  async function lookup(items: { alert: TrayAlert }[], receipt?: ViewBatch, probe = false): Promise<Lookup> {
    const size = Math.max(items.length, receipt?.views.length ?? 0, probe ? 1 : 0)
    if (!size) return { statuses: [] }
    const sub = await subscription()
    if (!sub) return { statuses: [], blocked: true, ...(sub === null && { stale: true }) }
    const expectedScope = receipt?.binding.scope
    // Only the opaque digest crosses the worker boundary, not the endpoint or keys.
    const fingerprint = probe || receipt
      ? btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.identity)))))
      : undefined
    if (receipt && receipt.binding.subscription !== fingerprint) return { statuses: [], blocked: true, stale: true }
    const statuses: TrayStatus[] = []
    const viewed: string[] = []
    const accepted: number[] = []
    let scope: string | undefined
    for (let i = 0; i < size; i += TRAY_BATCH_MAX) {
      if (i || receipt) {
        const current = await subscription()
        if (current?.identity !== sub.identity) return { statuses: [], blocked: true, ...(current !== undefined && { stale: true }) }
      }
      const batch = items.slice(i, i + TRAY_BATCH_MAX)
      const slice = receipt?.views.slice(i, i + TRAY_BATCH_MAX)
      let results: unknown[] = []
      let batchScope: string | undefined
      try {
        const response = await fetch(`${origin}/api/push/tray`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', cache: 'no-store',
          body: JSON.stringify({ endpoint: sub.endpoint, items: batch, ...(receipt && { expectedScope }), ...(slice?.length && { views: slice }) }),
          signal: AbortSignal.timeout(2500),
        })
        if (response.status === 401 || response.status === 403) return { statuses: [], blocked: true }
        if (response.ok) {
          const data = await response.json()
          if (validTrayId(data?.scope)) {
            batchScope = data.scope
            if ((expectedScope && expectedScope !== batchScope) || (scope && scope !== batchScope)) return { statuses: [], blocked: true, stale: true }
            scope = batchScope
            const confirmed = slice?.length ? ids(data.viewed) : undefined
            if (confirmed) {
              viewed.push(...confirmed)
              if (Array.isArray(data.acceptedViews)) for (const index of data.acceptedViews) {
                if (Number.isInteger(index) && index >= 0 && index < slice!.length) accepted.push(i + index)
              }
            }
          }
          if (Array.isArray(data?.items) && data.items.length === batch.length) results = data.items
        }
      } catch { /* offline or unreadable: no status or view is conclusive */ }
      for (let j = 0; j < batch.length; j++) {
        statuses.push(batchScope && batch[j]!.alert.scope !== batchScope
          ? { state: 'foreign' } : readStatus(results[j], !!batchScope))
      }
    }
    // A replacement subscription cannot use a decision made for the old one.
    const current = await subscription()
    if (current?.identity !== sub.identity) return { statuses: [], blocked: true, ...(current !== undefined && { stale: true }) }
    return { statuses, scope, viewed, accepted, ...(probe && scope && fingerprint && { binding: { scope, subscription: fingerprint } }) }
  }

  async function apply(entries: Visible[], statuses: TrayStatus[], evidence: Evidence, replacing?: string,
    older?: { tag: string; status: SummaryStatus }) {
    for (let i = 0; i < entries.length; i++) {
      const { notice, alert } = entries[i]!
      if (notice.tag === replacing) continue
      const status = statuses[i]
      if (!status || status.state === 'unknown' || status.state === 'foreign') continue
      if (status.state !== 'summary' && status.state !== 'resolved'
        && (!('occurrence' in status) || !status.occurrence || !evidence.viewed.has(viewKey(alert.scope, status.occurrence)))) continue
      const [current] = await visible(notice.tag)
      if (!current || !sameNotice(notice, current)) continue
      if (status.state !== 'summary') {
        current.close()
        continue
      }
      const subset = current.data.summarySubset
      const wasFull = current.data.summaryFull || !subset
      if (subset && !status.members && !status.private) continue
      // A private notification stays redacted, even if the setting has since
      // been turned off. A newly enabled setting also redacts existing summaries.
      const isPrivate = current.data.private === true || redacted(current.title, current.body, current.data.url)
      // Delivered while its decisions could not be read, and they changed since:
      // only its own batch can tell which ones it counts, and only a batch as
      // large as its count (it can hold just the ones new at that time).
      let known = current.data
      if (!subset && status.members && (known.summary?.revision ?? known.summaryRevision) !== status.revision) {
        if (!status.batchMembers || !known.summary || status.batchSize !== known.summary.count) {
          // Keep what it was sent for: that revision may be recognized later.
          if (status.private && !isPrivate) {
            const data: NoticeData = { ...known, url: '/', private: true, delivery: crypto.randomUUID() }
            try { await reg.showNotification('wherdr', options(current.tag, PRIVATE_BODY, data, true)) } catch { /* retried at the next check */ }
          }
          continue
        }
        known = { ...known, summarySubset: status.batchMembers }
      }
      // An older verified batch can extend a still-visible partial notice
      // without becoming the delivery that owns that notice.
      const batch = older?.tag === current.tag && older.status.revision === status.revision ? older.status.batchMembers : undefined
      // Retain only this legacy group's already shown members or members of
      // another authenticated legacy delivery. New individual alerts stay separate.
      const surviving = status.members
        && eligibleMembers(status, current.tag, alert.scope, evidence, known, batch ?? false).members
      const full = wasFull || surviving?.length === status.count
      const count = surviving?.length ?? subset?.length ?? Math.min(status.count, current.data.summary?.count ?? status.count)
      if (!count) {
        current.close()
        continue
      }
      // Its decisions are known for the first time: record them on the notice, as
      // the revision or batch that tells them may be gone at the next check.
      const learned = !subset && surviving
      if (isPrivate) {
        if (learned) {
          const data: NoticeData = { ...current.data, summaryFull: true, summarySubset: surviving, delivery: crypto.randomUUID() }
          try { await reg.showNotification(current.title, options(current.tag, current.body, data, true)) } catch { /* retried at the next check */ }
        }
        continue
      }
      const unchanged = !status.private && full === wasFull && current.data.summary?.count === count && current.data.summary?.revision === status.revision
      if (unchanged && !learned && (!subset || !surviving || (subset.length === count && surviving.every(member => subset.includes(member))))) continue
      const exactMembers = surviving ?? subset
      const data: NoticeData = {
        url: status.private ? '/' : current.data.url, alert, delivery: crypto.randomUUID(),
        ...(full && { summaryFull: true }),
        ...(exactMembers && { summarySubset: exactMembers }),
        ...(status.private ? { private: true, summaryRevision: status.revision } : { summary: { count, revision: status.revision } }),
      }
      const title = status.private ? 'wherdr' : decisionTitle(count, current.title)
      try {
        const sameRevision = current.data.summary?.revision === status.revision
        const body = status.private ? PRIVATE_BODY : (unchanged && learned) || (!full && batch?.length && sameRevision) ? current.body : ''
        await reg.showNotification(title, options(current.tag, body, data, true))
        if (!subset || surviving) await recordDisplay(current.tag, status.revision, data.summarySubset, evidence)
      } catch { /* don't replace the notice watermark for a failed correction */ }
    }
  }

  async function update(payload?: Record<string, unknown>, receipt?: ViewBatch) {
    const entries = (await visible()).flatMap(n => inspect(n, origin) ?? [])
    if (!payload && !receipt && !entries.length) return
    const items = entries.map(({ alert }) => ({ alert }))
    let alert: TrayAlert | undefined
    let marks: Map<string, Mark> | undefined
    let tag = 'herdr'
    let url = '/'
    let hidden = false
    let older = false
    let skipTag: string | undefined
    if (payload) {
      url = notificationUrl(payload.url, origin) ?? '/'
      hidden = payload.private === true || redacted(payload.title, payload.body, url)
      if (hidden) url = '/'
      if (validTrayAlert(payload.alert)) {
        alert = payload.alert
        tag = trayTag(alert)
        marks = await getOrders()
        const order = marks.get(tag)
        const entry = entries.find(e => e.notice.tag === tag)
        const latest = Math.max(entry?.alert.issued ?? 0, order && order.expires > Date.now() ? order.issued : 0)
        const prior = entry?.notice.data
        older = alert.issued < latest && (!entry || !!(prior?.summary || prior?.summaryRevision))
          && (hidden ? typeof payload.summaryRevision === 'string' : validTraySummary(payload.summary))
        if (alert.issued > latest || older) items.push({ alert })
        else {
          // Replaying the watermark cannot replace or clear a recovered batch.
          if (alert.issued === latest && entry && entry.alert.issued < latest) skipTag = tag
          payload = undefined
        }
      } else if (payload.alert !== undefined) {
        payload = undefined
      } else if (typeof payload.tag === 'string' && (payload.tag === 'test' || legacyDeliveryTag(payload.tag, url, hidden))) {
        tag = payload.tag
      }
    }
    const { statuses, blocked, scope, viewed, accepted, stale } = await lookup(items, receipt)
    if (receipt && stale) receipt.ack.stale = true
    if (blocked) return
    const evidence = await getEvidence()
    if (scope && viewed?.length) {
      let changed = false
      for (const id of viewed) {
        const key = viewKey(scope, id)
        if (!evidence.viewed.has(key)) {
          evidence.viewed.add(key)
          changed = true
        }
      }
      if (changed) await saveEvidence(evidence)
    }
    if (receipt && accepted?.length) receipt.ack.accepted = accepted
    const status = payload && alert ? statuses[entries.length] : undefined
    const occurrence = status && 'occurrence' in status ? status.occurrence : scope === alert?.scope ? undefined : payload?.occurrence
    const summary = validTraySummary(payload?.summary) ? payload.summary : undefined
    const revision = hidden ? payload?.summaryRevision : summary?.revision
    const prior = status?.state === 'summary' || typeof revision === 'string' ? entries.find(entry => entry.notice.tag === tag)?.notice : undefined
    if (older && prior) {
      const supplement = status?.state === 'summary' && status.members && status.batchMembers?.length ? { tag, status } : undefined
      await apply(entries, statuses, evidence, undefined, supplement)
      return
    }
    let delivery = status?.state === 'summary' && alert ? summaryDelivery(status, summary, revision, tag, alert, evidence, prior, older) : undefined
    const originalDisplay = typeof revision === 'string' && alert ? evidence.displayed.get(revisionKey(tag, revision)) : undefined
    const replay = originalDisplay === null || (summary && originalDisplay?.length === summary.count)
    const relevant = payload && status?.state !== 'resolved' && status?.state !== 'foreign'
      && (status?.state === 'summary' ? !!delivery
        : !older && (!alert || (!replay && !prior?.data.summarySubset && (!validTrayId(occurrence) || !evidence.viewed.has(viewKey(alert.scope, occurrence))))))
    await apply(entries, statuses, evidence, relevant ? tag : skipTag)
    if (!payload || status?.state === 'foreign') return
    if (!older && alert && marks) await remember(tag, alert, marks)
    if (!relevant) return
    if (alert) {
      // Another worker can replace this alert while lookup is in flight.
      const [current] = await visible(tag)
      if (current && (older || (current.data?.alert?.issued ?? 0) >= alert.issued)) return
      if (status?.state === 'summary' && prior && (!current || !sameNotice(prior, current))) {
        delivery = summaryDelivery(status, summary, revision, tag, alert, evidence, undefined, false)
        if (!delivery) return
      }
    } else if (tag === 'pm-decisions' && (await visible(tag)).length) {
      return // An unscoped legacy delivery cannot replace an existing notice.
    }
    hidden ||= status?.state === 'summary' && status.private === true
    const data: NoticeData = { url: hidden ? '/' : url, delivery: crypto.randomUUID() }
    if (alert) data.alert = alert
    const displayedSummary = delivery?.summary ?? summary
    const displayedRevision = displayedSummary?.revision ?? revision
    if (delivery?.subset) data.summarySubset = delivery.subset
    if (delivery?.full) data.summaryFull = true
    if (hidden) {
      data.private = true
      if (typeof displayedRevision === 'string') data.summaryRevision = displayedRevision
    } else if (displayedSummary) data.summary = displayedSummary
    const title = hidden ? 'wherdr' : delivery && delivery.corrected ? decisionTitle(delivery.summary.count, payload.title)
      : typeof payload.title === 'string' && payload.title ? payload.title : 'wherdr'
    const body = hidden ? PRIVATE_BODY : !delivery?.corrected && typeof payload.body === 'string' ? payload.body : ''
    await reg.showNotification(title, options(tag, body, data, older))
    if (alert && typeof displayedRevision === 'string') await recordDisplay(tag, displayedRevision, delivery?.subset, evidence)
    try {
      if (!hidden && !delivery?.corrected && typeof payload.badge === 'number') {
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
    push(payload: Record<string, unknown>) {
      const { tag, url, title, body } = payload
      // A demonstration must not apply a tray lookup or touch badge/receipt state.
      if (typeof tag === 'string' && EXAMPLE_TAGS.has(tag)) {
        if (url !== EXAMPLE_URL || typeof title !== 'string' || !title || typeof body !== 'string' || !body.startsWith('Example: ')) {
          return Promise.resolve()
        }
        return reg.showNotification(title, options(tag, body, { url: EXAMPLE_URL }))
      }
      return enqueue(() => update(payload))
    },
    async binding() {
      return (await lookup([], undefined, true)).binding
    },
    async view(binding: Partial<TrayBinding> | undefined, views: unknown): Promise<TrayViewAck> {
      const ack: TrayViewAck = {}
      if (validTrayId(binding?.scope) && typeof binding.subscription === 'string'
        && Array.isArray(views) && views.length && views.every(validTrayView)) {
        const receipt: ViewBatch = { binding: { scope: binding.scope, subscription: binding.subscription }, views, ack }
        await enqueue(() => update(undefined, receipt))
      }
      return ack
    },
    reconcile() {
      // Collapse bursts while queued, but once a request starts a change may
      // require one more snapshot (the in-flight response can already be old).
      return pending ??= enqueue(() => { pending = undefined; return update() })
    },
  }
}
