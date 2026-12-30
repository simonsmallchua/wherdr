import { expect, it } from 'vitest'
import { askedReplyOf } from '../app/utils/taskQuestionView'
import type { Card } from '../shared/pm/board'
import type { Pane } from '../shared/types'

const card = (asks: Partial<NonNullable<Card['asks']>> = {}) => ({
  id: 'DEMO-1', decisionViews: { agent: 'question-1', step: 'step-1' },
  asks: { kind: 'question', text: 'Which port?', full: 'Two are free.\nWhich port?', on: { terminal: 't1', turn: 2 }, ...asks },
}) as Card
const finished = { id: 'w:1', coreAddress: 't1', status: 'done', coreTurn: 2, coreFinished: { created: 1, turn: 2, startedAt: 100, finishedAt: 200 } } as Pane

it('credits the finished reply of the turn that asked, with the message to find', () => {
  expect(askedReplyOf(card(), finished)).toEqual({ view: { kind: 'decision', key: 'question-1' }, text: 'Two are free.\nWhich port?' })
})

it('never credits another question of the same agent, whichever of the board and the pane is read first', () => {
  // The board already holds the next turn's question, or still the previous one.
  for (const turn of [1, 3]) expect(askedReplyOf(card({ on: { terminal: 't1', turn } }), finished)).toBeUndefined()
  expect(askedReplyOf(card(), { ...finished, status: 'working' })).toBeUndefined()
  expect(askedReplyOf(card(), { ...finished, status: 'blocked' })).toBeUndefined()
  expect(askedReplyOf(card(), { ...finished, coreTurn: 3 })).toBeUndefined()
})

it('never credits another agent, a step decision or an unknown question', () => {
  expect(askedReplyOf(card(), { ...finished, coreAddress: 't2' })).toBeUndefined()
  expect(askedReplyOf(card({ on: undefined }), finished)).toBeUndefined()
  expect(askedReplyOf(card({ full: undefined }), finished)).toBeUndefined()
  expect(askedReplyOf({ ...card(), decisionViews: { step: 'step-1' } }, finished)).toBeUndefined()
  expect(askedReplyOf(null, finished)).toBeUndefined()
})
