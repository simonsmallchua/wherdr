import { describe, expect, it } from 'vitest'
import { parseTrayRequest, TRAY_BATCH_MAX, trayTag, type TraySource } from '../shared/pushTray'
import { createTrayCodec } from '../server/utils/pushTray'
import { coreRouteAllowed } from '../shared/coreRoutes'

const device = { endpoint: 'https://fcm.googleapis.com/fcm/send/device', keys: { p256dh: 'public-key', auth: 'auth-key' } }
const source: TraySource = { kind: 'question', key: 'h/terminal-private', turn: 12, prompt: 'prompt-private' }
const secret = 'example-secret'

describe('push tray tickets', () => {
  it('keeps a stable opaque slot for a terminal and authenticates the exact occurrence after restart', () => {
    const codec = createTrayCodec(secret)
    const scope = codec.scope(device, 'lock-a')
    const first = codec.issue(scope, source, 101)
    const next = codec.issue(scope, { ...source, turn: 13 }, 102)
    expect(trayTag(next)).toBe(trayTag(first))
    expect(trayTag(codec.issue(scope, { ...source, kind: 'finished' }, 101))).not.toBe(trayTag(first))
    expect(JSON.stringify(first)).not.toContain('terminal-private')
    expect(Buffer.from(first.token, 'base64url').toString()).not.toContain('prompt-private')
    const restarted = createTrayCodec(secret)
    expect(restarted.scope(device, 'lock-a')).toBe(scope)
    expect(restarted.open(scope, first)).toEqual(source)
    expect(restarted.open(scope, next)).toEqual({ ...source, turn: 13 })
  })

  it('cannot borrow a ticket for another slot, subscription, lock generation or issuance order', () => {
    const codec = createTrayCodec(secret)
    const scope = codec.scope(device, 'lock-a')
    const first = codec.issue(scope, source, 101)
    const otherScope = codec.scope({ ...device, endpoint: `${device.endpoint}-other` }, 'lock-a')
    const lockScope = codec.scope(device, 'lock-b')
    expect(codec.scope({ ...device, keys: { ...device.keys, auth: 'rotated' } }, 'lock-a')).not.toBe(scope)
    expect(otherScope).not.toBe(scope)
    expect(lockScope).not.toBe(scope)
    expect(codec.open(otherScope, { ...first, scope: otherScope })).toBeUndefined()
    expect(codec.open(lockScope, { ...first, scope: lockScope })).toBeUndefined()
    expect(codec.open(scope, { ...first, issued: 102 })).toBeUndefined()
    expect(codec.open(scope, { ...first, id: codec.issue(scope, { kind: 'decisions' }, 101).id })).toBeUndefined()
    expect(createTrayCodec('different-secret').open(scope, first)).toBeUndefined()
  })
})

describe('push tray requests', () => {
  it('accepts one bounded batch of scoped and legacy candidates, rejecting malformed inputs', () => {
    const codec = createTrayCodec(secret)
    const alert = codec.issue(codec.scope(device, 'lock-a'), source, 101)
    const items = [{ alert }, { tag: 'pm-decisions', url: '/#/review' }]
    const request = { endpoint: device.endpoint, items }
    expect(coreRouteAllowed('/api/push/tray', 'POST')).toBe(true)
    expect(parseTrayRequest(request)).toEqual(request)
    expect(parseTrayRequest({ ...request, items: Array.from({ length: TRAY_BATCH_MAX + 1 }, () => items[0]) })).toBeNull()
    expect(parseTrayRequest({ ...request, items: [{ alert: { ...alert, issued: -1 } }] })).toBeNull()
    expect(parseTrayRequest({ ...request, items: [{ alert: { ...alert, token: 'a!' } }] })).toBeNull()
    expect(parseTrayRequest({ ...request, items: [{ ...items[0], ...items[1] }] })).toBeNull()
    expect(parseTrayRequest({ ...request, endpoint: 'e'.repeat(2049) })).toBeNull()
  })
})
