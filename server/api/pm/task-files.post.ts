// { task, paths }: where each path the task's step or report names exists on its machine, in its
// worktree or its folder (namedFiles, pmTaskFiles.ts). A path as written is the key; one that is
// no file there is absent.
import { namedFiles } from '../../utils/pmTaskFiles'

export default defineApi((_event, body) => namedFiles(body.task, body.paths))
