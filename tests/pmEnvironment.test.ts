import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { EnvCheck } from '../shared/pm/environment'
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
const push = async (scripts: Partial<typeof SCRIPTS> = {}, settings = '{"version":1}', name = 'box') => {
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
let era = 0 // counts the restarts: a wherdr that stopped never hears an answer again
let homes: Record<string, string> = {} // a computer with a home of its own; the others share dir
let maxMs = 20_000, onExec: (script: string, id?: string) => void
const deps = (born = era) => ({
  store, machines: () => [{ key: '', label: 'host', local: true, status }, { key: 'aa', label: 'laptop', local: false, status }],
  call: (_m: string, p: { argv: string[], input?: string, on?: string }) => new Promise((resolve, reject) => {
    try { onExec(p.argv[6]!, p.argv[4]) } catch (e) { return reject(e) }
    const c = execFile('setsid', ['-w', ...p.argv], { maxBuffer: 8e6, env: { PATH: process.env.PATH, HOME: homes[p.on ?? ''] ?? dir, CI_JOB_JWT: 'leak', KUBE_CONFIG_DATA: 'leak', GITHUB_TOKEN: 'leak', HC_SOCKET: 'leak' } }, (e, stdout, stderr) => {
      clearTimeout(t); if (era === born) resolve({ code: e ? Number(e.code) : 0, timed_out: late, stdout: Buffer.from(stdout).toString('base64'), stderr: Buffer.from(stderr).toString('base64') })
    })
    let late = false
    const t = setTimeout(() => { late = true; execFile('pkill', ['-KILL', '-s', String(c.pid)]); execFile('pkill', ['-KILL', '-P', String(c.pid)]) }, maxMs)
    c.stdin!.end(Buffer.from(p.input ?? '', 'base64'))
  }),
}) as unknown as Parameters<typeof checkRecipe>[0]
const check = (hash: unknown, o: { name?: string, user?: boolean, on?: string | null, machine?: string } = {}) =>
  checkRecipe(deps(), { key: 'WEB', name: o.name ?? 'box', hash, machine: o.machine ?? o.on?.slice(2) ?? '' }, o.user ?? true, async () => (o.on === null ? {} : { envMachine: o.on ?? 'm:' }))
const last = async () => (await envChecks(store, 'WEB'))[0]!
const settled = () => vi.waitFor(async () => { const c = await last(); expect(c.state === 'gone' || !!c.stuck).toBe(true); return c }, 15_000)
const left = () => fs.readdirSync(path.join(dir, 'envs'))
const marks = () => fs.readdirSync(path.join(dir, '.local/state/wherdr-env')).filter(f => f !== 'computer')
const cleared = () => vi.waitFor(() => expect(marks()).toEqual([])) // its folder goes just after the record says gone
const mark = (id: string, f = '') => path.join(dir, '.local/state/wherdr-env', id, f)
// The record as a wherdr that stopped would have left it.
const cut = async (change: object) => { const [r] = await store.envs(); await store.saveEnv({ ...r!, ...change }) }

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-run-')); fs.mkdirSync(path.join(dir, 'envs'))
  store = createPmStore(path.join(dir, 'projects')); status = 'online'; maxMs = 20_000; onExec = () => {}; homes = {}; era++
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
  await cleared()
  expect([before, (await last()).error, left(), marks()]).toEqual(['creating', undefined, ['other'], []])
  const names = (s: string) => fs.readFileSync(path.join(dir, `env.${s}`), 'utf8').split('\n').filter(l => /^\w+=/.test(l)).map(l => l.split('=')[0]).filter(n => !['PWD', '_', 'SHLVL', 'OLDPWD'].includes(n!)).sort()
  expect(names('destroy')).toEqual(['HOME', 'LANG', 'PATH', 'WHERDR_ENV_ID', 'WHERDR_INSTALL_ID'])
  expect(names('create').filter(n => n!.startsWith('WHERDR_'))).toHaveLength(7)
})

it('runs nothing without the user, their yes to these files, a computer, or projects on', async () => {
  onExec = (s) => { if (s) throw new Error('ran') }
  const hash = await approve()
  await expect(check(hash, { user: false })).rejects.toMatchObject({ code: 'forbidden' })
  for (const [h, name] of [['other', 'box'], [undefined, 'box'], [hash, 'gone'], [hash, '../WEB/box']] as const) await expect(check(h, { name })).rejects.toMatchObject({ code: 'changed' })
  await expect(check(hash, { on: null })).rejects.toThrow('Choose the computer')
  await expect(check(hash, { on: 'm:aa', machine: '' })).rejects.toThrow('not the saved one')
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
  await cleared()
  expect([left(), marks()]).toEqual([[], []])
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
  await expect(check(second, { name: 'two' })).rejects.toThrow(/2 environments exist already \(.*00000001, box of OTHER/)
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

// A new wherdr, that knows of no action of its own; the old one never hears another answer.
const restart = () => { era++; vi.resetModules(); return import('../server/utils/pmEnvironment') }
const LATER = 3_600_000
const wait = (f: string) => vi.waitFor(() => expect(fs.existsSync(path.join(dir, f))).toBe(true), 5000)
const HOLD = 'touch "$HOME/started"; while [ ! -e "$HOME/go" ]; do sleep .05; done;'

it.each([
  ['create', { create: `${HOLD} ${SCRIPTS.create}` }, 'wherdr restarted during the check'],
  ['destroy', { destroy: `${HOLD} ${SCRIPTS.destroy}` }, undefined],
])('after a restart: waits for a %s still running there, then goes on', async (_n, scripts, error) => {
  await check(await approve(scripts))
  await wait('started')
  const next = await restart()
  await next.envTick(deps())
  expect(await last()).toMatchObject({ state: 'destroying', stuck: 'one of its scripts is still running there' })
  fs.writeFileSync(path.join(dir, 'go'), '')
  await vi.waitFor(() => expect(fs.existsSync(mark(marks()[0]!, 'lock'))).toBe(false), 5000)
  await next.envTick(deps(), Date.now() + LATER)
  expect([await last(), left(), marks()]).toEqual([expect.objectContaining({ state: 'gone' }), [], []])
  expect((await last()).error).toBe(error)
}, 15_000)

it('cut during the first list: closed, nothing is destroyed', async () => {
  await check(await approve({ list: `${HOLD} ls "$HOME/envs"` }))
  await wait('started')
  const next = await restart(), ran: string[] = []
  onExec = (s) => { ran.push(s) }
  await next.envTick(deps())
  expect([(await last()).state, (await last()).error, ran]).toEqual(['gone', 'wherdr restarted during the check', [undefined]])
  fs.writeFileSync(path.join(dir, 'go'), '')
}, 15_000)

// An environment made, its destroy not run yet: what wherdr left when it stopped there.
async function made(scripts: Partial<typeof SCRIPTS> = {}) {
  onExec = (s) => { if (s === 'destroy') throw new Error('cut') }
  await check(await approve(scripts))
  const c = await settled()
  await vi.waitFor(() => expect(fs.existsSync(mark(c.id, 'lock'))).toBe(false))
  onExec = () => {}
  return c
}
// Every pass over it saves its record; one that finds the last action still ending leaves it for the next.
const later = () => vi.waitFor(async () => {
  const was = JSON.stringify(await store.envs())
  await envTick(deps(), Date.now() + LATER)
  expect(JSON.stringify(await store.envs())).not.toBe(was)
}, 5000)

it('two passes at once run it once; destroy keeps a late create from starting; a lock is stale once its process ended', async () => {
  const c = await made(), ran: string[] = []
  onExec = (s) => { ran.push(s) }
  fs.writeFileSync(mark(c.id, 'lock'), String(process.pid)) // another program has its number now
  onExec = (s) => { ran.push(s); if (s === 'list') throw new Error('cut') }
  await Promise.all([1, 2].map(() => envTick(deps(), Date.now() + LATER)))
  expect(ran).toEqual(['destroy', 'list'])
  expect([fs.existsSync(mark(c.id, 'stop')), left()]).toEqual([true, []])
  fs.writeFileSync(mark(c.id, 'lock'), '') // a power cut
  await later()
  expect(ran).toEqual(['destroy', 'list', 'destroy', 'list'])
  fs.writeFileSync(mark(c.id, 'lock'), '4194999') // no such process
  onExec = () => {}
  await later()
  expect([(await last()).state, marks()]).toEqual(['gone', []])
})

it('says gone only from the computer that made it', async () => {
  const c = await made()
  fs.renameSync(mark(c.id), path.join(dir, 'kept')) // another computer under the same name
  await later()
  expect(await last()).toMatchObject({ state: 'destroying', stuck: expect.stringContaining('not the computer that made it') })
  fs.renameSync(path.join(dir, 'kept'), mark(c.id))
  const host = fs.readFileSync(mark(c.id, 'host'), 'utf8')
  fs.writeFileSync(mark(c.id, 'host'), 'id other\n') // its files copied to another one
  await later()
  expect([(await last()).stuck, left()]).toEqual([expect.stringContaining('not the computer that made it'), [c.id]])
  fs.writeFileSync(mark(c.id, 'host'), host)
  await later()
  expect([(await last()).state, left()]).toEqual(['gone', []])
})

it.each([
  ['cut at the limit', 'head -c 65535 /dev/zero | tr "\\0" " "; echo; echo; ls "$HOME/envs"', 'printed more than 64 KB'],
  ['not ids', 'echo "cannot reach the engine"', 'something else than ids'],
])('a list %s is no proof', async (_n, list, why) => {
  const c = await made({ list: `if [ -e "$HOME/bad" ]; then ${list}; else ls "$HOME/envs"; fi`, destroy: 'exit 0' })
  fs.writeFileSync(path.join(dir, 'bad'), '')
  await later()
  expect(await last()).toMatchObject({ state: 'destroying', stuck: expect.stringContaining(why), byHand: expect.stringContaining(`${c.id}/run ${c.id} `) })
})

it('keeps the install id it began with, and the command by hand removes it', async () => {
  const c = await made({ create: 'touch "$HOME/envs/$WHERDR_ENV_ID"; echo "$WHERDR_INSTALL_ID" >"$HOME/install"; echo \'{"via":"x","limits":[]}\'', list: '[ "$WHERDR_INSTALL_ID" = "$(cat "$HOME/install" 2>/dev/null)" ] || exit 0; ls "$HOME/envs"', destroy: '[ "$WHERDR_INSTALL_ID" = "$(cat "$HOME/install")" ] || exit 0; rm -f "$HOME/envs/$WHERDR_ENV_ID"' })
  fs.writeFileSync(store.files.pm, '{"v":1,"enabled":true}')
  const { byHand } = await last()
  await envTick(deps(), 1) // not due yet
  expect(left()).toEqual([c.id])
  onExec = (s) => { if (s === 'destroy') execFileSync('sh', ['-c', byHand!], { env: { PATH: process.env.PATH, HOME: dir, CI_JOB_JWT: 'leak', KUBE_CONFIG_DATA: 'leak' } }) }
  await later()
  expect([(await last()).state, left()]).toEqual(['gone', []])
})

it('an id that is there before create is never removed; unknown ones count, and new ones are said', async () => {
  const hash = await approve({ create: `touch "$HOME/envs/extra"; ${SCRIPTS.create}` }), ran: string[] = []
  onExec = (s) => { if (s === 'list' && !ran.includes(s)) fs.writeFileSync(path.join(dir, 'envs', fs.readdirSync(store.files.envs)[0]!.slice(0, 8)), ''); if (['list', 'create', 'destroy'].includes(s)) ran.push(s) }
  await check(hash)
  const c = await settled()
  expect([c.state, c.error, left()]).toEqual(['gone', expect.stringContaining('before create'), [c.id]])
  expect(ran).toEqual(['list'])
  fs.rmSync(path.join(dir, 'envs', c.id))
  onExec = () => {}
  await check(hash)
  expect(await settled()).toMatchObject({ state: 'gone', strays: ['extra'], error: expect.stringContaining('not there before: extra') })
  fs.writeFileSync(path.join(dir, 'envs/two'), '')
  await check(hash)
  expect((await settled()).error).toContain('unknown to this wherdr: extra on host, two on host')
  expect(left()).toEqual(['extra', 'two'])
})

it('a pass that read the records before the check ended leaves its result alone', async () => {
  const hash = await approve({ list: 'sleep .2; ls "$HOME/envs"' }), real = store.envs
  await check(hash)
  const stale = await real()
  await settled()
  await vi.waitFor(() => expect(marks()).toEqual([]))
  const ran: string[] = []
  onExec = (s) => { ran.push(s) }
  let n = 0
  await envTick({ ...deps(), store: { ...store, envs: async () => (n++ ? real() : stale) } })
  expect([ran, (await last()).error]).toEqual([[], undefined])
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

it('counts what any check found, over projects and computers, until the same list there lacks it', async () => {
  const hash = await approve(), other = await approve({ list: 'mkdir -p "$HOME/b"; ls "$HOME/b"' }, undefined, 'two')
  for (const f of ['x', 'y']) fs.writeFileSync(path.join(dir, 'envs', f), '')
  await check(hash)
  expect(await settled()).toMatchObject({ state: 'gone', strays: ['x', 'y'] })
  const of = async (name: string) => (await envChecks(store, 'WEB')).find(c => c.recipe === name)!
  const second = async () => { await check(other, { name: 'two', on: 'm:aa' }); return vi.waitFor(async () => { const c = await of('two'); expect(c.state).toBe('gone'); return c }, 5000) }
  expect((await second()).error).toContain('unknown to this wherdr: x on host, y on host')
  for (const f of ['x', 'y']) fs.rmSync(path.join(dir, 'envs', f)) // gone, not proven yet
  expect((await second()).error).toContain('x on host')
  await check(hash)
  await vi.waitFor(async () => expect(await of('box')).toMatchObject({ state: 'gone', strays: [] }), 5000)
  expect((await of('box')).error).toBeUndefined()
  expect((await second()).error ?? '').not.toContain('unknown')
}, 15_000)

it('an id is known only on the computer and for the install of its record', async () => {
  const laptop = path.join(dir, 'laptop'), two = await approve({}, undefined, 'two')
  fs.mkdirSync(path.join(laptop, 'envs'), { recursive: true })
  await check(await approve({ destroy: 'exit 1' }))
  const { id } = await settled()
  const second = async (on: string) => { await check(two, { name: 'two', on }); return vi.waitFor(async () => { const c = (await envChecks(store, 'WEB')).find(c => c.recipe === 'two')!; expect(c.state).toBe('gone'); return c }, 5000) }
  const brief = (c: EnvCheck) => [c.strays, c.error]
  homes = { laptop }
  fs.writeFileSync(path.join(laptop, 'envs', id), '')
  expect(await second('m:aa')).toMatchObject({ strays: [id], error: expect.stringContaining(`unknown to this wherdr: ${id} on laptop`) })
  expect(fs.existsSync(path.join(laptop, 'env.create'))).toBe(false)
  fs.rmSync(path.join(laptop, 'envs', id))
  expect(brief(await second('m:aa'))).toEqual([[], undefined])
  expect(brief(await second('m:'))).toEqual([[], undefined]) // its own computer
  const box = (await store.envs()).find(r => r.id === id)!
  await store.saveEnv({ ...box, install: 'other' })
  expect(await second('m:')).toMatchObject({ strays: [id], error: expect.stringContaining(`${id} on host`) })
}, 20_000)

it('says what else a check left while its own removal fails', async () => {
  await check(await approve({ create: `touch "$HOME/envs/extra"; ${SCRIPTS.create}`, destroy: 'exit 1' }))
  expect(await settled()).toMatchObject({ state: 'destroying', strays: ['extra'], error: expect.stringContaining('not there before: extra') })
  expect((await store.envStrays()).map(s => s.ids)).toEqual([['extra']])
})

it('leaves the folder of another check alone when its id is taken there', async () => {
  const hash = await approve()
  onExec = (_s, id) => { if (id && !fs.existsSync(mark(id))) { fs.mkdirSync(mark(id), { recursive: true }); fs.writeFileSync(mark(id, 'host'), 'another x'); fs.writeFileSync(mark(id, 'lock'), '1') } }
  await check(hash)
  const c = await settled()
  await new Promise(r => setTimeout(r, 300))
  expect([c.state, c.error, fs.readdirSync(mark(c.id)).sort(), left()]).toEqual(['gone', expect.stringContaining('list could not be run'), ['host', 'lock'], []])
})

it('the command by hand waits its turn, and gives the recipe no variable of the shell', async () => {
  const c = await made({ destroy: `${HOLD} ${SCRIPTS.destroy}; echo x >>"$HOME/ran"` })
  onExec = () => {}
  const tick = envTick(deps(), Date.now() + LATER)
  await wait('started')
  const hand = () => execFileSync('sh', ['-c', (c.byHand)!], { env: { PATH: process.env.PATH, HOME: dir, CI_JOB_JWT: 'leak', KUBE_CONFIG_DATA: 'leak' } }).toString()
  const old = new Date(Date.now() - LATER)
  fs.utimesSync(mark(c.id, 'lock'), old, old) // however long it takes
  expect(hand()).toBe('busy\n')
  fs.writeFileSync(path.join(dir, 'go'), '')
  await tick
  expect([(await last()).state, fs.readFileSync(path.join(dir, 'ran'), 'utf8')]).toEqual(['gone', 'x\n'])
  const d = await made()
  c.byHand = d.byHand
  expect(hand()).toMatch(/^ran 0 /)
  expect([left(), fs.readFileSync(path.join(dir, 'env.destroy'), 'utf8')]).toEqual([[], expect.not.stringContaining('=leak')])
}, 15_000)
