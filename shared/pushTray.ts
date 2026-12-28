export type TraySource =
  | { kind: 'question' | 'finished'; key: string; turn?: number; stamp?: number; created?: number; prompt?: string }
  | { kind: 'decisions' }
  | { kind: 'stall' | 'plan' | 'wake' | 'needs-human'; key: string; occurrence: string }

export interface TrayAlert { scope: string; id: string; issued: number; token: string }
export interface TraySummary { count: number; revision: string }
export interface LegacyTrayItem { tag: string; url: string }
export type TrayItem = { alert: TrayAlert } | LegacyTrayItem
export type TrayStatus = { state: 'unknown' | 'active' | 'resolved' | 'foreign' } | ({ state: 'summary'; private?: true } & TraySummary)
export interface TrayReply { items: TrayStatus[] }
export interface TrayRequest { endpoint: string; items: TrayItem[] }

export const TRAY_BATCH_MAX = 32
export const trayTag = (alert: Pick<TrayAlert, 'scope' | 'id'>) => `wherdr-${alert.scope}-${alert.id}`
const opaqueId = /^[A-Za-z0-9_-]{22}$/
const opaqueToken = /^[A-Za-z0-9_-]{39,4096}$/

export function validTrayAlert(value: unknown): value is TrayAlert {
  if (!value || typeof value !== 'object') return false
  const { scope, id, issued, token } = value as Partial<TrayAlert>
  return typeof scope === 'string' && opaqueId.test(scope)
    && typeof id === 'string' && opaqueId.test(id)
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
  const { endpoint, items } = value as Partial<TrayRequest>
  if (typeof endpoint !== 'string' || !endpoint.startsWith('https://') || endpoint.length > 2048
      || !Array.isArray(items) || items.length > TRAY_BATCH_MAX || !items.every(validItem)) return null
  return { endpoint, items }
}
