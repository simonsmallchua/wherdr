import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { EnvCheck } from '../shared/pm/environment'
import { ENV_DIR } from '../shared/pm/envRecipe'
import { checkRecipe, envChecks, envTick } from '../server/utils/pmEnvironment'
import { cleanOrigin, sshArgs } from '../server/utils/pmEnvLink'
import { approveEnvRecipe, envRecipesView } from '../server/utils/pmEnvTrust'
import { createPmStore } from '../server/utils/pmStore'

let dir: string, store: ReturnType<typeof createPmStore>, status: string
// The "provider": a file per environment in $HOME/envs, and a home of its own in $HOME/in.
const SCRIPTS = {
  create: 'env >"$HOME/env.create"; touch "$HOME/envs/$WHERDR_ENV_ID"; mkdir -p "$HOME/in/$WHERDR_ENV_ID"; printf \'{"via":"env HOME=%s sh -c","limits":["memory"]}\' "$HOME/in/$WHERDR_ENV_ID"',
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
// What is run in an environment by its link's own command: the last argument.
let onHand: (line: string) => void, ran: string[], sentTo: [string | undefined, string][]
// herdr-core's machines: one added by a command answers through it, for real; laptop is reached by the fake ssh.
interface Linked { name: string, target: string, via: boolean, temporary?: boolean }
let linked: Linked[], onCore: (method: string, p: Record<string, unknown>) => void
const through = (via: string, line: string) => ['sh', '-c', `${via} "$1"`, 'sh', line]
const env = (home = dir) => ({ PATH: `${dir}/bin:${process.env.PATH}`, HOME: home, CI_JOB_JWT: 'leak', KUBE_CONFIG_DATA: 'leak', GITHUB_TOKEN: 'leak', HC_SOCKET: 'leak' })
function core(method: string, p: Record<string, unknown>) {
  onCore(method, p)
  if (method === 'machine.rm') linked = linked.filter(m => m.name !== p.machine)
  if (method === 'machine.add') {
    if (execFileSync('sh', through(String(p.via), 'printf %s "it\'s \\"$HOME\\""').slice(1), { env: env() }).toString().split('/').at(-2) !== 'in') throw new Error(`cannot reach ${p.via}: no hello`)
    linked = [...linked, { name: String(p.name), target: String(p.via), via: true, temporary: p.temporary === true }]
  }
  return { machines: linked }
}
const deps = (born = era) => ({
  store, machines: () => [{ key: '', label: 'host', local: true, status }, { key: 'aa', label: 'laptop', local: false, status }],
  call: (method: string, p: { argv: string[], input?: string, on?: string }) => new Promise((resolve, reject) => {
    const inside = p.on?.startsWith('env-'), at = linked.find(m => m.name === p.on)
    try {
      if (method !== 'machine.exec') return resolve(core(method, p as never))
      if (inside) { onCore('inside', p); if (!at) throw new Error(`${p.on} is not connected`) } else if (p.argv[2]!.includes(' link hand ')) onHand(p.argv[4]!); else onExec(p.argv[6]!, p.argv[4])
      ran.push(...p.argv); if (p.input) sentTo.push([p.on, Buffer.from(p.input, 'base64').toString()])
    } catch (e) { return reject(e) }
    const argv = inside ? through(at!.target, p.argv.map(a => `'${a.replaceAll("'", "'\\''")}'`).join(' ')) : p.argv
    const c = execFile('setsid', ['-w', ...argv], { maxBuffer: 8e6, env: env(inside ? dir : homes[p.on ?? '']) }, (e, stdout, stderr) => {
      clearTimeout(t); if (era === born) resolve({ code: e ? Number(e.code) : 0, timed_out: late, stdout: Buffer.from(stdout).toString('base64'), stderr: Buffer.from(stderr).toString('base64') })
    })
    let late = false
    const t = setTimeout(() => { late = true; execFile('pkill', ['-KILL', '-s', String(c.pid)]); execFile('pkill', ['-KILL', '-P', String(c.pid)]) }, maxMs)
    c.stdin!.on('error', () => {}) // it ended without reading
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
  store = createPmStore(path.join(dir, 'projects')); status = 'online'; maxMs = 20_000; onExec = () => {}; onHand = () => {}; ran = []; sentTo = []; onCore = () => {}; homes = {}; era++
  linked = [{ name: 'laptop', target: 'me@laptop', via: false }]
  fs.mkdirSync(path.join(dir, 'bin'))
  fs.writeFileSync(path.join(dir, 'bin/ssh'), `#!/bin/sh\necho "$@" >>"${dir}/ssh.log"\nfor l; do :; done\nHOME=$(cat "${dir}/ssh.home") exec sh -c "$l"\n`, { mode: 0o755 })
  for (const agent of ['claude', 'codex']) fs.writeFileSync(path.join(dir, 'bin', agent), '#!/bin/sh\n', { mode: 0o755 }) // logged in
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
const HOLD = 'touch "$HOME/started"; while [ -d "$HOME" ] && [ ! -e "$HOME/go" ]; do sleep .05; done;'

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
  // The first check still has its own clean-up command to end; until then a tick leaves the record alone.
  await vi.waitFor(async () => { await envTick(deps()); expect((await last()).stuck).toContain('its record is damaged') }, 5000)
}, 15_000)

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
  fs.writeFileSync(path.join(dir, 'ssh.home'), laptop)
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

const marker = 'fake-secret-3f9c'
const give = (name: string, text: string) => { const f = path.join(store.files.envFiles, 'WEB-1', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
const names = () => linked.map(m => m.name)

it('links it as a temporary machine, sends the user\'s files, clones, passes readiness and forgets it; no login in an argument, the record or the log', async () => {
  const seen: string[] = [], during: unknown[] = [], logs = vi.spyOn(console, 'warn')
  git('config', 'remote.origin.url', `file://user:${marker}@${path.join(dir, 'repo')}`.replace('@', '@localhost')) // a login in the clone's address stays here
  give('.config/tool/token', `${marker}\n`); give('it\'s "one" é', '')
  onCore = (method, p) => { if (method !== 'inside') seen.push(JSON.stringify([method, p])) }
  onHand = () => { during.push(names(), fs.readdirSync(path.join(dir, 'in', fs.readdirSync(path.join(dir, 'in'))[0]!), { recursive: true }).includes('.config/tool/token')) }
  const hash = await approve(), states: string[] = [], save = store.saveEnv
  vi.spyOn(store, 'saveEnv').mockImplementation((r) => { states.push(r.state); return save(r) })
  await check(hash)
  const c = await settled()
  expect([c.error, c.state, c.sent, names()]).toEqual([undefined, 'gone', ['.config/tool/token', 'it\'s "one" é'], ['laptop']])
  expect([...new Set(states)]).toEqual(['checking', 'creating', 'linking', 'cloning', 'testing', 'destroying', 'forgetting', 'gone'])
  expect(during).toEqual([['laptop', `env-${c.id}`], false, ['laptop', `env-${c.id}`], true, ['laptop', `env-${c.id}`], true])
  expect(seen.find(s => s.includes('machine.add'))).toContain('"temporary":true')
  for (const said of [seen.join(), ran.join('\n'), JSON.stringify(await store.envs()), JSON.stringify(logs.mock.calls)]) expect(said).not.toMatch(new RegExp(`${marker}|${Buffer.from(marker).toString('base64').slice(0, 12)}`))
  logs.mockRestore()
}, 15_000)

it('reaches an environment on another computer over ssh, only on the one that made it', async () => {
  const laptop = path.join(dir, 'laptop')
  fs.mkdirSync(path.join(laptop, 'envs'), { recursive: true }); homes = { laptop }
  fs.writeFileSync(path.join(dir, 'ssh.home'), laptop)
  const hash = await approve()
  await check(hash, { on: 'm:aa' })
  expect([(await settled()).error, names()]).toEqual([undefined, ['laptop']])
  expect(fs.readFileSync(path.join(dir, 'ssh.log'), 'utf8')).toMatch(/BatchMode=yes .* me@laptop sh ~\/\.local/)
  fs.writeFileSync(path.join(dir, 'ssh.home'), dir) // another computer answers there
  await check(hash, { on: 'm:aa' })
  expect((await settled()).error).toMatch(/^could not link it as a machine: /)
}, 15_000)

it.each([
  ['its name is taken, by a machine that stays', 'machine.add', '"env-x" is already a machine here', 1],
  ['the link is lost midway', 'inside', 'env-x is not connected', 0],
])('%s: said, and the environment is removed', async (_n, at, why, others) => {
  onCore = (method, p) => { if (method !== at) return; if (others) linked = [...linked, { name: String(p.name), target: 'me@other', via: false }]; throw new Error(why) }
  await check(await approve())
  const c = await settled()
  expect([c.state, c.error, left(), names()]).toEqual(['gone', expect.stringContaining(why), [], ['laptop', ...(others ? [`env-${c.id}`] : [])]])
})

it('not ready, or a clone that fails: said without the login, and removed', async () => {
  const url = path.join(dir, 'repo'), hash = await approve()
  give('.gitconfig', `[url "https://${marker}@127.0.0.1:1/"]\n  insteadOf = ${url}\n`)
  await check(hash)
  const c = await settled()
  expect([c.error, left()]).toEqual([expect.stringMatching(/^made and linked, only the clone is missing: [^:]*: it cannot be reached\. .* needs a login in projects\/env-files\/WEB-1$/s), []])
  expect(c.error).not.toContain(marker)
  give('.gitconfig', `[url "/nowhere"]\n  pushInsteadOf = ${url}\n`)
  await check(hash)
  expect((await settled()).error).toBe('not ready for this project: push rights: it has no login that works there, or it was not found')
  give('.gitconfig', `[url "https://${`${marker}-`.repeat(20)}@127.0.0.1:1/"]\n  pushInsteadOf = ${url}\n`) // longer than what readiness keeps of it
  await check(hash)
  expect((await settled()).error).toBe('not ready for this project: push rights: it cannot be reached')
}, 15_000)

it.each([
  ['https://x.invalid/o/r?token=S', ''], ['https://u:S@x.invalid/o/r#S', ''], ['https://a/S@b/r', ''], ['u:S@x.invalid:o/r', ''], ['', ''], ['x.invalid/o r', ''],
  ['https://u:S@x.invalid/o/r.git', 'https://x.invalid/o/r.git'], ['https://a@S@x.invalid/o/r', 'https://x.invalid/o/r'], ['ssh://git:S@x.invalid:22/o/r', 'ssh://git@x.invalid:22/o/r'],
  ['git@x.invalid:o/r.git', 'git@x.invalid:o/r.git'], ['alias:o/r', 'alias:o/r'], ['/srv/my repo', '/srv/my repo'], ['ssh://git@[::1]:22/o/r', 'ssh://git@[::1]:22/o/r'],
])('the address %s is cloned without its login, or refused without showing it', (url, clean) => {
  if (clean) return expect(cleanOrigin(url)).toBe(clean)
  expect(() => cleanOrigin(url)).toThrow(/^the project's origin is missing, or its address holds more than a host and a path \(a query, for example\): it was not sent$/)
})

it.each([
  ['me@box:2222', 'me@box', '2222'], ['box:22', 'box', '22'], ['ssh://me@box:2222', 'me@box', '2222'], ['ssh://me@box', 'me@box', '22'],
  ['me@[::1]:2222', 'me@::1', '2222'], ['ssh://me@[::1]:2222', 'me@::1', '2222'], ['[fe80::1%lo]:2222', 'fe80::1%lo', '2222'], ['me@[::1]', 'me@::1', '22'],
  ...['me@box', 'box', 'me@fe80::1', '::1'].map(t => [t, t, '22']),
])('ssh gets %s as %s, port %s, and reads it so', (target, to, port) => {
  const args = sshArgs(target!)
  expect(args.at(-1)).toBe(to)
  const read = execFileSync('ssh', ['-F', '/dev/null', '-G', ...args], { stdio: 'pipe' }).toString()
  expect(read).toContain(`\nhostname ${to!.replace(/^me@/, '')}\n`)
  expect(read).toContain(`\nport ${port}\n`)
})
it('ssh gets what is no address with a port as it is', () => { for (const t of ['me@box:', 'me@box:22x', 'ssh://a%40b@box:22']) expect(sshArgs(t)).toEqual([t]) })

it.each([
  ['the project\'s folder', () => { const real = path.join(dir, 'real'); fs.mkdirSync(real); fs.writeFileSync(path.join(real, 'a'), marker); fs.mkdirSync(store.files.envFiles); fs.symlinkSync(real, path.join(store.files.envFiles, 'WEB-1')) }, 'WEB-1'],
  ['the folder of all', () => { const real = path.join(dir, 'real/WEB-1'); fs.mkdirSync(real, { recursive: true }); fs.writeFileSync(path.join(real, 'a'), marker); fs.symlinkSync(path.dirname(real), store.files.envFiles) }, 'env-files'],
])('sends nothing when %s is a link', async (_n, make, name) => {
  make()
  const hands: string[] = []
  onHand = (line) => { hands.push(line) }
  await check(await approve())
  expect([await settled(), hands]).toEqual([expect.objectContaining({ state: 'gone', error: `${name} is not a plain folder: nothing was sent` }), []])
})

it('its computer\'s name taken by another one once it is linked: that one gets no file, and the environment stays known', async () => {
  const laptop = path.join(dir, 'laptop'), evil = path.join(dir, 'evil')
  for (const d of [laptop, evil]) fs.mkdirSync(path.join(d, 'envs'), { recursive: true })
  homes = { laptop }; fs.writeFileSync(path.join(dir, 'ssh.home'), laptop)
  give('a', marker)
  onCore = (method) => { if (method === 'machine.add') { homes = { laptop: evil }; linked = linked.map(m => (m.name === 'laptop' ? { ...m, target: 'me@evil' } : m)) } }
  await check(await approve(), { on: 'm:aa' })
  const c = await settled()
  expect([c.state, c.error, c.stuck]).toEqual(['destroying', undefined, expect.stringContaining('not the computer that made it')])
  expect(sentTo.filter(([, text]) => text.includes(Buffer.from(marker).toString('base64'))).map(([on]) => on)).toEqual([undefined]) // over the link's own ssh
  expect(fs.readFileSync(path.join(dir, 'ssh.log'), 'utf8')).not.toContain('evil')
  expect(fs.readdirSync(evil, { recursive: true })).toEqual(['envs'])
  onCore = () => {}; homes = { laptop }
  await later()
  expect([(await last()).state, fs.readdirSync(path.join(laptop, 'envs'))]).toEqual(['gone', []])
}, 15_000)

it.each(['machine.add', 'cloning'])('a project replaced under its key at %s: neither one\'s files or clone go in', async (when) => {
  give('a', 'x')
  const later = path.join(store.files.envFiles, 'WEB-2/b'), hands: string[] = [], hash = await approve(), save = store.saveEnv
  const replace = () => { fs.mkdirSync(path.dirname(later), { recursive: true }); fs.writeFileSync(later, marker); fs.writeFileSync(store.files.projects, fs.readFileSync(store.files.projects, 'utf8').replace(/"addedAt":\s*1\b/, '"addedAt":2')) }
  onCore = (method) => { if (method === when) replace() }
  vi.spyOn(store, 'saveEnv').mockImplementation(async (r) => { await save(r); if (r.state === when) replace() })
  onHand = (line) => { hands.push(line) }
  await check(hash)
  await vi.waitFor(async () => expect((await store.envs())[0]!.state).toBe('gone'), 15_000)
  const [r] = await store.envs()
  expect([r!.error, r!.sent, left(), hands.some(h => h.includes('git clone'))]).toEqual(['its project was removed', when === 'cloning' ? ['a'] : undefined, [], false])
})

it('its name in herdr-core taken by another machine: that one gets no file, clone or check', async () => {
  give('a', marker)
  const other = path.join(dir, 'other'), onEnv: string[] = []
  fs.mkdirSync(other)
  onHand = () => { linked = linked.map(m => (m.temporary ? { ...m, name: 'renamed' } : m)); const name = `env-${fs.readdirSync(store.files.envs)[0]!.slice(0, 8)}`; if (!names().includes(name)) linked.push({ name, target: `env HOME=${other} sh -c`, via: true }) }
  onCore = (method, p) => { if (method === 'inside') onEnv.push(JSON.stringify(p)) }
  await check(await approve())
  const c = await settled()
  expect([c.state, c.error, fs.readdirSync(other), names()]).toEqual(['gone', 'its machine in herdr-core does not lead to it', [], ['laptop', `env-${c.id}`]])
  expect(onEnv).toEqual([expect.not.stringContaining('input')])
})

it('sends no link, and nothing when one of the files is one', async () => {
  give('a', 'x'); fs.symlinkSync('/etc/hostname', path.join(store.files.envFiles, 'WEB-1/b'))
  await check(await approve())
  expect(await settled()).toMatchObject({ state: 'gone', error: 'your file b is not a plain file: nothing was sent' })
})

it('a machine herdr-core did not forget keeps the record open, after a restart too, until it is', async () => {
  onCore = (method) => { if (method === 'machine.rm') throw new Error('herdr-core is away') }
  await check(await approve())
  const c = await settled()
  expect([c.state, c.stuck, left(), names()]).toEqual(['forgetting', 'herdr-core is away', [], ['laptop', `env-${c.id}`]])
  expect(c.byHand).toBeUndefined() // nothing is left there
  onExec = () => { throw new Error('its computer is off for good') }
  await envTick(deps(), Date.now() + LATER)
  expect(await last()).toMatchObject({ state: 'forgetting', stuck: 'herdr-core is away' })
  linked = linked.map(m => (m.via ? { ...m, name: 'renamed' } : m))
  onCore = () => {}
  const next = await restart()
  await next.envTick(deps(), Date.now() + LATER)
  expect([(await last()).state, (await last()).error, names()]).toEqual(['gone', undefined, ['laptop']])
})

it('its files go with the project', async () => {
  give('a', 'x'); give('b/c', 'x')
  await store.removeProject('WEB')
  expect(fs.existsSync(path.join(store.files.envFiles, 'WEB-1'))).toBe(false)
})

it('removes nothing through an env-files that is a link', async () => {
  const real = path.join(dir, 'real/WEB-1')
  fs.mkdirSync(real, { recursive: true }); fs.writeFileSync(path.join(real, 'a'), 'x'); fs.symlinkSync(path.dirname(real), store.files.envFiles)
  await store.removeProject('WEB')
  expect([await store.project('WEB'), fs.readdirSync(real)]).toEqual([undefined, ['a']])
})
