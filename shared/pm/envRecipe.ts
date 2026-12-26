// An environment recipe: how to make and remove a disposable environment for one
// task (docs/environments.md). A folder of the repository, ENV_DIR/<name>/, with
// recipe.json and its scripts. This only checks one from its git tree; server/utils/pmEnvironment.ts runs it.
import { posix as px } from 'node:path'
import type { WorkflowError } from './workflow'

export const ENV_DIR = '.wherdr/environments'
export const ENV_FILE = 'recipe.json'
export const ENV_SCRIPTS = ['create', 'destroy', 'list'] as const
export const MAX_ENV_FILE = 64 * 1024 // bytes: its files are shown before a yes
export const MAX_ENV_FILES = 50 // per recipe
export const MAX_ENV_READ = 2 * 1024 * 1024 // bytes, a project's recipes together

// A line of `git ls-tree -r -l`, its path from the recipe's folder ('' : the folder itself is a link or a submodule).
export interface EnvEntry { path: string, mode: string, sha: string, size: number }
// mode: git's. text: its content (a link's target); none when it cannot be read, always an error.
export interface EnvFile { path: string, size: number, mode: string, text?: string }
export interface EnvRecipe {
  name: string
  description?: string
  env?: string[] // variables of the computer it runs on its scripts ask for, by name
  files: EnvFile[]
  errors: WorkflowError[] // none: the recipe is valid
}
// As the user sees it. hash: what a yes answers, on a valid recipe only. approved: when,
// for these very files. was: the files last approved, when they differ.
export interface EnvRecipeView extends EnvRecipe { hash?: string, approved?: number, was?: EnvFile[] }

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
const PATH_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/
const VAR_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
// Names that usually hold a login: a recipe never gets one.
const SECRET_RE = /TOKEN|SECRET|PASS|KEY|CREDENTIAL|AUTH|COOKIE|SESSION|DSN|_URL$|^(HC|HERDR|CLAUDE|ANTHROPIC|OPENAI|CODEX|GEMINI|OMP|GIT|GH|GITHUB|GITLAB|AWS|AZURE|GOOGLE|GCP|CLOUDSDK|CLOUDFLARE|CF|HCLOUD)_/i
const LINK = '120000', FILE = '100644', PROGRAM = '100755'
const isLink = (e: EnvEntry) => e.mode === LINK
const isFile = (e?: EnvEntry) => e?.mode === FILE || e?.mode === PROGRAM

// The recipes of a listing under ENV_DIR, by name. A path git quotes ("…", odd
// characters) keeps its quote and is refused by its name. Files beside the recipes are ignored.
export function parseEnvTree(out: string): Map<string, EnvEntry[]> {
  const recipes = new Map<string, EnvEntry[]>()
  for (const line of out.split('\n')) {
    const m = /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t("?)(.+)$/.exec(line)
    if (!m || !m[5]!.startsWith(`${ENV_DIR}/`)) continue
    const [name = '', ...rest] = m[5]!.slice(ENV_DIR.length + 1).split('/')
    if (!rest.length && (m[1] === FILE || m[1] === PROGRAM)) continue
    const entry = { path: m[4]! + rest.join('/'), mode: m[1]!, sha: m[2]!, size: Number(m[3]) || 0 }
    recipes.set(name, [...(recipes.get(name) ?? []), entry])
  }
  return recipes
}

// A link must name a file of the folder directly: `..` only at its start and no
// other link on the way, so the path as written is the one the system follows.
function linkError(e: EnvEntry, target: string | undefined, files: Map<string, EnvEntry>): string | undefined {
  const to = target && !target.startsWith('/') && px.normalize(target) === target ? px.join(px.dirname(e.path), target) : ''
  return isFile(files.get(to)) ? undefined : 'a link must point to a file of the recipe\'s folder'
}

function readSettings(text: string, errors: WorkflowError[]): Pick<EnvRecipe, 'description' | 'env'> {
  const bad = (message: string, path = ENV_FILE) => { errors.push({ path, message }) }
  let raw: unknown
  try { raw = JSON.parse(text) }
  catch { bad('not valid JSON'); return {} }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { bad('a JSON object'); return {} }
  const { version, description, env, ...others } = raw as Record<string, unknown>
  if (version !== 1) bad('must be 1', `${ENV_FILE}: version`)
  for (const k of Object.keys(others)) bad('unknown field', `${ENV_FILE}: ${k.slice(0, 40)}`)
  const text200 = typeof description === 'string' && description.length <= 200
  if (description !== undefined && !text200) bad('text, up to 200 characters', `${ENV_FILE}: description`)
  const names = Array.isArray(env) && env.length <= 20 && env.every((v): v is string => typeof v === 'string' && VAR_RE.test(v) && !/^WHERDR_/i.test(v))
  if (env !== undefined && !names) bad('up to 20 variable names, without a value, none starting with WHERDR_', `${ENV_FILE}: env`)
  for (const v of names ? env as string[] : []) if (SECRET_RE.test(v)) bad(`${v} may hold a login: a recipe never gets one`, `${ENV_FILE}: env`)
  return { ...(text200 ? { description: description as string } : {}), ...(names ? { env: [...new Set(env as string[])] } : {}) }
}

// contents: the text of each file and each link's target, by sha; none for one that is not text.
export function checkEnvRecipe(name: string, entries: EnvEntry[], contents: Map<string, string>): EnvRecipe {
  const errors: WorkflowError[] = []
  const add = (path: string, message: string) => { errors.push({ path, message }) }
  const files = new Map(entries.map(e => [e.path, e]))
  if (!NAME_RE.test(name)) add(name, 'a recipe\'s name has a-z, 0-9 and -, 32 at most')
  const listed = entries.map(({ path, size, mode, sha }) => ({ path, size, mode, text: contents.get(sha) })).slice(0, MAX_ENV_FILES)
  if (files.has('')) { add(name, 'must be a folder, not a link or a submodule'); return { name, files: [], errors } }
  if (entries.length > MAX_ENV_FILES) add(name, `more than ${MAX_ENV_FILES} files`)
  for (const e of entries.slice(0, MAX_ENV_FILES)) {
    if (!PATH_RE.test(e.path)) add(e.path, 'a file name has letters, digits, . _ and - only')
    else if (isLink(e)) { const why = linkError(e, contents.get(e.sha), files); if (why) add(e.path, why) }
    else if (!isFile(e)) add(e.path, 'not a file (a submodule)')
    else if (e.size > MAX_ENV_FILE) add(e.path, `larger than ${MAX_ENV_FILE / 1024} KB`)
    else if (!contents.has(e.sha)) add(e.path, 'not text: you could not read it before you approve it')
  }
  const script = (s: string) => {
    const e = files.get(s)
    if (!e) add(s, 'missing')
    // A link runs with the mode of its target; a bad one is refused above.
    else if ((isLink(e) ? files.get(contents.get(e.sha) ?? '')?.mode ?? PROGRAM : e.mode) !== PROGRAM) add(s, `not executable: git update-index --chmod=+x ${ENV_DIR}/${name}/${s}`)
  }
  ENV_SCRIPTS.forEach(script)
  if (files.has('suspend') || files.has('resume')) ['suspend', 'resume'].forEach(script)
  const settings = files.get(ENV_FILE)
  if (!settings) add(ENV_FILE, 'missing')
  else if (settings.mode === LINK) add(ENV_FILE, 'must be a file, not a link')
  else if (isFile(settings) && settings.size <= MAX_ENV_FILE) return { name, ...readSettings(contents.get(settings.sha) ?? '', errors), files: listed, errors }
  return { name, files: listed, errors }
}
