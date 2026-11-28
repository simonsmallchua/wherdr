import { trustKeys } from '../../shared/pm/run'
import { shq } from './fsx'

// Interactive agy silently uses its default for an unknown ID. Match the exact
// ID in the CLI's tab-separated catalogue on the machine that will run it.
export const agyModelCheck = (model: string) => String.raw`agy_models=$(agy models) || { code=$?; [ -z "$agy_models" ] || printf '%s\n' "$agy_models" >&2; exit "$code"; }; ` +
  String.raw`printf '%s\n' "$agy_models" | awk -v id=${shq(model)} 'index($0, id "\t") == 1 { found = 1; exit } END { exit !found }' || { printf 'Antigravity model "%s" is not available on this machine (agy models)\n' ${shq(model)} >&2; exit 1; }; unset agy_models; `

// Match only agy's exact workspace trust menu on the current screen, and only
// for a folder wherdr made (a task worktree or a coordinator's own folder).
export function agyTrustKeys(screen: string, folder: string) {
  const rows = screen.split('\n').map(l => l.trim()).filter(Boolean)
  // The CLI can draw its mode and model status bar below the dialog.
  if (/^(accept-edits|auto|plan)( · .+)?$/.test(rows.at(-1) ?? '')) rows.pop()
  const title = rows.lastIndexOf('Accessing workspace:')
  const [yes, no, footer] = rows.slice(-3)
  const matches = title >= 0 && rows[title + 1] === folder
    && rows.slice(title + 2, -3).join(' ') === 'Do you trust the contents of this project? Antigravity CLI requires permission to read, edit, and execute files here.'
    && ((yes === '> Yes, I trust this folder' && no === 'No, exit') || (yes === 'Yes, I trust this folder' && no === '> No, exit'))
    && footer === '↑/↓ Navigate · enter Confirm'
  if (matches) return trustKeys(rows.slice(title).join('\n'), folder)
}
