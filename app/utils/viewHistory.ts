// Detail routes share the same policy for header back and native browser back.
export function isDetailRoute(path: string): boolean {
  return path.startsWith('/a/') || path.startsWith('/t/')
}

export function internalBack(back: unknown): back is string {
  return typeof back === 'string' && back.startsWith('/') && !back.startsWith('//')
}

// Chrome can restore router metadata without restoring its predecessor.
// The Navigation API only exposes entries reachable in this origin.
export function viewPredecessor() {
  const { navigation } = window as Window & { navigation?: { canGoBack: boolean } }
  const state = history.state
  if (navigation?.canGoBack === false || !internalBack(state?.back) || state.back === state.current) return null
  return state.back as string
}
