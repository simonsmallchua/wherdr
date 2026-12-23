// The message routes refuse a supplied malformed client ID before any side effect, and only on
// the paths that send a message (see suppliedClientId in server/utils/coreInput.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const wrote = vi.fn()
const noted = vi.fn(async () => {})
const answered = vi.fn(async () => {})
vi.mock('../server/utils/pmTalk', () => ({ userWrote: wrote }))
vi.mock('../server/utils/pmCoordinator', () => ({ userMessageTo: noted, userAnswered: answered }))
vi.mock('../server/utils/pmStore', () => ({ pmStore: () => ({}) }))

const calls: string[] = []
const stoppedPane = { id: 't1', coreAddress: 'm/t1', agent: 'codex', stopped: true }

async function routes() {
  const { HerdrError } = await import('../server/utils/herdr')
  const { coreInput, coreSend, suppliedClientId } = await import('../server/utils/coreInput')
  const deps = {
    call: async (method: string) => { calls.push(method); return { started: true } },
    pane: () => stoppedPane,
    panes: () => [],
    refresh: () => {},
    turnSettleMs: 0,
  }
  for (const [k, v] of Object.entries({
    defineApi: (h: unknown) => h, HerdrError, coreSend, coreInput, suppliedClientId,
    coreInputDeps: () => deps, heldMessages: {}, findPane: () => stoppedPane, coreScreens: () => ({ keyed: () => {} }),
    coreNav: () => { calls.push('nav'); return { ok: true } }, coreChooseDeps: () => ({}),
    coreChoose: async (_deps: unknown, b: { label?: string }) => { if (b.label === 'stale') throw new HerdrError('stale', 'gone'); return { ok: true } },
  })) vi.stubGlobal(k, v)
  const handler = async (file: string) => (await import(file)).default as (e: unknown, b: Record<string, unknown>) => Promise<unknown>
  return { prompt: await handler('../server/api/prompt.post'), input: await handler('../server/api/input.post'), choose: await handler('../server/api/choose.post') }
}

beforeEach(() => { calls.length = 0; wrote.mockClear(); noted.mockClear(); answered.mockClear(); vi.resetModules() })
afterEach(() => { vi.unstubAllGlobals() })

describe('POST /api/prompt', () => {
  it('refuses a malformed ID before the stopped-agent guard, with nothing noted or typed', async () => {
    const { prompt } = await routes()
    for (const bad of ['', 'bad', 'W-A', 7, {}]) {
      await expect(prompt({}, { pane_id: 't1', text: 'hi', client_id: bad })).rejects.toMatchObject({ code: 'bad_delivery' })
    }
    expect(calls).toEqual([])
    expect(wrote).not.toHaveBeenCalled()
    expect(noted).not.toHaveBeenCalled()
  })

  it('keeps agent_stopped for a valid or an omitted ID', async () => {
    const { prompt } = await routes()
    for (const id of [{ client_id: 'w-ok' }, {}, { client_id: null }]) {
      await expect(prompt({}, { pane_id: 't1', text: 'hi', ...id })).rejects.toMatchObject({ code: 'agent_stopped' })
    }
    expect(calls).toEqual([])
  })
})

describe('POST /api/choose', () => {
  it("notes an answer given on the question's card, never a refused one", async () => {
    const { choose } = await routes()
    await expect(choose({}, { pane_id: 't1', index: 0, label: 'stale' })).rejects.toMatchObject({ code: 'stale' })
    expect(answered).not.toHaveBeenCalled()
    await expect(choose({}, { pane_id: 't1', index: 2, label: 'Other', text: 'hi' })).resolves.toEqual({ ok: true })
    expect(answered).toHaveBeenLastCalledWith(expect.anything(), 'm/t1')
  })
})

describe('POST /api/input', () => {
  it('refuses a malformed ID on text plus a single Enter before the user-wrote note', async () => {
    const { input } = await routes()
    for (const bad of ['', 'bad', 7]) {
      await expect(input({}, { pane_id: 't1', text: 'hi', keys: ['enter'], client_id: bad })).rejects.toMatchObject({ code: 'bad_delivery' })
    }
    expect(calls).toEqual([])
    expect(wrote).not.toHaveBeenCalled()
  })

  it('keeps unsupported for text with other keys, whatever the ID', async () => {
    const { input } = await routes()
    for (const keys of [['tab'], ['enter', 'enter'], [], undefined, 'enter']) {
      await expect(input({}, { pane_id: 't1', text: 'hi', keys, client_id: 'bad' })).rejects.toMatchObject({ code: 'unsupported' })
    }
    expect(calls).toEqual([])
  })

  it('keeps key-only input working with any client_id', async () => {
    const { input } = await routes()
    await expect(input({}, { pane_id: 't1', keys: ['enter'], client_id: 'bad' })).resolves.toEqual({ ok: true })
    expect(calls).toEqual(['terminal.keys'])
  })

  it('notes a typed answer once it is sent, never a refused one or a key alone', async () => {
    const { input } = await routes()
    await expect(input({}, { pane_id: 't1', text: 'hi', keys: ['tab'] })).rejects.toMatchObject({ code: 'unsupported' })
    await input({}, { pane_id: 't1', keys: ['enter'] })
    expect(answered.mock.calls.filter(([, t]: unknown[]) => t)).toEqual([])
    await input({}, { pane_id: 't1', text: 'hi', keys: ['enter'] })
    expect(answered).toHaveBeenLastCalledWith(expect.anything(), 'm/t1')
  })
})
