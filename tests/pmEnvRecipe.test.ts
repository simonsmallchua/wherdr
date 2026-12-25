import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ENV_DIR, MAX_ENV_FILE } from '../shared/pm/envRecipe'
import type { Template } from '../shared/pm/workflow'
import { envRecipes } from '../server/utils/pmEnvRecipe'

const EXAMPLE = path.resolve(__dirname, '../docs/examples/environments/docker')
let dir: string, repo: string, clone: string

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=user@example.com', '-c', 'commit.gpgsign=false', ...a], { stdio: 'pipe' }).toString().trim()
const at = (name: string, file: string) => path.join(repo, ENV_DIR, name, file)
const put = (name: string, file: string, text: string, mode = 0o644) => {
  fs.mkdirSync(path.dirname(at(name, file)), { recursive: true })
  fs.writeFileSync(at(name, file), text)
  fs.chmodSync(at(name, file), mode)
}
const link = (name: string, file: string, target: string) => fs.symlinkSync(target, at(name, file))
const recipe = (name: string, settings = '{"version":1}') => {
  put(name, 'recipe.json', settings)
  for (const s of ['create', 'destroy', 'list']) put(name, s, '#!/bin/sh\n', 0o755)
}
const push = (branch = 'main') => { git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'x'); git(repo, 'push', '-q', 'origin', branch) }

// machine.exec run here, as the wherdr host's core would.
const deps = {
  machines: () => [{ key: '', label: 'host', local: true }],
  call: (_m: string, p: { argv: string[] }) => new Promise((resolve) => {
    execFile(p.argv[0]!, p.argv.slice(1), (e, stdout, stderr) => resolve({ code: e ? Number(e.code) : 0, stdout: Buffer.from(stdout).toString('base64'), stderr: Buffer.from(stderr).toString('base64') }))
  }),
} as unknown as Parameters<typeof envRecipes>[0]
const read = (p: { base?: string, git?: false, path?: string } = {}, t: Template | null = null) => envRecipes(deps, { machine: '', path: clone, ...p }, t)
const errorsOf = async (name: string) => (await read()).recipes.find(r => r.name === name)!.errors.map(e => `${e.path}: ${e.message}`)

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-recipe-'))
  repo = path.join(dir, 'author'); clone = path.join(dir, 'clone')
  const origin = path.join(dir, 'origin.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  git(repo, 'remote', 'add', 'origin', origin)
  fs.writeFileSync(path.join(repo, 'README.md'), 'demo')
  push()
  execFileSync('git', ['clone', '-q', origin, clone], { stdio: 'pipe' })
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('environment recipes', () => {
  it('no recipe: an empty list, with the commit read', async () => {
    expect(await read()).toEqual({ base: 'main', commit: git(repo, 'rev-parse', 'HEAD'), recipes: [] })
  })

  it('reads the Docker example as valid', async () => {
    fs.cpSync(EXAMPLE, path.join(repo, ENV_DIR, 'docker'), { recursive: true })
    push()
    const { recipes } = await read()
    expect(recipes).toMatchObject([{ name: 'docker', description: 'A Docker container per task', env: ['DOCKER_HOST'], errors: [] }])
    expect(recipes[0]!.files.map(f => f.path)).toEqual(['Dockerfile', 'create', 'destroy', 'list', 'recipe.json'])
  })

  it('reads the base branch on origin, never a task branch, a local commit or the working files', async () => {
    recipe('docker', '{"version":1,"description":"base"}')
    push()
    git(repo, 'switch', '-qc', 'task/X-1')
    put('docker', 'recipe.json', '{"version":1,"description":"task"}')
    recipe('other')
    push('task/X-1')
    git(clone, 'fetch', '-q'); git(clone, 'switch', '-q', 'task/X-1')
    git(clone, 'branch', '-f', 'main', 'origin/task/X-1')
    fs.writeFileSync(path.join(clone, ENV_DIR, 'docker/recipe.json'), 'broken')
    const seen = (await read()).recipes
    expect(seen.map(r => [r.name, r.description, r.errors])).toEqual([['docker', 'base', []]])
    // Merged, it counts, though the clone never fetched it.
    git(repo, 'switch', '-q', 'main'); git(repo, 'merge', '-q', 'task/X-1'); git(repo, 'push', '-q', 'origin', 'main')
    expect((await read()).recipes.map(r => [r.name, r.description])).toEqual([['docker', 'task'], ['other', undefined]])
  })

  it('takes the project\'s base, else its workflow\'s, else origin\'s default branch', async () => {
    git(repo, 'switch', '-qc', 'staging'); recipe('docker'); push('staging')
    const t = { taskTypes: { simple: { steps: [{ id: 'pr', action: { kind: 'github.pr', base: 'staging' } }] } } } as unknown as Template
    expect((await read()).base).toBe('main')
    expect(await read({}, t)).toMatchObject({ base: 'staging', recipes: [{ name: 'docker' }] })
    expect((await read({ base: 'main' }, t)).base).toBe('main')
  })

  it('says what is wrong in recipe.json', async () => {
    recipe('bad-json', '{"version":1,')
    recipe('list-json', '[]')
    recipe('fields', '{"version":2,"description":5,"env":["A=b"],"scripts":{}}')
    recipe('reserved', '{"version":1,"env":["WHERDR_TOKEN"]}')
    push()
    expect(await errorsOf('bad-json')).toEqual(['recipe.json: not valid JSON'])
    expect(await errorsOf('list-json')).toEqual(['recipe.json: a JSON object'])
    expect((await errorsOf('fields')).map(e => e.split(': ')[1])).toEqual(['version', 'scripts', 'description', 'env'])
    expect((await errorsOf('reserved'))[0]).toContain('none starting with WHERDR_')
  })

  it('refuses a missing or non-executable script, and suspend without resume', async () => {
    recipe('docker'); recipe('empty')
    fs.rmSync(at('docker', 'list'))
    fs.chmodSync(at('docker', 'create'), 0o644)
    put('docker', 'suspend', '#!/bin/sh\n', 0o755)
    fs.rmSync(at('empty', 'recipe.json'))
    push()
    expect(await errorsOf('docker')).toEqual([`create: not executable: git update-index --chmod=+x ${ENV_DIR}/docker/create`, 'list: missing', 'resume: missing'])
    expect(await errorsOf('empty')).toEqual(['recipe.json: missing'])
  })

  it('takes a link to a file of the folder only', async () => {
    recipe('docker')
    put('docker', 'lib/run', '#!/bin/sh\n', 0o755)
    fs.rmSync(at('docker', 'list')); link('docker', 'list', 'lib/run')
    link('docker', 'lib/up', '../create')
    push()
    expect(await errorsOf('docker')).toEqual([])
    link('docker', 'out', '../../../README.md')
    link('docker', 'abs', '/etc/hosts')
    link('docker', 'gone', 'nothing')
    link('docker', 'chain', 'list')
    link('docker', 'lib/top', '..') // on the way: lib/top/../x is outside
    link('docker', 'through', 'lib/top/../run')
    fs.symlinkSync('docker', path.join(repo, ENV_DIR, 'alias'))
    push()
    const refused = (await errorsOf('docker')).map(e => e.split(': '))
    expect(refused.map(e => e[0]).sort()).toEqual(['abs', 'chain', 'gone', 'lib/top', 'out', 'through'])
    expect(await errorsOf('alias')).toEqual(['alias: must be a folder, not a link or a submodule'])
  })

  it('refuses a file too large, too many files and odd names', async () => {
    recipe('big'); recipe('many'); recipe('odd'); recipe('Upper')
    put('big', 'at-limit', 'x'.repeat(MAX_ENV_FILE))
    put('big', 'data', 'x'.repeat(MAX_ENV_FILE + 1))
    for (let i = 0; i < 50; i++) put('many', `f${i}`, '')
    put('odd', 'two words', ''); put('odd', 'é', '')
    push()
    expect(await errorsOf('big')).toEqual(['data: larger than 64 KB'])
    expect(await errorsOf('many')).toContain('many: more than 50 files')
    expect((await errorsOf('odd')).length).toBe(2)
    expect((await errorsOf('Upper'))[0]).toContain('a recipe\'s name')
  })

  it('runs no hook of the working files when the base moved', async () => {
    const ran = path.join(dir, 'ran')
    git(repo, 'switch', '-qc', 'task/X-1')
    fs.mkdirSync(path.join(repo, 'hooks'))
    fs.writeFileSync(path.join(repo, 'hooks/reference-transaction'), `#!/bin/sh\necho x >>"${ran}"\n`, { mode: 0o755 })
    push('task/X-1')
    git(clone, 'fetch', '-q'); git(clone, 'switch', '-q', 'task/X-1')
    git(clone, 'config', 'core.hooksPath', 'hooks')
    git(clone, 'update-ref', 'refs/heads/probe', 'HEAD')
    expect(fs.existsSync(ran)).toBe(true) // the hook works here
    fs.rmSync(ran)
    git(repo, 'switch', '-q', 'main'); recipe('docker'); push()
    expect(await read()).toMatchObject({ commit: git(repo, 'rev-parse', 'main'), recipes: [{ name: 'docker' }] })
    expect(fs.existsSync(ran)).toBe(false)
  })

  it('reads origin\'s objects, not their local replacements', async () => {
    recipe('docker', '{"version":1,"description":"base"}'); push()
    git(repo, 'switch', '-qc', 'task/X-1')
    put('docker', 'recipe.json', '{"version":1,"description":"task"}'); recipe('other'); push('task/X-1')
    git(clone, 'fetch', '-q')
    const seen = async () => (await read()).recipes.map(r => [r.name, r.description])
    git(clone, 'replace', 'origin/main', 'origin/task/X-1')
    expect(await seen()).toEqual([['docker', 'base']])
    git(clone, 'replace', '-d', git(clone, 'rev-parse', 'origin/main'))
    const file = `${ENV_DIR}/docker/recipe.json`
    git(clone, 'replace', `origin/main:${file}`, `origin/task/X-1:${file}`)
    expect(await seen()).toEqual([['docker', 'base']])
  })

  it('runs no program the clone\'s config names, a tracked file it includes too', async () => {
    recipe('docker'); push(); git(clone, 'pull', '-q')
    const ran = path.join(dir, 'ran'), spy = path.join(dir, 'spy')
    fs.writeFileSync(spy, `#!/bin/sh\necho "$0 $*" >>"${ran}"\nexit 1\n`, { mode: 0o755 })
    fs.writeFileSync(path.join(clone, 'team.gitconfig'), `[core]\n\tfsmonitor = ${spy}\n\tsshCommand = ${spy}\n[credential]\n\thelper = ${spy}\n[remote "origin"]\n\tuploadpack = ${spy}\n[protocol "ext"]\n\tallow = always\n`)
    git(clone, 'config', 'include.path', '../team.gitconfig')
    expect((await read()).recipes).toMatchObject([{ name: 'docker', errors: [] }])
    for (const url of ['ssh://user@host.invalid/x.git', `ext::${spy} x`]) {
      git(clone, 'config', 'remote.origin.url', url)
      await expect(read()).rejects.toThrow('Could not fetch the base branch from origin')
    }
    expect(fs.existsSync(ran) && fs.readFileSync(ran, 'utf8')).toBe(false)
  })

  it('refuses an origin address that starts with a dash, never read as an option', async () => {
    const ran = path.join(dir, 'ran'), spy = path.join(dir, 'spy')
    fs.writeFileSync(spy, `#!/bin/sh\necho x >>"${ran}"\nexit 1\n`, { mode: 0o755 })
    for (const url of [`--upload-pack=${spy}`, '--unset', '-h', `ssh://-oProxyCommand=${spy}/x`]) {
      git(clone, 'config', '--replace-all', '--', 'remote.origin.url', url)
      expect(git(clone, 'config', '--get', 'remote.origin.url')).toBe(url)
      await expect(read()).rejects.toThrow(url.startsWith('-') ? 'starts with a dash' : 'Could not fetch the base branch from origin')
      await expect(read({ base: 'main' })).rejects.toThrow()
    }
    expect(fs.existsSync(ran)).toBe(false)
  })

  it('leaves the clone as it is, and does not trust its objects', async () => {
    recipe('docker'); push(); git(clone, 'pull', '-q')
    const state = () => [git(clone, 'for-each-ref'), git(clone, 'count-objects', '-v'), fs.existsSync(path.join(clone, '.git/FETCH_HEAD')) && fs.readFileSync(path.join(clone, '.git/FETCH_HEAD'), 'utf8')]
    const was = state()
    put('docker', 'recipe.json', '{"version":1,"description":"new"}'); push()
    expect((await read()).recipes[0]!.description).toBe('new')
    expect(state()).toEqual(was)
    fs.rmSync(path.join(clone, '.git/objects'), { recursive: true }); fs.mkdirSync(path.join(clone, '.git/objects'))
    expect((await read()).recipes).toMatchObject([{ description: 'new', errors: [] }])
  })

  it('takes only the recipes\' files from an origin that allows it; one it cannot give is an error, never no recipe or bad JSON', async () => {
    const origin = path.join(dir, 'origin.git')
    git(origin, 'config', 'uploadpack.allowFilter', 'true'); git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
    recipe('docker'); push()
    const lose = (what: string) => { const sha = git(origin, 'rev-parse', `main:${what}`); fs.rmSync(path.join(origin, 'objects', sha.slice(0, 2), sha.slice(2))) }
    lose('README.md') // never asked for
    expect((await read()).recipes).toMatchObject([{ name: 'docker', errors: [] }])
    lose(`${ENV_DIR}/docker/recipe.json`)
    await expect(read()).rejects.toThrow('Could not read the recipes')
    lose(`${ENV_DIR}/docker`)
    await expect(read()).rejects.toThrow('Could not fetch')
  })

  it('a base not on origin, an unreachable origin, no origin and no git are errors, never an old copy', async () => {
    recipe('docker'); push()
    await read()
    await expect(read({ base: 'gone' })).rejects.toThrow('The base branch gone is not on origin')
    git(clone, 'remote', 'set-url', 'origin', path.join(dir, 'nowhere'))
    await expect(read()).rejects.toThrow('Could not fetch the base branch from origin')
    await expect(read({ base: 'main' })).rejects.toThrow('Could not fetch the base branch from origin')
    git(clone, 'remote', 'remove', 'origin')
    await expect(read()).rejects.toThrow('has no origin')
    await expect(read({ git: false })).rejects.toThrow('not a git repository')
    await expect(read({ path: '/' })).rejects.toThrow('not a git repository')
  })
})

describe('the Docker example, with a fake docker', () => {
  const run = (script: string, env: Record<string, string> = {}, ps = '') => {
    const bin = path.join(dir, 'bin'), log = path.join(dir, 'log')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh\necho "$*" >>"${log}"\ncase $1 in build) echo sha256:abc;; ps) printf '%s' "${ps}";; *) echo noise;; esac\n`, { mode: 0o755 })
    fs.writeFileSync(log, '')
    const vars = { WHERDR_INSTALL_ID: 'inst', WHERDR_ENV_ID: 'e1', ...(script === 'create' ? { WHERDR_ENV_NAME: 'env-1', WHERDR_ENV_MEMORY_MB: '6144', WHERDR_ENV_CPUS: '2' } : {}) }
    const out = execFileSync(path.join(EXAMPLE, script), { env: { PATH: `${bin}:/usr/bin:/bin`, ...vars, ...env }, stdio: 'pipe' }).toString()
    return { out, log: fs.readFileSync(log, 'utf8') }
  }

  it('create prints only its JSON, with the Docker of another computer when set', () => {
    const { out, log } = run('create')
    expect(JSON.parse(out)).toEqual({ via: 'docker exec -i env-1 sh -c', limits: ['memory', 'cpus'] })
    expect(log).toContain('--memory 6144m')
    expect(JSON.parse(run('create', { DOCKER_HOST: 'ssh://user@host-b' }).out).via).toBe('docker -H ssh://user@host-b exec -i env-1 sh -c')
    expect(() => run('create', { DOCKER_HOST: 'x; y' })).toThrow()
  })

  it('destroy removes its container, and succeeds when it is gone', () => {
    expect(run('destroy', {}, 'c1').log).toContain('rm -f -v c1')
    expect(run('destroy').log).not.toContain('rm ')
  })
})
