import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ENV_DIR } from '../shared/pm/envRecipe'
import { checkRecipe, envChecks, envTick } from '../server/utils/pmEnvironment'
import { approveEnvRecipe, envRecipesView } from '../server/utils/pmEnvTrust'
import { createPmStore } from '../server/utils/pmStore'

let dir: string, store: ReturnType<typeof createPmStore>, status: string
// The "provider": a file per environment in $HOME/envs.
const SCRIPTS = {
  create: 'env >"$HOME/env.create"; touch "$HOME/envs/$WHERDR_ENV_ID"; echo \'{"via":"x sh -c","limits":["memory"]}\'',
  destroy: 'env >"$HOME/env.destroy"; rm -f "$HOME/envs/$WHERDR_ENV_ID"', list: 'ls "$HOME/envs"',
}
const git = (...a: string[]) => execFileSync('git', ['-C', path.join(dir, 'repo'), '-c', 'user.name=t', '-c', 'user.email=user@example.com', '-c', 'commit.gpgsign=false', ...a], { stdio: 'pipe' })
const push = async (scripts: Partial<typeof SCRIPTS> = {}, settings = '{"version":1,"env":["PLAIN"]}', name = 'box') => {
  const at = path.join(dir, 'repo', ENV_DIR, name)
  fs.mkdirSync(at, { recursive: true })
  for (const [k, v] of Object.entries({ ...SCRIPTS, ...scripts })) fs.writeFileSync(path.join(at, k), `#!/bin/sh\n${v}\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(at, 'recipe.json'), settings)
  git('add', '-A'); git('commit', '-qm', 'x', '--allow-empty')
  return (await envRecipesView(deps(), store, 'WEB')).recipes.find(r => r.name === name)!.hash
}
const approve = async (...a: Parameters<typeof push>) => {
  const hash = await push(...a)
  await approveEnvRecipe(deps(), store, { key: 'WEB', name: a[2] ?? 'box', hash }, undefined)
  return hash
}
// machine.exec run here, in a home of its own, ended with all it started past its time as herdr-core does.
let dead = false // the wherdr that asked has stopped: it never hears the answer
let maxMs = 20_000, onExec: (script: string) => void
const deps = () => ({
  store, machines: () => [{ key: '', label: 'host', local: true, status }, { key: 'aa', label: 'laptop', local: false, status }],
  call: (_m: string, p: { argv: string[], input?: string, on?: string }) => new Promise((resolve, reject) => {
    try { onExec(p.argv[5]!) } catch (e) { return reject(e) }
    const c = execFile('setsid', ['-w', ...p.argv], { maxBuffer: 8e6, env: { PATH: process.env.PATH, HOME: dir, PLAIN: 'a "b" $c', GITHUB_TOKEN: 'leak', HC_SOCKET: 'leak' } }, (e, stdout, stderr) => {
      clearTimeout(t); if (!dead) resolve({ code: e ? Number(e.code) : 0, timed_out: late, stdout: Buffer.from(stdout).toString('base64'), stderr: Buffer.from(stderr).toString('base64') })
    })
    let late = false
    const t = setTimeout(() => { late = true; execFile('pkill', ['-KILL', '-s', String(c.pid)]); execFile('pkill', ['-KILL', '-P', String(c.pid)]) }, maxMs)
    c.stdin!.end(Buffer.from(p.input ?? '', 'base64'))
  }),
}) as unknown as Parameters<typeof checkRecipe>[0]
const check = (hash: unknown, o: { name?: string, token?: string, on?: string | null } = {}) =>
  checkRecipe(deps(), { key: 'WEB', name: o.name ?? 'box', hash }, o.token, async () => (o.on === null ? {} : { envMachine: o.on ?? 'm:' }))
const last = async () => (await envChecks(store, 'WEB'))[0]!
const settled = () => vi.waitFor(async () => { const c = await last(); expect(c.state === 'gone' || !!c.stuck).toBe(true); return c }, 15_000)
const left = () => fs.readdirSync(path.join(dir, 'envs'))
const cache = () => fs.readdirSync(path.join(dir, '.cache/wherdr-env'))
// The record as a wherdr that stopped would have left it.
const cut = async (change: object) => { const [r] = await store.envs(); await store.saveEnv({ ...r!, ...change }) }

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-run-')); fs.mkdirSync(path.join(dir, 'envs'))
  store = createPmStore(path.join(dir, 'projects')); status = 'online'; maxMs = 20_000; onExec = () => {}; dead = false
  execFileSync('git', ['init', '-q', '-b', 'main', path.join(dir, 'repo')]); git('remote', 'add', 'origin', path.join(dir, 'repo'))
  await store.setEnabled(true)
  fs.writeFileSync(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'WEB', name: 'Web', machine: '', path: path.join(dir, 'repo'), addedAt: 1 }] }))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

it('makes one, finds it, removes it and proves it gone, recorded before create, with a clean environment', async () => {
  let before: unknown
  onExec = (s) => { if (s === 'create') before = JSON.parse(fs.readFileSync(path.join(store.files.envs, fs.readdirSync(store.files.envs)[0]!), 'utf8')).state }
  fs.writeFileSync(path.join(dir, 'envs/other'), '')
  await check(await approve())
  expect(await settled()).toMatchObject({ state: 'gone', unlimited: ['cpus', 'disk'], strays: ['other'] })
  expect([before, (await last()).error, left(), cache()]).toEqual(['creating', undefined, ['other'], []])
  const names = (s: string) => fs.readFileSync(path.join(dir, `env.${s}`), 'utf8').split('\n').filter(l => /^\w+=/.test(l)).map(l => l.split('=')[0]).filter(n => !['PWD', '_', 'SHLVL', 'OLDPWD'].includes(n!)).sort()
  expect(names('destroy')).toEqual(['HOME', 'LANG', 'PATH', 'PLAIN', 'WHERDR_ENV_ID', 'WHERDR_INSTALL_ID'])
  expect(names('create').filter(n => n!.startsWith('WHERDR_'))).toHaveLength(7)
  expect(fs.readFileSync(path.join(dir, 'env.create'), 'utf8')).toContain('PLAIN=a "b" $c\n')
})

it('runs nothing without the user, their yes to these files, a computer, or projects on', async () => {
  onExec = (s) => { if (s) throw new Error('ran') }
  const hash = await approve()
  await expect(check(hash, { token: 'Bearer x' })).rejects.toMatchObject({ code: 'forbidden' })
  for (const [h, name] of [['other', 'box'], [undefined, 'box'], [hash, 'gone'], [hash, '../WEB/box']] as const) await expect(check(h, { name })).rejects.toMatchObject({ code: 'changed' })
  await expect(check(hash, { on: null })).rejects.toThrow('Choose the computer')
  status = 'offline'
  await expect(check(hash, { on: 'm:aa' })).rejects.toMatchObject({ code: 'unreachable' })
  status = 'online'
  await push({ create: 'rm -rf x' }) // changed on the base branch since the yes
  await expect(check(hash)).rejects.toMatchObject({ code: 'changed' })
  await push()
  await store.setEnabled(false)
  await expect(check(hash)).rejects.toMatchObject({ code: 'pm_off' })
  expect(await store.envs()).toEqual([])
})

it('says why a computer cannot run it before anything is made', async () => {
  await check(await approve({ list: 'echo no engine here >&2; exit 3' }))
  expect((await settled()).error).toBe('list failed (exit 3): no engine here')
  expect(fs.existsSync(path.join(dir, 'env.create'))).toBe(false)
})

it.each([
  ['fails halfway', 'touch "$HOME/envs/$WHERDR_ENV_ID"; echo broken >&2; exit 1', 'create failed (exit 1): broken'],
  ['prints too much', 'touch "$HOME/envs/$WHERDR_ENV_ID"; yes', 'create printed more than 64 KB'],
  ['prints no JSON', 'touch "$HOME/envs/$WHERDR_ENV_ID"; echo hi', 'create did not print one JSON object'],
  ['makes nothing', 'echo \'{"via":"x","limits":[]}\'', 'list does not show the environment'],
])('a create that %s is removed too', async (_n, create, why) => {
  await check(await approve({ create }))
  const c = await settled()
  expect([c.state, left()]).toEqual(['gone', []])
  expect(c.error).toContain(why)
})

it('ends a create past its time, with all it started, and removes what it made', async () => {
  maxMs = 1500
  await check(await approve({ create: 'touch "$HOME/envs/$WHERDR_ENV_ID"; sleep 60 & sleep 60' }))
  expect(await settled()).toMatchObject({ state: 'gone', error: 'create took more than 10 minutes and was ended' })
  expect([left(), cache()]).toEqual([[], []])
})

it('stays open while list still shows it or its computer is away, counted, tried again later', async () => {
  const hash = await approve({ destroy: '[ -e "$HOME/ok" ] && rm -f "$HOME/envs/$WHERDR_ENV_ID"; exit 0' })
  await check(hash)
  const c = await settled()
  expect(c).toMatchObject({ state: 'destroying', stuck: expect.stringContaining(`list still shows ${c.id}`) })
  await expect(check(hash)).rejects.toThrow('not gone yet')
  const [r] = await store.envs()
  await store.saveEnv({ ...r!, id: '00000001', project: 'OTHER' })
  const second = await approve({}, undefined, 'two')
  await expect(check(second, { name: 'two' })).rejects.toThrow('2 environments exist already')
  fs.writeFileSync(path.join(dir, 'ok'), '')
  await envTick(deps(), c.next! - 1)
  expect((await last()).state).toBe('destroying')
  onExec = () => { throw new Error('laptop is unreachable') }
  await envTick(deps(), c.next!)
  expect(await last()).toMatchObject({ state: 'destroying', stuck: 'laptop is unreachable' })
  onExec = () => {}
  await store.setEnabled(false) // what exists still goes
  await envTick(deps(), Date.now() + 3_600_000)
  expect([(await last()).state, left()]).toEqual(['gone', []])
})

it('after a restart: waits for a create still running there, then removes what it made', async () => {
  await check(await approve({ create: 'touch "$HOME/started"; while [ ! -e "$HOME/go" ]; do sleep .05; done; touch "$HOME/envs/$WHERDR_ENV_ID"' }))
  await vi.waitFor(() => expect(fs.existsSync(path.join(dir, 'started'))).toBe(true), 5000)
  dead = true
  vi.resetModules() // a new wherdr, that knows of no action of its own
  const next = await import('../server/utils/pmEnvironment')
  onExec = () => { dead = false }
  await next.envTick(deps())
  expect(await last()).toMatchObject({ state: 'destroying', stuck: 'its create is still running there', error: 'wherdr restarted during the check' })
  dead = true
  fs.writeFileSync(path.join(dir, 'go'), '')
  await vi.waitFor(() => { expect(left()).toHaveLength(1); expect(fs.existsSync(path.join(dir, '.cache/wherdr-env', left()[0]!, 'done'))).toBe(true) }, 5000)
  await next.envTick(deps(), Date.now() + 3_600_000)
  expect([(await last()).state, left(), cache()]).toEqual(['gone', [], []])
}, 15_000)

it('a destroy that comes first keeps a late create from starting; two passes at once run it once', async () => {
  await check(await approve())
  await settled()
  const [r] = await store.envs(), files = (await store.envApproval('WEB', 'box'))!.files
  await cut({ state: 'creating', files, made: Date.now(), endedAt: undefined })
  const ran: string[] = []
  onExec = (s) => { ran.push(s) }
  await Promise.all([envTick(deps()), envTick(deps())])
  expect([ran, (await last()).state, cache()]).toEqual([['destroy', 'list'], 'gone', [r!.id]])
  // Past create's time it is not waited for, even if another program has its process id now.
  const d = path.join(dir, '.cache/wherdr-env', r!.id)
  fs.rmSync(path.join(d, 'stop')); fs.writeFileSync(path.join(d, 'pid'), String(process.pid))
  await cut({ state: 'creating', files, made: Date.now() - 600_000, endedAt: undefined })
  await envTick(deps())
  expect((await last()).stuck).toBe('its create is still running there')
  await cut({ made: Date.now() - 661_000, next: undefined })
  await envTick(deps())
  expect([(await last()).state, cache()]).toEqual(['gone', []])
})

it('runs nothing from a damaged record', async () => {
  await check(await approve())
  await settled()
  const files = (await store.envApproval('WEB', 'box'))!.files
  onExec = () => { throw new Error('ran') }
  await cut({ state: 'destroying', files: files.map(f => ({ ...f, text: `${f.text}#` })) })
  await envTick(deps())
  expect((await last()).stuck).toContain('its record is damaged')
})
