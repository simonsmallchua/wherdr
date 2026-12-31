import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { quotaRows } from '../app/utils/quotas'
import { localFs } from '../server/utils/fsx'
import { codexAccount, forgetQuotas, homeQuotaSnapshot, readQuotas } from '../server/utils/quotas'
import { paceRows } from '../shared/pm/pace'
import { DEFAULT_PACE } from '../shared/pm/pacing'
import { reviewerOut } from '../shared/pm/reviewQueue'

const machines = vi.hoisted(() => [] as unknown[])
vi.mock('../server/utils/coreQuotaMachines', () => ({ coreQuotaMachines: async () => machines }))
vi.mock('../server/utils/coreAdminDeps', () => ({ coreAdminDeps: () => ({}) }))
vi.mock('../server/utils/pacingLog', () => ({ recordReadings: async () => {} }))

it('shows high omp usage only on Home, never holding work or switching a reviewer', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-quotas-'))
  const now = Date.now(), date = new Date(now)
  const at = now - 60000, resetsAt = now + 3600000
  const claude = 'aaaaaaaa11111111'
  const head = JSON.stringify({ type: 'session_meta', payload: { creator_account_id: 'account-b' } })
  const codex = codexAccount(head)!
  const policy = () => ({ ...DEFAULT_PACE, mode: 'free' as const })
  try {
    const dir = path.join(home, '.codex/sessions', String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'rollout-example.jsonl'), `${head}\n${JSON.stringify({
      timestamp: new Date(at).toISOString(), payload: { rate_limits: { primary: { used_percent: 12, window_minutes: 10080, resets_at: resetsAt / 1000 } } },
    })}`)
    fs.mkdirSync(path.join(home, '.cache/herdr-web'), { recursive: true })
    fs.writeFileSync(path.join(home, '.cache/herdr-web/claude-status.json'), JSON.stringify({
      _wherdr: { version: 1, account: claude, at },
      rate_limits: { five_hour: { used_percentage: 10, resets_at: resetsAt / 1000 }, seven_day: { used_percentage: 11, resets_at: resetsAt / 1000 } },
    }))
    machines.push({ key: '', label: 'Local', home, local: true, fs: localFs })
    const week = { used: 99, minutes: 10080, resetsAt }
    const q = { at: now, five: { ...week, minutes: 300 }, week }
    const display = await homeQuotaSnapshot([
      { agent: 'claude', fingerprint: claude, q },
      { agent: 'codex', fingerprint: codex, q: { ...q, five: null } },
    ])
    expect(quotaRows(display).map(r => r.q.week?.used)).toEqual([99, 99])
    expect(JSON.stringify(display)).not.toContain(claude)
    expect(JSON.stringify(display)).not.toContain(codex)
    const native = await readQuotas()
    expect(native.omp).toBeUndefined()
    for (const snapshot of [native, display]) {
      expect(paceRows(snapshot, policy, {}, now).map(r => [r.week?.used, r.verdict.go])).toEqual([[11, true], [12, true]])
      for (const program of ['claude', 'codex']) expect(reviewerOut(snapshot, program, '', policy, now)).toBeUndefined()
    }
    // Neither a colliding public key prefix nor matching resets prove identity.
    const separate = await homeQuotaSnapshot([
      { agent: 'claude', fingerprint: 'aaaaaaaa22222222', q },
      { agent: 'codex', fingerprint: null, q: { ...q, five: null } },
    ])
    expect(quotaRows(separate).map(r => r.q.week?.used).sort()).toEqual([11, 12, 99, 99])
  } finally {
    machines.length = 0
    forgetQuotas()
    fs.rmSync(home, { recursive: true, force: true })
  }
})
