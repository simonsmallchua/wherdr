// The open tooltip of a row of tabs, by tab id (`open` / `update:open` of its UTooltip,
// `focusTab` on a tab's focus), for what the tooltip does not handle by itself:
// - It closes when its row scrolls. But Tab scrolls a tab that is out of view into view
//   just after its focus opened it, and nothing would open it again: the tooltip of the
//   tab reached with the keyboard stays while that tab is in view.
// - After a touch the browser took over (a drag that scrolls), it ignores the next focus.
// - A pen held on a tab is a press, not a hover: its long press opens the menu alone.
export function useTabTip() {
  const tip = ref<string | null>(null)
  let scroll: Event | null = null
  let press: string | null = null
  // On the window, before the tooltip hears them: it closes during the scroll event itself.
  const heard: Record<string, (e: Event) => void> = {
    scroll: (e) => { scroll = e },
    pointerdown: (e) => { press = (e as PointerEvent).pointerType },
    pointerup: () => { press = null },
    pointercancel: () => { press = null },
  }
  onMounted(() => { for (const type in heard) window.addEventListener(type, heard[type]!, { capture: true, passive: true }) })
  onBeforeUnmount(() => { for (const type in heard) window.removeEventListener(type, heard[type]!, { capture: true }) })
  function setTip(id: string, open: boolean) {
    if (open) {
      if (press !== 'pen') tip.value = id
    }
    else if (tip.value === id && !(scroll?.eventPhase && reachedInView(id))) tip.value = null
  }
  function focusTab(e: FocusEvent, id: string) {
    if (press === null && (e.currentTarget as HTMLElement).matches(':focus-visible')) tip.value = id
  }
  return { tip, setTip, focusTab }
}
function reachedInView(id: string) {
  const tab = document.activeElement as HTMLElement | null
  const row = tab?.closest('.machine-bar')
  if (!tab || !row || tab.dataset.barId !== id || !tab.matches(':focus-visible')) return false
  const t = tab.getBoundingClientRect(), r = row.getBoundingClientRect()
  return t.right > r.left && t.left < r.right
}
