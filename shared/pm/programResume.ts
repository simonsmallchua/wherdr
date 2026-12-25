// herdr-core's Program Resume Protocol (OSC 7577): a kept terminal whose program
// reported how to resume itself is started again with that command, in its
// folder, after a reboot, a crash or a core stop, with no client connected.
// Claude Code and Codex do not report it, so a worker's launch line starts a
// reporter beside the agent, which reports again whenever the agent's
// conversation id changes (Claude's /clear or /resume, Codex's /new):
//
//   ESC ] 7577 ; pid=<pid>:time=<unix seconds>:argv=<b64>,<b64>…:cwd=<b64>:mac=<hex> BEL
//
// mac: the SHA-256, in lowercase hex, of everything before `:mac=`, then `:`,
// then the terminal's OSC7577_TOKEN. Only a core that resumes sets that token
// (and only with a private state folder), so the reporter does nothing elsewhere,
// and keeps its terminal (hc keep) only once it reported.
// pid: the shell that becomes the agent through exec: the record lives as long
// as the agent, and goes when it exits on its own (an exit is final).
// time: within a minute of the core's clock. argv: standard base64 of each word.
import { lostToRestart, type CoreTerminal } from '../coreInventory'
import { LABEL, type LabelledTerminal, type Run } from './run'

// The resume line, kept in the terminal's environment (herdr-core starts a lost
// terminal again with the environment it was started with), the conversation
// id its "$1": the resumed shell runs it, which starts the reporter again
// (after each resume the core waits for a new report).
export const RESUME_VAR = 'WHERDR_RESUME'
// Claude's current conversation id, written down by its SessionStart hook (CLAUDE_HOOK).
export const SESSION_VAR = 'WHERDR_SESSION_FILE'
export const resumeArgv = (id: string) => ['sh', '-c', `eval "$${RESUME_VAR}"`, 'sh', id]
// Where the id goes in a resume line agentLine built (it quotes it): "$1".
export const ID = 'WHERDR-ID'
export const idArg = (line: string) => line.replace(`'${ID}'`, '"$1"')
// herdr-core reads at most 8192 bytes per report.
const LIMIT = 8192

const b64 = (s: string) => btoa(String.fromCodePoint(...new TextEncoder().encode(s)))
const UUID = '[0-9a-f]\\{8\\}-[0-9a-f]\\{4\\}-[0-9a-f]\\{4\\}-[0-9a-f]\\{4\\}-[0-9a-f]\\{12\\}'

// Claude tells its hooks the conversation it starts, clears to or resumes: a
// SessionStart hook added for this launch only (--settings, never ~/.claude) writes it down.
export const CLAUDE_HOOK = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{
  type: 'command',
  command: `i=$(sed -n 's/.*"session_id" *: *"\\([0-9a-f-]*\\)".*/\\1/p' | head -n 1); [ -z "$i" ] || printf %s "$i" > "$${SESSION_VAR}"; exit 0`,
}] }] } })

export type Resumable = 'claude' | 'codex'
// A worker herdr-core can resume: Claude or Codex, which take a conversation up again by its id.
export const resumable = (program: string): program is Resumable => program === 'claude' || program === 'codex'

// The agent ($a) and its descendants (npm's Codex launcher may spawn the native
// Codex as a child): one ps for the whole tree; just $a when ps cannot say.
const TREE = `p=$(ps -A -o pid= -o ppid= 2>/dev/null | awk -v a=$a '{ k[$2] = k[$2] " " $1 } END { o = a; q = a; while (q != "") { n = split(q, x, " "); q = ""; for (i = 1; i <= n; i++) { m = split(k[x[i]], y, " "); for (j = 1; j <= m; j++) { o = o " " y[j]; q = q " " y[j] } } } print o }'); p=\${p:-$a}`

// How the reporter reads the agent's conversation id now. Codex keeps its
// conversation's rollout file open, in the agent or a descendant: Linux /proc, else lsof.
const FIND: Record<Resumable, string> = {
  claude: `cat "$${SESSION_VAR}" 2>/dev/null`,
  codex: `${TREE}; { if [ -d /proc/$a/fd ]; then for q in $p; do ls -l /proc/$q/fd 2>/dev/null; done; else lsof -p "$(echo $p | tr ' ' ,)" -Fn 2>/dev/null; fi; } | sed -n 's/.*rollout-.*\\(${UUID}\\)\\.jsonl$/\\1/p' | tail -n 1`,
}

// What Claude keeps of the conversation it is in, while it runs (its /clear and /resume change
// it at once): the record of the process $1 (its terminal's) or of the nearest one under it.
export const CLAUDE_SESSION_SCRIPT = `a=$1; ${TREE}
for q in $p; do f="$HOME/.claude/sessions/$q.json"; [ -f "$f" ] && { cat "$f"; exit 0; }; done
exit 4`

// The shell words that start the reporter of a `program` agent in `cwd`
// (it looks every `every` seconds while the agent runs); undefined when its
// report could not be read (a control character, too long).
export function reporter(program: Resumable, cwd: string, every = 5): string | undefined {
  // eslint-disable-next-line no-control-regex
  if (!cwd.startsWith('/') || /[\u0000-\u001f\u007f]/.test(cwd)) return
  const fixed = `argv=${resumeArgv('').slice(0, 4).map(b64).join(',')},`
  // `\x1b]7577;`, pid, time, the id's 48 characters, mac and BEL: well under 200 bytes.
  if (fixed.length + b64(cwd).length + 200 > LIMIT) return
  return `if [ -n "\${OSC7577_TOKEN:-}" ]; then a=$$; ( k=; while kill -0 $a 2>/dev/null; do i=$(${FIND[program]}); `
    + `case "$i" in *[!0-9a-f-]*|'') ;; "$k") ;; *) r="pid=$a:time=$(date +%s):${fixed}$(printf %s "$i" | base64 | tr -d '\\n'):cwd=${b64(cwd)}"; `
    + `m=$(printf '%s:%s' "$r" "$OSC7577_TOKEN" | { sha256sum 2>/dev/null || shasum -a 256 2>/dev/null; } | cut -c1-64); `
    + `[ \${#m} -eq 64 ] && printf '\\033]7577;%s:mac=%s\\007' "$r" "$m" && { [ -n "$k" ] || hc keep "$HC_TERMINAL_ID" >/dev/null 2>&1; k=$i; };; esac; `
    + `sleep ${every}; done ) </dev/null & fi`
}

// The launch line and environment of a worker on a core that resumes: `start`
// is run now, `resume` (its id "$1", idArg) by herdr-core after a loss; both
// start the reporter. id: Claude's, pinned at its start, written down before its hook does.
export function withResume(o: { program: Resumable, setup: string, start: string, resume: string, cwd: string, sessionFile: string, id?: string, every?: number }) {
  const report = reporter(o.program, o.cwd, o.every)
  if (!report) return
  const note = (id: string) => (o.program === 'claude' ? `printf %s ${id} > "$${SESSION_VAR}"; ` : '')
  return {
    line: `${o.setup}; ${o.id ? note(`'${o.id}'`) : ''}${report}; ${o.start}`,
    env: { [RESUME_VAR]: `${o.setup}; ${note('"$1"')}${report}; ${o.resume}`, [SESSION_VAR]: o.sessionFile },
  }
}

// The worker's terminal, live again on its core after the incident that ended its
// run: herdr-core resumed it (a kept terminal). The engine takes it back and starts none.
export type KeptTerminal = LabelledTerminal & Partial<Pick<CoreTerminal, 'reason' | 'foreground' | 'status'>>
export const resumedByCore = <T extends LabelledTerminal>(worker: Pick<Run, 'id'>, terminals: T[], install: string) =>
  terminals.find(x => x.labels?.[LABEL.install] === install && x.labels[LABEL.run] === worker.id && x.state !== 'finished')
// What that kept terminal holds. 'wait': still lost to the restart (its reason
// set), herdr-core respawns it shortly: start nothing yet. 'agent': the worker's
// program is in the foreground (a just-respawned agent may have no status yet),
// or it reports a status. 'shell': herdr-core could not resume the program and
// left a plain shell (reason null): the engine kills it and starts the worker.
const base = (w: string) => w.slice(w.lastIndexOf('/') + 1)
export function keptHolds(worker: Pick<Run, 'program'>, t: KeptTerminal): 'wait' | 'agent' | 'shell' {
  if (lostToRestart(t)) return 'wait'
  // argv[0], or the script a launcher runs (node …/codex).
  if (t.foreground?.argv?.slice(0, 2).some(w => base(w) === worker.program)) return 'agent'
  return t.status ? 'agent' : 'shell'
}
