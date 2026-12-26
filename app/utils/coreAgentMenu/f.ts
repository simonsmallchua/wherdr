// Items lot F (WHR-244) adds to the agent "…" menu with herdr-core. See app/utils/coreAgentMenu.ts.
import type { CoreMenuContribution } from '../coreAgentMenu'
import { t } from '../i18n'

const contribute: CoreMenuContribution = ({ pane, sleep, wake }) => {
  if (wake) return [{ label: t('Wake'), icon: 'i-lucide-sun', run: wake }]
  const codex = pane?.agent === 'codex' && !pane.task
  if (!pane || (pane.sleeps === undefined && !codex) || pane.asleep || !sleep) return []
  return [{
    label: t('Put to sleep'), icon: 'i-lucide-moon', run: sleep,
    ...(pane.sleeps ? {} : { disabled: true, desc: codex ? t('Only Claude and omp can be put to sleep.') : t('Restart it once: it was started before agents could sleep.') }),
  }]
}
export default contribute
