import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { updateProject } from '../server/utils/pmProject'
import { createPmStore, type PmStore } from '../server/utils/pmStore'
import { cleanProjectUpdate } from '../shared/pm/project'
import { THROTTLE_ERROR, throttleOf } from '../shared/pm/throttle'
import { mergeStartWait } from '../shared/pm/run'

it('a start queued again keeps a queued restart or review, adding a second message to the first', () => {
  const revive = { kind: 'revive' as const, why: 'a message of the coordinator', message: 'fix X', stopped: 'released' }
  // The user opens the conversation: no message, a first line to resume with.
  expect(mergeStartWait(revive, { kind: 'revive', why: 'the user opened its conversation', stopped: 'released', resume: 'back' }))
    .toEqual({ kind: 'revive', why: 'a message of the coordinator; the user opened its conversation', message: 'fix X', stopped: 'released', resume: 'back' })
  const twice = mergeStartWait(revive, { ...revive, message: 'and Y\n\nthen report' })
  expect(twice).toMatchObject({ message: 'fix X\n\nand Y\n\nthen report', why: revive.why })
  // A new request may be a substring of another; a retry has no new request.
  expect(mergeStartWait(twice, { ...revive, message: 'and Y' })).toMatchObject({ message: 'fix X\n\nand Y\n\nthen report\n\nand Y' })
  expect(mergeStartWait(twice, undefined)).toBe(twice)
  // A plain or automatic start never downgrades a queued restart or review.
  for (const next of [undefined, { kind: 'manual' as const }, { kind: 'busy' as const }]) {
    expect(mergeStartWait(revive, next)).toBe(revive)
    expect(mergeStartWait({ kind: 'reviewer', out: 'limit' }, next)).toEqual({ kind: 'reviewer', out: 'limit' })
  }
  expect(mergeStartWait({ kind: 'reviewer', out: 'limit' }, { kind: 'reviewer' })).toEqual({ kind: 'reviewer', out: 'limit' })
  expect(mergeStartWait({ ...revive, parked: true }, revive)).toMatchObject({ parked: true })
  expect(mergeStartWait(revive, { ...revive, parked: true })).toMatchObject({ parked: true })
  expect(mergeStartWait({ kind: 'manual' }, { kind: 'busy' })).toEqual({ kind: 'busy' })
})

it('accepts a whole percentage from 50 to 99 or null to turn it off', () => {
  for (const v of [50, 90, 99, null]) expect(cleanProjectUpdate({ throttlePercent: v })).toEqual({ update: { throttlePercent: v }, errors: [] })
  for (const v of [0, 49, 100, 90.5, '90', true, false, NaN, []]) {
    expect(cleanProjectUpdate({ throttlePercent: v }).errors).toEqual([{ path: 'throttlePercent', message: THROTTLE_ERROR }])
  }
})

describe('project throttle settings', () => {
  let dir: string, store: PmStore

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-throttle-'))
    store = createPmStore(dir)
    await store.setEnabled(true)
    await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [
      { key: 'WS', name: 'Work', machine: '', path: '/src/work', kind: 'workspace', git: false, addedAt: 1 },
      { key: 'CO', name: 'Company', machine: '', path: '/src/work/co', workspace: 'WS', addedAt: 1 },
      { key: 'AB', name: 'Other', machine: '', path: '/src/work/ab', workspace: 'WS', addedAt: 1 },
    ] }))
  })
  afterEach(() => fs.rm(dir, { recursive: true, force: true }))

  it('is off on old records, stays local to each project across edits and reload, and null removes it', async () => {
    expect(throttleOf((await store.project('CO'))!)).toBeUndefined()
    await updateProject(store, 'WS', { throttlePercent: 85 })
    await updateProject(store, 'CO', { throttlePercent: 90 })
    await updateProject(store, 'CO', { name: 'Company B' })
    const reopened = createPmStore(dir)
    expect(await reopened.project('CO')).toMatchObject({ name: 'Company B', throttlePercent: 90 })
    expect(await reopened.project('WS')).toMatchObject({ throttlePercent: 85 })
    expect(throttleOf((await reopened.project('AB'))!)).toBeUndefined()
    await updateProject(reopened, 'CO', { throttlePercent: null })
    const { projects } = JSON.parse(await fs.readFile(store.files.projects, 'utf8'))
    expect(projects[1]).not.toHaveProperty('throttlePercent')
    expect(projects[0].shared ?? {}).not.toHaveProperty('throttlePercent')
    expect(throttleOf((await createPmStore(dir).project('CO'))!)).toBeUndefined()
  })

  it('refuses both setting and turning off the throttle with a bearer token', async () => {
    await updateProject(store, 'CO', { throttlePercent: 90 })
    await expect(updateProject(store, 'CO', { throttlePercent: 49 })).rejects.toThrow(`throttlePercent: ${THROTTLE_ERROR}`)
    for (const throttlePercent of [50, null]) {
      await expect(updateProject(store, 'CO', { throttlePercent }, 'Bearer abc')).rejects.toThrow('Only the user sets the start throttle, in the project\'s settings')
    }
    expect(await store.project('CO')).toMatchObject({ throttlePercent: 90 })
  })
})
