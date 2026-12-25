// The user's yes to an environment recipe: the approved files are kept in the data folder,
// and it holds only while the recipe is that copy, byte for byte. A later run takes the copy.
import { createHash } from 'node:crypto'
import type { EnvFile, EnvRecipeView } from '../../shared/pm/envRecipe'
import { HerdrError } from './herdr'
import { envRecipes } from './pmEnvRecipe'
import type { PmStore } from './pmStore'

// hash: of what was approved. A copy that no longer gives it is damaged: no approval.
export interface EnvApproval { at: number, commit: string, hash: string, files: EnvFile[] }

// addedAt: the project's, so that a yes never passes to another project under the same key.
const hashOf = (addedAt: number, name: string, files: EnvFile[]) =>
  createHash('sha256').update(JSON.stringify([addedAt, name, ...files.map(f => [f.path, f.mode, f.text])])).digest('hex')
const isFile = (f: Partial<EnvFile> | null) => typeof f?.path === 'string' && typeof f.mode === 'string' && typeof f.text === 'string' && typeof f.size === 'number'
const isTime = (at: unknown) => Number.isSafeInteger(at) && at as number > 0 && at as number <= 8.64e15 // a Date's last
const intact = (a: Partial<EnvApproval> | null, addedAt: number, name: string): a is EnvApproval =>
  isTime(a?.at) && typeof a?.commit === 'string' && Array.isArray(a.files) && a.files.every(isFile) && hashOf(addedAt, name, a.files) === a.hash

type Deps = Parameters<typeof envRecipes>[0]
async function readRecipes(deps: Deps, store: PmStore, key: unknown) {
  const p = await store.project(key)
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  return { project: p, read: await envRecipes(deps, p, await store.workflow(p.key)) }
}
async function withApprovals(store: PmStore, { project, read }: Awaited<ReturnType<typeof readRecipes>>) {
  const recipes = await Promise.all(read.recipes.map(async (r): Promise<EnvRecipeView> => {
    if (r.errors.length) return r
    const hash = hashOf(project.addedAt, r.name, r.files), a = await store.envApproval(project.key, r.name)
    return { ...r, hash, ...(!intact(a, project.addedAt, r.name) ? {} : a.hash === hash ? { approved: a.at } : { was: a.files }) }
  }))
  return { ...read, recipes }
}

export const envRecipesView = async (deps: Deps, store: PmStore, key: unknown) => withApprovals(store, await readRecipes(deps, store, key))

// { key, name, hash }: the user's session only, for the files it was shown. They are read
// again from origin now: a recipe that changed in between is not approved.
export async function approveEnvRecipe(deps: Deps, store: PmStore, body: Record<string, unknown>, authorization: unknown) {
  if (authorization) throw new HerdrError('forbidden', 'Only the user approves an environment recipe, in the project\'s settings')
  const now = await readRecipes(deps, store, body.key)
  const r = now.read.recipes.find(x => x.name === body.name)
  const hash = r && !r.errors.length && hashOf(now.project.addedAt, r.name, r.files)
  if (!hash || hash !== body.hash) throw new HerdrError('changed', 'The recipe changed since it was shown: nothing was approved')
  await store.saveEnvApproval(now.project, r.name, { at: Date.now(), commit: now.read.commit, hash, files: r.files })
  return withApprovals(store, now)
}
