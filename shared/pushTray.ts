export type TraySource =
  | { kind: 'question' | 'finished'; key: string; turn?: number; stamp?: number; created?: number; prompt?: string }
  | { kind: 'decisions'; batch?: string }
  | { kind: 'decision'; key: string } // exact decisionOccurrence, also used by the viewed receipt
  | { kind: 'stall' | 'plan' | 'wake' | 'needs-human'; key: string; occurrence: string }

export type TrayView =
  | { kind: 'question'; key: string; created: number; turn: number; stamp: number; prompt?: string }
  | { kind: 'finished'; key: string; created: number; turn: number }
  | { kind: 'stall' | 'plan' | 'needs-human'; key: string; occurrence: string }
  | { kind: 'decision'; key: string }

export interface TrayAlert { scope: string; id: string; issued: number; token: string }
export interface TraySummary { count: number; revision: string; members?: string[] }
export interface LegacyTrayItem { tag: string; url: string }
export type TrayItem = { alert: TrayAlert } | LegacyTrayItem
// batchMembers: those of the ticket's batch still open. batchSize: how many it was sent with.
export type TrayStatus =
  | { state: 'unknown' | 'foreign' }
  | { state: 'active' | 'resolved'; occurrence?: string }
  | ({ state: 'summary'; private?: true; batchMembers?: string[]; batchSize?: number } & TraySummary)
export interface TrayReply { scope?: string; items: TrayStatus[]; viewed?: string[]; acceptedViews?: number[] }
export interface TrayRequest { endpoint: string; items: TrayItem[]; views?: TrayView[]; expectedScope?: string }

export const TRAY_BATCH_MAX = 32
export const trayTag = (alert: Pick<TrayAlert, 'scope' | 'id'>) => `wherdr-${alert.scope}-${alert.id}`
const opaqueId = /^[A-Za-z0-9_-]{22}$/
const opaqueToken = /^[A-Za-z0-9_-]{39,4096}$/
const positiveInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const boundedText = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 2048

export const validTrayId = (value: unknown): value is string => typeof value === 'string' && opaqueId.test(value)

export function validTrayView(value: unknown): value is TrayView {
  if (!value || typeof value !== 'object') return false
  const view = value as Record<string, unknown>
  if (!boundedText(view.key)) return false
  switch (view.kind) {
    case 'decision': return true
    case 'plan': case 'stall': case 'needs-human': return boundedText(view.occurrence)
    case 'question': case 'finished':
      if (!positiveInt(view.created) || typeof view.turn !== 'number' || !Number.isSafeInteger(view.turn) || view.turn < 0) return false
      if (view.kind === 'finished') return true
      return positiveInt(view.stamp) && (view.prompt === undefined || boundedText(view.prompt))
    default: return false
  }
}

// One exact occurrence key for both the displayed view and the original ticket.
export function trayOccurrenceKey(source: TraySource | TrayView): string | undefined {
  switch (source.kind) {
    case 'decision': return JSON.stringify([source.kind, source.key])
    case 'plan': case 'stall': case 'needs-human': return JSON.stringify([source.kind, source.key, source.occurrence])
    case 'finished': case 'question': {
      if (!validTrayView(source)) return
      if (source.kind === 'finished') return JSON.stringify([source.kind, source.key, source.created, source.turn])
      // A native prompt can change without advancing the status stamp.
      return JSON.stringify([source.kind, source.key, source.created, source.turn,
        source.prompt !== undefined ? ['prompt', source.stamp, source.prompt] : ['stamp', source.stamp]])
    }
  }
}

export function validTrayAlert(value: unknown): value is TrayAlert {
  if (!value || typeof value !== 'object') return false
  const { scope, id, issued, token } = value as Partial<TrayAlert>
  return validTrayId(scope) && validTrayId(id)
    && typeof issued === 'number' && Number.isSafeInteger(issued) && issued > 0
    && typeof token === 'string' && opaqueToken.test(token)
}

export function validTraySummary(value: unknown): value is TraySummary {
  if (!value || typeof value !== 'object') return false
  const { count, revision } = value as Partial<TraySummary>
  return typeof count === 'number' && Number.isSafeInteger(count) && count > 0
    && typeof revision === 'string' && revision.length > 0 && revision.length <= 128
}

function validItem(value: unknown): value is TrayItem {
  if (!value || typeof value !== 'object') return false
  if ('alert' in value) return !('tag' in value) && !('url' in value) && validTrayAlert(value.alert)
  const { tag, url } = value as Partial<LegacyTrayItem>
  return typeof tag === 'string' && tag.length > 0 && tag.length <= 2048
    && typeof url === 'string' && url.length <= 2048 && /^\/(?![/\\])/.test(url)
}

export function parseTrayRequest(value: unknown): TrayRequest | null {
  if (!value || typeof value !== 'object') return null
  const { endpoint, items, views, expectedScope } = value as Partial<TrayRequest>
  if (typeof endpoint !== 'string' || !endpoint.startsWith('https://') || endpoint.length > 2048
      || !Array.isArray(items) || items.length > TRAY_BATCH_MAX || !items.every(validItem)
      || (expectedScope !== undefined && !validTrayId(expectedScope))
      || (views !== undefined && (!Array.isArray(views) || views.length > TRAY_BATCH_MAX || !views.every(validTrayView)))) return null
  return { endpoint, items, ...(views && { views }), ...(expectedScope && { expectedScope }) }
}
