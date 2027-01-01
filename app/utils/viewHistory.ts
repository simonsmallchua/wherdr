// Detail routes share the same policy for header back and native browser back.
export function isDetailRoute(path: string): boolean {
  return path.startsWith('/a/') || path.startsWith('/t/')
}

export function internalBack(back: unknown): back is string {
  return typeof back === 'string' && back.startsWith('/') && !back.startsWith('//')
}

// Chrome can restore router metadata without restoring its predecessor.
// The Navigation API only exposes entries reachable in this origin.
export function canGoBack(steps = 1) {
  const { navigation } = window as Window & { navigation?: { canGoBack: boolean, currentEntry?: { index: number } } }
  if (!navigation) return history.length > steps
  return navigation.canGoBack && (navigation.currentEntry?.index ?? steps) >= steps
}

export function viewPredecessor() {
  const state = history.state
  if (!canGoBack() || !internalBack(state?.back) || state.back === state.current) return null
  return state.back as string
}
