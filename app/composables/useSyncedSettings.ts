// Settings kept on the server (utils/syncedSettings.ts): one store for the
// app, and `syncedRef`, a ref that reads its key from the local copy at once,
// sends its changes to the server and follows the other devices' changes.
import type { Ref } from 'vue'
import type { SyncedSetting } from '#shared/settings'
import { createSettingsSync, type LocalStore } from '~/utils/syncedSettings'

const local: LocalStore = {
  get(k) { try { return localStorage.getItem(k) } catch { return null } },
  set(k, v) { try { localStorage.setItem(k, v) } catch { /* storage unavailable */ } },
  remove(k) { try { localStorage.removeItem(k) } catch { /* storage unavailable */ } },
}
// False until the server's settings were applied once since the page loaded: a
// fresh device's defaults are not the user's values.
export const settingsLoaded = ref(false)
export const settingsSync = createSettingsSync({ local, onServer: () => { settingsLoaded.value = true } })
// The server side (`api`) is plugged in by useHerdr.ts, which imports this file.
if (import.meta.client) {
  window.addEventListener('storage', (event) => {
    if (event.storageArea === localStorage) settingsSync.receiveStorage(event.key)
  })
}

// `read` turns the stored text into the value (the setting's own parser,
// with its default for null); `write` turns the value back into text.
export function syncedRef<T>(key: SyncedSetting, read: (raw: string | null) => T, write: (value: T) => string | null, opts: { deep?: boolean } = {}): Ref<T> {
  // Another tab can update the shared copy before this ref hears about it.
  let boundRaw = local.get(key)
  const value = ref(read(boundRaw)) as Ref<T>
  const unbind = settingsSync.bind(key, (raw) => {
    if (raw === boundRaw) return
    boundRaw = raw
    value.value = read(raw)
  })
  watch(value, (v) => {
    const raw = write(v)
    if (raw === boundRaw || raw === write(read(boundRaw))) return
    boundRaw = raw
    settingsSync.write(key, raw)
  }, { deep: opts.deep })
  if (getCurrentScope()) onScopeDispose(unbind)
  return value
}

export const flag = { read: (on: boolean) => (raw: string | null) => (raw === null ? on : raw !== '0'), write: (v: boolean) => (v ? '1' : '0') }
