// A disposable environment made by a recipe (server/utils/pmEnvironment.ts). For now only
// Check recipe makes one: it is removed at once, and stays recorded until it is proven gone.
// forgetting: proven gone from its computer, herdr-core still has to forget its machine here.
export type EnvState = 'checking' | 'creating' | 'linking' | 'cloning' | 'testing' | 'destroying' | 'forgetting' | 'gone'
// error: what failed first. stuck: why it is not gone yet, tried again at `next`.
// byHand: the command that removes it, there. hash: the files it ran.
// unlimited: the limits its create does not apply. strays: ids the computer lists that no record names. sent: the names of the user's files it got.
export interface EnvCheck {
  id: string, recipe: string, hash: string, machine: string, at: number, state: EnvState
  error?: string, stuck?: string, byHand?: string, next?: number, endedAt?: number, unlimited?: string[], strays?: string[], sent?: string[]
}
// The folder of the user's files for a project's environments, in projects/env-files: another project that takes the key later has another one.
export const envFolder = (p: { key: string, addedAt: number }) => `${p.key}-${p.addedAt}`
export const ENV_LIMITS = { memory: 6144, cpus: 2, disk: 20 } // MB, processors, GB
export const MAX_ENVS = 2 // at once, over all projects, until each is proven gone

// The setting `envMachine`: the computer environments run on, 'm:' and its key ('' is this one). Missing: none, nothing runs.
export const readEnvMachine = (v: unknown) => (typeof v === 'string' && v.startsWith('m:') ? v.slice(2) : undefined)
