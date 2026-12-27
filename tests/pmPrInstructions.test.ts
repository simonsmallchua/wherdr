import { expect, it } from 'vitest'
import { company, github, wherdr } from '../shared/pm/examples'
import { instructionsText } from '../shared/pm/run'
import type { Template } from '../shared/pm/workflow'

function monitoring(template: Template, type: string) {
  const text = instructionsText(
    { key: 'EX', name: 'Example', machine: '', path: '/repo', addedAt: 1 }, template,
    { id: 'EX-1', project: 'EX', title: 'Example task', description: '', type, state: 'working', createdAt: 1 },
    { worktree: '/work', branch: 'task/EX-1' },
  )
  expect(text).toContain('## GitHub PR monitoring')
  return text.split('## GitHub PR monitoring')[1]!.split('\n## ')[0]!
}

const tracked = 'wherdr opens the PR and tracks its checks'

function expectSingleWatch(policy: string) {
  expect(policy).toMatch(/existing PR monitor/i)
  expect(policy).toMatch(/(?:never|do not|don't|no )[^.]*gh pr checks --watch/i)
  expect(policy).toMatch(/sleep loops/i)
  expect(policy).toMatch(/scheduled polling/i)
  expect(policy).toMatch(/one-off/i)
  expect(policy).toContain('`gh pr checks`')
  expect(policy).toContain('gh run view --log-failed')
}

it.each([github, wherdr])('$id: report work so Open PR can proceed without a second watch', template => {
  const policy = monitoring(template, 'simple')
  expect(policy).toContain(tracked)
  expect(policy).toMatch(/report[^.]*Open PR/i)
  expect(policy).toMatch(/CI failures/i)
  expect(policy).toMatch(/review feedback/i)
  expect(policy).toMatch(/required checks[^.]*review[^.]*merge guards/i)
  expectSingleWatch(policy)
})

it('a deployment pipeline watch does not cover a worker-opened PR', () => {
  const policy = monitoring(company, 'feature')
  expect(policy).not.toContain(tracked)
  expect(policy).toMatch(/wherdr does not (?:handle|monitor|track)/i)
  expect(policy).toMatch(/if you open a GitHub PR/i)
  expect(policy).toContain('OMP PR Monitor')
  expect(policy).toMatch(/workflow or (?:the )?user/i)
  expectSingleWatch(policy)
})

it('a study starts no monitor even when other task types open PRs', () => {
  const policy = monitoring(wherdr, 'study')
  expect(policy).not.toContain(tracked)
  expect(policy).toMatch(/(?:no PR|without a PR|non-PR)[^.]*monitor/i)
})
