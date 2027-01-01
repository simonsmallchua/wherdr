// A tagged read (the board, server/utils/http.ts defineApi etag): its answer carries an ETag,
// and a GET naming it in If-None-Match gets a 304 with no body.
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createApp, toNodeListener } from 'h3'
import { afterAll, beforeAll, expect, it } from 'vitest'

const data = mkdtempSync(path.join(tmpdir(), 'wherdr-etag-'))
process.env.DATA_DIR = data
let server: http.Server
let base = ''
let value = 1
let bodyWrites = 0
beforeAll(async () => {
  const { defineApi } = await import('../server/utils/http')
  const { boardTagPart } = await import('../shared/pm/boardSummary')
  const app = createApp()
  let readAt = 1000 // the board's per-read time: a new one on every read, left out of the tag
  app.use('/board', defineApi(() => ({ readAt: readAt += 10_000, cards: Array.from({ length: 500 }, (_, i) => ({ id: `T-${i}`, value })) }), { etag: boardTagPart }))
  app.use('/partial', defineApi(() => ({ version: 1, data: { toJSON() { bodyWrites++; return 'body' } } }), { etag: out => out.version }))
  server = http.createServer(toNodeListener(app))
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/board`
})
afterAll(async () => {
  await new Promise(r => server.close(r))
  rmSync(data, { recursive: true, force: true })
})

it('a GET with a matching If-None-Match gets a 304 with no body; a changed answer a 200', async () => {
  const first = await fetch(base, { headers: { 'accept-encoding': 'gzip' } })
  const tag = first.headers.get('etag')!
  expect(first.status).toBe(200)
  expect(tag).toMatch(/^W\/".+"$/)
  expect((await first.json()).cards).toHaveLength(500)
  const again = await fetch(base, { headers: { 'if-none-match': tag } })
  expect(again.status).toBe(304)
  expect(await again.text()).toBe('')
  value = 2
  const changed = await fetch(base, { headers: { 'if-none-match': tag } })
  expect(changed.status).toBe(200)
  expect(changed.headers.get('etag')).not.toBe(tag)
})

it('does not serialize the untagged body on a matching conditional read', async () => {
  const url = new URL('/partial', base)
  const first = await fetch(url)
  expect(await first.json()).toEqual({ version: 1, data: 'body' })
  const before = bodyWrites
  const again = await fetch(url, { headers: { 'if-none-match': first.headers.get('etag')! } })
  expect(again.status).toBe(304)
  expect(bodyWrites).toBe(before)
})
