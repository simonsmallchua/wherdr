import { askedLines } from './askedLines'

export type NotificationCopyKind = 'ask' | 'permission' | 'login' | 'needs-human' | 'proposal' | 'review' | 'arbitrate' | 'stopped' | 'failed' | 'overdue' | 'stalled' | 'plan' | 'unanswered' | 'finished' | 'replied' | 'worker-finished' | 'reviewer-finished' | 'automation-finished' | 'scheduled' | 'reset'

// Take one display line, not the transcript. Strip terminal control sequences and
// private-use glyphs (which become empty boxes on devices without that font).
function displayLine(text?: string | null) {
  for (const [line] of (text ?? '').matchAll(/[^\n\r\u0085\u2028\u2029]+/gu)) {
    const clean = line
      .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)/g, '')
      .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
      .replace(/[\p{Co}\p{Cf}]/gu, '')
      .replace(/[\p{Cc}\s]+/gu, ' ').trim()
    if (clean) return clean
  }
  return ''
}

// Tells a credential from the word that follows in a sentence ("Which token: the API one?").
const secretLike = (value: string) => /^[A-Za-z0-9+=]{20,}$/.test(value)
  || (value.length >= 6 && !/^\d+-[a-z]+$/i.test(value) && (/[\d$#@^&*+=]/.test(value) || /[a-z][A-Z].*[a-z][A-Z]/.test(value)))

// Ordinary "and/or", "yes/no" or "12/31" is not a path: one starts at a root (/, ~/, ./, ../,
// a drive) or has a dotted name in it (src/app.ts, .config/demo, example.com/demo).
const withoutSensitiveDetails = (text: string) => text
  .replace(/(["'`])(?:[a-z]:\\|\\\\|(?:~|\.{1,2})?\/)[^"'`]+\1/gi, '[path]')
  .replace(/(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)[^\s<>"'`()[\]]*[^\s<>"'`()[\].?!,:;]/gi, '[link]')
  .replace(/(?<![\p{L}\p{M}\p{N}\p{Sc}_%*)\]/])(?:[a-z]:\\|\\\\|(?:~|\.{1,2})?\/)[^\s<>"'`()[\]]*[^\s<>"'`()[\].?!,:;]/giu, '[path]')
  .replace(/(?<![\p{L}\p{M}\p{N}_.@%+~/-])[\p{L}\p{M}\p{N}_.@%+~-]+(?:\/[\p{L}\p{M}\p{N}_.@%+~-]+)+(?<!\.)/gu, words => /\.\p{L}/u.test(words) ? '[path]' : words)
  .replace(/\b(authorization["']?\s*[:=]\s*["']?)?(?:bearer|basic)\s+([A-Za-z0-9_.~+/=-]+)/gi, (all, header: string | undefined, value: string) => header || secretLike(value) ? `${header ?? ''}[credential]` : all)
  .replace(/\b(?:[\w-]*[_-])?(?:api[_ -]?key|access[_ -]?token|token|password|passwd|secret)(\s*=\s*|["']\s*:\s*|\s*:\s*)("[^"]*"|'[^']*'|[^\s,;?!]+)/gi, (all, sign: string, value: string) => sign.trim() !== ':' || secretLike(value.replace(/^(["'])(.*)\1$/, '$2')) ? '[credential]' : all)
  .replace(/\b(?:sk[-_][\w-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[\w]+|AKIA[A-Z0-9]{16})\b/g, '[credential]')

const limit = (text: string, n: number) => text.length <= n ? text : `${text.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`

// `askedLines` yields either the paragraph before a choices card plus the
// options on another line, or a quoted question followed by its options.
function questionOf(text: string) {
  if (text.includes('```wherdr')) {
    for (const ask of askedLines(text)) {
      const found = questionIn(ask)
      if (found) return found
    }
  }
  return questionIn(text)
}

function questionIn(text: string) {
  let fenced = false
  for (const [raw] of text.matchAll(/[^\n\r\u0085\u2028\u2029]+/gu)) {
    const line = displayLine(raw).replace(/^question(?: prompt)?:\s*/i, '')
    if (line.startsWith('```')) { fenced = !fenced; continue }
    if (fenced || /^choices\b/i.test(line)) continue
    const card = /^["“]((?:\\.|[^\\”"])+)["”]\s*\|/.exec(line)?.[1]
    if (card) return withoutSensitiveDetails(card.replace(/\\"/g, '"'))
    const clean = withoutSensitiveDetails(line)
    // Only the question, not an introduction or the suggested answers after it.
    const end = clean.indexOf('?')
    if (end >= 0) return clean.slice(0, end + 1).replace(/^.*[.!]\s+/u, '').replace(/^[-*> ]+/, '')
  }
  return ''
}

// Allow a recognizable command, not arbitrary arguments, tool inputs, or shell
// expressions. An ellipsis makes it clear the whole command is in the app.
const permissionOf = (text: string) => {
  const line = displayLine(text).replace(/^approve(?:\s+[\w-]+)?:\s*/i, '').replace(/^`(.+)`$/, '$1')
  const cmd = /^([a-z][a-z0-9.-]{0,23})(?:\s|$)/i.exec(line)?.[1]
  if (!cmd || withoutSensitiveDetails(cmd) !== cmd) return 'Needs permission'
  const safe = /^(?:(?:npm|pnpm|yarn|bun) (?:test|build|lint|typecheck)|git (?:status|diff|log))(?=\s|$)/.exec(line)?.[0]
  const shown = safe ?? cmd
  const more = shown !== line || /[\n\r\u0085\u2028\u2029]/u.test(text.trim())
  return `Allow \`${shown}${more ? ' …' : ''}\`?`
}

const HUMAN_ACTIONS: Record<string, string> = {
  login: 'Log in', passkey: 'Use your passkey', '2fa': 'Complete two-factor authentication',
  payment: 'Confirm payment', approval: 'Give your approval',
}

function actionOf(kind: NotificationCopyKind, detail: string) {
  if (kind === 'ask') return questionOf(detail) || 'Asks a question'
  if (kind === 'permission') return permissionOf(detail)
  const text = withoutSensitiveDetails(displayLine(detail))
  switch (kind) {
    case 'login': return text || 'Log in again'
    case 'needs-human': {
      const key = text.toLowerCase()
      return Object.hasOwn(HUMAN_ACTIONS, key) ? HUMAN_ACTIONS[key]! : text || 'Needs you now'
    }
    case 'proposal': return 'Approve workflow change?'
    case 'review': return text || 'Ready for review'
    case 'arbitrate': return 'Reviews disagree, you decide'
    case 'stopped': return 'Stopped, continue?'
    case 'failed': return text || 'Action failed, try again?'
    case 'overdue': return text || 'Taking too long'
    case 'stalled': return text ? `Stuck, ${text.replace(/^[A-Z](?=[a-z])/, letter => letter.toLowerCase())}` : 'Stuck'
    case 'plan': return 'Plan not updated'
    case 'unanswered': return 'Not answering'
    case 'replied': return 'Replied'
    case 'worker-finished': return 'Worker finished'
    case 'reviewer-finished': return 'Reviewer finished'
    case 'automation-finished': return 'Automation finished'
    case 'reset': return text
    case 'finished':
    case 'scheduled': return 'Finished'
  }
}

export function notificationCopy(kind: NotificationCopyKind, subject: string, detail = '', body = ''): { title: string, body: string } {
  const who = limit(withoutSensitiveDetails(displayLine(subject).replace(/^[\p{So}\p{Pd}>\s]+/u, '')), 72)
  const action = limit(actionOf(kind, detail), 96)
  return { title: who ? `${who}: ${action}` : action, body: limit(withoutSensitiveDetails(displayLine(body)), 140) }
}
