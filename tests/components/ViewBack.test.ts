import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { useRouter } from '#app'
import { useViewBack } from '~/composables/useViewBack'

const original = history.state
// The page being tested has a real history entry beneath it, not just
// a restored `back` field on the first entry in a fresh browsing context.
beforeAll(() => history.pushState(original, ''))
afterEach(() => {
  history.replaceState(original, '')
  vi.restoreAllMocks()
})

it('keeps Back busy and ignores a second tap until a slow route finishes', async () => {
  const router = useRouter()
  const pop = vi.spyOn(router, 'back').mockImplementation(() => {})
  history.replaceState({ back: '/board' }, '')
  const { back, pending } = useViewBack()
  await back()
  expect(pending.value).toBe(true)
  await back()
  expect(pop).toHaveBeenCalledOnce()
  await router.replace('/board')
  expect(pending.value).toBe(false)
})

// The header and browser share one stack: header must pop, never push or
// replace a valid predecessor, including after task/chat switches.
it.each(['/', '/board', '/board?machine=&task=demo%2F9', '/board?task=demo%2F9&view=chat', '/a/w1%3Ap1', '/t/w1%3At1'])(
  'header back traverses each internal predecessor: %s', back => {
    const router = useRouter()
    const pop = vi.spyOn(router, 'back').mockImplementation(() => {})
    const replace = vi.spyOn(router, 'replace').mockResolvedValue()
    const push = vi.spyOn(router, 'push').mockResolvedValue()
    history.replaceState({ back }, '')
    void useViewBack().back()
    expect(pop).toHaveBeenCalledOnce()
    expect(replace).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  },
)

it.each([null, {}, { back: null }, { back: '//example.org' }, { back: 'https://example.org' }])(
  'header back replaces an absent or external predecessor with Home: %j', state => {
    const router = useRouter()
    const pop = vi.spyOn(router, 'back').mockImplementation(() => {})
    const replace = vi.spyOn(router, 'replace').mockResolvedValue()
    history.replaceState(state, '')
    void useViewBack().back()
    expect(replace).toHaveBeenCalledExactlyOnceWith('/')
    expect(pop).not.toHaveBeenCalled()
  },
)
