// Core-mode routes added by v3 project management (lot 7: board and task sheet). See shared/coreRoutes.ts.
// GET pm/handle: the tasks waiting for the user, for the sidebar's Tasks to handle (WHR-52).
// GET pm/agents: each running task agent's task and role, for its sidebar row (WHR-82).
// pm/task-check: Check on GitHub, a stuck merge step's PR read now (WHR-114).
// pm/review-restart: Restart the review, a review that stopped without a verdict (WHR-272).
// pm/worker-start: Start the worker, a merge that waits on it (WHR-278).
// pm/worker-wake: Open the agent on a released worker, started again with its conversation (WHR-405).
// pm/user-shot: a screenshot the user adds to a send-back (WHR-294).
// pm/ask-coordinator: Ask the coordinator, a step it holds that waits on the user (WHR-300).
// pm/agent-fix: Ask the agent to fix it, a blocked task's worker told or started again (WHR-356).
// GET pm/logins, pm/login-renewed: the home's login-expired notice and its I logged in (WHR-381).
// pm/task-files, pm/task-file-open: where the files a task names exist, and one opened in the computer's default app, for its To review links (SRC-64).
export default ['GET pm/board', 'GET pm/handle', 'GET pm/agents', 'pm/step-user', 'pm/step-back', 'pm/task-close', 'pm/report', 'pm/task-check', 'pm/review-restart', 'pm/worker-start', 'pm/worker-wake', 'pm/user-shot', 'pm/ask-coordinator', 'pm/agent-fix', 'GET pm/logins', 'pm/login-renewed', 'pm/review-hide', 'pm/task-files', 'pm/task-file-open'] as string[]
