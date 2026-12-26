// Attempts at a task with real git and a store; the terminals are fake, on one machine whose memory (GB) is full
// once two agents run. before: runs ahead of each call to herdr-core, to have something happen in the middle of a start.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CoreError } from '../../server/utils/core'
import { startAttempts } from '../../server/utils/pmAttemptStart'
import type { PmLaunchDeps } from '../../server/utils/pmLaunch'
import { mechanicTick } from '../../server/utils/pmMechanic'
import { forgetMemory } from '../../server/utils/pmMemory'
import { createPmStore, type PmStore } from '../../server/utils/pmStore'
import { github } from '../../shared/pm/examples'

export type Term = { state: string, line: string, cwd: string, env: Record<string, string>, labels: Record<string, string>, sent?: string[], keys?: unknown[], text?: string, status?: { state: string, msg?: string } }
const who = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
export const user = { who: 'user' as const }
export const two = [{ agent: 'claude', model: 'opus' }, { agent: 'codex', model: 'gpt-5' }]

export class Race {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-race-')))
  repo = path.join(this.root, 'src')
  elsewhere = path.join(this.root, 'elsewhere')
  store: PmStore = createPmStore(path.join(this.root, 'data'))
  online = true
  ram = 64
  hot = false // most of the memory is in use, whoever uses it
  mute = false // herdr-core starts the terminal, and its answer never comes
  terms: Record<string, Term> = {}
  before?: (method: string, p: Record<string, unknown>, script: string) => unknown
  constructor(public machine: string) {}

  git = (cwd: string, ...a: string[]) => {
    const r = spawnSync('git', a, { cwd, env: { ...process.env, ...who }, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }

  call = async (method: string, p: Record<string, unknown>) => {
    const argv = (p.argv ?? []) as string[]
    await this.before?.(method, p, argv[argv.indexOf('-c') + 1] ?? '')
    const { terms, ram } = this, t = terms[String(p.terminal)]
    if (method === 'terminal.run') { const a = `t${Object.keys(terms).length + 1}`; terms[a] = { ...p, state: 'running' } as unknown as Term; if (this.mute) throw new CoreError('timeout', 'no answer'); return { address: a } }
    if (method === 'terminal.get') { if (!t) throw new CoreError('not_found', 'gone'); return t }
    if (method === 'terminal.kill') { t!.state = 'finished'; return {} }
    if (method === 'terminal.send') { (t!.sent ??= []).push(String(p.text)); return {} }
    if (method === 'terminal.keys') { (t!.keys ??= []).push(p.keys); return {} }
    if (method === 'terminal.read') return { text: t?.text ?? '' }
    if (method === 'terminal.label') { Object.assign(t!.labels, p.labels); return {} }
    if (method === 'terminal.list') return { terminals: this.online ? Object.entries(terms).map(([address, x]) => ({ address, ...x })) : [], machines: [{ name: this.machine, state: this.online ? 'connected' : 'disconnected' }] }
    if (method !== 'machine.exec') return {}
    const [cmd, ...args] = argv, answer = (out: string) => ({ code: 0, stdout: Buffer.from(out).toString('base64') })
    if (args[1]!.includes('command -v "$')) return answer('claude\ncodex')
    if (args[1]!.includes('claude auth status')) return answer('')
    if (args[1]!.includes('cat /proc/meminfo')) return answer(`MemTotal: ${ram * 1024 * 1024} kB\nMemAvailable: ${(this.hot ? ram / 20 : this.live().length < 2 ? ram : 1) * 1024 * 1024} kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n`)
    const r = spawnSync(cmd!, args, { env: { ...process.env, ...who, HOME: this.root }, input: Buffer.from(String(p.input ?? ''), 'base64') })
    return { code: r.status, stdout: r.stdout.toString('base64'), stderr: r.stderr.toString('base64') }
  }

  deps = () => ({ store: this.store, call: this.call, machines: () => [{ key: this.machine, label: this.machine, status: this.online ? 'online' : 'offline' }], panes: () => [], launchWatchMs: 0 }) as unknown as PmLaunchDeps
  moveBase = () => { this.git(this.elsewhere, 'commit', '-q', '--allow-empty', '-m', 'later'); this.git(this.elsewhere, 'push', '-q', 'origin', 'main') }
  start = (count = 2, prefs: typeof two | undefined = two, id = 'CO-1') => startAttempts(this.deps(), id, user, 'user', count, prefs)
  tick = async () => { forgetMemory(this.machine); await mechanicTick(this.deps()) }
  task = async (id = 'CO-1') => (await this.store.task(id))!
  states = async (id = 'CO-1') => (await this.task(id)).attempts!.list.map(a => a.state)
  says = (a: string, report: string) => { this.terms[a]!.labels['wherdr.report'] = report }
  live = () => Object.keys(this.terms).filter(a => this.terms[a]!.state === 'running')
  add = (title: string, more: Record<string, unknown> = {}) => this.store.addTask({ project: 'CO', title, type: 'simple', ...more })
  // What its workflow becomes: its type "simple" as `change` leaves it.
  edit = async (change: (t: typeof github) => void) => { const t = structuredClone((await this.store.savedWorkflow('CO'))!); change(t as typeof github); await this.store.saveWorkflow('CO', t) }

  async open() {
    const { git, root, elsewhere, store, machine, repo } = this
    git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
    git(root, 'clone', '-q', 'origin.git', 'elsewhere')
    git(elsewhere, 'checkout', '-q', '-B', 'main')
    this.moveBase()
    git(root, 'clone', '-q', 'origin.git', 'src')
    await store.setEnabled(true)
    const t = structuredClone(github)
    t.taskTypes.doc = structuredClone(t.taskTypes.simple!)
    t.taskTypes.simple!.attempts = 3
    await store.saveTemplate(t)
    await store.addProject({ key: 'CO', machine, path: repo, base: 'main', template: 'github' }, async (_m, p) => p)
    await store.setVisibility('CO', { value: 'private', at: 1, by: 'user' })
    await this.add('Fix')
    return this
  }

  close = () => fs.rmSync(this.root, { recursive: true, force: true })
}
