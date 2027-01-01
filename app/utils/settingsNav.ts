// Settings: sections and the computer's Back button.

import type { SettingsSection } from '../../shared/appLinks'

export { SETTINGS_ALIASES, SETTINGS_SECTIONS, type SettingsSection } from '../../shared/appLinks'

// The sections' names and icons (Settings, the ⌘K palette).
export const settingsSectionIcons: Record<SettingsSection, string> = {
  appearance: 'i-lucide-palette', conversation: 'i-lucide-message-square', terminal: 'i-lucide-square-terminal',
  agents: 'i-lucide-bot', machines: 'i-lucide-server', projects: 'i-lucide-kanban', plugins: 'i-lucide-puzzle', phone: 'i-lucide-smartphone', notifications: 'i-lucide-bell', security: 'i-lucide-lock', shortcuts: 'i-lucide-keyboard', about: 'i-lucide-info',
}
export const settingsSectionLabels: Record<SettingsSection, string> = {
  appearance: 'Appearance', conversation: 'Conversation', terminal: 'Terminal', agents: 'Agents', machines: 'Machines', projects: 'Projects',
  plugins: 'Plugins', phone: 'Phone', notifications: 'Notifications', security: 'Security', shortcuts: 'Shortcuts', about: 'About',
}

// Back from Settings on a computer: the view we came from (previous entry of
// the router history), or the home screen when Settings were opened directly.
// The phone follows every other view (composables/useViewBack.ts).
export function settingsBack(historyBack: unknown): 'history' | 'home' {
  return typeof historyBack === 'string' && historyBack.startsWith('/') && !historyBack.startsWith('/settings') ? 'history' : 'home'
}
