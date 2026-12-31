// Home quotas, split between the top of the list and the machines. Pure, without Vue.
//  - An account shared by all online machines (Codex, or a single Claude
//    account): once at the top, as before.
//  - Different accounts (Claude or Codex): each machine has the table of its
//    account under its header (collapsed with it), nothing left of that agent at the top.
import type { ClaudeSetup, Quota, QuotaCredits, QuotaWindow, Quotas } from '../../shared/types'
import { defaultAccountName } from '../../shared/quotaAccount'
import { STALE_MS } from '../../shared/quotaLimit'
import installer from '../../scripts/install-claude-statusline.sh?raw'

// `account`, `name`: the account key and the user's name for it (machine rows).
export interface QuotaRow { key: string, agent: 'claude' | 'codex' | 'glm', q: Quota, account?: string, name?: string, omp?: boolean }

// Machines whose Claude Code runs on API billing (usage without quota).
const claudeApiKeys = (q: Quotas) => (q.claudeSetup || []).filter(s => s.state === 'api').map(s => s.key)
// Claude shown under each machine: several accounts, or a subscription account
// next to machines on API billing.
function claudeSplit(q: Quotas) {
  const n = q.claudeAccounts?.length || 0
  return n > 1 || (n > 0 && claudeApiKeys(q).length > 0)
}

// "Claude · API usage, no quota" label instead of gauges: at the top (`key`
// null) when every machine read with a Claude reading is on API billing,
// under a machine when it is the API one among subscription machines.
export function claudeApiShown(q: Quotas | null, key: string | null, hidden: readonly string[] = []): boolean {
  if (!q || hidden.includes('claude')) return false
  const api = claudeApiKeys(q)
  if (!api.length) return false
  return key === null ? !q.claude : claudeSplit(q) && api.includes(key)
}

function splitAccounts(q: Quotas, agent: 'claude' | 'codex') {
  return agent === 'claude' ? (claudeSplit(q) ? q.claudeAccounts : undefined) : q.codexAccounts
}

// Replace the entire display reading, never mix windows, limits or credits
// from two snapshots. A provider name alone cannot establish identity.
function reading(q: Quotas, agent: 'claude' | 'codex', account: string | undefined, native: Quota, hidden: readonly string[]) {
  let latest = native
  if (account && q.omp && !hidden.includes('omp')) {
    for (const r of q.omp) {
      if (r.agent === agent && r.account === account && r.q.at > latest.at) latest = r.q
    }
  }
  return latest === native ? { q: native } : { q: latest, omp: true }
}

// Rows at the top of the home screen.
export function quotaRows(q: Quotas | null, hidden: readonly string[] = []): QuotaRow[] {
  if (!q) return []
  const rows: QuotaRow[] = []
  for (const agent of ['claude', 'codex', 'glm'] as const) {
    if (hidden.includes(agent)) continue
    const split = agent === 'glm' ? undefined : splitAccounts(q, agent)
    let shared: string | undefined
    if (agent !== 'glm' && !split?.length && q[agent]) {
      shared = q.accounts?.find(a => a.program === agent)?.key
      rows.push({ key: agent, agent, ...reading(q, agent, shared, q[agent], hidden) })
    }
    if (!q.omp || hidden.includes('omp')) continue
    for (const [i, r] of q.omp.entries()) {
      if (r.agent !== agent || (r.account && (r.account === shared || split?.some(a => a.key === r.account)))) continue
      rows.push({ key: `omp:${agent}:${i}`, agent, q: r.q, omp: true })
    }
  }
  return rows
}

// Rows specific to a machine (key '' = local): its Claude account, its Codex
// account, when accounts differ or a Codex identity cannot be established
// (see mergeQuotas).
export function machineQuotaRows(q: Quotas | null, key: string, hidden: readonly string[] = []): QuotaRow[] {
  if (!q) return []
  const rows: QuotaRow[] = []
  for (const agent of ['claude', 'codex'] as const) {
    if (hidden.includes(agent)) continue
    const a = splitAccounts(q, agent)?.find(a => a.machines.some(m => m.key === key))
    if (!a) continue
    const { machines: _, key: account, name, ...quota } = a
    rows.push({ key: `${agent}:${key}`, agent, ...reading(q, agent, account, quota, hidden), ...(account ? { account } : {}), ...(name ? { name } : {}) })
  }
  return rows
}

// Machine quotas below the shared ones: one block per account, titled with
// its name and listing the machines that share it, so a shared account shows
// its numbers once. A machine whose account is unknown (no account key, or
// Claude on API billing) keeps its own block, titled with its name.
export interface QuotaBlock { key: string, title: string, machines: string[], rows: QuotaRow[], api: boolean }
export function quotaBlocks(machines: readonly { key: string, name: string, quotas: readonly QuotaRow[], api: boolean }[]): QuotaBlock[] {
  const blocks: QuotaBlock[] = []
  const byAccount = new Map<string, QuotaBlock>()
  for (const m of machines) {
    const own: QuotaRow[] = []
    for (const r of m.quotas) {
      if (!r.account) { own.push(r); continue }
      const b = byAccount.get(r.account)
      if (b) { if (!b.machines.includes(m.name)) b.machines.push(m.name); continue }
      const block = { key: r.account, title: r.name || defaultAccountName(r.account), machines: [m.name], rows: [r], api: false }
      byAccount.set(r.account, block)
      blocks.push(block)
    }
    if (own.length || m.api) blocks.push({ key: `machine:${m.key}`, title: m.name, machines: [], rows: own, api: m.api })
  }
  // Claude blocks first (an API billing label is Claude's), then Codex.
  const codexOnly = (b: QuotaBlock) => (!b.api && b.rows.every(r => r.agent === 'codex') ? 1 : 0)
  return blocks.sort((a, b) => codexOnly(a) - codexOnly(b))
}

// A machine bar tab showing one machine: the shared rows and that machine's
// own rows together, Claude first, then Codex and GLM.
export function tabQuotaRows(top: readonly QuotaRow[], machine: readonly QuotaRow[]): QuotaRow[] {
  return [...top, ...machine].sort((a, b) => a.agent.localeCompare(b.agent))
}

// Claude quota status line of a machine (key '' = local), as the server read it.
export function claudeSetupOf(q: Quotas | null, key: string): ClaudeSetup | null {
  return q?.claudeSetup?.find(s => s.key === key) || null
}

// Something to offer for a machine with Claude: install (`missing`) or update
// (`outdated`), unless declined or skipped. Never a block in the home list:
// an item of the machine's "…" menu and a step of the setup guide.
export function claudeSuggestion(q: Quotas | null, key: string, hasClaude: boolean, hidden: readonly string[] = []): ClaudeSetup | null {
  if (!hasClaude || hidden.includes('claude')) return null
  const s = claudeSetupOf(q, key)
  return s && (s.state === 'missing' || s.state === 'outdated') && !s.dismissed ? s : null
}

// Self-contained command to paste into a terminal on the machine: the install
// script (status line included) passed to sh, identical everywhere.
export const claudeInstallCommand = `sh <<'WHERDR_INSTALL'\n${installer.trimEnd()}\nWHERDR_INSTALL\n`

// Remaining share (%); window already reset since the reading: everything is back.
export function quotaLeft(w: QuotaWindow, now: number) {
  if (w.resetsAt && w.resetsAt <= now) return 100
  return Math.round(100 - w.used)
}
// Settings → Appearance → Quotas: remaining share (default, like Codex) or used
// share (like Claude, 100 % for an exhausted window).
export type QuotaDisplay = 'left' | 'used'
export function readQuotaDisplay(raw: string | null): QuotaDisplay {
  return raw === 'used' ? 'used' : 'left'
}
// Percentage shown (number and bar); the alert (`quotaLevel`) always follows
// what remains.
export function quotaShown(w: QuotaWindow, now: number, display: QuotaDisplay) {
  const l = quotaLeft(w, now)
  return display === 'used' ? 100 - l : l
}
export const quotaLevel = (w: QuotaWindow, now: number) => {
  const l = quotaLeft(w, now)
  return l <= 15 ? 'hi' : l <= 40 ? 'mid' : 'lo'
}

// Reading older than an hour: numbers to take with caution (one rule, shared/quotaLimit.ts).
export { STALE_MS }

// A window whose value is no longer known: reset since the reading, read
// longer ago than the window lasts, or exhausted when read over STALE_MS ago
// (the provider may have reset it early, like a stale "limit reached"). Its
// bar shows dashed and `?` stands for the number, with how to refresh it in a
// tooltip (QuotaStrip).
export const windowStale = (w: QuotaWindow, at: number, now: number) =>
  Boolean(w.resetsAt && w.resetsAt <= now) || (w.minutes > 0 && now - at > w.minutes * 60000) || (w.used >= 100 && now - at > STALE_MS)

// "120 credits", "unlimited credits", "credits" (no balance given).
export const creditsText = (c: QuotaCredits) =>
  c.unlimited ? 'unlimited credits' : c.balance === null ? 'credits' : `${c.balance.toLocaleString('en-US', { maximumFractionDigits: 2 })} credits`

// Reset time: the time alone within the next 24 h (even the
// next day: "00:00" and not "Sun 00:00", which looks like the weekly one),
// with the day beyond that. `null`: already reset; '': unknown.
export function resetText(w: QuotaWindow, now: number, locale: string): string | null {
  if (!w.resetsAt) return ''
  if (w.resetsAt <= now) return null
  const d = new Date(w.resetsAt)
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  return w.resetsAt - now < 86400000 ? time : `${d.toLocaleDateString(locale, { weekday: 'short' })} ${time}`
}

// Machines listed in Settings › Agents › Claude quotas and the setup guide:
// those where Claude is installed, and those whose status line was found
// anyway. `setup` null: not read (offline, read failed, not loaded yet).
export interface ClaudeSetupRow { key: string, name: string, online: boolean, setup: ClaudeSetup | null }
export function claudeSetupRows(q: Quotas | null, machines: readonly { key: string, name: string, online: boolean, kinds: readonly string[] }[]): ClaudeSetupRow[] {
  return machines.flatMap((m) => {
    const setup = m.online ? claudeSetupOf(q, m.key) : null
    if (!m.kinds.includes('claude') && (!setup || setup.state === 'missing')) return []
    return [{ key: m.key, name: m.name, online: m.online, setup }]
  })
}
