import { readEnvMachine } from '#shared/pm/environment'
import { syncedRef } from './useSyncedSettings'

// The computer environments run on (Settings › Projects): its key, '' this one, undefined none.
export const envMachine = syncedRef<string | undefined>('envMachine', readEnvMachine, v => (v === undefined ? null : `m:${v}`))
