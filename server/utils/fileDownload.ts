// A file of the agent's machine, whole, as an attachment: the same paths and
// checks as its preview (files/read.get.ts), up to DOWNLOAD_BYTES.
// `inline=1`: PDF bytes for the canvas preview and Open's native viewer, or a
// video streamed for the <video> preview and Open, at any size (200 whole,
// 206 for a Range), or an HTML page run in a sandbox (PAGE_CSP); any other
// file is still only an attachment.
// GET and HEAD (files/download.get.ts, download.head.ts).
import type { H3Event } from 'h3'
import { getQuery, getRequestHeader, setResponseHeader, setResponseStatus } from 'h3'
import { TEXT_BYTES, attachmentHeader, isHtmlPage, isPdf, readBytesUnder, readFileBytes, readWrittenBytes, videoType } from './files'
import { HerdrError } from './herdr'
import { coreFilesMachine } from './coreFilesMachine'
import { defineApi } from './http'
import { findPane } from './state'
import { chatFilesPolicy } from './chatFiles'
import { answer, cutOnError, openVideo, openVideoUnder, openWrittenVideo } from './videoStream'
import { PAGE_CSP } from './csp'
import { taskFileElsewhere } from './taskFiles'
import { taskFileOf } from './pmTaskFiles'

import type { Pane } from '../../shared/types'

// Where the file asked for is: a path written in a conversation into the folder
// of a task that ran elsewhere is on that machine (taskFiles.ts).
async function source(p: Pane, q: Record<string, unknown>) {
  const own = await coreFilesMachine(p.machine)
  const t = q.from === 'chat' ? await taskFileElsewhere(own, q.path) : null
  return { m: t?.machine ?? own, path: t?.path ?? q.path }
}

// `task`: a file of that task (pmTaskFiles.ts), no pane.
async function serveVideo(event: H3Event, p: Pane | null, q: Record<string, unknown>, type: string) {
  const task = p ? null : await taskFileOf(q)
  const { m, path } = task ? { m: task.m, path: task.rel } : await source(p!, q)
  const res = event.node.res
  // The browser drops a request (seek, closed player): the read stops with
  // it, from the start: while the file opens too.
  const closed = new AbortController()
  res.once('close', () => closed.abort())
  if (res.destroyed) closed.abort()
  const v = task
    ? await openVideoUnder(m, task.root, task.rel, closed.signal)
    : q.from === 'chat'
      ? await openWrittenVideo(m, p!.cwd, path, closed.signal, await chatFilesPolicy())
      : await openVideo(m, p!.cwd!, path, closed.signal)
  if (closed.signal.aborted) {
    v.close()
    return ''
  }
  closed.signal.addEventListener('abort', v.close, { once: true })
  try {
    // Only ever a video type (nosniff): never rendered as a page, whatever the bytes.
    setResponseHeader(event, 'x-content-type-options', 'nosniff')
    setResponseHeader(event, 'accept-ranges', 'bytes')
    setResponseHeader(event, 'content-security-policy', "default-src 'none'; media-src 'self'; frame-ancestors 'self'")
    setResponseHeader(event, 'etag', v.etag)
    setResponseHeader(event, 'last-modified', new Date(v.mtime * 1000).toUTCString())
    const a = answer(v, { method: event.method, range: getRequestHeader(event, 'range'), ifRange: getRequestHeader(event, 'if-range') })
    setResponseStatus(event, a.status)
    if (a.contentRange) setResponseHeader(event, 'content-range', a.contentRange)
    if (a.status === 416) {
      v.close()
      setResponseHeader(event, 'content-type', 'text/plain')
      return ''
    }
    setResponseHeader(event, 'content-type', type)
    setResponseHeader(event, 'content-disposition', attachmentHeader(v.name, 'inline'))
    setResponseHeader(event, 'content-length', a.len)
    if (event.method === 'HEAD' || !a.len) {
      v.close()
      return ''
    }
    return cutOnError(res, v.read(a.start, a.len))
  } catch (e) {
    v.close()
    throw e
  }
}

async function bytesOf(p: Pane | null, q: Record<string, unknown>) {
  if (!p) {
    const t = await taskFileOf(q)
    return readBytesUnder(t.m, t.root, t.rel)
  }
  const { m, path } = await source(p, q)
  return q.from === 'chat'
    ? readWrittenBytes(m, p.cwd, path, await chatFilesPolicy())
    : readFileBytes(m, p.cwd!, path)
}

export const fileDownload = defineApi(async (event) => {
  const q = getQuery(event)
  const p = q.task ? null : findPane(String(q.pane || '')) ?? null
  if (!q.task && !p) throw new HerdrError('bad_pane', 'Pane not found')
  if (p && q.from !== 'chat' && !p.cwd) throw new HerdrError('bad_cwd', 'This agent’s folder is unknown')
  const video = q.inline === '1' ? videoType(String(q.path || '')) : undefined
  if (video) return serveVideo(event, p, q, video)
  const f = await bytesOf(p, q)
  setResponseHeader(event, 'x-content-type-options', 'nosniff')
  if (q.inline === '1' && isHtmlPage(f.name)) {
    if (f.body.length > TEXT_BYTES) throw new HerdrError('too_large', 'Page too large to preview (256 KB max).')
    setResponseHeader(event, 'content-type', 'text/html; charset=utf-8')
    setResponseHeader(event, 'content-security-policy', PAGE_CSP)
    setResponseHeader(event, 'cache-control', 'private, no-store')
    setResponseHeader(event, 'referrer-policy', 'no-referrer')
    return f.body
  }
  if (q.inline === '1' && isPdf(f.name, f.body)) {
    // Only ever a PDF (nosniff): the browser hands it to its PDF viewer, which
    // runs nothing in this origin. No `sandbox`: Chrome and Safari refuse to
    // show a PDF in a sandboxed document. Framed by the app only.
    setResponseHeader(event, 'content-type', 'application/pdf')
    setResponseHeader(event, 'content-disposition', attachmentHeader(f.name, 'inline'))
    setResponseHeader(event, 'content-security-policy', "default-src 'none'; object-src 'self'; frame-ancestors 'self'")
    setResponseHeader(event, 'cache-control', 'private, no-store')
    return f.body
  }
  // Never shown nor run by the browser, only saved.
  setResponseHeader(event, 'content-type', 'application/octet-stream')
  setResponseHeader(event, 'content-disposition', attachmentHeader(f.name))
  setResponseHeader(event, 'content-security-policy', "default-src 'none'; sandbox")
  return f.body
})
