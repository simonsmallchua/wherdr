import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendResponseHeader, createApp, defineEventHandler, setResponseHeader, setResponseStatus, toWebHandler } from 'h3'
import { expect, it, vi } from 'vitest'
import type * as TailnetModule from '../bin/lib/tailnet.mjs'

const tailscale = vi.hoisted(() => ({ status: '' }))
vi.mock('../bin/lib/tailnet.mjs', async (importOriginal) => {
  const real = await importOriginal<typeof TailnetModule>()
  return {
    ...real,
    tailnetFacts: (port: number) => real.tailnetFacts(port, '/fake/tailscale', null, async (_bin, args) => ({
      stdout: args[0] === 'status' ? tailscale.status : '{}',
      stderr: '',
    })),
  }
})

it('retries a phone navigation refused while Tailscale is starting', async ({ onTestFinished }) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'wherdr-guard-startup-'))
  onTestFinished(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(dataDir, { recursive: true, force: true })
  })

  const host = 'server.example.ts.net'
  const phoneIp = '100.101.102.103'
  vi.stubEnv('DATA_DIR', dataDir)
  vi.stubEnv('PATH', process.env.PATH) // env.ts widens PATH on import.
  vi.stubEnv('APP_URL', `https://${host}`)
  vi.stubEnv('WHERDR_TRUSTED_NETWORKS', '')
  // Load after setting the environment, and wire the Nitro auto-imports
  // before evaluating the guard in the plain Node test project.
  const { auth, reqOf, sendError } = await import('../server/utils/http')
  for (const [name, value] of Object.entries({ defineEventHandler, setResponseStatus, setResponseHeader, appendResponseHeader, auth, reqOf, sendError })) {
    vi.stubGlobal(name, value)
  }
  const { resetNetworkStateForTests } = await import('../server/utils/network')
  onTestFinished(resetNetworkStateForTests)
  const { default: guard } = await import('../server/middleware/guard')

  const app = createApp({
    onRequest(event) {
      // Serve connects to wherdr from loopback and supplies the phone's address.
      Object.defineProperty(event.node.req.socket, 'remoteAddress', { value: '127.0.0.1' })
    },
  })
  const shell = '<!doctype html><title>App shell</title>'
  app.use(guard)
  app.use(defineEventHandler(() => shell))
  const handle = toWebHandler(app)
  const get = (path: string) => handle(new Request(`https://${host}${path}`, {
    headers: { host, accept: 'text/html', 'x-forwarded-for': phoneIp },
  }))

  const t0 = Date.now()
  const now = vi.spyOn(Date, 'now').mockReturnValue(t0)
  tailscale.status = JSON.stringify({ BackendState: 'Starting' })
  const first = await get('/')
  expect(first.status).toBe(403)
  expect(first.headers.get('content-type')).toBe('text/html; charset=utf-8')
  expect(first.headers.get('cache-control')).toBe('no-store')
  const page = await first.text()
  expect(page).toContain('Tailscale is not up yet.')
  expect(page).toContain('<meta http-equiv="refresh" content="3">')

  const api = await get('/api/health')
  expect(api.status).toBe(403)
  expect(api.headers.get('content-type')).toMatch(/^application\/json\b/)
  expect(await api.json()).toEqual({ error: 'wherdr only answers this computer and your tailnet', code: 'network', why: 'starting' })

  tailscale.status = JSON.stringify({
    BackendState: 'Running',
    Self: { UserID: 1001, TailscaleIPs: ['100.90.1.2'] },
    Peer: { phone: { UserID: 1001, TailscaleIPs: [phoneIp] } },
  })
  // The regular HTTP reading is still fresh; the refusal must trigger its own read.
  now.mockReturnValue(t0 + 1500)
  const retry = await get('/')
  expect(retry.status).toBe(200)
  expect(await retry.text()).toBe(shell)
})
