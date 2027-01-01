import { expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import TaskMove from '~/components/TaskMove.vue'
import TaskSheet from '~/components/TaskSheet.vue'
import { menuState } from '~/composables/useUi'
import { initialState, planSteps, type StepState } from '#shared/pm/steps'
import { company, wherdr } from '#shared/pm/examples'
import { readBody, setResponseStatus } from 'h3'
import { cardOf, linkLabel, mainLink, type Card } from '#shared/pm/board'
import type { Task } from '#shared/pm/run'
import { AGENT_ENDED } from '#shared/pm/release'
import { refreshNotificationTray } from '~/utils/notificationTray'

const badge = 'Look at the screenshots, then merge: merge: the PR head is not the task\'s commit'
let release: () => void = () => {}
registerEndpoint('/api/pm/step-user', { method: 'POST', handler: async () => {
  await new Promise<void>((r) => { release = r })
  return { task: { id: 'WHR-1', step: { ...initialState(), started: true, at: 1, yourTurn: { reason: 'action', badge } } } }
} })

const card: Card = {
  id: 'WHR-1', project: 'WHR', title: 'A task', description: '', column: 'Merging', phase: 'working', step: 'merge', holder: 'none',
  yourTurn: 'Look at the screenshots, then merge', userLabel: 'Merge', tags: [], links: [], log: [], plan: [], state: { ...initialState(), started: true, at: 1 },
}
const stubs = { AppSheet: { template: '<section><slot /></section>' } }

it('explains why setup ran on the task sheet', async () => {
  const w = await mountSuspended(TaskSheet, { props: { card: { ...card, setupFallback: 'stale' } }, global: { stubs } })
  expect(w.text()).toContain('Setup ran instead of sharing: the install in the project folder is older than its lockfile')
  w.unmount()
})

function nextFrame() {
  const { promise, resolve } = Promise.withResolvers<number>()
  requestAnimationFrame(resolve)
  return promise
}

it('retries only an unconfirmed, still displayed task update on app recovery', async () => {
  let binding = { scope: 'a'.repeat(22), subscription: 'fixture-subscription' }
  const receipts: { views: unknown[]; reply: MessagePort }[] = []
  const postMessage = vi.fn((message, [reply]: MessagePort[] = []) => {
    if (message.type === 'push-tray-binding') reply!.postMessage(binding)
    if (message.type === 'push-tray-viewed') receipts.push({ views: message.views, reply: reply! })
  })
  const oldWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: Object.assign(new EventTarget(), { controller: { postMessage } }) })
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) { this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
    takeRecords() { return [] }
    disconnect() {}
  })
  const overlay = document.createElement('div')
  overlay.setAttribute('role', 'dialog')
  overlay.dataset.state = 'open'
  document.body.append(overlay)
  const update = { cause: 'idle:1:90', since: 100, reason: 'The worker stopped before saying it is done' }
  const w = await mountSuspended(TaskSheet, {
    attachTo: document.body,
    props: { card: { ...card, stall: update, stallView: 'occurrence-1', planUpdate: { at: 250, skipped: 'The plan file has uncommitted changes' } } },
    global: { stubs },
  })
  try {
    expect(w.get('[data-testid="task-stall-update"]').text()).toContain(update.reason)
    expect(w.get('[data-testid="task-plan-update"]').text()).toContain('The plan file has uncommitted changes')
    await nextFrame()
    expect(postMessage).not.toHaveBeenCalled()
    overlay.remove()
    const stall = { kind: 'stall', key: card.id, occurrence: 'occurrence-1' }
    const plan = { kind: 'plan', key: card.id, occurrence: '250' }
    await expect.poll(() => receipts.map(({ views }) => views)).toEqual([[stall, plan]])
    // The plan is confirmed, but the exact stall receipt was not.
    receipts[0]!.reply.postMessage({ accepted: [1] })
    await nextFrame()
    expect(receipts.map(({ views }) => views)).toEqual([[stall, plan]])

    document.body.append(overlay)
    refreshNotificationTray()
    await nextFrame()
    expect(receipts.map(({ views }) => views)).toEqual([[stall, plan]])

    overlay.remove()
    refreshNotificationTray()
    await expect.poll(() => receipts.map(({ views }) => views)).toEqual([[stall, plan], [stall]])
    // A lost reply does not pin the view in flight across recovery.
    refreshNotificationTray()
    await expect.poll(() => receipts.map(({ views }) => views)).toEqual([[stall, plan], [stall], [stall]])
    receipts[2]!.reply.postMessage({ accepted: [0] })
    await nextFrame()
    refreshNotificationTray()
    await nextFrame()
    expect(receipts.map(({ views }) => views)).toEqual([[stall, plan], [stall], [stall]])

    const nextStall = { ...stall, occurrence: 'occurrence-2' }
    await w.setProps({ card: { ...card, stall: update, stallView: nextStall.occurrence } })
    await expect.poll(() => receipts.map(({ views }) => views)).toEqual([[stall, plan], [stall], [stall], [nextStall]])
    binding = { ...binding, scope: 'b'.repeat(22) }
    refreshNotificationTray()
    await nextFrame()
    await nextFrame()
    expect(receipts.map(({ views }) => views)).toEqual([[stall, plan], [stall], [stall], [nextStall]])
  } finally {
    for (const receipt of receipts) receipt.reply?.close()
    overlay.remove()
    w.unmount()
    focus.mockRestore()
    vi.unstubAllGlobals()
    if (oldWorker) Object.defineProperty(navigator, 'serviceWorker', oldWorker)
    else Reflect.deleteProperty(navigator, 'serviceWorker')
  }
})

it('shows the merge running, then a refusal in plain words under the button and on the badge', async () => {
  const w = await mountSuspended(TaskSheet, { props: { card }, global: { stubs } })
  await w.get('[data-testid="step-user"]').trigger('click')
  await vi.waitFor(() => expect(w.find('[data-testid="step-user-busy"]').exists()).toBe(true))
  release()
  const said = 'The PR on GitHub is not at the task\'s latest commit'
  await vi.waitFor(() => expect(w.get('[data-testid="step-user-refused"]').text()).toContain(said))
  expect(w.find('[data-testid="step-user-busy"]').exists()).toBe(false)
  expect(w.find('[data-testid="task-badge"]').exists()).toBe(false) // said once, under the button
  // The board read again: the badge carries the refusal, phrased the same; a new step clears it.
  await w.setProps({ card: { ...card, yourTurn: badge } })
  expect(w.get('[data-testid="step-user-refused"]').text()).toContain(said)
  await w.setProps({ card: { ...card, yourTurn: 'Deploy' } })
  expect(w.find('[data-testid="step-user-refused"]').exists()).toBe(false)
  expect(w.get('[data-testid="task-badge"]').text()).toBe('Deploy')
  await w.setProps({ card: { ...card, yourTurn: 'Merge: merge: 2 check(s) failed' } })
  expect(w.get('[data-testid="task-badge"]').text()).toContain('2 check(s) failed on the PR: the agent is asked to fix them')
  w.unmount()
})

// Each case of a task waiting for the user opens on To do, with what it needs.
const plan = planSteps(wherdr, { type: 'visual' })
const at = (i: number, more: Partial<StepState> = {}): StepState => ({ ...initialState(), started: true, at: i, ...more })
const waiting = (more: Partial<Card>): Card => ({ ...card, plan, userLabel: undefined, ...more })
const cases: [string, Card, string, string[]][] = [
  ['a visual merge', waiting({
    yourTurn: 'Look at the screenshots, then merge', userLabel: 'Merge', links: [{ label: 'pr', url: 'https://github.com/o/r/pull/7' }],
    state: at(4, { yourTurn: { reason: 'user', badge: 'Look at the screenshots, then merge' }, rounds: { review: 1 }, shots: { work: [{ file: 'aaaaaaaaaaaa.png', phase: 'after', at: 1 }] } }),
  }), 'merge', ['todo-shots', 'step-user', 'todo-back', 'todo-pr', 'todo-review-note']],
  ['a decision after send-backs', waiting({
    yourTurn: 'Decide: review failed 4 times',
    state: at(3, { yourTurn: { reason: 'rounds', badge: 'Decide: review failed 4 times', advice: { outcome: 'round', why: 'New finding: x', options: ['round', 'split'], findings: [] } } }),
  }), 'decide', []],
  ['a stopped task', waiting({ yourTurn: 'Stopped by the user: wrong way', stopped: { by: 'the user', why: 'wrong way', at: 1 }, state: at(1) }), 'stopped', []],
  ['a step the user ends', waiting({ yourTurn: 'Deploy it', userLabel: 'Deployed', state: at(4, { yourTurn: { reason: 'user', badge: 'Deploy it' } }) }), 'step', ['step-user', 'todo-back']],
  ['an agent question', waiting({ yourTurn: 'Which port?', asks: { kind: 'question', text: 'Which port?' }, state: at(1) }), 'ask', []],
  ['a refused merge', waiting({ yourTurn: 'Merge: merge: 2 check(s) failed', state: at(4, { yourTurn: { reason: 'action', badge: 'Merge: merge: 2 check(s) failed' } }) }), 'refused', ['task-retry', 'task-more']],
  ['a blocked task', waiting({ yourTurn: 'WHR-2, which this task starts after, failed', phase: 'todo', state: undefined }), 'blocked', ['task-start']],
]

it.each(cases)('%s opens on To do with what it needs', async (_, c, kind, shown) => {
  const w = await mountSuspended(TaskSheet, { props: { card: c }, global: { stubs } })
  expect(w.get('[role="tab"][aria-selected="true"]').attributes('data-tab')).toBe('todo')
  expect(w.get('[data-testid="task-todo"]').attributes('data-todo')).toBe(kind)
  for (const id of shown) expect(w.find(`[data-testid="${id}"]`).exists(), id).toBe(true)
  if (kind === 'decide') expect(w.findAll('[data-choice]').map(b => b.attributes('data-choice'))).toEqual(['round', 'split'])
  if (kind === 'stopped') expect(w.findAll('[data-resume]').map(b => b.attributes('data-resume'))).toEqual(['continue', 'as-is', 'archive'])
  if (kind === 'ask') expect(w.get('[data-testid="task-badge"]').text()).toBe('Which port?')
  w.unmount()
})

it('a task not waiting for the user opens as before, on its description', async () => {
  const w = await mountSuspended(TaskSheet, { props: { card: { ...card, description: 'Do it', yourTurn: undefined, userLabel: undefined } }, global: { stubs } })
  expect(w.get('[role="tab"][aria-selected="true"]').attributes('data-tab')).toBe('description')
  expect(w.find('[data-tab="todo"]').exists()).toBe(false)
  w.unmount()
})

// A PR the worker opened with its own tool (Bitbucket here), given as the pr step's link proof.
it('a link proof that is a PR shows Open the PR at the merge step and on the card', async () => {
  const url = 'https://bitbucket.org/example-org/example-repo/pull-requests/12'
  const task: Task = {
    id: 'WHR-1', project: 'WHR', title: 'A task', description: '', type: 'feature', state: 'working',
    step: { ...initialState(), started: true, at: 4, proofs: { pr: { link: url } }, yourTurn: { reason: 'user', badge: 'Merge the PR on Bitbucket' } },
  }
  const c = cardOf(task, planSteps(company, { type: 'feature' }), [])
  expect(mainLink(c)).toEqual({ label: 'PR', url })
  expect(linkLabel(mainLink(c)!)).toBe('PR #12')
  const w = await mountSuspended(TaskSheet, { props: { card: c }, global: { stubs } })
  expect(w.get('[data-testid="task-todo"]').attributes('data-todo')).toBe('step')
  expect(w.get('[data-testid="todo-pr"]').attributes('href')).toBe(url)
  expect(w.get('[data-testid="step-user"]').text()).toBe('I merged it')
  w.unmount()
  // A proof stored with the note's closing period is still the PR.
  const dotted = cardOf({ ...task, step: { ...task.step!, proofs: { pr: { link: `${url}.` } } } }, planSteps(company, { type: 'feature' }), [])
  expect(linkLabel(mainLink(dotted)!)).toBe('PR #12')
})

let sentBack: unknown
let backGo: () => void = () => {}
registerEndpoint('/api/pm/step-back', { method: 'POST', handler: async (e) => { sentBack = await readBody(e); await new Promise<void>((r) => { backGo = r }); return { task: {} } } })
it('a step the user ends is sent back with a note too', async () => {
  sentBack = undefined
  const w = await mountSuspended(TaskSheet, { props: { card: cases.find(c => c[2] === 'step')![1] }, global: { stubs } })
  await w.get('textarea[data-testid="todo-back-note"]').setValue('Deploy to staging first')
  await w.get('[data-testid="todo-back"]').trigger('submit')
  await vi.waitFor(() => expect(sentBack).toEqual({ id: 'WHR-1', note: 'Deploy to staging first' }))
  backGo()
  await vi.waitFor(() => expect(w.get('[data-testid="todo-back-send"]').text()).toBe('Sent back'))
  w.unmount()
})

it('a decision or a stopped task has no Send back', async () => {
  for (const k of ['decide', 'stopped']) {
    const w = await mountSuspended(TaskSheet, { props: { card: cases.find(c => c[2] === k)![1] }, global: { stubs } })
    expect(w.find('[data-testid="todo-back"]').exists(), k).toBe(false)
    w.unmount()
  }
})

it('a step with no agent step before it has no Send back', async () => {
  const first = [{ ...plan[0]!, holder: 'none' as const, ends: 'user' as const }, ...plan.slice(1)]
  const w = await mountSuspended(TaskSheet, { props: { card: waiting({ plan: first, userLabel: 'Approve', state: at(0, { yourTurn: { reason: 'user', badge: 'Approve' } }) }) }, global: { stubs } })
  expect(w.find('[data-testid="todo-back"]').exists()).toBe(false)
  w.unmount()
})

it('a visual merge is sent back with a note: Send back alone loads until the server answered, then says Sent back', async () => {
  const w = await mountSuspended(TaskSheet, { props: { card: cases[0]![1] }, global: { stubs } })
  await w.get('textarea[data-testid="todo-back-note"]').setValue('The button is cut on the phone')
  await w.get('[data-testid="todo-back"]').trigger('submit')
  const send = () => w.get('[data-testid="todo-back-send"]')
  // At once, before the server answered: loading and disabled; the step's button disabled, not loading.
  expect([send().html().includes('animate-spin'), send().attributes('disabled')]).toEqual([true, ''])
  expect([w.get('[data-testid="step-user"]').html().includes('animate-spin'), w.get('[data-testid="step-user"]').attributes('disabled')]).toEqual([false, ''])
  await vi.waitFor(() => expect(sentBack).toEqual({ id: 'WHR-1', note: 'The button is cut on the phone' }))
  backGo()
  await vi.waitFor(() => expect(send().text()).toBe('Sent back'))
  expect([send().classes().includes('confirmed'), send().html().includes('animate-spin')]).toEqual([true, false])
  await vi.waitFor(() => expect(send().text()).toBe('Send back'))
  w.unmount()
})

// A review over its time limit, its reviewer gone: one plain sentence and Restart the review.
let restarted: unknown
registerEndpoint('/api/pm/review-restart', { method: 'POST', handler: async (e) => { restarted = await readBody(e); return { task: {} } } })
it('a stalled review says why in plain words and restarts the review', async () => {
  const review = plan.findIndex(p => p.id === 'review')
  const c = waiting({ holder: 'reviewer', step: 'review', yourTurn: 'Check review: over 45m', state: at(review, { yourTurn: { reason: 'timeout', badge: 'Check review: over 45m' } }) })
  const w = await mountSuspended(TaskSheet, { props: { card: c }, global: { stubs } })
  expect(w.get('[data-testid="task-todo"]').attributes('data-todo')).toBe('review')
  expect(w.get('[data-testid="task-badge"]').text()).toBe('The reviewer stopped without giving a verdict. Restart the review to review the PR\'s latest commit again.')
  await w.get('[data-testid="todo-review-restart"]').trigger('click')
  await vi.waitFor(() => expect(restarted).toEqual({ id: 'WHR-1' }))
  // A reviewer that exited right after starting: the task waits on that failure, the restart is offered too.
  await w.setProps({ card: { ...c, yourTurn: 'The reviewer (claude) stopped right after starting', state: at(review) } })
  expect(w.get('[data-testid="task-todo"]').attributes('data-todo')).toBe('review')
  w.unmount()
})

// A deploy the coordinator holds, past its time limit: what waits, and Ask the coordinator.
let asked: unknown
registerEndpoint('/api/pm/ask-coordinator', { method: 'POST', handler: async (e) => { asked = await readBody(e); return { task: {} } } })
it('a coordinator-held step past its limit says what waits and asks the coordinator', async () => {
  const deploy = planSteps(company, { type: 'feature' })
  const over = { reason: 'timeout' as const, badge: 'Check deploy: over 90m' }
  const c = waiting({ plan: deploy, holder: 'coordinator', step: 'deploy', yourTurn: over.badge, state: at(5, { since: Date.now() - 100 * 60_000, yourTurn: over }) })
  const w = await mountSuspended(TaskSheet, { props: { card: c }, global: { stubs } })
  expect(w.get('[data-testid="task-todo"]').attributes('data-todo')).toBe('coordinator')
  expect(w.get('[data-testid="task-badge"]').text()).toBe('Waiting for the coordinator to check the deploy')
  expect(w.get('[data-testid="todo-coordinator-wait"]').text()).toBe('At this step for 1 h 40 min')
  expect(w.find('[data-testid="task-more"]').exists()).toBe(true)
  await w.get('[data-testid="todo-ask-coordinator"]').trigger('click')
  await vi.waitFor(() => expect(asked).toEqual({ id: 'WHR-1' }))
  // The task read again: asked, off Your turn.
  await w.setProps({ card: { ...c, yourTurn: undefined, state: at(5, { since: 1 }), log: [{ at: 2, by: 'user', text: 'asked the coordinator to check the deploy step' }] } })
  expect(w.get('[data-testid="todo-ask-coordinator"]').text()).toBe('Asked')
  expect(w.get('[data-testid="todo-ask-coordinator"]').attributes()).toHaveProperty('disabled')
  w.unmount()
})

it('shows the spec changes under the description, newest last', async () => {
  const specNotes = [{ at: 1, by: 'coordinator CO', text: 'Keep the light theme.' }, { at: 2, by: 'coordinator CO', text: 'No toggle.' }]
  const w = await mountSuspended(TaskSheet, { props: { card: { ...card, yourTurn: undefined, description: 'A dark theme.', specNotes } }, global: { stubs } })
  await w.get('[data-tab="description"]').trigger('click')
  const html = w.get('[data-testid="task-panel"]').html()
  expect(html.indexOf('task-description')).toBeLessThan(html.indexOf('task-spec-notes'))
  expect(w.findAll('.task-spec-note').map(n => n.text().split(' ').slice(-2).join(' '))).toEqual(['light theme.', 'No toggle.'])
  w.unmount()
})

it('renders the description as Markdown, with no raw HTML', async () => {
  const description = 'Intro with **bold** and `npm test`.\n\n- one\n- two\n\n<img src=x onerror="alert(1)"><script>alert(2)</script><b style="color:red">raw</b>'
  const w = await mountSuspended(TaskSheet, { props: { card: { ...card, yourTurn: undefined, description } }, global: { stubs } })
  await w.get('[data-tab="description"]').trigger('click')
  const desc = w.get('[data-testid="task-description"]')
  expect(desc.find('strong').text()).toBe('bold')
  expect(desc.find('code').text()).toBe('npm test')
  expect(desc.find('code').attributes('role')).toBeUndefined() // not a chat control here
  expect(desc.findAll('li').map(li => li.text())).toEqual(['one', 'two'])
  expect(desc.find('script').exists()).toBe(false)
  expect(desc.find('[onerror]').exists()).toBe(false)
  expect(desc.find('[style]').exists()).toBe(false)
  expect(desc.text()).toContain('<script>alert(2)</script>') // shown as text
  w.unmount()
})

it('a merge step shows the worker\'s and the reviewer\'s notes, full width, folded, with Show more, as tabs on the phone', async () => {
  const report = 'Added the **notes**.\n\n- Done when: both notes show\n- Tested: `npx vitest related`\n\nMore lines\n\nAnd more'
  const fixed = { id: 'cut', severity: 'major' as const, title: 'Button cut on the phone', where: 'app/x.vue:3', proof: 'shot' }
  const c = waiting({
    yourTurn: 'Look at the screenshots, then merge', userLabel: 'Merge',
    state: at(4, { yourTurn: { reason: 'user', badge: 'Look at the screenshots, then merge' }, rounds: { review: 1 }, proofs: { work: { report } },
      reviews: { review: [{ findings: [fixed] }] }, minor: { review: [{ id: 'name', severity: 'minor', title: 'A clearer name' }] } }),
  })
  // Tall content: FoldText folds it (the test DOM has no layout).
  const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000)
  const w = await mountSuspended(TaskSheet, { props: { card: c }, global: { stubs } })
  const worker = w.get('[data-testid="todo-worker-note"]'), review = w.get('[data-testid="todo-review-note"]')
  expect(worker.text()).toContain('Worker\'s note')
  expect(worker.find('strong').text()).toBe('notes') // Markdown
  expect(review.text()).toContain('Review passed, 1 send-back.')
  expect(review.findAll('li').map(li => li.text())).toEqual(['[major] Button cut on the phone (app/x.vue:3)', 'A clearer name'])
  for (const n of [worker, review]) {
    expect(n.find('.msg-fold').classes()).toContain('folded')
    expect(n.get('.msg-fold-btn').text()).toBe('Show more')
  }
  await worker.get('.msg-fold-btn').trigger('click')
  expect(worker.find('.msg-fold').classes()).not.toContain('folded')
  // Full width, stacked; on the phone (CSS) Worker / Reviewer tabs pick the one shown.
  const notes = w.get('[data-testid="todo-notes"]')
  expect(notes.findAll('[role="tab"]').map(t => t.text())).toEqual(['Worker', 'Reviewer'])
  expect(notes.attributes('data-shown')).toBe('worker')
  await notes.get('[data-note="review"]').trigger('click')
  expect(notes.attributes('data-shown')).toBe('review')
  expect(notes.get('[data-note="review"]').attributes('aria-selected')).toBe('true')
  tall.mockRestore()
  w.unmount()
})

// An approved merge, from the task the server keeps: the same on any device and after a reload.
const approvedCard = (step: Partial<StepState>, more: Partial<Task> = {}) => cardOf({
  id: 'WHR-3', project: 'WHR', title: 'Approved', description: '', type: 'visual', state: 'working', createdAt: 1,
  step: at(4, { approved: { by: 'user', at: 1 }, shots: { work: [{ file: 'aaaaaaaaaaaa.png', phase: 'after', at: 1 }] }, ...step }), ...more,
}, plan, [])

it('an approved merge keeps Merge loading with what it waits for, until it merges or fails', async () => {
  // Second in the merge queue, its last try refused by the queue (not the user's): loading, no Try again.
  const queued = approvedCard({ yourTurn: { reason: 'action', badge: 'Merge: merge: checks still running', error: 'merge: checks still running' } }, { queue: 2 })
  for (let reload = 0; reload < 2; reload++) {
    const w = await mountSuspended(TaskSheet, { props: { card: queued }, global: { stubs } })
    expect(w.get('[data-testid="task-todo"]').attributes('data-todo')).toBe('merge')
    expect(w.get('[data-testid="step-user"]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-testid="step-user-waits"]').text()).toBe('Waiting: 2nd in merge queue')
    expect(w.find('[data-testid="task-retry"]').exists()).toBe(false)
    w.unmount()
  }
  // Its machine offline: said under the button.
  const offline = await mountSuspended(TaskSheet, { props: { card: { ...approvedCard({}), held: 'its machine is offline' } }, global: { stubs } })
  expect(offline.get('[data-testid="step-user-waits"]').text()).toBe('Waiting: its machine is offline')
  offline.unmount()
  // Merged: no longer Your turn, no button.
  const merged = await mountSuspended(TaskSheet, { props: { card: approvedCard({ done: true }) }, global: { stubs } })
  expect(merged.find('[data-testid="task-todo"]').exists()).toBe(false)
  expect(merged.find('[data-testid="step-user"]').exists()).toBe(false)
  merged.unmount()
  // Failed, out of the queue: the user's again, Try again enabled with the reason in plain words.
  const failed = await mountSuspended(TaskSheet, { props: { card: approvedCard({ yourTurn: { reason: 'action', badge: 'Merge: merge: 2 check(s) failed', error: 'merge: 2 check(s) failed' } }) }, global: { stubs } })
  expect(failed.get('[data-testid="task-retry"]').attributes('disabled')).toBeUndefined()
  expect(failed.get('[data-testid="task-badge"]').text()).toContain('2 check(s) failed')
  expect(failed.find('[data-testid="step-user-waits"]').exists()).toBe(false)
  failed.unmount()
})

// An approved merge stuck on a conflict no agent solves: no spinner, why in plain words, Start the worker.
let startedWorker: unknown
registerEndpoint('/api/pm/worker-start', { method: 'POST', handler: async (e) => { startedWorker = await readBody(e); return { task: {} } } })
it('an approved merge stuck on its conflict offers Start the worker instead of a spinner', async () => {
  const w = await mountSuspended(TaskSheet, { props: { card: approvedCard({ catchUp: { base: 'v3', from: 'abc1234', at: 0 } }) }, global: { stubs } })
  expect(w.get('[data-testid="step-user"]').html()).not.toContain('animate-spin')
  expect(w.find('[data-testid="step-user-waits"]').exists()).toBe(false)
  expect(w.get('[data-testid="step-user-stuck"]').text()).toBe('Its PR conflicts with v3 and no agent is solving it. Start the worker to solve the conflict; the merge then goes on.')
  await w.get('[data-testid="todo-worker-start"]').trigger('click')
  await vi.waitFor(() => expect(startedWorker).toEqual({ id: 'WHR-3' }))
  // Its worker on it: no button, the merge waits as before.
  await w.setProps({ card: approvedCard({ catchUp: { base: 'v3', from: 'abc1234', at: 0 }, agent: { kind: 'catch-up', at: 1 } }) })
  expect(w.find('[data-testid="todo-worker-start"]').exists()).toBe(false)
  w.unmount()
  // Its worker ended after its revival, no coordinator to take it: the user's turn, and still Start the worker.
  const ended = approvedCard({ catchUp: { base: 'v3', from: 'abc1234', at: 0 }, agent: { kind: 'catch-up', at: 1, revived: 2, waits: AGENT_ENDED, told: 'user' } })
  expect(ended.yourTurn).toBe(AGENT_ENDED)
  const u = await mountSuspended(TaskSheet, { props: { card: ended }, global: { stubs } })
  expect(u.get('[data-testid="task-badge"]').text()).toBe('The merge waits for its worker')
  expect(u.get('[data-testid="step-user-stuck"]').text()).toContain('Its worker ended')
  startedWorker = undefined
  await u.get('[data-testid="todo-worker-start"]').trigger('click')
  await vi.waitFor(() => expect(startedWorker).toEqual({ id: 'WHR-3' }))
  u.unmount()
})

it('links a step\'s commit to the repository of its own PR, not a task-level link to another one', async () => {
  const sha = '0123456789abcdef0123456789abcdef01234567'
  const c: Card = { ...card, yourTurn: undefined, userLabel: undefined, plan: planSteps(wherdr, { type: 'simple' }),
    links: [{ label: 'PR', url: 'https://github.com/example/other/pull/12' }, { label: 'PR', url: 'https://github.com/example/task/pull/34' }],
    state: { ...initialState(), started: true, at: 2, proofs: { work: { commit: sha, link: 'https://github.com/example/task/pull/34' } } } }
  const w = await mountSuspended(TaskSheet, { props: { card: c }, global: { stubs } })
  await w.get('[data-tab="plan"]').trigger('click')
  expect(w.get('[data-proof="commit"] a').attributes('href')).toBe(`https://github.com/example/task/commit/${sha}`)
  w.unmount()
})

it('To do shows the TL;DR, the screenshots under it, then a link to Comments (the reports in order); History merges the log', async () => {
  const report = 'Built **it**.'
  const log = [
    { at: 1, by: 'worker claude opus', text: 'work: done' },
    { at: 2, by: 'engine', text: 'review: sent to the reviewer' },
    { at: 3, by: 'reviewer codex gpt', text: 'review: verdict, 1 finding(s)' },
    { at: 4, by: 'worker claude opus', text: 'work: done' },
    { at: 5, by: 'reviewer codex gpt', text: 'review: verdict, 0 finding(s)' },
  ]
  const workReports = [{ step: 'work', text: 'First *try*.' }, { step: 'work', text: report }]
  const c = waiting({
    description: 'Do it', log, workReports, yourTurn: 'Look at the screenshots, then merge', userLabel: 'Merge', tldr: '- Adds a **CSV** export.\n- Merge goes to v3.',
    state: at(4, { yourTurn: { reason: 'user', badge: 'Look at the screenshots, then merge' }, proofs: { work: { report } }, reviews: { review: [{ findings: [{ id: 'f', severity: 'major', title: 'Cut', proof: 'p' }] }] }, minor: { review: [] },
      shots: { work: [{ file: 'aaaaaaaaaaaa.png', phase: 'after', at: 1 }] } }),
  })
  const w = await mountSuspended(TaskSheet, { props: { card: c }, global: { stubs } })
  expect(w.findAll('[role="tab"]').map(t => t.attributes('data-tab'))).toEqual(['todo', 'description', 'plan', 'comments', 'history'])
  const todo = w.get('[data-testid="task-todo"]').html()
  expect(w.get('[data-testid="todo-tldr"] strong').text()).toBe('CSV')
  expect(w.find('[data-testid="todo-notes"]').exists()).toBe(false)
  expect(todo.indexOf('todo-tldr')).toBeLessThan(todo.indexOf('todo-shots'))
  expect(todo.indexOf('todo-shots')).toBeLessThan(todo.indexOf('todo-comments'))
  await w.get('[data-testid="todo-comments"]').trigger('click')
  expect(w.get('[role="tab"][aria-selected="true"]').attributes('data-tab')).toBe('comments')
  const comments = w.get('[data-testid="task-comments"]')
  // Every report as it arrived, the first one too.
  const said = comments.findAll('[data-kind]')
  expect(said.map(li => li.attributes('data-label'))).toEqual(['Done', 'Sent back', 'Fixed', 'Passed'])
  expect(said[0]!.find('em').text()).toBe('try')
  expect(said[2]!.find('strong').text()).toBe('it')
  await w.get('[data-tab="history"]').trigger('click')
  const history = w.get('[data-testid="task-history"]')
  expect(history.findAll('[data-kind]').map(li => li.attributes('data-label') ?? 'line')).toEqual(['Done', 'line', 'Sent back', 'Fixed', 'Passed'])
  expect(history.get('.routine').text()).toContain('review: sent to the reviewer')
  expect(w.find('[data-testid="task-summary"]').exists()).toBe(false)
  w.unmount()
  // A new TL;DR waiting for the pace: the notes, with a word.
  const held = await mountSuspended(TaskSheet, { props: { card: { ...c, tldr: undefined, tldrWaits: true } }, global: { stubs } })
  expect(held.get('[data-testid="todo-tldr-waits"]').text()).toBe('TL;DR waits for the pace')
  expect(held.find('[data-testid="todo-worker-note"]').exists()).toBe(true)
  held.unmount()
})

it('shows the PR as a badge on the branch line, in the header once that line scrolls away, not again under the description', async () => {
  let seen: (e: { isIntersecting: boolean }[]) => void = () => {}
  vi.stubGlobal('IntersectionObserver', class { constructor(cb: typeof seen) { seen = cb } observe() {} disconnect() {} })
  const url = 'https://github.com/example/task/pull/646'
  const c: Card = { ...card, yourTurn: undefined, userLabel: undefined, branch: 'feature/x', pr: { base: 'develop' }, description: 'Do it', tags: ['ui'],
    links: [{ label: 'Jira', url: 'https://jira.example.com/browse/X-1' }, { label: 'PR', url }] }
  const withLead = { AppSheet: { template: '<section><header><slot name="lead" /></header><slot /></section>' } }
  const w = await mountSuspended(TaskSheet, { props: { card: c }, global: { stubs: withLead } })
  const badge = w.get('[data-testid="task-branch-row"] [data-testid="task-pr"]')
  expect([badge.attributes('href'), badge.attributes('target'), badge.text()]).toEqual([url, '_blank', 'PR #646open'])
  expect(w.find('header [data-testid="task-pr-head"]').exists()).toBe(false)
  seen([{ isIntersecting: false }])
  await nextTick()
  expect(w.get('header [data-testid="task-pr-head"]').attributes('href')).toBe(url)
  expect(w.get('[data-testid="task-links"]').findAll('a').map(a => a.text())).toEqual(['Jira'])
  w.unmount()
  const none = await mountSuspended(TaskSheet, { props: { card: { ...c, links: [] } }, global: { stubs: withLead } })
  expect(none.find('[data-testid="task-pr"]').exists()).toBe(false)
  none.unmount()
  vi.unstubAllGlobals()
})

it('the header: the step\'s button first, Stop only while the step\'s agent runs, Check on GitHub and Report a problem in the ⋯ menu', async () => {
  const merge = waiting({
    yourTurn: 'Look at the screenshots, then merge', userLabel: 'Merge', links: [{ label: 'pr', url: 'https://github.com/o/r/pull/7' }],
    state: at(4, { yourTurn: { reason: 'user', badge: 'Look at the screenshots, then merge' }, proofs: { pr: { link: 'https://github.com/o/r/pull/7' } } }),
  })
  const w = await mountSuspended(TaskSheet, { props: { card: merge }, global: { stubs } })
  expect(w.get('.task-sheet-actions').element.firstElementChild!.getAttribute('data-testid')).toBe('step-user')
  expect(w.get('[data-testid="task-todo"]').find('[data-testid="step-user"]').exists()).toBe(false)
  expect(w.get('[data-testid="task-pr-state"]').text()).toBe('open')
  expect(w.find('[data-testid="task-stop"]').exists()).toBe(false)
  expect(w.find('[data-testid="task-times"]').exists()).toBe(false)
  await w.get('[data-testid="task-more"] button').trigger('click')
  expect(menuState.items.map(i => i.label)).toEqual(['Check on GitHub', 'Report a problem'])
  // The worker's conversation still open at the merge step: no Stop; an agent holding the step: Stop.
  await w.setProps({ card: { ...merge, agents: { worker: 'core-1' } } })
  expect(w.find('[data-testid="task-stop"]').exists()).toBe(false)
  await w.setProps({ card: { ...merge, terminal: 'core-1' } })
  expect(w.find('[data-testid="task-stop"]').exists()).toBe(true)
  w.unmount()
})

let moveBody: unknown, moveAnswer = { error: 'machine-b is not ready: no clone', code: 'refused' }
registerEndpoint('/api/pm/task-move', { method: 'POST', handler: async (e) => {
  moveBody = await readBody(e)
  setResponseStatus(e, 409)
  return moveAnswer
} })

it('Move to…: only with card.move, disabled with its reason, says what becomes of the conversation before it posts, shows the refusal', async () => {
  const w = await mountSuspended(TaskSheet, { props: { card: { ...card, yourTurn: undefined, userLabel: undefined } }, global: { stubs } })
  expect(w.find('[data-testid="task-more"]').exists()).toBe(false)
  const move = { from: 'host-a', to: [{ key: 'b', label: 'machine-b', online: true }, { key: 'c', label: 'machine-c', online: false }] }
  const openMenu = async () => {
    await w.get('[data-testid="task-more"] button').trigger('click')
    return menuState.items.find(i => i.label === 'Move to…')!
  }
  await w.setProps({ card: { ...w.props('card'), move: { ...move, refused: 'WHR-1 waits for you', failed: 'push: rejected' } } })
  expect(await openMenu()).toMatchObject({ disabled: true, desc: 'WHR-1 waits for you' })
  expect(w.get('[data-testid="task-move-failed"]').text()).toBe('The last move failed: push: rejected')
  await w.setProps({ card: { ...w.props('card'), move } })
  expect(w.find('[data-testid="task-move-failed"]').exists()).toBe(false)
  ;(await openMenu()).run!()
  await vi.waitFor(() => expect(w.find('[data-testid="task-move-talk"]').exists()).toBe(true))
  expect(w.find('[data-testid="task-move-warning"]').exists()).toBe(false)
  await w.setProps({ card: { ...w.props('card'), move: { ...move, fresh: true } } })
  expect(w.get('[data-testid="task-move-warning"]').text()).toContain('The conversation does not go across')
  expect(w.get('[data-machine="c"]').attributes('disabled')).toBeDefined()
  expect(w.get('[data-machine="b"]').attributes('aria-pressed')).toBe('true')
  expect(moveBody).toBeUndefined()
  await w.get('[data-testid="task-move-confirm"]').trigger('submit')
  await vi.waitFor(() => expect(w.get('[data-testid="task-move-error"]').text()).toContain('machine-b is not ready: no clone'))
  expect(moveBody).toEqual({ id: 'WHR-1', machine: 'b', talk: false })
  // The board now knows it too: the reason is said once.
  await w.setProps({ card: { ...w.props('card'), move: { ...move, to: [{ ...move.to[0]!, unready: 'no clone' }] } } })
  expect(w.get('[data-machine="b"]').text()).toBe('machine-bNot ready')
  w.unmount()
})

it('Move to…: the machine picked is never swapped for another; a conversation that cannot go across is asked about', async () => {
  const to = (b: boolean, c: boolean) => ({ from: 'host-a', to: [{ key: 'b', label: 'machine-b', online: b }, { key: 'c', label: 'machine-c', online: c }] })
  const w = await mountSuspended(TaskMove, { props: { card: { ...card, move: to(true, true) } } })
  await w.get('[data-machine="b"]').trigger('click')
  await w.setProps({ card: { ...card, move: to(false, true) } })
  expect(w.get('[data-testid="task-move-yes"]').attributes('disabled')).toBeDefined()
  moveBody = undefined
  await w.get('[data-testid="task-move-confirm"]').trigger('submit')
  expect(moveBody).toBeUndefined()
  await w.setProps({ card: { ...card, move: to(true, true) } })
  moveAnswer = { error: 'Its conversation cannot go across: gone', code: 'conversation_stays' }
  await w.get('[data-testid="task-move-confirm"]').trigger('submit')
  await vi.waitFor(() => expect(w.find('[data-testid="task-move-warning"]').exists()).toBe(true))
  expect(moveBody).toEqual({ id: 'WHR-1', machine: 'b', talk: true })
  await w.get('[data-testid="task-move-confirm"]').trigger('submit')
  await vi.waitFor(() => expect(moveBody).toEqual({ id: 'WHR-1', machine: 'b', talk: false }))
  w.unmount()
})

it('Move to…: only a stopped task says that the move starts it again', async () => {
  const move = { from: 'host-a', to: [{ key: 'b', label: 'machine-b', online: true }] }
  const w = await mountSuspended(TaskMove, { props: { card: { ...card, move } } })
  expect(w.text()).not.toContain('starts it again')
  await w.setProps({ card: { ...card, move, stopped: { by: 'user', why: 'later', at: 1 } } })
  expect(w.text()).toContain('This task is stopped: moving it starts it again on the new machine.')
  w.unmount()
})

// The sheet's close cross is shown (not hidden) and closes it.
it('shows the close button, and a click closes the sheet', async () => {
  const w = await mountSuspended(TaskSheet, { props: { card }, attachTo: document.body })
  const close = await vi.waitFor(() => { const b = document.querySelector<HTMLButtonElement>('.hw-sheet-close'); expect(b).not.toBeNull(); return b! })
  close.click()
  await vi.waitFor(() => expect(w.emitted('closed')).toBeTruthy())
  w.unmount()
})

it('shows the user\'s direct reply to the agent until it reports again', async () => {
  const at = new Date(2026, 0, 1, 14, 32).getTime()
  const w = await mountSuspended(TaskSheet, { props: { card: { ...card, replied: { at, role: 'worker', said: 'use squash' } } }, global: { stubs } })
  expect(w.get('[data-testid="task-replied"]').text()).toBe('You replied to the agent at 14:32: use squash')
  await w.setProps({ card })
  expect(w.find('[data-testid="task-replied"]').exists()).toBe(false)
  w.unmount()
})

let githubChecks = 0
registerEndpoint('/api/pm/task-check', { method: 'POST', handler: () => { githubChecks++; return { check: { outcome: 'open', text: 'Still open', url: 'https://example.com/pr/1' } } } })

it('waits for the whole card before running Check on GitHub', async () => {
  const w = await mountSuspended(TaskSheet, { props: { card, loading: true, checking: true }, global: { stubs } })
  expect(w.find('[data-testid="task-sheet-loading"]').exists()).toBe(true)
  await new Promise(r => setTimeout(r, 50))
  expect(githubChecks).toBe(0)
  await w.setProps({ loading: false })
  await vi.waitFor(() => expect(w.get('[data-testid="task-check-result"]').text()).toContain('Still open'))
  expect(githubChecks).toBe(1)
  w.unmount()
})
