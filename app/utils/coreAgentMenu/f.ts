// Items lot F (WHR-244) adds to the agent "…" menu with herdr-core. See app/utils/coreAgentMenu.ts.
import type { CoreMenuContribution } from '../coreAgentMenu'
import { t } from '../i18n'

const contribute: CoreMenuContribution = ({ pane, sleep }) => pane?.sleeps === undefined || pane.asleep || !sleep ? [] : [{
  label: t('Put to sleep'), icon: 'i-lucide-moon', run: sleep,
  ...(pane.sleeps ? {} : { disabled: true, desc: t('Restart it once: it was started before agents could sleep.') }),
}]
export default contribute
