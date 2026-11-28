// Logo of each agent kind (AgentAvatar, header of a reply in the chat).
// Brand logos live in app/assets/icons (collection `herdr`), the rest are lucide.
export const AGENT_ICON: Record<string, string> = {
  claude: 'i-herdr-claude-code',
  codex: 'i-herdr-codex',
  omp: 'i-herdr-omp',
  gemini: 'i-lucide-sparkles',
  opencode: 'i-lucide-code-xml',
  kimi: 'i-lucide-moon-star',
  cmd: 'i-lucide-square-terminal',
  agy: 'i-herdr-antigravity',
  hermes: 'i-lucide-feather',
}

export const agentIcon = (agent: string | null | undefined): string | null =>
  (agent && Object.hasOwn(AGENT_ICON, agent) ? AGENT_ICON[agent]! : null)
