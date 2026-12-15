// Core-mode routes added by v3 project management (screenshots as evidence: upload and gallery). See shared/coreRoutes.ts.
// pm/task-files: the files of a task's folder (GET) and where the files its text names exist (POST); pm/task-file-open: one of them opened in the computer's default app, for the To review links.
export default ['pm/shot', 'GET pm/shots-folder', 'pm/task-files', 'pm/task-file-open'] as string[]
