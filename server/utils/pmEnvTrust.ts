// The user's yes to an environment recipe: the approved files are kept in the data folder,
// and it holds only while the recipe is that copy, byte for byte. A later run takes the copy.
import { createHash } from 'node:crypto'
import type { EnvFile, EnvRecipeView } from '../../shared/pm/envRecipe'
import { HerdrError } from './herdr'
import { envRecipes } from './pmEnvRecipe'
import type { PmStore } from './pmStore'

export interface EnvApproval { at: number, commit: string, files: EnvFile[] }

const hashOf = (name: string, files: EnvFile[]) =>
  createHash('sha256').update(JSON.stringify([name, ...files.map(f => [f.path, f.mode, f.text])])).digest('hex')

type Deps = Parameters<typeof envRecipes>[0]
async function readRecipes(deps: Deps, store: PmStore, key: unknown) {
  const p = await store.project(key)
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  return { key: p.key, read: await envRecipes(deps, p, await store.workflow(p.key)) }
}
async function withApprovals(store: PmStore, { key, read }: Awaited<ReturnType<typeof readRecipes>>) {
  const recipes = await Promise.all(read.recipes.map(async (r): Promise<EnvRecipeView> => {
    if (r.errors.length) return r
    const hash = hashOf(r.name, r.files), a = await store.envApproval(key, r.name)
    return { ...r, hash, ...(!a ? {} : hashOf(r.name, a.files) === hash ? { approved: a.at } : { was: a.files }) }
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
  if (!r || r.errors.length || hashOf(r.name, r.files) !== body.hash) throw new HerdrError('changed', 'The recipe changed since it was shown: nothing was approved')
  await store.saveEnvApproval(now.key, r.name, { at: Date.now(), commit: now.read.commit, files: r.files })
  return withApprovals(store, now)
}
