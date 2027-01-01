// The running server's performance tracking (server/utils/perf.ts), with what only
// it knows: the build's version, route patterns and files.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CORE_ROUTES } from '../../shared/coreRoutes'
import { DATA_DIR } from './env'
import { createPerf } from './perf'

// Requests no route answered: a file of the app, or a refusal (the lock, the network guard).
const ROUTES = new Set(['static', 'refused', '/**', '/api/**', '/_nuxt/**', '/uploads/**', '/models/**', '/icons/:name', '/favicon.ico', ...CORE_ROUTES.map(r => `/api/${r.replace(/^GET /, '')}`)])

let serverDir = ''
try { serverDir = path.dirname(fs.realpathSync(process.argv[1]!)) } catch { /* no build: no code location */ }

/** 'server/…' for a file of the built server (not its packages), or null. */
export function serverPlace(file: string): string | null {
  if (!serverDir) return null
  let full = file
  try { if (file.startsWith('file:')) full = fileURLToPath(file) } catch { return null }
  const rel = path.relative(serverDir, full)
  return !rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep).includes('node_modules') ? null : `server/${rel.split(path.sep).join('/')}`
}

function isBuildFile(name: string): boolean {
  if (!serverDir) return false
  const rel = name.slice(name.indexOf('/') + 1)
  if (rel.split('/').includes('node_modules')) return false
  return fs.existsSync(name.startsWith('app/') ? path.join(serverDir, '../public/_nuxt', rel) : path.join(serverDir, rel))
}

let switched: (on: boolean) => void = () => {}
/** Called now and at each change, with whether anything is to be measured. */
export function onPerfSwitch(fn: (on: boolean) => void) {
  switched = fn
  fn(perf.on())
}

export const perf = createPerf({
  dataDir: DATA_DIR,
  build: () => {
    const config = useRuntimeConfig()
    return { version: config.public.version, patches: config.patches >= 0 ? config.patches : null }
  },
  rules: { route: r => ROUTES.has(r), file: isBuildFile },
  onSwitch: on => switched(on),
})
