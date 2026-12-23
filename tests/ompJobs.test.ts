import { expect, it } from 'vitest'
import { openOmpJobs } from '../server/utils/ompJobs'

const at = (s: number) => new Date(s * 1000).toISOString()
const line = (s: number, o: object) => JSON.stringify({ timestamp: at(s), ...o })
const result = (s: number, details: object) => line(s, { type: 'message', message: { role: 'toolResult', details } })
const started = (s: number, ...ids: string[]) => result(s, { async: { state: 'running', jobId: ids[0], ...(ids.length > 1 ? { jobIds: ids } : {}) } })
const open = (lines: string[], cut = false) => openOmpJobs(lines.join('\n'), 10_000, cut)

it('counts the jobs started since then that nothing closed', () => {
  expect(open([line(11, { type: 'message' }), started(12, 'a'), started(13, 'b', 'c')])).toBe(3)
  // Before: ended with the program that ran them.
  expect(open([started(5, 'old'), line(11, { type: 'message' })])).toBe(0)
})

it('an async result, a wait that lists it ended and its own later state close it', () => {
  const lines = [started(11, 'a'), started(11, 'b'), started(11, 'c'), started(11, 'd')]
  expect(open([...lines,
    line(12, { type: 'custom_message', customType: 'async-result', details: { jobs: [{ jobId: 'a', status: 'completed' }] } }),
    result(13, { op: 'wait', jobs: [{ id: 'b', status: 'failed' }, { id: 'd', status: 'running' }] }),
    result(14, { async: { state: 'completed', jobId: 'c' } })])).toBe(1)
})

it('is not known when the text read starts after then', () => {
  expect(open(['tail of a cut line', started(12, 'a')], true)).toBeNull()
  expect(open(['tail of a cut line', line(9, {}), started(12, 'a')], true)).toBe(1)
  expect(open([''])).toBeNull()
})
