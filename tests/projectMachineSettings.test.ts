import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MachineInfo } from '../shared/types'
import { preferredMachineOf, type Project } from '../shared/pm/project'
import { updateProject } from '../server/utils/pmProject'
import { createPmStore, type PmStore } from '../server/utils/pmStore'

let dir: string, home: string, anchor: string, alternate: string, missing: string, file: string
let store: PmStore, inventory: MachineInfo[]
const add = async (_machine: string, folder: string) => folder
const diskProjects = async (): Promise<Project[]> => JSON.parse(await fs.readFile(store.files.projects, 'utf8')).projects

type Call = { argv: [string, ...string[]], on?: string }
function core(beforeExec?: (call: Call) => Promise<void>) {
  return {
    machines: () => inventory,
    call: async <T>(method: string, raw: object) => {
      expect(method).toBe('machine.exec')
      const call = raw as Call
      await beforeExec?.(call)
      const [program, ...args] = call.argv
      const r = spawnSync(program, args, { env: { ...process.env, HOME: home }, encoding: 'utf8' })
      if (r.error) throw r.error
      return { code: r.status, stdout: Buffer.from(r.stdout).toString('base64') } as T
    },
  }
}
const update = (body: Record<string, unknown>, deps = core()) => updateProject(store, 'PR', body, undefined, deps)

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-home-'))
  home = path.join(dir, 'home')
  anchor = path.join(home, 'anchored repo')
  alternate = path.join(dir, "alternate's $repo")
  missing = path.join(dir, 'missing')
  file = path.join(dir, 'not a directory')
  await Promise.all([anchor, alternate, path.join(home, 'checkout')].map(folder => fs.mkdir(folder, { recursive: true })))
  await fs.writeFile(file, '')
  inventory = [
    { key: '', label: 'Local', local: true, status: 'offline', error: null },
    { key: 'origin', label: 'Origin', local: false, status: 'online', error: null },
    { key: 'box', label: 'Box', local: false, status: 'online', error: null },
    { key: 'offline', label: 'Offline', local: false, status: 'offline', error: null },
    { key: 'session', label: 'Session', local: true, status: 'online', error: null, session: 'named', baseKey: '' },
  ]
  store = createPmStore(path.join(dir, 'data'))
  await store.setEnabled(true)
  await store.addProject({ key: 'PR', machine: 'origin', path: anchor }, add)
  await store.updateProject('PR', { machines: ['', 'box', 'offline', 'session', 'forgotten'], clones: { '': '~/checkout', box: alternate, offline: alternate, session: alternate, forgotten: alternate } })
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

describe('preferred Home', () => {
  it('checks the exact configured directory, persists Home, permits the local key, and can return to its original anchor', async () => {
    const original = (await store.project('PR'))!
    expect(preferredMachineOf(original)).toBe('origin')
    const coordinator = await store.coordinator('PR')
    const checked: [string | undefined, ...string[]][] = []
    const deps = core(async (call) => { checked.push([call.on, ...call.argv.slice(4)]) })
    const remote = (await update({ preferredMachine: 'box' }, deps)).project
    expect(remote).toMatchObject({ machine: 'origin', path: anchor, clones: original.clones, preferredMachine: 'box' })
    expect(checked).toEqual([['Box', alternate, '', '']])
    expect(await store.coordinator('PR')).toEqual(coordinator)
    const reopened = createPmStore(path.join(dir, 'data'))
    expect(preferredMachineOf((await reopened.project('PR'))!)).toBe('box')
    const local = (await update({ preferredMachine: '' }, deps)).project
    expect(local.preferredMachine).toBe('')
    expect(preferredMachineOf(local)).toBe('')
    expect(checked.slice(1)).toEqual([[undefined], [undefined, path.join(home, 'checkout'), '', '']])
    await store.updateProject('PR', { paused: ['origin'] })
    await expect(update({ preferredMachine: 'origin' })).rejects.toThrow('paused')
    await store.updateProject('PR', { paused: [] })
    const back = (await update({ preferredMachine: 'origin' })).project
    expect(back).not.toHaveProperty('preferredMachine')
    expect(preferredMachineOf(back)).toBe('origin')
  })

  it('rejects ineligible machines and invalid folders without changing settings', async () => {
    await update({ preferredMachine: '' })
    await store.updateProject('PR', { paused: ['box'] })
    for (const [machine, code] of [['unlisted', 'bad_input'], ['box', 'bad_input'], ['offline', 'unreachable'], ['session', 'bad_machine'], ['forgotten', 'bad_machine']]) {
      await expect(update({ preferredMachine: machine, offlineFallback: false })).rejects.toMatchObject({ code })
    }
    await store.updateProject('PR', { paused: [] })
    for (const folder of [missing, file]) {
      await store.updateProject('PR', { clones: { box: folder } })
      await expect(update({ preferredMachine: 'box' })).rejects.toMatchObject({ code: 'bad_path' })
    }
    await expect(store.updateProject('PR', { preferredMachine: 'box' })).rejects.toThrow('must be checked')
    await expect(fs.stat(missing)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await store.project('PR'))?.preferredMachine).toBe('')
    expect((await store.project('PR'))?.offlineFallback).toBeUndefined()
  })

  it('keeps a paused Home but clears a removed one so re-adding it does not silently restore it', async () => {
    await update({ preferredMachine: 'box' })
    await store.updateProject('PR', { paused: ['box'] })
    expect(preferredMachineOf((await store.project('PR'))!)).toBe('box')
    await store.updateProject('PR', { machines: [] })
    expect((await diskProjects())[0]).not.toHaveProperty('preferredMachine')
    await store.updateProject('PR', { machines: ['box'], clones: { box: alternate } })
    expect(preferredMachineOf((await store.project('PR'))!)).toBe('origin')
    expect(preferredMachineOf({ machine: 'origin', machines: ['box'], preferredMachine: 'box', clones: {} })).toBe('origin')
  })

  it('checks a changed clone path again before committing the preference', async () => {
    const paths: string[] = []
    const deps = core(async ({ argv }) => {
      paths.push(argv[4]!)
      if (argv[4] === alternate) await store.updateProject('PR', { clones: { box: missing } })
    })
    await expect(update({ preferredMachine: 'box' }, deps)).rejects.toMatchObject({ code: 'bad_path' })
    expect(paths).toEqual([alternate, missing])
    expect((await store.project('PR'))?.preferredMachine).toBeUndefined()
  })

  it('refuses a machine that went offline during the directory check', async () => {
    const deps = core(async () => { inventory.find(m => m.key === 'box')!.status = 'offline' })
    await expect(update({ preferredMachine: 'box' }, deps)).rejects.toMatchObject({ code: 'unreachable' })
    expect((await store.project('PR'))?.preferredMachine).toBeUndefined()
  })
})

describe('offline fallback', () => {
  it('defaults to true and accepts only actual booleans', async () => {
    const legacy = (await store.project('PR'))!
    expect(legacy.offlineFallback !== false).toBe(true)
    for (const value of ['false', 0, null]) await expect(update({ offlineFallback: value })).rejects.toThrow('offlineFallback')
    expect((await update({ offlineFallback: false })).project.offlineFallback).toBe(false)
    const reopened = createPmStore(path.join(dir, 'data'))
    expect((await reopened.project('PR'))?.offlineFallback).toBe(false)
    expect((await update({ offlineFallback: true })).project.offlineFallback).toBe(true)
  })

  it('persists both workspace overrides, follows the shared fallback, and resets Home when inherited membership changes', async () => {
    const wsRoot = path.join(home, 'workspace')
    await Promise.all([fs.mkdir(path.join(wsRoot, 'repo'), { recursive: true }), fs.mkdir(path.join(alternate, 'repo'))])
    await store.addProject({ key: 'WS', machine: 'origin', path: wsRoot, kind: 'workspace', shared: { machines: ['box'], clones: { box: alternate } } }, add)
    await store.addProject({ key: 'MB', machine: 'origin', path: path.join(wsRoot, 'repo'), workspace: 'WS' }, add)
    await updateProject(store, 'WS', { preferredMachine: 'box', offlineFallback: false }, undefined, core())
    expect(await store.project('WS')).toMatchObject({ preferredMachine: 'box', offlineFallback: false })
    expect(await store.project('MB')).toMatchObject({ offlineFallback: false })
    expect(await store.project('MB')).not.toHaveProperty('preferredMachine')
    await updateProject(store, 'MB', { preferredMachine: 'box', offlineFallback: true }, undefined, core())
    expect(await store.project('MB')).toMatchObject({ preferredMachine: 'box', offlineFallback: true, overrides: ['offlineFallback'] })
    // Even a value equal to the shared one becomes an explicit override.
    await updateProject(store, 'MB', { offlineFallback: false })
    await updateProject(store, 'WS', { offlineFallback: true })
    expect(await store.project('MB')).toMatchObject({ offlineFallback: false, overrides: ['offlineFallback'] })
    const followed = (await updateProject(store, 'MB', { follow: 'offlineFallback' })).project
    expect(followed).toMatchObject({ preferredMachine: 'box', offlineFallback: true })
    expect(followed).not.toHaveProperty('overrides')
    await store.updateProject('WS', { machines: [] })
    const raw = await diskProjects()
    expect(raw.find(p => p.key === 'WS')).toMatchObject({ shared: { offlineFallback: true } })
    expect(raw.find(p => p.key === 'WS')).not.toHaveProperty('preferredMachine')
    expect(raw.find(p => p.key === 'MB')).not.toHaveProperty('preferredMachine')
    await updateProject(store, 'MB', { machines: [''], clones: { '': '~/checkout' }, preferredMachine: '' }, undefined, core())
    expect((await store.project('MB'))?.preferredMachine).toBe('')
    expect((await updateProject(store, 'MB', { follow: 'machines' })).project).not.toHaveProperty('preferredMachine')
  })
})
