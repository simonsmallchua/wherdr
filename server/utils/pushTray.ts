import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { trayOccurrenceKey, type TrayAlert, type TraySource, type TrayView } from '../../shared/pushTray'
import { readJsonOrMissing, writeJsonAtomic } from './atomicWrite'

interface SubscriptionIdentity {
  endpoint: string
  keys: { p256dh: string; auth: string }
  registration?: string
}

export interface TrayCodec {
  scope(sub: SubscriptionIdentity, generation: string): string
  issue(scope: string, source: TraySource, issued: number): TrayAlert
  open(scope: string, alert: TrayAlert): TraySource | undefined
  summaryRevision(scope: string, revision: string): string
  occurrence(scope: string, source: TraySource | TrayView): string | undefined
}

const NONCE_BYTES = 12
const TAG_BYTES = 16
const ALGORITHM = 'aes-256-gcm'

// Derived from the persisted VAPID secret, with purpose-specific keys. The
// provider sees neither the source nor identifiers shared across subscriptions.
export function createTrayCodec(secret: string): TrayCodec {
  const scopeKey = createHmac('sha256', secret).update('wherdr/push-tray/v1/scope').digest()
  const slotKey = createHmac('sha256', secret).update('wherdr/push-tray/v1/slot').digest()
  const ticketKey = createHmac('sha256', secret).update('wherdr/push-tray/v1/ticket').digest()
  const summaryKey = createHmac('sha256', secret).update('wherdr/push-tray/v1/summary').digest()
  const occurrenceKey = createHmac('sha256', secret).update('wherdr/push-tray/v1/occurrence').digest()
  return {
    occurrence(scope, source) {
      const occurrence = trayOccurrenceKey(source)
      return occurrence === undefined ? undefined : createHmac('sha256', occurrenceKey)
        .update(JSON.stringify([scope, occurrence])).digest().subarray(0, 16).toString('base64url')
    },
    summaryRevision(scope: string, revision: string): string {
      return createHmac('sha256', summaryKey).update(JSON.stringify([scope, revision]))
        .digest().subarray(0, 16).toString('base64url')
    },
    scope(sub: SubscriptionIdentity, generation: string): string {
      const parts = [generation, sub.endpoint, sub.keys.p256dh, sub.keys.auth]
      // Preserve already signed tickets on an unchanged pre-registration device.
      if (sub.registration !== undefined) parts.push(sub.registration)
      return createHmac('sha256', scopeKey)
        .update(JSON.stringify(parts))
        .digest().subarray(0, 16).toString('base64url')
    },
    issue(scope: string, source: TraySource, issued: number): TrayAlert {
      const id = createHmac('sha256', slotKey)
        .update(JSON.stringify([scope, source.kind, 'key' in source ? source.key : null]))
        .digest().subarray(0, 16).toString('base64url')
      const nonce = randomBytes(NONCE_BYTES)
      const cipher = createCipheriv(ALGORITHM, ticketKey, nonce, { authTagLength: TAG_BYTES })
      cipher.setAAD(Buffer.from(JSON.stringify([scope, id, issued])))
      const ciphertext = cipher.update(JSON.stringify(source), 'utf8')
      return { scope, id, issued, token: Buffer.concat([nonce, ciphertext, cipher.final(), cipher.getAuthTag()]).toString('base64url') }
    },
    open(scope: string, alert: TrayAlert): TraySource | undefined {
      if (alert.scope !== scope) return undefined
      const packed = Buffer.from(alert.token, 'base64url')
      if (packed.length <= NONCE_BYTES + TAG_BYTES) return undefined
      try {
        const decipher = createDecipheriv(ALGORITHM, ticketKey, packed.subarray(0, NONCE_BYTES), { authTagLength: TAG_BYTES })
        decipher.setAAD(Buffer.from(JSON.stringify([alert.scope, alert.id, alert.issued])))
        decipher.setAuthTag(packed.subarray(-TAG_BYTES))
        const plaintext = Buffer.concat([decipher.update(packed.subarray(NONCE_BYTES, -TAG_BYTES)), decipher.final()])
        return JSON.parse(plaintext.toString('utf8')) as TraySource
      } catch { return undefined }
    },
  }
}

export const TRAY_PUSH_TTL = 3600
// Keep batches beyond provider TTL: issuance precedes delivery attempts, and
// a server restart must not erase pending batch membership.
const BATCH_RETENTION = 24 * TRAY_PUSH_TTL * 1000
const BATCH_REF = /^([a-z0-9]{1,11})\.[A-Za-z0-9_-]{22}$/

export function createTrayBatchStore(dir: string) {
  let nextPrune = 0
  return {
    async remember(members: string[]): Promise<string> {
      const now = Date.now()
      const id = `${now.toString(36)}.${randomBytes(16).toString('base64url')}`
      await writeJsonAtomic(path.join(dir, id), members, { dirMode: 0o700 })
      if (nextPrune <= now) {
        nextPrune = now + TRAY_PUSH_TTL * 1000
        try {
          for (const name of await readdir(dir)) {
            const match = BATCH_REF.exec(name)
            if (match && now - parseInt(match[1]!, 36) >= BATCH_RETENTION) {
              await rm(path.join(dir, name), { force: true })
            }
          }
        } catch { /* Pruning must not invalidate a saved batch. */ }
      }
      return id
    },
    async recall(id: string): Promise<string[] | undefined> {
      const match = BATCH_REF.exec(id)
      if (!match || Date.now() - parseInt(match[1]!, 36) >= BATCH_RETENTION) return
      try {
        const members = await readJsonOrMissing(path.join(dir, id))
        return Array.isArray(members) && members.every(m => typeof m === 'string') ? members : undefined
      } catch { return undefined }
    },
  }
}
