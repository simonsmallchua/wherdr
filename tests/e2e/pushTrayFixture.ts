import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import webpush from 'web-push'
import { fixture, startCore } from './core'
import { pdfAuthDb } from './pdfAuth.mjs'
import { createTrayCodec } from '../../server/utils/pushTray'
import type { TraySource } from '../../shared/pushTray'
import { common } from '../../shared/pm/examples'

export async function startPushTrayFixture() {
  const vapid = webpush.generateVAPIDKeys()
  const device = { endpoint: 'https://fcm.googleapis.com/fcm/send/isolated-tray', keys: { p256dh: 'fake', auth: 'fake' }, lang: 'en', addedAt: new Date().toISOString() }
  const codec = createTrayCodec(vapid.privateKey)
  const scope = codec.scope(device, pdfAuthDb.generation)
  const stamp = Date.now() - 1000
  const a = { ...fixture.inventory.terminals[0]!, created_ms: stamp - 1000, status: { state: 'blocked', app: 'codex' }, status_ms: stamp, turn: 2 }
  const b = { ...a, address: 'host-a/t9' }
  const inventory = { ...fixture.inventory, terminals: [a, b] }
  const core = await startCore(call => call.method === 'events.subscribe' ? { seq: 1, terminals: inventory.terminals }
    : call.method === 'terminal.list' ? inventory : undefined, async (data) => {
    const json = (file: string, value: unknown) => writeFile(join(data, file), JSON.stringify(value))
    await mkdir(join(data, 'projects', 'tasks'), { recursive: true })
    await mkdir(join(data, 'projects', 'workflows'))
    await Promise.all([
      json('vapid.json', vapid), json('push.json', { subs: [device] }),
      // Synthetic pushes go to the service worker, never to a push provider.
      json('quiet.json', { quiet: { until: null } }), json('projects/pm.json', { enabled: true }),
      json('projects/projects.json', { projects: [{ key: 'DEMO', name: 'Demo', machine: '', path: '/workspace/demo', addedAt: 1 }] }),
      json('projects/workflows/DEMO.json', common),
      ...[1, 2].map(n => json(`projects/tasks/DEMO-${n}.json`, {
        id: `DEMO-${n}`, project: 'DEMO', title: `Draft ${n}`, description: '', type: 'feature-split', state: 'working', createdAt: 1,
        step: { at: 1, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'user', badge: 'Create these tasks' } },
      })),
    ])
  }, { APP_URL: 'https://wherdr.example/' })
  let issued = Date.now()
  const alert = (source: TraySource) => codec.issue(scope, source, ++issued)
  return { core, endpoint: device.endpoint, a, b, stamp, alert }
}
