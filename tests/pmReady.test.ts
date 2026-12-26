import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { READY_SCRIPT, readyCut, readyOf, readyRefusal, sameRepo } from '../shared/pm/ready'
import { envRefusal, ensureReady, readiness } from '../server/utils/pmReady'
import { readyRows } from './helpers/readyRows'
import type { PmLaunchDeps } from '../server/utils/pmLaunch'
import type { Project } from '../shared/pm/project'
import type { Task } from '../shared/pm/run'
import type { Template } from '../shared/pm/workflow'

vi.mock('../server/utils/settings', () => ({ namedAgents: async () => [] }))

const ORIGIN = 'https://github.com/owner/project.git'
const READY = `clone ok git@github.com:owner/project.git
fetch ok
push ok
node ok v22.3.0 want=>=20
npm ok 10.8.0
deps warn not installed in the clone: each task runs npm ci
agent:claude ok {"loggedIn": true}
pm ok
disk ok 20971520
not a check line`

describe('readyOf', () => {
  it('reads a ready machine: a warning does not refuse, unknown lines are skipped', () => {
    const r = readyOf(READY, ORIGIN, 1)
    expect(r.items.map(i => i.id)).toEqual(['clone', 'fetch', 'push', 'node', 'npm', 'deps', 'agent:claude', 'pm', 'disk'])
    expect(r.items.find(i => i.id === 'disk')!.detail).toBe('20.0 GB free')
    expect(r.items.find(i => i.id === 'deps')).toMatchObject({ ok: true, warn: true })
    expect(readyRefusal(r)).toBeUndefined()
  })

  it('names every failed check: another repo, an old node, a logged-out agent, a full disk', () => {
    const out = `clone ok https://github.com/someone/else
push fail fatal: Authentication failed
node ok v18.19.0 want=22
agent:codex fail Not logged in
agent:claude fail claude is not installed
disk ok 1048576`
    expect(readyRefusal(readyOf(out, ORIGIN))).toBe([
      `clone: its origin is https://github.com/someone/else, not the project's ${ORIGIN}`,
      'push rights: fatal: Authentication failed',
      'node: v18.19.0, the project wants 22',
      'codex login: not logged in',
      'claude login: claude is not installed',
      'disk space: 1.0 GB free, 5 GB needed',
    ].join('; '))
  })

  it('names a missing browser relay as a machine problem', () => {
    const r = readyOf('clone ok https://github.com/owner/project\nrelay fail the omp browser relay\'s native host is not registered in Chrome', ORIGIN)
    expect(readyRefusal(r)).toBe('browser relay: the omp browser relay\'s native host is not registered in Chrome')
  })

  it('refuses when the script printed nothing, or the disk could not be read', () => {
    expect(readyRefusal(readyOf('', ORIGIN))).toBe('the check could not run')
    expect(readyRefusal(readyOf('disk ok ', ORIGIN))).toBe('disk space: free space unknown')
  })
})

it('no row passes on a verdict that only starts like one, or on one the script never gives it', () => {
  for (const id of ['clone', 'fetch', 'push', 'gh', 'node', 'npm', 'deps', 'relay', 'agent:claude', 'pm', 'disk', 'reach', 'browsers']) {
    const detail = id === 'clone' ? ORIGIN : id === 'disk' ? '20971520' : 'v22.3.0'
    const read = (verdict: string) => { const out = `${id} ${verdict} ${detail}`; return [readyCut({ code: 0, out: `${out}\nend` }, [id]), readyRefusal(readyOf(out, ORIGIN))] }
    expect([id, read('ok')]).toEqual([id, [undefined, undefined]])
    for (const v of ['okfail', 'ok:', 'warning', 'failed']) expect([id, v, read(v)[0]]).toEqual([id, v, 'an answer that cannot be read'])
    for (const v of id === 'deps' ? ['fail'] : ['fail', 'warn']) expect([id, v, read(v)[1]]).toEqual([id, v, expect.any(String)])
  }
})

describe('READY_SCRIPT', () => {
  it('reads node and npm inside the clone, where a per-directory version manager picks the pinned version', () => {
    const root = mkdtempSync(join(tmpdir(), 'ready-'))
    try {
      const clone = join(root, 'clone'), bin = join(root, 'bin')
      mkdirSync(clone); mkdirSync(bin)
      writeFileSync(join(clone, 'package.json'), '{}')
      writeFileSync(join(clone, '.nvmrc'), '22')
      // Stand-ins for mise/nvm/asdf shims: the pinned version inside the clone, the global default elsewhere.
      for (const [name, inside, outside] of [['node', 'v22.23.0', 'v26.1.0'], ['npm', '10.9.0', '11.6.0']]) {
        writeFileSync(join(bin, name), `#!/bin/sh\ncase $PWD in "$CLONE"*) echo ${inside};; *) echo ${outside};; esac\n`)
        chmodSync(join(bin, name), 0o755)
      }
      const out = execFileSync('sh', ['-c', READY_SCRIPT, 'sh', clone, '', '', '0', '0', '0'], {
        cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root, CLONE: clone, GIT_CEILING_DIRECTORIES: root },
      })
      expect(out).toContain('node ok v22.23.0 want=22\n')
      expect(out).toContain('npm ok 10.9.0\n')
      expect(readyCut({ code: 0, out }, ['fetch', 'push', 'pm', 'disk'])).toBeUndefined()
      expect(readyRefusal(readyOf(out, ''))).not.toContain('node:')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})

it('READY_SCRIPT keeps a failure with control characters in it one readable row', () => {
  const bin = mkdtempSync(join(tmpdir(), 'ready-'))
  try {
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\nprintf "one\\rtwo\\033[0m"; exit 1\n', { mode: 0o755 })
    const out = execFileSync('sh', ['-c', READY_SCRIPT, 'sh', bin, '', '', '0', '0', '0', 'claude'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: bin, GIT_CEILING_DIRECTORIES: tmpdir() } })
    expect(out).toContain('agent:claude fail one two [0m\n')
    expect(readyCut({ code: 0, out }, ['clone', 'fetch', 'push', 'agent:claude', 'pm', 'disk'])).toBeUndefined()
    expect(readyRefusal(readyOf(out, undefined))).toContain('claude login: not logged in')
  } finally { rmSync(bin, { recursive: true, force: true }) }
})

describe('sameRepo', () => {
  it('matches https, ssh and scp-like forms of one repository', () => {
    for (const u of ['git@github.com:Owner/project', 'ssh://git@github.com/owner/project.git', 'https://user@github.com/owner/project/'])
      expect(sameRepo(u, ORIGIN)).toBe(true)
    expect(sameRepo('https://github.com/owner/other', ORIGIN)).toBe(false)
    expect(sameRepo('', '')).toBe(false)
  })
})

describe('ensureReady', () => {
  const template = { id: 't', prefs: { agent: 'claude', model: 'sonnet' }, taskTypes: { work: { steps: [{ id: 'work', holder: 'worker', ends: 'report' }] } } } as unknown as Template
  const project = { key: 'PRJ', name: 'Project', machine: '', path: '/work/project' } as Project
  const plain = { type: 'work' } as Task
  const relay = { type: 'work', prefs: { browser: 'relay' } } as Task

  // A machine whose relay is not registered: the script's relay argument decides what it prints.
  function setup(result: object = { code: 0 }, answer = readyRows) {
    const checks: string[] = []
    const call = async (_: string, p: { argv: string[] }) => {
      const isReady = p.argv[2]!.includes('relay=$6')
      if (isReady) checks.push(p.argv[9]!)
      const lines = isReady ? answer(p.argv, `clone ok ${ORIGIN}\n${p.argv[9] === '1' ? 'relay fail not registered' : ''}`) : ORIGIN
      return { ...(isReady ? result : { code: 0 }), stdout: Buffer.from(lines).toString('base64') }
    }
    const deps = { call, machines: () => [{ key: '', label: 'Home', local: true, status: 'online' }, { key: 'm', label: 'M', local: true, status: 'online' }] } as unknown as PmLaunchDeps
    return { deps, checks }
  }

  it('checks the relay for a relay task although a task without it passed on the machine a moment ago', async () => {
    const { deps, checks } = setup()
    await ensureReady(deps, project, template, plain, 'm', '/work/project')
    await expect(ensureReady(deps, project, template, relay, 'm', '/work/project')).rejects.toThrow('browser relay: not registered')
    expect(checks).toEqual(['0', '1'])
    expect(await readiness(deps, project, template, plain, 'm')).toBe('')
    expect(await readiness(deps, project, template, relay, 'm')).toBe('browser relay: not registered')
    expect(checks).toEqual(['0', '1'])
  })

  it.each([
    ['too long', { code: null, timed_out: true }, (_: string, all: string) => all, 'it took too long'],
    ['killed', { code: 137 }, (given: string) => given, 'exit 137'],
    ['ended early', { code: 0 }, (given: string) => given, 'no full answer'],
    ['with its first row and its end only', { code: 0 }, (given: string) => `${given}\nend`, 'no answer for git fetch, push rights, claude login, wherdr folders, disk space'],
    ['without the agent\'s row', { code: 0 }, (_: string, all: string) => all.replace(/agent.*\n/, ''), 'no answer for claude login'],
    ['with a row cut by a control character', { code: 0 }, (_: string, all: string) => all.replace('agent:claude ok', 'agent:claude fail not\rlogged in'), 'an answer that cannot be read'],
    ['with a verdict that is no whole word', { code: 0 }, (_: string, all: string) => all.replace('agent:claude ok', 'agent:claude okfail'), 'an answer that cannot be read'],
  ])('a check %s, where every row read passes, is not ready', async (name, result, answer, why) => {
    const { deps } = setup(result, (argv, given) => answer(given.trim(), readyRows(argv, given))), p = { ...project, key: name }
    await expect(ensureReady(deps, p, template, plain, 'm', '/work/project')).rejects.toThrow(`the check is not complete (${why})`)
  })

  it('an environment\'s refusal holds no text of what ran there', async () => {
    const secret = 'fake-secret-3f9c', said = (rows: string) => envRefusal(async (_s, args) => ({ code: 0, out: readyRows(['', '', '', '', ...args], rows), err: '' }), project, template, '/root/repo')
    for (const text of [`helper for ${secret} not installed`, `claude is not installed ${secret}`, secret]) expect(await said(`clone ok x\nagent:claude fail ${text}`)).toBe('claude login: not logged in')
    expect(await said('agent:claude fail claude is not installed')).toBe('claude login: claude is not installed')
    expect(await said(`push fail ${secret}\npm fail ${secret}\ndisk ok ${secret}`)).not.toContain(secret)
    expect(await said('')).toBeUndefined()
  })
})
