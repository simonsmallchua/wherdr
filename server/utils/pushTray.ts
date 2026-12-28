import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import type { TrayAlert, TraySource } from '../../shared/pushTray'

interface SubscriptionIdentity {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

export interface TrayCodec {
  scope(sub: SubscriptionIdentity, generation: string): string
  issue(scope: string, source: TraySource, issued: number): TrayAlert
  open(scope: string, alert: TrayAlert): TraySource | undefined
  summaryRevision(scope: string, revision: string): string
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
  return {
    summaryRevision(scope: string, revision: string): string {
      return createHmac('sha256', summaryKey).update(JSON.stringify([scope, revision]))
        .digest().subarray(0, 16).toString('base64url')
    },
    scope(sub: SubscriptionIdentity, generation: string): string {
      return createHmac('sha256', scopeKey)
        .update(JSON.stringify([generation, sub.endpoint, sub.keys.p256dh, sub.keys.auth]))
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
