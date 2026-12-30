import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import webpush from 'web-push'
import { fixture, startCore } from './core'
import { pdfAuthDb } from './pdfAuth.mjs'
import { createTrayBatchStore, createTrayCodec } from '../../server/utils/pushTray'
import { readCoreScreen } from '../../server/utils/coreScreen'
import type { CoreEvent } from '../../shared/coreEvents'
import type { CoreTerminal } from '../../shared/coreInventory'
import type { TrayReply, TraySource } from '../../shared/pushTray'
import { boardLink, REVIEW_LINK } from '../../shared/appLinks'
import type { Board } from '../../shared/pm/board'
import { decisionPushTitle } from '../../shared/pm/decisions'
import { common } from '../../shared/pm/examples'

export const savedReply = 'Saved reply for the first turn'
export const stallReason = 'CI red, no new push for 10 min'

const task = (n: number) => ({
  id: `DEMO-${n}`, project: 'DEMO', title: `Draft ${n}`, description: '', type: 'feature-split', state: 'working', createdAt: 1,
})

const decisionTask = (n: number) => ({
  ...task(n), step: { at: 1, started: true, proofs: {}, rounds: {}, since: n, yourTurn: { reason: 'user', badge: 'Create these tasks' } },
})

// asking: the saved-reply agent works on this task, and its reply asks the user.
export async function startPushTrayFixture(decisionTasks = [4, 5, 6, 7, 8, 9], asking?: number) {
  const vapid = webpush.generateVAPIDKeys()
  const keys = { p256dh: vapid.publicKey, auth: Buffer.alloc(16, 1).toString('base64url') }
  const device = { endpoint: 'https://127.0.0.1:1/isolated-tray', keys, lang: 'en', addedAt: new Date().toISOString() }
  const codec = createTrayCodec(vapid.privateKey)
  const scope = codec.scope(device, pdfAuthDb.generation)
  const stamp = Date.now() - 1000
  const initial = { ...fixture.inventory.terminals[0]!, created_ms: stamp - 1000, status_ms: stamp, turn: 2 }
  const chat: CoreTerminal = {
    ...initial, name: 'saved-reply-agent', title: 'saved-reply-agent', template: 'devin', argv: ['devin', '-r', 'synthetic'],
    turn: 1, status_ms: stamp - 200, status: { state: 'idle', app: 'devin' },
    ...(asking ? { labels: { 'wherdr.task': `DEMO-${asking}`, 'wherdr.role': 'worker', 'wherdr.report': 'blocked:question' } } : {}),
  }
  const waiting: CoreTerminal = {
    ...initial, address: 'host-a/t9', name: 'folder-question-agent', title: 'folder-question-agent',
    template: 'codex', argv: ['codex'], status: { state: 'blocked', app: 'codex' },
  }
  const inventory = { ...fixture.inventory, terminals: [chat, waiting] }
  const [idle, questionScreen] = await Promise.all([
    readFile(new URL('../fixtures/devin-idle-edits.txt', import.meta.url), 'utf8'),
    readFile(new URL('../fixtures/codex-trust-folder.txt', import.meta.url), 'utf8'),
  ])
  // Tray authority compares the native card's identity, not the full-screen
  // fingerprint used by coreChoose to detect an input field opening.
  const screen = readCoreScreen(questionScreen, 'codex', 'blocked')
  const prompt = screen.choices?.identity
  if (screen.interaction !== 'native' || !prompt) throw new Error('Expected a native folder question')
  const transcript = Buffer.from(JSON.stringify({
    schema_version: 'ATIF-v1.7', session_id: 'synthetic',
    steps: [{ step_id: 1, source: 'agent', message: savedReply, timestamp: new Date(stamp - 50).toISOString() }],
  }))
  const transcriptPath = '/home/user/.local/share/devin/cli/transcripts/synthetic.json'
  const since = stamp - 31 * 60_000
  const redAt = since - 10 * 60_000
  let dataDir: string
  let seq = 1
  function event(params: Omit<CoreEvent, 'seq'>) {
    seq++
    core.event(params)
  }
  const core = await startCore(call => {
    switch (call.method) {
      case 'events.subscribe': return { seq, terminals: inventory.terminals }
      case 'terminal.list': return inventory
      case 'terminal.get': return { ...inventory.terminals.find(t => t.address === call.params.terminal), pid: 42424242 }
      case 'terminal.read': return { text: call.params.terminal === waiting.address ? questionScreen : idle }
      case 'terminal.label': {
        const terminal = inventory.terminals.find(t => t.address === call.params.terminal)
        if (terminal) {
          terminal.labels = { ...terminal.labels, ...call.params.labels }
          event({ type: 'labels', terminal: terminal.address, data: { labels: terminal.labels } })
        }
        return {}
      }
      case 'machine.exec': {
        const argv = call.params.argv as string[]
        const script = argv[2] || ''
        const stdout = script === 'printf %s "$HOME"' ? Buffer.from('/home/user')
          : argv.includes(transcriptPath) ? script.includes('tail -c')
            ? transcript.subarray(Number(argv[5]) - 1, Number(argv[5]) - 1 + Number(argv[6]))
            : Buffer.from(`${transcript.length} 1767225601.000000000 1 regular file\n`)
            : Buffer.alloc(0)
        return { code: 0, stdout: stdout.toString('base64'), stderr: '' }
      }
      default: return undefined
    }
  }, async (data) => {
    dataDir = data
    const json = (file: string, value: unknown) => writeFile(join(data, file), JSON.stringify(value))
    await mkdir(join(data, 'projects', 'tasks'), { recursive: true })
    await mkdir(join(data, 'projects', 'workflows'))
    await mkdir(join(data, 'projects', 'runs'))
    await Promise.all([
      json('vapid.json', vapid), json('push.json', { subs: [device] }),
      // Synthetic pushes go to the service worker, never to a push provider.
      json('quiet.json', { quiet: { until: null } }), json('projects/pm.json', { enabled: true }),
      json('projects/projects.json', { projects: [{ key: 'DEMO', name: 'Demo', machine: '', path: '/workspace/demo', addedAt: 1 }] }),
      json('projects/workflows/DEMO.json', common),
      ...[1, 2, 3].map(n => json(`projects/tasks/DEMO-${n}.json`, {
        ...task(n), step: { at: 1, started: true, proofs: {}, rounds: {}, since: redAt },
        ci: { head: 'abc123', red: true }, mech: { 'red:abc123': redAt },
        stall: { cause: 'red:abc123', reason: stallReason, since },
        stalls: { 'red:abc123': { since, nudged: since, restarted: since, handled: stamp } },
      })),
      ...decisionTasks.map(n => json(`projects/tasks/DEMO-${n}.json`, decisionTask(n))),
      ...(asking ? [
        json(`projects/tasks/DEMO-${asking}.json`, {
          ...task(asking), state: 'waiting', waiting: `The agent asks a question: ${savedReply}`, waitKind: 'question', waitOn: { terminal: chat.address, turn: 2 },
          question: savedReply, decisionRequests: { agent: 'synthetic-question' }, run: 'demo-run',
          step: { at: 0, started: true, proofs: {}, rounds: {}, since: 1 },
        }),
        json('projects/runs/demo-run.json', {
          id: 'demo-run', task: `DEMO-${asking}`, role: 'worker', program: 'codex', model: 'synthetic', machine: '', worktree: '/workspace/demo',
          branch: 'demo', instructions: '', terminal: chat.address, attempt: 1, state: 'running', startedAt: 1,
        }),
      ] : []),
    ])
  }, { APP_URL: 'https://wherdr.example/' })
  let issued = Date.now()
  const alert = (source: TraySource) => codec.issue(scope, source, ++issued)
  const stall = (n: number, handled = stamp) => alert({ kind: 'stall', key: `DEMO-${n}`, occurrence: JSON.stringify(['red:abc123', since, handled]) })
  const question = () => alert({ kind: 'question', key: waiting.address, turn: waiting.turn, created: waiting.created_ms, stamp: waiting.status_ms, prompt })
  const finished = (turn = chat.turn, at = chat.status_ms) => alert({ kind: 'finished', key: chat.address, turn, created: chat.created_ms, stamp: at })
  const setStatus = (terminal: CoreTerminal, state: 'working' | 'done' | 'blocked', at: number, turn = terminal.turn) => {
    const status = { state, app: terminal === chat ? 'devin' : 'codex' }
    terminal.status = status
    terminal.status_ms = at
    event({ type: 'status', terminal: terminal.address, data: { ...status, status_ms: turn === terminal.turn ? at : at - 1 } })
    if (turn !== terminal.turn) {
      terminal.turn = turn
      event({ type: 'turn', terminal: terminal.address, data: { turn, status_ms: at } })
    }
  }
  async function resync(title: string) {
    const subscriptions = () => core.calls.filter(call => call.method === 'events.subscribe').length
    const before = subscriptions()
    chat.title = title
    event({ type: 'missed' })
    await expect.poll(subscriptions).toBeGreaterThan(before)
  }
  async function addDecisionTask(n: number) {
    const file = join(dataDir, 'projects', 'tasks', `DEMO-${n}.json`)
    await writeFile(`${file}.tmp`, JSON.stringify(decisionTask(n)))
    await rename(`${file}.tmp`, file)
  }
  const batches = createTrayBatchStore(join(dataDir!, 'push-tray-batches'))
  async function decisionKeys(page: Page, ids: number[]) {
    const { cards } = await (await page.request.get(`${core.url}/api/pm/board`)).json() as Board
    return ids.map(n => {
      const card = cards.find(card => card.id === `DEMO-${n}`)!
      const key = card.decisionViews?.agent ?? card.decisionViews?.step
      if (!key) throw new Error(`Expected a decision for ${card.id}`)
      return key
    })
  }
  async function decision(page: Page, n: number) {
    const [key] = await decisionKeys(page, [n])
    const source = { kind: 'decision', key: key! } as const
    return {
      alert: alert(source), occurrence: codec.occurrence(scope, source), title: `DEMO-${n}: Create these tasks`, body: `Draft ${n}`,
      url: `/${boardLink({ task: `DEMO-${n}` })}`,
    }
  }
  async function batch(page: Page, fresh: number[], body: string) {
    const response = await page.request.post(`${core.url}/api/push/tray`, {
      headers: { Origin: core.url }, data: { endpoint: device.endpoint, items: [{ alert: alert({ kind: 'decisions' }) }] },
    })
    expect(response.ok()).toBe(true)
    const { items: [current] } = await response.json() as TrayReply
    if (current?.state !== 'summary') throw new Error('Expected outstanding decisions')
    const keys = await decisionKeys(page, fresh)
    return {
      alert: alert({ kind: 'decisions', batch: await batches.remember(keys) }),
      summary: { count: current.count, revision: current.revision },
      title: decisionPushTitle(current.count, 'en'), body, url: `/${REVIEW_LINK}`,
    }
  }
  return {
    core, endpoint: device.endpoint, keys, chat, waiting, stamp, stall, question, finished,
    chatStatus: (state: 'working' | 'done', at: number, turn?: number) => setStatus(chat, state, at, turn),
    questionStatus: (state: 'working' | 'blocked', at: number) => setStatus(waiting, state, at),
    resync, batch, decision, addDecisionTask,
  }
}
