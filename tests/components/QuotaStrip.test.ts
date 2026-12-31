// Home quota strip: one row per provider. The compact layout (main.css) puts
// each window's label and percentage together, then a thin bar, then the
// reset time; every piece must still be there, with the urgency and
// unknown-value states.
import { afterEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import QuotaStrip from '~/components/QuotaStrip.vue'
import { quotaNow } from '~/composables/useQuotas'
import { quotaDisplay } from '~/composables/useHerdr'
import { resetText, type QuotaRow } from '~/utils/quotas'

const now = Date.now()
const win = (used: number, inMin: number, minutes: number) => ({ used, resetsAt: now + inMin * 60000, minutes })

function rows(): QuotaRow[] {
  return [
    { key: 'claude', agent: 'claude', q: { five: win(16, 132, 300), week: win(49, 3 * 1440, 10080), at: now - 20000 } },
    // Read two hours ago: its week has reset since.
    { key: 'codex', agent: 'codex', q: { five: win(90, 47, 300), week: win(62, -60, 10080), at: now - 2 * 3600000 } },
  ]
}

afterEach(() => { quotaDisplay.value = 'left' })

describe('QuotaStrip', () => {
  it('keeps icon, reading age, both windows with percentage, bar and reset time per provider', async () => {
    quotaNow.value = now
    const w = await mountSuspended(QuotaStrip, { props: { rows: rows() } })
    const lines = w.findAll('.quota-row')
    expect(lines).toHaveLength(2)

    const claude = lines[0]!
    expect(claude.find('.quota-who .avatar').exists()).toBe(true)
    expect(claude.find('.quota-who small').text()).toBe('< 1 min')
    const [five, week] = claude.findAll('.quota')
    // Label and percentage share one group, followed by the bar, then the reset.
    expect(five!.element.children[0]!.className).toBe('quota-top')
    expect(five!.element.children[1]!.className).toBe('quota-bar')
    expect(five!.element.children[2]!.className).toBe('quota-reset')
    expect(five!.find('.quota-label').text()).toBe('5 h')
    expect(five!.find('.quota-top b').text()).toBe('84% left')
    expect(five!.find('.quota-bar i').attributes('style')).toContain('width: 84%')
    expect(five!.find('.quota-reset').text()).toBe(resetText(rows()[0]!.q.five!, now, 'en'))
    expect(week!.find('.quota-top b').text()).toBe('51% left')
    // Beyond 24 h the reset carries the day.
    expect(week!.find('.quota-reset').text()).toMatch(/^\S+ \S/)
    expect(claude.classes()).not.toContain('stale')
  })

  it('distinguishes omp readings, shows GLM age and automatic refresh, and follows left/used', async () => {
    quotaNow.value = now
    const w = await mountSuspended(QuotaStrip, { props: { rows: [
      { key: 'glm', agent: 'glm', omp: true, q: { five: win(75, 60, 300), week: win(10, -30, 10080), at: now - 2 * 3600000 } },
      { key: 'omp:codex', agent: 'codex', omp: true, q: { five: null, week: win(30, 300, 10080), at: now } },
    ] } })
    const [glm, codex] = w.findAll('.quota-row')
    expect(glm!.find('.quota-who').text()).toContain('GLM')
    expect(glm!.find('.quota-who').attributes('title')).toContain('Z.AI/GLM')
    expect(glm!.find('.quota-who small').text()).toBe('2 h')
    expect(glm!.find('.quota-tip').text()).toBe('Last read 2 h ago: omp checks automatically every 10 minutes')
    expect(codex!.find('.quota-who').text()).toContain('omp')
    expect(codex!.find('.quota-wide b').text()).toBe('70% left')
    expect(glm!.find('.quota-top b').text()).toBe('25% left')
    quotaDisplay.value = 'used'
    await w.vm.$nextTick()
    expect(glm!.find('.quota-top b').text()).toBe('75% used')
    expect(codex!.find('.quota-bar i').attributes('style')).toContain('width: 30%')
  })

  it('shows the urgency, the old reading and the reset since the reading', async () => {
    quotaNow.value = now
    const w = await mountSuspended(QuotaStrip, { props: { rows: rows() } })
    const codex = w.findAll('.quota-row')[1]!
    expect(codex.classes()).toContain('stale')
    expect(codex.find('.quota-who small').text()).toBe('2 h')
    const [five, week] = codex.findAll('.quota')
    expect(five!.classes()).toContain('hi')
    expect(five!.find('.quota-top b').text()).toBe('10% left')
    expect(five!.classes()).not.toContain('guessed')
    // Reset since the reading: value unknown, `?` on a dashed bar, how to
    // refresh in its tooltip; no sentence under the row.
    expect(week!.classes()).toContain('guessed')
    expect(week!.find('.quota-top b').text()).toBe('?')
    expect(week!.attributes('aria-label')).toBe('Last read 2 h ago: send a message to a Codex agent to refresh')
    await week!.trigger('click')
    expect(week!.classes()).toContain('open')
    expect(week!.find('[role="tooltip"]').text()).toBe('Last read 2 h ago: send a message to a Codex agent to refresh')
    expect(week!.find('.quota-reset').text().toLowerCase()).toBe('reset')
    expect(codex.find('[data-testid="quota-note"]').exists()).toBe(false)
  })

  it('a window read longer ago than it lasts shows `?`, the other window its value', async () => {
    quotaNow.value = now
    const q = { five: { used: 20, resetsAt: null, minutes: 300 }, week: win(30, 3 * 1440, 10080), at: now - 2 * 86400000 }
    const w = await mountSuspended(QuotaStrip, { props: { rows: [{ key: 'codex', agent: 'codex', q }] } })
    const [five, week] = w.findAll('.quota')
    expect([five!.find('.quota-top b').text(), week!.find('.quota-top b').text()]).toEqual(['?', '70% left'])
    expect(five!.attributes('aria-label')).toBe('Last read 2 d ago: send a message to a Codex agent to refresh')
  })

  it('the word follows Settings › Appearance › Quotas, and only a number has one', async () => {
    quotaNow.value = now
    const w = await mountSuspended(QuotaStrip, { props: { rows: [
      ...rows(),
      { key: 'new', agent: 'claude', q: { five: { used: 0, resetsAt: null, minutes: 300, fresh: true }, week: win(100, 1440, 10080), at: now } },
      { key: 'limited', agent: 'codex', q: { five: null, week: null, at: now, limited: { resetsAt: null } } },
    ] } })
    const numbers = () => w.findAll('.quota-top b').map(b => b.text())
    expect(numbers()).toEqual(['84% left', '51% left', '10% left', '?', '100% left', '0% left'])
    quotaDisplay.value = 'used'
    await nextTick()
    expect(numbers()).toEqual(['16% used', '49% used', '90% used', '?', '0% used', '100% used'])
    expect(w.findAll('.quota-reset')[4]!.text()).toBe('new window')
    expect(w.find('[data-testid="quota-limited"]').text()).toBe('Limit reached')
  })

  it('a row with one window shows a single bar across the row, no empty cell', async () => {
    quotaNow.value = now
    const w = await mountSuspended(QuotaStrip, { props: { rows: [{ key: 'claude', agent: 'claude', q: { five: null, week: win(10, 3 * 1440, 10080), at: now } }] } })
    const cells = w.findAll('.quota')
    expect(cells).toHaveLength(1)
    expect(cells[0]!.classes()).toContain('quota-wide')
    expect(cells[0]!.find('.quota-label').text()).toBe('Week')
  })
})

describe('QuotaStrip with a Codex limit', () => {
  const limited = (q: Partial<QuotaRow['q']>): QuotaRow[] => [{ key: 'codex', agent: 'codex', q: { five: null, week: null, at: now - 60000, limited: { resetsAt: now + 3600000 }, ...q } }]

  it('an expired limit no longer reads as blocked, and an old reading says how to refresh on hover', async () => {
    quotaNow.value = now
    const w = await mountSuspended(QuotaStrip, { props: { rows: limited({ at: now - 3 * 86400000, limited: { resetsAt: now - 2 * 86400000 } }) } })
    const label = w.find('[data-testid="quota-limited"]')
    expect(label.text()).toMatch(/^Reset since the last reading/)
    expect(label.classes()).not.toContain('quota-limited')
    expect(label.attributes('title')).toBe('Last read 3 d ago: send a message to a Codex agent to refresh')
    expect(w.find('[data-testid="quota-note"]').exists()).toBe(false)
  })

  it('a limit read over an hour ago is muted and may have reset; a fresh one is red', async () => {
    quotaNow.value = now
    const w = await mountSuspended(QuotaStrip, { props: { rows: limited({ at: now - 16 * 3600000 }) } })
    const label = w.find('[data-testid="quota-limited"]')
    expect(label.text()).toMatch(/^Limit reached 16 h ago · may have reset \(resets .+\)$/)
    expect(label.classes()).not.toContain('quota-limited')
    expect(label.attributes('title')).toBe('Last read 16 h ago: send a message to a Codex agent to refresh')
    const fresh = await mountSuspended(QuotaStrip, { props: { rows: limited({}) } })
    expect(fresh.find('.quota-limited').exists()).toBe(true)
  })

  it('with credits left, says work goes on with them; credits also show beside the gauges', async () => {
    quotaNow.value = now
    const w = await mountSuspended(QuotaStrip, { props: { rows: limited({ credits: { unlimited: false, balance: 120 } }) } })
    expect(w.find('[data-testid="quota-limited"]').text()).toBe('Limit reached · work goes on with 120 credits')
    expect(w.find('.quota-limited').exists()).toBe(false)
    const gauges = await mountSuspended(QuotaStrip, { props: { rows: [{ key: 'codex', agent: 'codex', q: { five: win(10, 30, 300), week: null, at: now, credits: { unlimited: true, balance: null } } }] } })
    expect(gauges.find('[data-testid="quota-note"]').text()).toBe('Credits: unlimited credits')
  })
})

describe('QuotaStrip on API billing', () => {
  it('shows a muted label instead of gauges, with no warning colour', async () => {
    quotaNow.value = now
    const w = await mountSuspended(QuotaStrip, { props: { rows: [], api: true } })
    const row = w.find('[data-testid="quota-claude-api"]')
    expect(row.exists()).toBe(true)
    expect(row.find('.quota-api-label').text()).toBe('Claude · API usage, no quota')
    expect(row.find('.quota-who .avatar').exists()).toBe(true)
    expect(w.findAll('.quota')).toHaveLength(0)
    expect(w.find('.hi, .mid, .stale').exists()).toBe(false)
  })

  it('sits before the other rows and is absent without API billing', async () => {
    quotaNow.value = now
    const both = await mountSuspended(QuotaStrip, { props: { rows: rows().slice(1), api: true } })
    expect(both.findAll('.quota-row').map(r => r.classes().includes('quota-api'))).toEqual([true, false])
    const none = await mountSuspended(QuotaStrip, { props: { rows: [] } })
    expect(none.find('.quotas').exists()).toBe(false)
  })
})
