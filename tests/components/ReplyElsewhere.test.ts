// What the user did on a task elsewhere than through its coordinator (pressed a step's button, marked it
// done) shows on the coordinator's open cards, which read as answered: no answer pressed, never a change
// of the task. A reply to the task's own agent leaves them open (the coordinator is woken instead).
import { afterEach, expect, it } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import ChatView from '~/components/ChatView.vue'
import ProposalCard from '~/components/ProposalCard.vue'
import QuestionsCard from '~/components/QuestionsCard.vue'
import { coordinators } from '~/composables/useCoordinators'
import { cachedAt, herdrState } from '~/composables/useHerdr'
import type { CoordinatorView } from '#shared/pm/coordinator'
import type { Elsewhere } from '#shared/pm/elsewhere'
import type { ChatItem, Pane } from '#shared/types'

const pane: Pane = { id: 'w1:p1', coreAddress: 'core:coord', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'idle', title: null, cwd: '/tmp/demo', agentSession: null }
const at = new Date('2026-01-01T09:30:00Z').getTime()
const view = (over: Partial<CoordinatorView> = {}): CoordinatorView => ({ project: 'CO', name: 'Company', terminal: 'core:coord', ...over })
const reply: Elsewhere = { id: 'r1', task: 'CO-4', shown: 'CO-4', at: at + 60_000, what: 'reply', role: 'worker', said: 'use squash' }

const items: ChatItem[] = [
  { role: 'assistant', text: 'How shall CO-4 merge?\n\n```wherdr\nchoices "Squash" | "Rebase"\n```', ts: '2026-01-01T09:30:00Z' },
  { role: 'assistant', text: 'And CO-9, which way?\n\n```wherdr\nchoices "Squash" | "Rebase"\n```', ts: '2026-01-01T09:31:00Z' },
]
registerEndpoint('/api/chat', () => ({ available: true, token: 'elsewhere', file: '/tmp/demo/t.jsonl', items }))
const mount = () => mountSuspended(ChatView, { props: { pane, localQueued: [] }, global: { stubs: { UTooltip: { template: '<slot />' } } } })

afterEach(() => { herdrState.value = { ok: false, workspaces: [], panes: [] }; cachedAt.value = null; coordinators.value = [] })

it('a step or done marks only its own card as answered elsewhere, a reply to the task\'s agent none', async () => {
  const done: Elsewhere = { ...reply, id: 'd1', task: 'CO-9', shown: 'CO-9', at: at + 120_000, what: 'done' }
  herdrState.value = { ok: true, workspaces: [], panes: [pane] }
  coordinators.value = [view({ elsewhere: [reply, done] })]
  const w = await mount()
  try {
    await expect.poll(() => w.findAll('.w-choices').length).toBe(2)
    const [about, other] = w.findAll('.w-choices')
    // CO-9 was marked done: its card reads as answered; CO-4 had only a reply to its worker.
    await expect.poll(() => other!.attributes('data-elsewhere')).toBe('Answered elsewhere')
    expect(other!.classes()).toContain('done')
    expect(other!.findAll('button').every(b => b.element.hasAttribute('disabled'))).toBe(true)
    expect(about!.attributes('data-elsewhere')).toBeUndefined()
    expect(about!.classes()).not.toContain('done')
    expect(about!.findAll('button').some(b => b.element.hasAttribute('disabled'))).toBe(false)
    // Live, without reload: with the reply alone, neither card is.
    coordinators.value = [view({ elsewhere: [reply] })]
    await expect.poll(() => other!.attributes('data-elsewhere')).toBeUndefined()
    for (const card of [about!, other!]) {
      expect(card.classes()).not.toContain('done')
      expect(card.findAll('button').some(b => b.element.hasAttribute('disabled'))).toBe(false)
    }
  } finally { w.unmount() }
})

it('a questions card says why it is closed, with no answer to send', async () => {
  const w = await mountSuspended(QuestionsCard, { props: { items: [{ q: 'Which?', options: ['A', 'B'] }], live: false, given: null, elsewhere: 'Answered elsewhere' } })
  expect(w.find('[data-testid="questions-elsewhere"]').text()).toBe('Answered elsewhere')
  expect(w.findAll('button:disabled').length).toBe(2)
  expect(w.find('[data-testid="questions-send"]').exists()).toBe(false)
})

it('a proposal answered elsewhere reads as answered, no buttons', async () => {
  const c = view({ proposal: { diff: '+ x', at: 1, changes: { all: [], types: [] } }, proposalElsewhere: 'applied through the project\'s coordinator' })
  const w = await mountSuspended(ProposalCard, { props: { c } })
  expect(w.find('[data-testid="proposal-outcome"]').text()).toBe('Answered elsewhere: applied through the project\'s coordinator')
  expect(w.find('button').exists()).toBe(false)
})
