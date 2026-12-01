import { createHash, type Hash } from 'node:crypto'
import { imageTagCount, uploadNames, withoutUploads } from '../../shared/queuedMatch'
import type { ChatItem, ChatResponse, ClaudeQueueEntry, ModelInfo, PromptDetail } from '../../shared/types'
import { ompToolCall, ompToolResult, ompUserRun } from './ompTools'
import { pendingClaudeTool, pendingCodexTool, pendingOmpTool } from './promptDetail'
import { type ClaudeAsked, type OmpAsked, pendingClaudeAsk, pendingOmpAsk } from './choices'
import { cleanModelName, lastModel, mergeOmpModel, ompLastModel, ompModelComplete, ompModelLabel, ompModelResult } from './models'
import { type MachineFs, localFs } from './fsx'
import { machinePath } from './machinePath'
import { searchFile } from './conversationSearch'
import { hasTranscript, transcriptKind } from '../../shared/agentKind'
import { type CommandTemplate, ompCommandTemplates } from './slash'
import { fmt } from '../../shared/message'
import { pastedBlocks } from '../../shared/pastedText'
import { createActivity } from '../../shared/integrations'
import { createDevinTranscripts } from './devinTranscripts'
import { devinSession } from './devinSessions'
import { codexDaemonReplyKey, type CodexHistory } from './codexDaemon'
import { clip, isNoise } from './transcriptText'
import { createAgyTranscripts } from './agyTranscripts'
import { agySession } from './agySessions'
import { type HermesLoc, createHermesTranscripts, locateHermes } from './hermesTranscripts'

// Backward reading by windows until there are enough messages: Claude's
// transcripts embed images in base64, a few screenshots
// weigh several MB for three lines of conversation.
const WINDOW_BYTES = 2 * 1024 * 1024
const MAX_READ_BYTES = 24 * 1024 * 1024 // per request
const PAGE_ITEMS = 120
const PREVIEW_BYTES = 256 * 1024 // card previews read this much first (latestReply)

export interface TranscriptPane {
  id: string
  agent: string | null
  cwd: string | null
  agentSession?: string | null
  bornAt?: number
  status?: string | null
  title?: string | null
}

interface Loc { file: string, session: string, guessed?: boolean, python?: string }
const hermesLoc = (loc: Loc): HermesLoc => ({ db: loc.file, session: loc.session, ...(loc.python ? { python: loc.python } : {}) })
interface CodexRollout { file: string, id: string, ts: number, mtimeMs: number }
// Window in which a Codex's conversation is created around its appearance.
const CODEX_BIRTH_BEFORE = 5000
const CODEX_BIRTH_AFTER = 120000
// omp writes its conversation file with its first assistant message, not when it
// starts: a "no file" for an omp pane is kept OMP_MISS_MS only (locate).
const OMP_MISS_MS = 1000
// A terminal-sessions file is the previous omp's of that tty until the new omp
// rewrites it, a moment after it started: one older than the terminal (less this
// margin) is not this omp's (locateOmpPane).
const OMP_STALE_SLACK = 2000
// Launch arguments with which omp keeps the terminal-sessions file it finds: it
// continues the tty's previous session, so the file may be older than the terminal.
const OMP_CONTINUES = /^(?:-c|-r|--continue|--resume|--restore)(?:=|$)/
type Lines = string[] & { refs?: string[] }
type Parsed = ChatItem[] & { queue?: ClaudeQueueEntry[], popped?: ClaudeQueueEntry[] }
// `anchor`: fingerprint of the bytes just above `start` (see anchorAt).
interface TailResult { start: number, items: ChatItem[], queue: ClaudeQueueEntry[], popped?: ClaudeQueueEntry[], anchor?: string }

// Join check of a re-read from a cursor: the bytes just above it, hashed. A
// transcript rewritten at the same size, or shortened but still longer than
// the cursor, keeps the token's size and may keep a line start at the cursor,
// so the client would splice a new bottom under pages of another file. The
// token carries the anchor of its start (`/<start>.<hash>`) and a re-read from
// that start checks it first.
const ANCHOR_BYTES = 4096
const anchorHash = (b: Uint8Array) => createHash('sha1').update(b).digest('hex').slice(0, 12)
const ANCHOR = /\/(\d+)\.([0-9a-f]{12})(?=[~#]|$)/
// Anchor of a token as the client sent it (other suffixes allowed after it).
export function anchorOf(token: string | null | undefined): { start: number, hash: string } | null {
  const m = ANCHOR.exec(String(token || ''))
  return m ? { start: Number(m[1]), hash: m[2]! } : null
}
// File generation for the token: another inode or another modification time
// is another state, even at the same size.
// Modification time in microseconds.
const genOf = (st: { mtimeMs: number, ino?: number }) => `${st.ino ? `${st.ino}-` : ''}${Math.round(st.mtimeMs * 1000)}`
// State a client's token was read from: file, size, cursor, inode, mtime
// (`!`: read before its mtime second was over, see SETTLE_MS).
const HEAD = /^(.*):(\d+):(null|\d+):(?:(\d+)-)?(\d+)(!?)(?=[/~#]|$)/
export function headOf(token: string | null | undefined): { file: string, size: number, from: number | null, ino: number | null, gen: string, unsettled: boolean } | null {
  const m = HEAD.exec(String(token || ''))
  if (!m) return null
  return { file: m[1]!, size: Number(m[2]), from: m[3] === 'null' ? null : Number(m[3]), ino: m[4] ? Number(m[4]) : null, gen: `${m[4] ? `${m[4]}-` : ''}${m[5]}`, unsettled: m[6] === '!' }
}
// A stat that gives whole seconds only (a remote `stat` without fractions, a
// coarse file system): a rewrite at the same size within the second already
// read keeps the same generation. Such a state is only trusted ("unchanged",
// parse cache) once read this long after it was first seen: any write of
// that second happened before first sight + 1 s. Until then its token is
// marked `!`, and the checksum of the file taken at first sight tells whether
// what the client read is still there (see chat).
const SETTLE_MS = 1500
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type HerdrCall = (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<any>

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

// Keep notification identities server-side. Absolute line offsets survive a
// moving tail window; lengths and text can change while a reply streams.
const replyKeys = new WeakMap<ChatItem, string>()
function replyItem(item: ChatItem, ref: string | undefined, block = 0): ChatItem {
  if (ref) replyKeys.set(item, `${item.ts || ''}:${ref.split(':')[0]}:${block}`)
  return item
}
const firstLine = (s: unknown) => String(s || '').split('\n').find(l => l.trim()) || ''

// "[Image #1]" (Claude Code), "[Image #1, 756x477]" (omp).
const stripImageTags = (t: unknown) => String(t || '').replace(/\[Image #\d+(?:, \d+x\d+)?\]\s*/g, '').trim()
// Pasted text (a multi-line send from wherdr is one): Claude Code
// wraps it in <pasted_content id="…">…</pasted_content id="…">. It is a
// real user message: we keep the text, without the tags; the long blocks
// pasted next to typed words are also listed (`pasted`) to be shown as cards.
// A message from another terminal (`hc send` from an agent) comes wrapped in
// <hc from="t7" reach="…">…</hc> (any attributes, in any order, as long as
// one is `from`): left out too, so a photo path right after the opening tag is
// a line of its own again, shown as a photo.
const HC_OPEN = /<hc\s(?=(?:[^>]*\s)?from=")[^>]*>/
const PASTED = new RegExp(`<pasted_content(?:\\s[^>]*)?>\\n?|\\n?<\\/pasted_content(?:\\s[^>]*)?>|${HC_OPEN.source}|<\\/hc>`, 'g')
export const unwrapPasted = (t: string) => (/<pasted_content/.test(t) || HC_OPEN.test(t) ? t.replace(PASTED, '').trim() : t)
// Prompt of a scheduled task (CronCreate, /loop…) wrapped by Claude Code.
const SCHEDULED = /^\s*<scheduled-task(?:\s[^>]*)?>\n?([\s\S]*?)\n?<\/scheduled-task>\s*$/
// A background task's notification (Claude Code), as a string or a text part.
const TASK_NOTE = /^\s*<task-notification>/
const scheduledText = (t: unknown) => (String(t || '').match(SCHEDULED) || [])[1]?.trim() || null
// A message written by the user (after removing the paste wrappers).
function humanText(t: unknown): string | null {
  const s = String(t || '')
  const u = unwrapPasted(s)
  if (u !== s) return u
  return isNoise(s) ? null : s
}
// `pasted` of a user item: the long pasted blocks of its text parts (each
// part on its own: several messages may be grouped), clipped like the text.
const pastedOf = (...parts: string[]) => {
  const b = parts.flatMap(pastedBlocks).map(s => clip(s))
  return b.length ? { pasted: b } : {}
}
// Same message? (spaces, case and images ignored; Claude may group
// several into one turn, hence inclusion rather than equality).
const normMsg = (t: string) => stripImageTags(t).replace(/\s+/g, ' ').trim().toLowerCase()
// A message from wherdr whose photos reached Claude as their paths, not as
// images (WHR-440): one server log line per message, sizes only, so a
// recurrence shows. Recent ones only: a parse of old history logs nothing.
const PHOTO_PATHS_LOGGED = new Set<string>()
function notePhotoPaths(uuid: unknown, ts: string | null, text: string) {
  const photos = uploadNames(text).length
  if (!photos || typeof uuid !== 'string' || PHOTO_PATHS_LOGGED.has(uuid) || !ts || Date.now() - Date.parse(ts) > 10 * 60_000) return
  PHOTO_PATHS_LOGGED.add(uuid)
  if (PHOTO_PATHS_LOGGED.size > 200) PHOTO_PATHS_LOGGED.delete(PHOTO_PATHS_LOGGED.values().next().value!)
  console.warn(`[wherdr] message matched by its text only: ${photos} photo(s) reached Claude as paths, not images (${withoutUploads(text).length} chars of text)`)
}
export function sameMsg(queued: string, said: string): boolean {
  const q = normMsg(queued).slice(0, 60)
  return Boolean(q) && normMsg(said).includes(q)
}

// Base64 images (Claude: source.data, Codex: data:image/…): we
// empty them before JSON.parse, only their count matters to us.
export const stripBlobs = (line: string) => (line.length > 50000
  ? line.replace(/"data":"[A-Za-z0-9+/=]{500,}"/g, '"data":""').replace(/"data:image\/[^"]{500,}"/g, '""')
  : line)

export function toolSummary(name: string, input: Json, home = ''): string {
  const i = input || {}
  const shortPath = (p: unknown) => (home ? String(p || '').replace(home, '~') : String(p || ''))
  switch (name) {
    case 'Bash': return i.description || firstLine(i.command)
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit':
      return shortPath(i.file_path || i.notebook_path)
    case 'Grep': return `${i.pattern || ''}${i.path ? ' · ' + shortPath(i.path) : ''}`
    case 'Glob': return i.pattern || ''
    case 'WebFetch': return i.url || ''
    case 'WebSearch': return i.query || ''
    case 'Task': case 'Agent': return i.description || firstLine(i.prompt)
    case 'TodoWrite': return fmt('{count} tasks', { count: (i.todos || []).length })
    case 'AskUserQuestion': return firstLine((i.questions && i.questions[0] && i.questions[0].question) || '')
    default: {
      const v = Object.values(i).find(x => typeof x === 'string')
      return firstLine(v || '')
    }
  }
}

// The /model and /effort menus may be opened then cancelled to read their
// content. We only show confirmations of a real change, as a
// system line. "Kept model as …" and "Cancelled" stay invisible.
const isPickerCmd = (name: string) => /^\/(?:model|effort)$/.test(name.trim())
// /clear, /new, /reset: "Conversation cleared" separator, without output (what
// Claude Code writes afterwards is not an output of the command, often a status
// like "Update installed"). /compact keeps its line (its instructions), without
// output either: its separator comes from compact_boundary.
const isResetCmd = (name: string) => /^\/(?:clear|new|reset)$/.test(name.trim())
function modelChange(text: unknown): string | null {
  const m = String(text || '').match(/<local-command-stdout>\s*Set model to\s+`([^`]+)`/)
  return m ? `/model → ${cleanModelName(m[1]!)}` : null
}
function effortChange(text: unknown): string | null {
  const m = String(text || '').match(/<local-command-stdout>\s*(Set effort level to (low|medium|high|xhigh|max|ultracode)\b[\s\S]*?)<\/local-command-stdout>/i)
  if (!m) return null
  return /\((?:for )?this session only\)/i.test(m[1]!)
    ? `Effort : ${m[2]!.toLowerCase()} (cette session)`
    : m[1]!.trim()
}

// "!" commands (Claude Code bash mode): <bash-input>cmd</bash-input>,
// then a <bash-stdout>…</bash-stdout><bash-stderr>…</bash-stderr> message.
// Outputs of local commands: <local-command-stdout|stderr>.
const MAX_OUT = 8000
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const tagText = (s: string, tag: string) => {
  const m = s.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))
  return m ? m[1]! : null
}
const cleanOut = (s: string | null) => clip(String(s || '').replace(ANSI, '').replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, ''), MAX_OUT)
export function bashInput(text: string): string | null {
  const m = String(text || '').match(/^\s*<bash-input>([\s\S]*?)<\/bash-input>\s*$/)
  return m ? m[1]!.trim() : null
}
export function commandOutput(text: string): { out: string, err: string } | null {
  const s = String(text || '')
  if (!/^\s*<(?:bash-std(?:out|err)|local-command-std(?:out|err))>/.test(s)) return null
  const out = tagText(s, 'bash-stdout') ?? tagText(s, 'local-command-stdout')
  const err = tagText(s, 'bash-stderr') ?? tagText(s, 'local-command-stderr')
  return { out: cleanOut(out), err: cleanOut(err) }
}

// Output of a local command reduced to one useful line: never the screen
// text that Claude Code sometimes copies there (spinner, "Running N shell
// command…", tips, update statuses).
const SCREEN_JUNK = /^(?:[*✢✳✶✻✽·⏺●◯○]\s*\S+…|Running \d+ (?:shell )?commands?…?|Tip:|Context Usage$|\(no content\)$|✔?\s*Update installed|Restart to update|.*\besc to interrupt\b|.*\bctrl\+\w+ to\b|⎿)/i
export function usefulOutput(out: string | undefined, err: string | undefined): string | null {
  for (const raw of `${err || ''}\n${out || ''}`.split('\n')) {
    const l = raw.replace(/^[\s⎿]+/, '').trim()
    if (l && !SCREEN_JUNK.test(l)) return clip(l, 160)
  }
  return null
}

// Text Claude Code shows with ● in the terminal. Recent models (Claude
// Code 2.1.28x) also write the short narration between tool calls as a
// signed `thinking` block (after an empty one) rather than a `text` block;
// the terminal displays it like a reply, so the conversation does too.
function assistantText(part: Json): string | null {
  const t = part && (part.type === 'text' ? part.text : part.type === 'thinking' ? part.thinking : null)
  return typeof t === 'string' && t.trim() ? t : null
}

export function parseClaude(lines: Lines, home = ''): Parsed {
  const p = claudeParser(home)
  p.feed(lines)
  return p.result()
}

// Claude's parser, fed line by line: a transcript only grows, so the bottom
// of a conversation is parsed once and each poll feeds only the lines
// appended since (see readTail). Its items keep changing as lines come (a
// tool result marks its call, a "/" command becomes a user message…):
// result() hands out copies, so a list already given never changes. The copy
// of an item is made once and handed out again until the item changes
// (touch): chatDelta signs each copy once.
export type ClaudeParser = ReturnType<typeof claudeParser>
export function claudeParser(home = '') {
  const items: ChatItem[] = []
  const copies = new WeakMap<ChatItem, ChatItem>()
  const touch = (it: ChatItem) => { copies.delete(it) }
  const tools = new Map<string, ChatItem>()
  // Claude's own queue (messages typed while it works,
  // from the phone or the computer): enqueue, then dequeue (taken at the end of
  // the turn) or remove "absorbed_mid_turn" (taken during the turn).
  const queue: ClaudeQueueEntry[] = []
  // Entries pulled back out of the queue into the input field (`popAll`: ↑ in
  // the terminal, or wherdr's Cancel) and not queued again since: unless
  // they are submitted again, Claude will not read them (see checkSent).
  const popped: ClaudeQueueEntry[] = []
  let started: ClaudeQueueEntry | null = null
  // A user message appears: it leaves the queue, even without
  // dequeue; otherwise, the head of the queue may be this message, modified.
  // Photos alone have no text: the oldest photos-only entry leaves the queue
  // when a message with images and no text appears.
  const said = (text: string, ts: string | null, images = 0) => {
    const before = queue.length
    for (let i = queue.length - 1; i >= 0; i--) {
      const q = queue[i]!
      if ((!q.ts || !ts || q.ts <= ts) && sameMsg(q.text, text)) queue.splice(i, 1)
    }
    if (images && !stripImageTags(text)) {
      const i = queue.findIndex(q => !q.text && (q.images || 0) > 0 && (!q.ts || !ts || q.ts <= ts))
      if (i >= 0) queue.splice(i, 1)
    }
    const head = queue.find(q => !isNoise(q.text))
    if (queue.length === before && head && (!head.ts || !ts || head.ts <= ts)) started = head
  }
  // Prompt injected by Claude Code itself (scheduled task, task notification…):
  // it leaves the queue, never typed by the user. Scheduled ones are shown
  // where they ran, as a note, not as a user message.
  let fire: string | null = null
  const injected = (text: string, ts: string | null, scheduled: boolean) => {
    for (let i = queue.length - 1; i >= 0; i--) {
      const q = queue[i]!
      if ((!q.ts || !ts || q.ts <= ts) && (sameMsg(q.text, text) || sameMsg(scheduledText(q.text) || '', text))) queue.splice(i, 1)
    }
    if (scheduled && text.trim()) items.push({ role: 'notice', name: 'scheduled', text: clip(text.trim()), ts })
    fire = null
    pendingCmd = null
  }
  // Command ("!" or "/") waiting for its output: the next message.
  let open: ChatItem | null = null
  // "/" command followed by an agent reply (skill, custom command,
  // /review…): it is a user message, not a command block.
  let pendingCmd: ChatItem | null = null
  const pushCmd = (it: ChatItem) => {
    if (/^\/compact\b/.test(it.text)) it.out = ''
    items.push(it)
    open = it
    pendingCmd = it.role === 'cmd' ? it : null
  }
  // Output of the command just before; elsewhere (/model, /effort menus…) ignored.
  const output = (text: string, ts: string | null = null) => {
    const o = commandOutput(text)
    if (!o) return false
    if (open && !open.text) {
      open = null
      return true
    }
    if (open && items[items.length - 1] === open && open.out === undefined) {
      touch(open)
      open.out = o.out
      open.err = o.err
      // A "!" command's run time: from its input to its output.
      const ms = open.role === 'bash' && open.ts && ts ? Date.parse(ts) - Date.parse(open.ts) : NaN
      if (ms >= 0) open.ms = ms
    }
    open = null
    return true
  }
  // /clear…: separator, and the following output is swallowed (item without rendering).
  const swallow = (ts: string | null) => {
    items.push({ role: 'system', text: 'Conversation cleared', ts })
    pendingCmd = null
    open = { role: 'system', text: '', ts }
  }
  // "Special" text message (command, output): handled here.
  const special = (text: string, ts: string | null) => {
    const bash = bashInput(text)
    if (bash !== null) {
      pushCmd({ role: 'bash', text: clip(bash, 2000), ts })
      said(bash, ts)
      return true
    }
    return output(text, ts)
  }
  // Last user message typed by the user, with its place in the message tree.
  // Stop before any reply puts the prompt back into Claude's field: the next
  // message is then written as its sibling (same parent), and the cancelled
  // one drops out of the conversation, as in Claude (see interruptRestore.ts).
  let lastSaid = null as { item: ChatItem, parent: string, uuid: string } | null
  const noteSaid = (d: Json) => {
    const item = items[items.length - 1]
    // A prompt Claude ran from its queue (promptSource "queued") is never put back into its field.
    lastSaid = item && item.role === 'user' && d.parentUuid && d.promptSource !== 'queued' ? { item, parent: d.parentUuid, uuid: d.uuid } : null
  }
  // A background task's notification starts a turn Claude takes by itself: its
  // first agent item is marked `own` (the notification itself never shows).
  let ownAt = -1
  const markOwn = () => {
    if (ownAt < 0 || items.length <= ownAt) return
    const it = items[ownAt]!
    if (it.role === 'assistant' || it.role === 'tool' || it.role === 'thinking') it.own = true
    ownAt = -1
  }
  function feed(lines: Lines) {
    for (let li = 0; li < lines.length; li++) {
      markOwn()
      const line = lines[li]
      const ref = lines.refs ? lines.refs[li] : undefined
      if (!line) continue
      let d: Json
      try { d = JSON.parse(line) }
      catch { continue }
      // The sibling must be a new prompt: the result of a cancelled tool call shares the parent too.
      if (lastSaid && d.type === 'user' && !d.isSidechain && d.parentUuid === lastSaid.parent && d.uuid !== lastSaid.uuid
        && !(Array.isArray(d.message?.content) && d.message.content.some((c: Json) => c?.type === 'tool_result'))) {
        const i = items.indexOf(lastSaid.item)
        if (i >= 0 && !items.slice(i + 1).some(x => x.role === 'assistant' || x.role === 'tool')) items.splice(i, 1)
        lastSaid = null
      }
      if (d.type === 'queue-operation') {
        const raw = unwrapPasted(String(d.content || ''))
        const text = stripImageTags(raw)
        const images = imageTagCount(raw)
        if (d.operation === 'enqueue') {
          queue.push({ text, ts: d.timestamp || null, ...(images ? { images } : {}) })
          const p = popped.findIndex(q => q.text === text)
          if (p >= 0) popped.splice(p, 1)
        } else {
          if (d.operation === 'popAll' && !isNoise(text)) popped.push({ text, ts: d.timestamp || null, ...(images ? { images } : {}) })
          const i = queue.findIndex(q => q.text === text)
          queue.splice(i >= 0 ? i : 0, 1)
          if (queue[0] !== started) started = null
        }
        continue
      }
      // End of turn: the head entry taken by this turn without a trace in the queue
      // (no dequeue, modified text) has been handled.
      if (d.type === 'system' && d.subtype === 'scheduled_task_fire') {
        fire = typeof d.prompt === 'string' ? d.prompt : null
        continue
      }
      if (d.type === 'system' && d.subtype === 'turn_duration') {
        if (started) queue.splice(queue.indexOf(started), 1)
        started = null
        continue
      }
      if (d.isSidechain || d.isMeta) continue
      const ts: string | null = d.timestamp || null
      // Message taken during the turn: written as an attachment, not as a message.
      if (d.type === 'attachment' && d.attachment && d.attachment.type === 'queued_command'
        && d.attachment.commandMode === 'prompt' && (d.attachment.origin || {}).kind === 'human') {
        const parts: Json[] = Array.isArray(d.attachment.prompt) ? d.attachment.prompt : [{ type: 'text', text: String(d.attachment.prompt || '') }]
        const texts: string[] = parts.filter(p => p.type === 'text').map(p => String(p.text || ''))
        const text = stripImageTags(unwrapPasted(texts.join('\n')))
        const images = parts.filter(p => p.type === 'image').length
        if (text || images) {
          items.push({ role: 'user', text: clip(text), images, ref: images ? ref : undefined, ts: d.attachment.timestamp || ts, ...pastedOf(...texts) })
          pendingCmd = null
          said(text, d.attachment.timestamp || ts, images)
        }
        continue
      }
      if (d.type === 'attachment' && d.attachment && d.attachment.type === 'queued_command' && d.attachment.commandMode === 'prompt') {
        const parts: Json[] = Array.isArray(d.attachment.prompt) ? d.attachment.prompt : [{ type: 'text', text: String(d.attachment.prompt || '') }]
        const text = unwrapPasted(parts.filter(p => p.type === 'text').map(p => String(p.text || '')).join('\n'))
        const kind = String((d.attachment.origin || {}).kind || '')
        injected(scheduledText(text) || stripImageTags(text), d.attachment.timestamp || ts, /^(scheduled|cron)/.test(kind) || Boolean(scheduledText(text)))
        continue
      }
      if (d.type === 'system' && d.subtype === 'compact_boundary') {
        items.push({ role: 'system', text: 'Conversation compacted', ts })
        continue
      }
      // Local command (/context, /usage…): recent versions of Claude Code
      // write it as a system message, without its output (read from the screen).
      if (d.type === 'system' && d.subtype === 'local_command' && typeof d.content === 'string') {
        const cmd = d.content.match(/<command-name>([^<]*)<\/command-name>/)
        const changed = effortChange(d.content) || modelChange(d.content)
        if (changed) items.push({ role: 'system', text: changed, ts })
        else if (cmd && isResetCmd(cmd[1]!)) swallow(ts)
        else if (cmd && !isPickerCmd(cmd[1]!)) {
          const args = (d.content.match(/<command-args>([^<]*)<\/command-args>/) || [])[1] || ''
          pushCmd({ role: 'cmd', text: `${cmd[1]} ${args}`.trim(), ts })
        } else if (cmd) open = null
        else output(d.content)
        continue
      }
      if (d.type !== 'user' && d.type !== 'assistant') continue
      const content = d.message && d.message.content
      if (d.type === 'assistant' && pendingCmd && Array.isArray(content) && content.some((c: Json) => c.type === 'tool_use' || assistantText(c))) {
        const c: ChatItem = pendingCmd
        touch(c)
        c.role = 'user'
        delete c.out
        delete c.err
        said(c.text, c.ts || null)
        pendingCmd = null
        if (open === c) open = null
      }
      if (d.type === 'user') {
        if (d.isCompactSummary) continue
        if (typeof content === 'string') {
          const cmd = content.match(/<command-name>([^<]*)<\/command-name>/)
          const changed = effortChange(content) || modelChange(content)
          if (changed) items.push({ role: 'system', text: changed, ts })
          else if (cmd && isResetCmd(cmd[1]!)) swallow(ts)
          else if (cmd && isPickerCmd(cmd[1]!)) open = null
          else if (cmd) {
            const args = (content.match(/<command-args>([^<]*)<\/command-args>/) || [])[1] || ''
            pushCmd({ role: 'cmd', text: `${cmd[1]} ${args}`.trim(), ts })
          } else if (TASK_NOTE.test(content)) {
            ownAt = items.length
          } else if (special(content, ts)) {
            continue
          } else if (/^\[Request interrupted/.test(content)) {
            items.push({ role: 'system', text: 'Interrupted', ts })
          } else if (scheduledText(content) || (fire && sameMsg(fire, content))) {
            injected(scheduledText(content) || content, ts, true)
          } else {
            const text = humanText(content)
            if (text) {
              notePhotoPaths(d.uuid, ts, text)
              items.push({ role: 'user', text: clip(text), ts, ...pastedOf(content) })
              pendingCmd = null
              said(text, ts)
              noteSaid(d)
            }
          }
          continue
        }
        if (!Array.isArray(content)) continue
        let text = ''
        const raw: string[] = []
        let images = 0
        // Images the line's tool results returned come after the message's
        // own (see extractImage).
        let toolImages = content.filter((p: Json) => p && p.type === 'image').length
        for (const part of content) {
          if (part.type === 'tool_result') {
            const t = tools.get(part.tool_use_id)
            if (t) {
              touch(t)
              t.toolPending = false
              if (part.is_error) t.error = true
            }
            const n = Array.isArray(part.content) ? part.content.filter((p: Json) => p && p.type === 'image').length : 0
            if (t && n && ref) {
              t.images = n
              t.ref = ref
              if (toolImages) t.imageAt = toolImages
            }
            toolImages += n
          } else if (part.type === 'text') {
            const sched = scheduledText(part.text) || (fire && sameMsg(fire, String(part.text || '')) ? String(part.text) : null)
            if (sched) { injected(sched, ts, true); continue }
            if (special(String(part.text || ''), ts)) continue
            if (TASK_NOTE.test(String(part.text || ''))) { ownAt = items.length; continue }
            const t = humanText(part.text)
            if (t === null) continue
            raw.push(String(part.text || ''))
            if (/^\[Request interrupted/.test(t)) items.push({ role: 'system', text: 'Interrupted', ts })
            else text += (text ? '\n' : '') + unwrapPasted(t.replace(/\[Image #\d+\]\s*/g, ''))
          } else if (part.type === 'image') images++
        }
        if (text.trim() || images) {
          items.push({ role: 'user', text: clip(text.trim()), images, ref: images ? ref : undefined, ts, ...pastedOf(...raw) })
          pendingCmd = null
          said(text, ts, images)
          noteSaid(d)
        }
      } else if (Array.isArray(content)) {
        for (const [block, part] of content.entries()) {
          const reply = assistantText(part)
          if (reply) {
            items.push(replyItem({ role: 'assistant', text: clip(reply), ts }, ref, block))
          } else if (part.type === 'tool_use') {
            const t: ChatItem = { role: 'tool', name: part.name, text: clip(toolSummary(part.name, part.input, home), 300), ts }
            if (typeof part.id === 'string' && part.id) {
              t.toolPending = true
              tools.set(part.id, t)
            }
            items.push(t)
          }
        }
      }
    }
    markOwn()
  }
  function result(): Parsed {
    const out: Parsed = items.map((orig) => {
      let it = copies.get(orig)
      if (it) return it
      it = { ...orig }
      copies.set(orig, it)
      const key = replyKeys.get(orig) || codexDaemonReplyKey(orig)
      if (key) replyKeys.set(it, key)
      // Local commands: one "/cmd → useful output" line; the full output stays
      // only when it says more than that line (opened by a tap, see ChatView);
      // screen text copied there alone (no useful line) is dropped.
      if (it.role !== 'cmd') return it
      const line = usefulOutput(it.out, it.err)
      if (line) it.text = `${it.text} → ${line}`
      const full = [it.err, it.out].filter(Boolean).join('\n').trim()
      if (!line || full === line) {
        delete it.out
        delete it.err
      } else {
        if (!it.out) delete it.out
        if (!it.err) delete it.err
      }
      return it
    })
    // Queued task notifications: not user messages.
    out.queue = queue.filter(q => !isNoise(q.text))
    out.popped = [...popped]
    return out
  }
  return { feed, result }
}

export function codexCommand(input: unknown): string {
  const s = String(input || '')
  const m = s.match(/\bcmd\s*:\s*"((?:[^"\\]|\\.)*)"/) || s.match(/\bcmd\s*:\s*'((?:[^'\\]|\\.)*)'/) || s.match(/\bcmd\s*:\s*`([^`]*)`/)
  if (m) {
    try { return JSON.parse(`"${m[1]}"`) }
    catch { return m[1]! }
  }
  // Script without a shell command: we name the tool called (write_stdin, apply_patch…).
  const t = s.match(/\btools\.(\w+)\s*\(/)
  if (t) return t[1]!
  return firstLine(s)
}

// Codex writes an attached image as three content parts (codex-rs/protocol
// models.rs): '<image name=[Image #1] path="…">' ('<image name=[Image #1]>' in
// older versions, '<image>' for a remote one), the input_image, then '</image>'.
// The user's text, after them, keeps the composer's "[Image #1]" placeholder.
// Only parts right around an image are wrappers: the same text elsewhere is the user's.
const CODEX_IMAGE_OPEN = /^<image(?: name=\[Image #\d+\][^\n]*)?>$/
const CODEX_IMAGE_CLOSE = '</image>'
function codexImageWrappers(content: Json[]): Set<number> {
  const out = new Set<number>()
  content.forEach((part, k) => {
    if (part?.type !== 'input_image') return
    const before = content[k - 1]
    const after = content[k + 1]
    if (before?.type === 'input_text' && CODEX_IMAGE_OPEN.test(String(before.text || '').trim())) out.add(k - 1)
    if (after?.type === 'input_text' && String(after.text || '').trim() === CODEX_IMAGE_CLOSE) out.add(k + 1)
  })
  return out
}
// The composer's placeholders are not told apart by their text: "[Image #1]"
// typed by the user looks the same. Codex records them separately, as
// `text_elements` (UTF-8 byte ranges) of the text it was given, in the event
// written after the message: `user_message` (legacy rollouts) or
// `item_completed` with a `UserMessage` item (paginated ones). Only those
// ranges are removed. Without such an event (older Codex, or a page that cut
// it off), a text is kept unless it holds nothing but the placeholders of the
// message's own images, each once (a photo sent alone).
type Spans = [number, number][]
const IMAGE_LABEL = /^\[Image #(\d+)\]$/
function imageSpans(text: string, elements: unknown): Spans {
  if (!Array.isArray(elements)) return []
  const bytes = Buffer.from(text)
  const out: Spans = []
  for (const el of elements as Json[]) {
    const start = el?.byte_range?.start
    const end = el?.byte_range?.end
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > bytes.length || start >= end) continue
    const slice = bytes.subarray(start, end).toString()
    // The span must hold an image placeholder (not a mention or a paste).
    if (!IMAGE_LABEL.test(slice) || (el.placeholder != null && el.placeholder !== slice)) continue
    out.push([bytes.subarray(0, start).toString().length, bytes.subarray(0, end).toString().length])
  }
  return out
}
// Texts Codex declared with their image placeholders, from the turn events of
// these lines; each event is used once (the same text may be sent twice).
function codexPlaceholders(lines: Lines): Map<string, Spans[]> {
  const out = new Map<string, Spans[]>()
  const add = (text: unknown, elements: unknown) => {
    if (typeof text !== 'string') return
    // Kept even with no image span: the text is then known to be typed.
    out.set(text, [...(out.get(text) || []), imageSpans(text, elements)])
  }
  for (const line of lines) {
    if (!line || !line.includes('"event_msg"') || !line.includes('text_elements')) continue
    let d: Json
    try { d = JSON.parse(line) }
    catch { continue }
    const e = d?.payload
    if (d?.type !== 'event_msg' || !e) continue
    if (e.type === 'user_message') add(e.message, e.text_elements)
    else if (e.type === 'item_completed' && e.item?.type === 'UserMessage' && Array.isArray(e.item.content)) {
      for (const c of e.item.content) if (c?.type === 'text') add(c.text, c.text_elements)
    }
  }
  return out
}
// The text without the [start, end) ranges, and without the spaces or line they leave.
function dropSpans(text: string, spans: Spans): string {
  for (const [start, end] of [...spans].sort((x, y) => y[0] - x[0])) {
    let a = start
    let b = end
    while (text[b] === ' ' || text[b] === '\t') b++
    if (b === text.length || text[b] === '\n') while (a > 0 && (text[a - 1] === ' ' || text[a - 1] === '\t')) a--
    if ((a === 0 || text[a - 1] === '\n') && text[b] === '\n') b++
    text = text.slice(0, a) + text.slice(b)
  }
  return text
}
// Nothing but the placeholders of the message's images, each once: "[Image #1]",
// "[Image #1] [Image #2]"… (what the composer leaves when no text is typed).
function onlyOwnLabels(text: string, images: number): boolean {
  const t = text.trim()
  if (!/^(?:\[Image #\d+\]\s*)+$/.test(t)) return false
  const nums = [...t.matchAll(/\[Image #(\d+)\]/g)].map(m => Number(m[1]))
  return nums.every(n => n >= 1 && n <= images) && new Set(nums).size === nums.length
}

type CodexToolEvent =
  | { type: 'call', id: string, item: ChatItem, local: boolean }
  | { type: 'shell-completed', id: string }
  | { type: 'output', id: string, ref?: string, images: number }

function codexToolMatcher() {
  const calls = new Map<string, ChatItem>()
  // A paginated rollout can record completion before the raw local shell call.
  const localShells = new Map<string, ChatItem | null>()
  return (event: CodexToolEvent) => {
    const { id } = event
    if (event.type === 'call') {
      const { item, local } = event
      // A response item's status describes model output, not tool execution.
      item.toolPending = !local || localShells.get(id) !== null
      calls.set(id, item)
      if (local) localShells.set(id, item)
    } else if (event.type === 'shell-completed') {
      const call = localShells.get(id)
      if (call) call.toolPending = false
      else localShells.set(id, null)
    } else {
      const call = calls.get(id)
      if (!call) return
      call.toolPending = false
      if (event.ref && event.images) {
        call.images = event.images
        call.ref = event.ref
      }
    }
  }
}

export function parseCodex(lines: Lines): Parsed {
  return parseCodexItems(lines, codexToolMatcher())
}

function parseCodexItems(lines: Lines, toolEvent: (event: CodexToolEvent, line: number) => void): Parsed {
  const items: Parsed = []
  const placeholders = codexPlaceholders(lines)
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    const ref = lines.refs ? lines.refs[li] : undefined
    if (!line) continue
    let d: Json
    try { d = JSON.parse(line) }
    catch { continue }
    // Turn stopped by Escape (or by anything Codex took for it): shown like
    // Claude's "[Request interrupted by user]".
    if (d.type === 'event_msg') {
      const event = d.payload
      if (event?.type === 'turn_aborted' && event.reason === 'interrupted') {
        items.push({ role: 'system', text: 'Interrupted', ts: d.timestamp || null })
      } else if (event?.type === 'item_completed' && event.item?.type === 'CommandExecution') {
        const { id, source } = event.item
        if (typeof id === 'string' && id && source === 'agent') toolEvent({ type: 'shell-completed', id }, li)
      }
      continue
    }
    if (d.type !== 'response_item' || !d.payload) continue
    const p = d.payload
    const ts: string | null = d.timestamp || null
    if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      let text = ''
      let images = 0
      const content: Json[] = Array.isArray(p.content) ? p.content : []
      const wrappers = p.role === 'user' ? codexImageWrappers(content) : new Set<number>()
      const imageCount = content.filter(part => part?.type === 'input_image').length
      for (const [k, part] of content.entries()) {
        if (wrappers.has(k)) continue
        // "!cmd" typed in Codex: run at once, written as
        // <user_shell_command><command>…</command><result>Exit code: N … Output:\n…</result>.
        const run = p.role === 'user' && part.type === 'input_text' ? /^\s*<user_shell_command>\s*<command>\s*([\s\S]*?)\s*<\/command>\s*(?:<result>([\s\S]*?)<\/result>)?/.exec(part.text || '') : null
        if (run) {
          const result = run[2] || ''
          const exit = /Exit code: (-?\d+)/.exec(result)
          const out = /(?:^|\n)Output:\n?([\s\S]*)$/.exec(result)
          items.push({ role: 'bash', text: clip(run[1]!, 2000), out: out ? out[1]!.replace(/\s+$/, '').slice(-MAX_OUT) : '', err: '', error: Boolean(exit && exit[1] !== '0'), ts })
        } else if (p.role === 'user' && imageCount && part.type === 'input_text' && part.text && !isNoise(part.text)) {
          const declared = placeholders.get(part.text)?.shift()
          const kept: string = declared ? dropSpans(part.text, declared) : onlyOwnLabels(part.text, imageCount) ? '' : part.text
          if (kept.trim()) text += (text ? '\n' : '') + kept
        } else if ((part.type === 'input_text' || part.type === 'output_text') && part.text && !isNoise(part.text)) text += (text ? '\n' : '') + part.text
        else if (part.type === 'input_image') images++
      }
      if (text.trim() || images) {
        const item: ChatItem = { role: p.role, text: clip(text.trim()), images, ref: images ? ref : undefined, ts }
        items.push(p.role === 'assistant' ? replyItem(item, ref) : item)
      }
    } else if (p.type === 'custom_tool_call' || p.type === 'function_call' || p.type === 'local_shell_call') {
      let summary: unknown = ''
      if (p.type === 'custom_tool_call') summary = codexCommand(p.input)
      else if (p.arguments) {
        try {
          const a = JSON.parse(p.arguments)
          summary = Array.isArray(a.command) ? a.command.join(' ') : a.cmd || a.command || firstLine(p.arguments)
        } catch { summary = firstLine(p.arguments) }
      } else if (p.action && p.action.command) summary = ([] as string[]).concat(p.action.command).join(' ')
      const t: ChatItem = { role: 'tool', name: p.name || 'shell', text: clip(String(summary), 300), ts }
      const local = p.type === 'local_shell_call'
      // Legacy local shell calls use `id` when no `call_id` is supplied.
      const id = p.call_id ?? (local ? p.id : undefined)
      if (typeof id === 'string' && id) toolEvent({ type: 'call', id, item: t, local }, li)
      items.push(t)
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const id = p.call_id
      if (typeof id !== 'string' || !id || (typeof p.output !== 'string' && !Array.isArray(p.output))) continue
      // Images a tool returned (view_image…), re-read on demand from this line.
      let images = 0
      if (ref && Array.isArray(p.output)) {
        for (const part of p.output) if (part?.type === 'input_image') images++
      }
      toolEvent({ type: 'output', id, ref, images }, li)
    }
  }
  return items
}

// omp tool names mapped to Claude Code's (labels, icons).
const OMP_TOOLS: Record<string, string> = {
  bash: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', ast_edit: 'Edit', grep: 'Grep',
  glob: 'Glob', find: 'Glob', web_search: 'WebSearch', fetch: 'WebFetch', task: 'Task', todo: 'TodoWrite',
}
function ompToolSummary(args: Json, home: string): string {
  const a = args && typeof args === 'object' ? args : {}
  // `i`: the intent the agent gives for each call ("Reading model settings").
  for (const k of ['i', 'title', 'description']) if (typeof a[k] === 'string' && a[k].trim()) return firstLine(a[k])
  if (typeof a.path === 'string') return home ? a.path.replace(home, '~') : a.path
  for (const k of ['command', 'pattern', 'query']) if (typeof a[k] === 'string') return firstLine(a[k])
  return firstLine(Object.values(a).find(x => typeof x === 'string') || '')
}

// omp (oh-my-pi): ~/.omp/agent/sessions/<encoded cwd>/<date>_<id>.jsonl, one
// entry per line. `message` carries a message (user, assistant, toolResult;
// developer and fileMention are agent injections); a `custom_message`
// "skill-prompt" attributed to the user is a skill they invoked.
// User messages injected by the agent (reminders, subagent
// instructions): `synthetic` or `attribution: 'agent'`. Images are
// stored separately (`data: "blob:sha256:<hash>"`, see extractImage). `templates`:
// omp's file commands, whose text it sends instead of "/name args".
export function parseOmp(lines: Lines, home = '', templates: readonly CommandTemplate[] = [], sessionCwd = ''): Parsed {
  const items: Parsed = []
  const tools = new Map<string, { item: ChatItem, name: string, at: number | null }>()
  let previousTs: string | null = null
  // Session folder (the file's first line, or `sessionCwd` for a slice
  // that does not include it): paths are shown relative to it, like omp does.
  let cwd = sessionCwd
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    const ref = lines.refs ? lines.refs[li] : undefined
    if (!line) continue
    let d: Json
    try { d = JSON.parse(line) }
    catch { continue }
    if (!d || typeof d !== 'object') continue
    const ts: string | null = typeof d.timestamp === 'string' ? d.timestamp : null
    const priorTs = previousTs
    if (ts) previousTs = ts
    if (d.type === 'session') {
      if (typeof d.cwd === 'string') cwd = d.cwd.replace(/\/+$/, '')
      continue
    }
    if (d.type === 'compaction') {
      items.push({ role: 'system', text: 'Conversation compacted', ts })
      continue
    }
    // Model switch (the selector, alt+p or /switch): shown like Claude's
    // "/model → …" line. "role": "temporary" only: a "default" change was
    // made from the provider settings panel, not from the conversation.
    if (d.type === 'model_change' && typeof d.model === 'string' && d.model && d.role === 'temporary') {
      items.push({ role: 'system', text: `/model → ${ompModelLabel(d.model)}`, ts })
      continue
    }
    if (d.type === 'custom_message') {
      const s = d.details
      if (d.customType === 'skill-prompt') {
        if (d.attribution === 'user' && s && typeof s.name === 'string') items.push({ role: 'user', text: clip(stripImageTags(`/skill:${s.name}${s.args ? ` ${s.args}` : ''}`)), ts })
      } else if (d.display && typeof d.customType === 'string') {
        // What the terminal also shows (advisor, finished background task,
        // IRC message, late diagnostics…), without the wrapper meant for the model.
        const notes: Json[] = d.customType === 'advisor' && s && Array.isArray(s.notes) ? s.notes : []
        const text = notes.length
          ? notes.filter(n => n && typeof n.note === 'string').map(n => (n.severity ? `**${n.severity}** — ${n.note}` : n.note)).join('\n\n')
          : String(d.content || '').replace(/^\s*<([\w:-]+)(?:\s[^>]*)?>\n?([\s\S]*?)\n?<\/\1>\s*$/, '$2').trim()
        if (d.customType === 'async-result' && Array.isArray(s?.jobs) && s.jobs.length) {
          for (const job of s.jobs) {
            if (typeof job.jobId !== 'string' || !/^bg_[\w-]+$/.test(job.jobId)) continue
            const header = text.match(/^Background job [^\n]+? has (completed|failed)\.[^\n]*\n?/i)
            const out = cleanOut(text.replace(header?.[0] || '', '').replace(/\n?Wall time: [\d.]+ seconds\s*$/, ''))
            items.push({ role: 'job', text: '', ts, error: header?.[1]?.toLowerCase() === 'failed',
              ms: Number.isFinite(job.durationMs) ? job.durationMs : undefined,
              job: { id: job.jobId, tool: String(job.type || 'job'), out } })
          }
        } else if (text) items.push({ role: 'notice', name: d.customType, text: clip(text), ts })
      }
      continue
    }
    if (d.type !== 'message' || !d.message) continue
    const m = d.message
    if (m.role === 'user') {
      if (m.synthetic || m.attribution === 'agent') continue
      const parts: Json[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content : []
      const text = ompCommandText(stripImageTags(parts.filter(p => p && p.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n')), templates)
      const images = parts.filter(p => p && p.type === 'image').length
      if (text || images) items.push({ role: 'user', text: clip(text), images, ref: images ? ref : undefined, ts })
    } else if (m.role === 'assistant') {
      for (const [block, part] of (Array.isArray(m.content) ? m.content : []).entries()) {
        if (!part) continue
        if (part.type === 'thinking' && typeof part.thinking === 'string' && part.thinking.trim()) {
          const ms = ts && priorTs ? Math.max(0, Date.parse(ts) - Date.parse(priorTs)) : undefined
          items.push({ role: 'thinking', text: clip(part.thinking), ts, ms: Number.isFinite(ms) ? ms : undefined })
        } else if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
          items.push(replyItem({ role: 'assistant', text: clip(part.text), ts }, ref, block))
        } else if (part.type === 'toolCall') {
          const name = String(part.name || '').trim()
          const t: ChatItem = { role: 'tool', name: OMP_TOOLS[name] || name, text: clip(ompToolSummary(part.arguments, home), 300), ts, omp: ompToolCall(name, part.arguments, cwd, home) }
          if (typeof part.id === 'string' && part.id) {
            t.toolPending = true
            tools.set(part.id, { item: t, name, at: ts ? Date.parse(ts) || null : null })
          }
          items.push(t)
        }
      }
      const end = ompTurnEnd(m)
      if (end) items.push({ ...end, ts })
    } else if (m.role === 'bashExecution' || m.role === 'pythonExecution') {
      // "!cmd" / "$ code" typed in omp's input field: a user action, like
      // Claude's bash mode, drawn the way omp draws it.
      const v = ompUserRun(m)
      if (v) items.push({ role: 'bash', text: v.target!, ts, error: Boolean(v.exit || v.cancelled), omp: v })
    } else if (m.role === 'toolResult') {
      const t = tools.get(m.toolCallId)
      if (!t) continue
      t.item.toolPending = false
      if (m.isError) t.item.error = true
      // Images the tool returned (read of a PNG, screenshot…): re-read on
      // demand from this line, like the user's.
      const images = Array.isArray(m.content) ? m.content.filter((p: Json) => p && p.type === 'image').length : 0
      if (images && ref) {
        t.item.images = images
        t.item.ref = ref
      }
      if (t.item.omp) ompToolResult(t.item.omp, t.name, m, t.at, cwd, home)
    }
  }
  return items
}

// How an omp assistant turn ended, when it failed: what omp's terminal shows
// under it when it replays the session. A provider error (usage limit,
// credit balance, stalled stream, "Retry budget exhausted…") is a turn with
// `stopReason: "error"`, its `errorMessage` and often no content at all.
// When omp retries, it later marks the failed attempt (`retryRecovery`, by
// rewriting the file): "superseded" attempts are hidden, a "recovered" one
// becomes a one-line note. Error ids carry omp's flags (pi-ai error/flags.ts).
const OMP_SILENT_ABORT = 0x0200_0000
const OMP_USER_INTERRUPT = 0x0400_0000
const OMP_ABORT = 0x0800_0000
function ompTurnEnd(m: Json): Pick<ChatItem, 'role' | 'text' | 'name' | 'error'> | null {
  const status = m.retryRecovery && typeof m.retryRecovery === 'object' ? m.retryRecovery.status : null
  if (status === 'superseded') return null
  if (status === 'recovered') return { role: 'system', text: 'Retried after an error' }
  const message = typeof m.errorMessage === 'string' ? m.errorMessage.trim() : ''
  const id = Number.isInteger(m.errorId) ? m.errorId as number : 0
  if (id & OMP_SILENT_ABORT || message === '__omp.silent_abort__') return null
  if (id & OMP_USER_INTERRUPT || (m.stopReason === 'aborted' && /interrupt/i.test(message))) return { role: 'system', text: 'Interrupted' }
  let text = ''
  if (m.stopReason === 'error') text = message || 'Error'
  else if (m.stopReason === 'aborted') text = id & OMP_ABORT || !message || message === 'Request was aborted' ? 'Operation aborted' : message
  else text = message
  return text ? { role: 'notice', name: 'error', text: clip(text), error: true } : null
}

// Text of an omp file command: "/name args". omp appends the arguments
// after the text, unless the command places them itself ($1, {{args}}…): the
// text then only starts like the command, and its arguments are lost.
function ompCommandText(text: string, templates: readonly CommandTemplate[]): string {
  for (const t of templates) {
    if (text === t.body) return `/${t.name}`
    if (text.startsWith(`${t.body}\n\n`)) return `/${t.name} ${text.slice(t.body.length + 2).trim()}`
    const head = t.body.slice(0, 160)
    if (head.length === 160 && !/[$]|\{\{/.test(head) && text.startsWith(head)) return `/${t.name}`
  }
  return text
}

// Complete lines kept from one read to the next (see readTail): their
// positions, the lines without their base64, and the content hashes of their
// images (as parseLines gives them).
interface LineStore { lines: Lines & { refs: string[] }, hashes: Map<string, string[]>, keep: boolean }
export function storeLines(store: LineStore, text: string, base: number): Lines {
  const added: Lines = []
  added.refs = []
  let off = base
  for (const l of text.split('\n')) {
    const n = Buffer.byteLength(l)
    const ref = `${off}:${n}`
    off += n + 1
    const h = lineImageHashes(l)
    if (h.length) store.hashes.set(ref, h)
    added.push(stripBlobs(l))
    added.refs.push(ref)
  }
  if (store.keep) {
    for (const l of added) store.lines.push(l)
    for (const r of added.refs) store.lines.refs.push(r)
  }
  return added
}
export function withHashes(items: ChatItem[], hashes: Map<string, string[]>) {
  for (const it of items) {
    if (!it.images || !it.ref) continue
    const all = hashes.get(it.ref)
    if (!all) continue
    const at = it.imageAt || 0
    const own = all.slice(at, at + it.images)
    if (own.length === it.images) it.hashes = own
  }
}

// `base` is the byte position of `text`. Images carry their line's
// "start:length" position so image() can re-read them on demand.
export function parseLines(text: string, kind: string | null, base = 0, home = '', templates?: readonly CommandTemplate[], cwd = ''): Parsed {
  return parseWindow(text, kind, base, home, templates, cwd)
}

interface CodexToolWindow { events: CodexToolEvent[], imageLines: Map<string, string> }

function parseWindow(text: string, kind: string | null, base: number, home: string, templates: readonly CommandTemplate[] | undefined, cwd: string, codex?: CodexToolWindow): Parsed {
  const raw = text.split('\n')
  const refs: string[] = []
  let off = base
  for (const l of raw) {
    const n = Buffer.byteLength(l)
    refs.push(`${off}:${n}`)
    off += n + 1
  }
  const lines: Lines = raw.map(stripBlobs)
  lines.refs = refs
  const items = kind === 'omp' ? parseOmp(lines, home, templates, cwd)
    : kind !== 'codex' ? parseClaude(lines, home)
    : codex ? parseCodexItems(lines, (event, i) => {
      codex.events.push(event)
      if (event.type === 'output' && event.ref && event.images) codex.imageLines.set(event.ref, raw[i]!)
    }) : parseCodex(lines)
  // Content hash of each image, to spot one shown twice (see shared/imageDupes.ts).
  const byRef = new Map<string, number>()
  refs.forEach((r, i) => byRef.set(r, i))
  for (const it of items) {
    if (!it.images || !it.ref) continue
    const i = byRef.get(it.ref)
    if (i === undefined) continue
    hashItemImages(it, it.images, raw[i]!)
  }
  return items
}

function hashItemImages(item: ChatItem, count: number, line: string) {
  const all = lineImageHashes(line)
  const at = item.imageAt || 0
  const own = all.slice(at, at + count)
  if (own.length === count) item.hashes = own
}

// A message the user typed: where a Codex or omp turn starts (see lastTurn).
export function turnStart(line: string, kind: string | null): boolean {
  if (!line.includes('"user"')) return false
  let d: Json
  try { d = JSON.parse(line) } catch { return false }
  if (kind === 'omp') return d?.type === 'message' && d.message?.role === 'user' && !d.message.synthetic && d.message.attribution !== 'agent'
  return d?.type === 'response_item' && d.payload?.type === 'message' && d.payload.role === 'user'
}

// Hashes are cached per line: transcripts only grow, a line never changes,
// and its multi-MB base64 is decoded and hashed once, not at every poll.
const HASH_CACHE_MAX = 2000
const hashCache = new Map<string, string[]>()
export function lineImageHashes(line: string): string[] {
  if (!line.includes('"type":"image"') && !line.includes('"input_image"')) return []
  const key = `${line.length}:${line.slice(0, 200)}:${line.slice(-200)}`
  const hit = hashCache.get(key)
  if (hit) return hit
  let hashes: string[] = []
  try {
    hashes = lineImages(JSON.parse(line)).map(img => 'blob' in img ? img.blob : createHash('sha256').update(Buffer.from(img.data, 'base64')).digest('hex'))
  } catch { hashes = [] }
  if (hashCache.size >= HASH_CACHE_MAX) hashCache.delete(hashCache.keys().next().value!)
  hashCache.set(key, hashes)
  return hashes
}

// Types served as is: an SVG image (or any type written in the
// transcript) opened from wherdr would run its scripts on its origin.
const IMAGE_TYPES = /^image\/(?:png|jpeg|gif|webp)$/

// Image no. `index` of a JSON transcript line (Claude, Codex, omp). omp
// stores its images separately: `blob` is then the hash to re-read in
// ~/.omp/agent/blobs (see image()).
export type TranscriptImage = { type: string, body: Buffer } | { type: string, blob: string }
type LineImage = { type: string, data: string } | { type: string, blob: string }
// Images of a line, in the order of the `i` of /api/chat/image.
function lineImages(d: Json): LineImage[] {
  const found: LineImage[] = []
  const visit = (parts: Json[] | null) => {
    for (const p of parts || []) {
      if (p && p.type === 'image' && p.source && p.source.data) found.push({ type: p.source.media_type || 'image/png', data: p.source.data })
      else if (p && p.type === 'image' && typeof p.data === 'string') {
        const blob = /^blob:sha256:([a-f0-9]{64})$/.exec(p.data)
        found.push(blob ? { type: p.mimeType || 'image/png', blob: blob[1]! } : { type: p.mimeType || 'image/png', data: p.data })
      } else if (p && p.type === 'input_image') {
        const u = typeof p.image_url === 'string' ? p.image_url : p.image_url && p.image_url.url
        const mm = /^data:(image\/[\w.+-]+);base64,(.+)$/.exec(u || '')
        if (mm) found.push({ type: mm[1]!, data: mm[2]! })
      }
    }
  }
  visit(d.message && Array.isArray(d.message.content) ? d.message.content : null)
  visit(d.attachment && Array.isArray(d.attachment.prompt) ? d.attachment.prompt : null)
  visit(d.payload && Array.isArray(d.payload.content) ? d.payload.content : null)
  // Codex: images a tool returned (view_image…).
  visit(d.payload && Array.isArray(d.payload.output) ? d.payload.output : null)
  // Claude: images returned by tool results, after the message's own (see parseClaude).
  if (d.message && Array.isArray(d.message.content)) {
    for (const p of d.message.content) if (p && p.type === 'tool_result' && Array.isArray(p.content)) visit(p.content)
  }
  return found
}
export function extractImage(d: Json, index: number): TranscriptImage | null {
  const img = lineImages(d)[index]
  if (!img) return null
  const lower = String(img.type).toLowerCase()
  const type = IMAGE_TYPES.test(lower) ? lower : 'application/octet-stream'
  return 'blob' in img ? { type, blob: img.blob } : { type, body: Buffer.from(img.data, 'base64') }
}

// `fs`: disk of the machine where the agents run (local, or remote over SSH).
// File really missing, as opposed to a failed read (SSH cut,
// timeout): only absence means "no conversation". Remotely,
// Shell reads use an explicit missing-path exit code; retain the message
// fallback for other remote filesystem implementations.
export function isMissing(e: unknown): boolean {
  const err = e as { code?: string, message?: string } | null
  if (!err) return false
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return true
  return err.code === 'remote' && /no such file|not a directory|introuvable/i.test(err.message || '')
}

// omp's name for a terminal in ~/.omp/agent/terminal-sessions: the tty without
// `/dev/`, `/` -> `-` (`pts/3` -> `pts-3`, `ttys003` stays). `ps` may print
// the macOS tty as `s003` and a process without terminal as `?`/`??`/`-`.
export function ompTerminalName(tty: string | null | undefined): string | null {
  let t = String(tty || '').trim().replace(/^\/dev\//, '')
  if (/^s\d+$/.test(t)) t = `tty${t}`
  t = t.replace(/\//g, '-')
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(t) && !t.includes('..') ? t : null
}

export function createTranscripts({ home, herdr, fs = localFs, now = Date.now, codexHistory, ttyOf }: {
  home: string
  herdr: HerdrCall
  fs?: MachineFs
  now?: () => number
  codexHistory?: CodexHistory
  // Controlling terminal of a process of this machine (`pts/3`), null if none or unknown.
  ttyOf?: (pid: number) => Promise<string | null>
}) {
  // The machine's paths (POSIX for a remote Linux machine, even from a Windows host).
  const path = machinePath(home)
  const devin = createDevinTranscripts({ home, fs, now })
  const agy = createAgyTranscripts({ home, fs, now })
  const hermes = createHermesTranscripts({ fs })
  // File -> state (size, generation) and when this server first saw it, for
  // whole-second mtimes (see SETTLE_MS); `file|size|gen` -> checksum of the
  // file at first sight (null: could not be taken).
  const genSeen = new Map<string, { state: string, at: number }>()
  const firstSums = new Map<string, Promise<string | null>>()
  const sumKey = (file: string, size: number, gen: string) => `${file}|${size}|${gen}`
  async function settledGen(file: string, st: { size: number, mtimeMs: number }, gen: string) {
    if (Math.round(st.mtimeMs * 1000) % 1_000_000) return true // sub-second mtime: exact
    const state = `${st.size}|${gen}`
    const seen = genSeen.get(file)
    if (seen && seen.state === state) return now() - seen.at >= SETTLE_MS
    genSeen.delete(file)
    genSeen.set(file, { state, at: now() })
    if (genSeen.size > 64) genSeen.delete(genSeen.keys().next().value!)
    if (fs.digest) {
      // Taken before the bottom is read: what any client reads of this
      // state comes after it.
      const sum = fs.digest(file, st.size).catch(() => null)
      firstSums.set(sumKey(file, st.size, gen), sum)
      if (firstSums.size > 64) firstSums.delete(firstSums.keys().next().value!)
      await sum
    }
    return false
  }
  // A client list read from a state not settled yet: is its part of the file
  // (its first `size` bytes, appends only add after them) still the same?
  async function stillThere(file: string, prev: { size: number, gen: string }) {
    if (!fs.digest) return true // no checksum on this machine: cannot tell
    const before = await firstSums.get(sumKey(file, prev.size, prev.gen))
    if (!before) return false // forgotten (server restarted): start again to be safe
    return await fs.digest(file, prev.size).catch(() => null) === before
  }
  const locCache = new Map<string, { at: number, loc: Loc | null, session?: string | null }>()
  const lastLoc = new Map<string, Loc>() // last file found, fallback if a lookup fails
  const parseCache = new Map<string, { size: number, gen: string, settled: boolean, r: TailResult }>()
  const tailReads = new Map<string, Promise<TailResult>>()
  const previewCache = new Map<string, { size: number, gen: string, reply: { key: string, text: string } }>()
  const metaCache = new Map<string, Json>()
  const META_MAX = 2000
  // omp file commands of this machine (see parseOmp), re-read every 5 min.
  let ompTemplates: { at: number, list: CommandTemplate[] } = { at: 0, list: [] }
  async function refreshOmpTemplates() {
    if (Date.now() - ompTemplates.at < 5 * 60 * 1000) return
    ompTemplates = { at: Date.now(), list: await ompCommandTemplates(fs, home).catch(() => ompTemplates.list) }
  }

  // ------------------------------------------------------------ localisation
  // Antigravity's binary and core's agent label use several names.
  const PROCESS_NAMES: Record<string, string[]> = { agy: ['agy', 'antigravity', 'antigravity-cli'], hermes: ['hermes'] }
  async function paneProcess(paneId: string, kind: string) {
    const r = await herdr('pane.process_info', { pane_id: paneId }, 4000)
    const procs: Json[] = (r.process_info && r.process_info.foreground_processes) || []
    const names = PROCESS_NAMES[kind] || [kind]
    // Hermes is a Python script: `python …/bin/hermes`.
    const match = procs.find(p => names.includes(p.name) || names.includes(path.basename((p.argv && p.argv[0]) || ''))
      || (kind === 'hermes' && names.includes(path.basename((p.argv && p.argv[1]) || ''))))
    return match || (kind === 'devin' || kind === 'agy' || kind === 'hermes' ? null : procs[0]) || null
  }

  const encodeCwd = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, '-')

  async function exists(f: string) {
    try { return (await fs.stat(f)).isFile }
    catch (e) {
      if (isMissing(e)) return false
      throw e
    }
  }
  // First existing file among `files` (a single round trip remotely).
  async function firstExisting(files: string[]) {
    if (!files.length) return null
    const st = await fs.statMany(files)
    const i = st.findIndex(s => s && s.isFile)
    return i < 0 ? null : files[i]!
  }
  async function listDir(d: string) {
    try { return await fs.readdir(d) }
    catch (e) {
      if (isMissing(e)) return []
      throw e
    }
  }

  async function locateClaude(proc: { pid: number }): Promise<Loc | null> {
    let sess: Json
    try { sess = JSON.parse(await fs.readFile(path.join(home, '.claude/sessions', `${proc.pid}.json`))) }
    catch (e) {
      if (e instanceof SyntaxError || isMissing(e)) return null
      throw e
    }
    if (!sess.sessionId) return null
    const direct = path.join(home, '.claude/projects', encodeCwd(sess.cwd || ''), `${sess.sessionId}.jsonl`)
    if (await exists(direct)) return { file: direct, session: sess.sessionId }
    // Folder encoding different from the assumed one: we look for the file.
    const root = path.join(home, '.claude/projects')
    const f = await firstExisting((await listDir(root)).map(d => path.join(root, d, `${sess.sessionId}.jsonl`)))
    return f ? { file: f, session: sess.sessionId } : null
  }

  async function rolloutMeta(file: string) {
    if (metaCache.has(file)) return metaCache.get(file)
    let meta: Json = null
    try {
      const first = (await fs.read(file, 0, 64 * 1024)).toString('utf8').split('\n')[0]!
      const d = JSON.parse(first)
      if (d.type === 'session_meta') meta = d.payload
    } catch { meta = null }
    // An incomplete line (brand new file): we will retry later. Only what the
    // lookups use is kept (not the base instructions, tens of KB per conversation),
    // for the files of the last days only.
    if (meta) {
      meta = { id: meta.id, cwd: meta.cwd, timestamp: meta.timestamp, parent_thread_id: meta.parent_thread_id, thread_source: meta.thread_source }
      metaCache.set(file, meta)
      if (metaCache.size > META_MAX) metaCache.delete(metaCache.keys().next().value!)
    }
    return meta
  }

  // Main Codex conversations (thread_source "user", no parent) of the
  // last three days in `cwd`.
  async function codexRollouts(cwd: string | null) {
    const root = path.join(home, '.codex/sessions')
    const files: string[] = []
    const now = new Date()
    for (let back = 0; back < 3; back++) {
      const d = new Date(now.getTime() - back * 86400000)
      const dir = path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
      for (const n of await listDir(dir)) if (n.startsWith('rollout-') && n.endsWith('.jsonl')) files.push(path.join(dir, n))
    }
    const stats = files.length ? await fs.statMany(files) : []
    const out: CodexRollout[] = []
    for (let i = 0; i < files.length; i++) {
      const st = stats[i]
      if (!st) continue
      const meta = await rolloutMeta(files[i]!)
      if (!meta || !meta.id || meta.parent_thread_id || (meta.thread_source && meta.thread_source !== 'user')) continue
      if (cwd && meta.cwd !== cwd) continue
      out.push({ file: files[i]!, id: meta.id, ts: Date.parse(meta.timestamp || 0) || 0, mtimeMs: st.mtimeMs })
    }
    return out
  }

  // Recent Codex (shared app-server, "managed daemon"): the session hook
  // of the Herdr integration runs in the daemon, with the environment of the first
  // Codex that started it; a new Codex's session is then reported to the
  // pane of that first Codex. So we do not trust it blindly: each Codex
  // claims the conversation created right after it appeared (`bornAt`), and a
  // reported session that is another pane's "birth" is ignored.
  async function locateCodexPane(pane: TranscriptPane): Promise<Loc | null> {
    const rolls = await codexRollouts(pane.cwd)
    const birth = (p: TranscriptPane) => {
      if (!p.bornAt) return null
      let best: CodexRollout | null = null
      for (const r of rolls) {
        if (r.ts < p.bornAt - CODEX_BIRTH_BEFORE || r.ts > p.bornAt + CODEX_BIRTH_AFTER) continue
        if (!best || r.ts < best.ts) best = r
      }
      return best
    }
    const others = [...codexPeers.values()].filter(o => o.id !== pane.id && o.agent === 'codex' && o.cwd === pane.cwd)
    const taken = new Set(others.map(o => birth(o)?.id).filter(Boolean) as string[])
    if (pane.agentSession && !taken.has(pane.agentSession)) {
      const f = await findSessionFile('codex', pane.agentSession)
      if (f) return { file: f, session: pane.agentSession }
    }
    // `codex resume <uuid>` can keep writing a rollout created months ago.
    // Missing hooks must not restrict that explicit session to the recent scan.
    // Include it among candidates, rather than pinning it forever: /new can
    // create a newer conversation without changing the process's launch args.
    let resumed: string | null = null
    try {
      const proc = await paneProcess(pane.id, 'codex')
      const args = Array.isArray(proc?.argv) ? proc.argv : []
      const at = args.indexOf('resume')
      const id = at >= 0 ? args[at + 1] : null
      if (typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
        const file = await findSessionFile('codex', id)
        const meta = file && await rolloutMeta(file)
        const stat = file ? await fs.stat(file) : null
        if (file && meta?.id === id && stat?.isFile) {
          resumed = id
          rolls.push({ file, id, ts: Date.parse(meta.timestamp || 0) || 0, mtimeMs: stat.mtimeMs })
        }
      }
    } catch { /* process information is optional; retain the recent fallback */ }
    let best: CodexRollout | null = null
    for (const r of rolls) {
      if (taken.has(r.id)) continue
      if (r.id !== resumed && pane.bornAt && r.ts < pane.bornAt - 60000) continue
      if (!best || r.mtimeMs > best.mtimeMs) best = r
    }
    return best && { file: best.file, session: best.id, ...(best.id !== resumed ? { guessed: true } : {}) }
  }

  // omp keeps a session folder per working directory: `-<path under home>` or
  // `--<absolute path>--`, separators and drive colons as dashes. herdr-core reports no
  // omp session, so the newest file there is the conversation, once it is no older than
  // the terminal; `--continue` / `--resume` take up an older one.
  const ompDirName = (cwd: string) => {
    const rel = cwd === home || cwd.startsWith(`${home}/`) ? cwd.slice(home.length).replace(/^\/+/, '') : null
    return rel !== null ? `-${rel.replace(/[/\\:]/g, '-')}` : `--${cwd.replace(/^\/+/, '').replace(/[/\\:]/g, '-')}--`
  }
  async function locateOmp(pane: TranscriptPane): Promise<Loc | null> {
    if (!pane.cwd) return null
    const dir = path.join(home, '.omp/agent/sessions', ompDirName(pane.cwd.replace(/\/+$/, '')))
    const files = (await listDir(dir)).filter(n => n.endsWith('.jsonl') && !n.startsWith('.')).map(n => path.join(dir, n))
    if (!files.length) return null
    const stats = await fs.statMany(files)
    const proc = await paneProcess(pane.id, 'omp').catch(() => null)
    const argv: string[] = Array.isArray(proc?.argv) ? proc.argv : []
    const continued = argv.some(a => a === '--continue' || a === '-c' || a === '--resume' || a === '-r' || a.startsWith('--resume='))
    let best: { file: string, mtimeMs: number } | null = null
    for (let i = 0; i < files.length; i++) {
      const st = stats[i]
      if (!st || !st.isFile) continue
      if (!continued && pane.bornAt && st.mtimeMs < pane.bornAt - 5000) continue
      if (!best || st.mtimeMs > best.mtimeMs) best = { file: files[i]!, mtimeMs: st.mtimeMs }
    }
    return best && { file: best.file, session: path.basename(best.file, '.jsonl'), guessed: true }
  }

  // omp writes `cwd`, the session file and a `cwdstat` line to
  // ~/.omp/agent/terminal-sessions/<tty> (updated by /new, /resume): the file
  // of the omp that owns the terminal, without any help from the terminal.
  // A tty is reused by the next terminal and its file stays the previous omp's
  // until the new omp rewrites it, so a file older than this terminal is
  // ignored (it names another conversation) unless omp was asked to continue:
  // no conversation yet, not the folder's guess, which may be that one too.
  // Where the tty cannot be read or has no such file, that guess (locateOmp)
  // is all there is.
  async function locateOmpPane(pane: TranscriptPane): Promise<Loc | null> {
    if (!ttyOf) return locateOmp(pane)
    const proc = await paneProcess(pane.id, 'omp')
    if (!proc || !Number.isSafeInteger(proc.pid) || proc.pid <= 0) return locateOmp(pane)
    const name = ompTerminalName(await ttyOf(proc.pid))
    if (!name) return locateOmp(pane)
    const crumbFile = path.join(home, '.omp/agent/terminal-sessions', name)
    let crumb: string
    try {
      // Dated before it is read: a file rewritten in between reads as too old
      // (the next look finds it), never as the previous omp's.
      const written = (await fs.stat(crumbFile)).mtimeMs
      const continues = Array.isArray(proc.argv) && proc.argv.some((a: unknown) => OMP_CONTINUES.test(String(a)))
      if (pane.bornAt && written < pane.bornAt - OMP_STALE_SLACK && !continues) return null
      crumb = await fs.readFile(crumbFile)
    } catch (e) {
      if (isMissing(e)) return locateOmp(pane)
      throw e
    }
    const line = crumb.split('\n')[1]?.trim()
    if (!line || !path.isAbsolute(line)) return null
    const f = path.normalize(line)
    const root = path.join(home, '.omp/agent/sessions') + path.sep
    if (!f.startsWith(root) || !f.endsWith('.jsonl') || transcriptKind(f) !== 'omp' || !await exists(f)) return null
    return { file: f, session: f }
  }

  // Codex panes of the machine (kept up to date by the state): for the claims.
  const codexPeers = new Map<string, TranscriptPane>()
  // Agents seen at work: they have a conversation (see shared/integrations.ts).
  const activity = createActivity()
  function observe(panes: TranscriptPane[]) {
    codexPeers.clear()
    for (const p of panes) if (p.agent === 'codex') codexPeers.set(p.id, p)
    const live = new Set(panes.map(p => p.id))
    activity.prune(id => live.has(id))
    // Agents come and go all day (the board's tasks): what was kept for a pane
    // that is gone leaves with it, or the server's memory grows with every run.
    for (const id of new Set([...locCache.keys(), ...lastLoc.keys(), ...modelCache.keys(), ...pendingCache.keys(), ...askCache.keys(), ...claudeAskCache.keys()])) {
      if (!live.has(id)) forget(id)
    }
    for (const p of panes) activity.observe({ id: p.id, agent: p.agent, status: p.status ?? null })
  }

  // File of a session known by its identifier (Herdr integration).
  const bySession = new Map<string, string>()
  async function findSessionFile(kind: string | null, id: string) {
    const known = bySession.get(id)
    if (known) {
      if (await exists(known)) return known
      bySession.delete(id)
    }
    let found: string | null = null
    if (kind === 'codex') {
      // ~/.codex/sessions/YYYY/MM/DD/rollout-<date>-<id>.jsonl, from newest to oldest.
      const root = path.join(home, '.codex/sessions')
      const sortDesc = async (d: string) => (await listDir(d)).sort().reverse()
      outer:
      for (const y of await sortDesc(root)) {
        for (const m of await sortDesc(path.join(root, y))) {
          for (const d of await sortDesc(path.join(root, y, m))) {
            const dir = path.join(root, y, m, d)
            const hit = (await sortDesc(dir)).find(n => n.endsWith(`-${id}.jsonl`))
            // A folder with that name is not a conversation.
            if (hit && await exists(path.join(dir, hit))) { found = path.join(dir, hit); break outer }
          }
        }
      }
    } else if (kind === 'claude') {
      const root = path.join(home, '.claude/projects')
      found = await firstExisting((await listDir(root)).map(d => path.join(root, d, `${id}.jsonl`)))
    } else if (kind === 'omp') {
      // omp's Herdr integration reports the session path, not an
      // identifier: only an omp session (~/.omp/agent/sessions).
      const f = path.normalize(id)
      if (path.isAbsolute(f) && f.endsWith('.jsonl') && transcriptKind(f) === 'omp' && await exists(f)) found = f
    }
    if (found) bySession.set(id, found)
    return found
  }

  // `fresh`: a cached "no file" is not trusted (a brand new Claude writes its
  // transcript with its first message, within those 8 s). An omp pane's "no file"
  // is kept OMP_MISS_MS only, `fresh` or not: omp's file comes with its first reply.
  async function locate(pane: TranscriptPane, fresh = false): Promise<Loc | null> {
    const hit = locCache.get(pane.id)
    if (hit && (hit.loc || !fresh) && Date.now() - hit.at < (hit.loc || pane.agent !== 'omp' ? 8000 : OMP_MISS_MS) && hit.session === pane.agentSession) return hit.loc
    let loc: Loc | null = null
    let failed = false
    try {
      if (pane.agent === 'devin') {
        const proc = await paneProcess(pane.id, 'devin')
        const id = proc ? await devinSession(fs, home, proc, fs === localFs) : pane.agentSession
        const file = id && devin.pathOf(id)
        if (file) loc = { file, session: id! }
      } else if (pane.agent === 'agy') {
        const proc = await paneProcess(pane.id, 'agy')
        const guess = proc ? await agySession(fs, home, proc, fs === localFs) : null
        const id = guess ? guess.id : pane.agentSession
        const file = id && agy.pathOf(id)
        if (file) loc = { file, session: id! }
      } else if (pane.agent === 'hermes') {
        // Never the integration's session: only what the pane shows now.
        const proc = await paneProcess(pane.id, 'hermes')
        const screen = async () => String((await herdr('pane.screen', { pane_id: pane.id }, 4000)).text || '')
        const h = proc ? await locateHermes(fs, home, proc, screen) : null
        if (h) loc = { file: h.db, session: h.session, ...(h.python ? { python: h.python } : {}) }
      } else if (pane.agent === 'codex') loc = await locateCodexPane(pane)
      else if (pane.agentSession) {
        const f = await findSessionFile(pane.agent, pane.agentSession)
        if (f) loc = { file: f, session: pane.agentSession }
      }
      if (!loc && pane.agent === 'claude') {
        const proc = await paneProcess(pane.id, 'claude')
        if (proc) loc = await locateClaude(proc)
      }
      if (!loc && pane.agent === 'omp') loc = await locateOmpPane(pane)
    } catch { failed = true }
    // Failed read (SSH, timeout): we keep the last known file rather
    // than conclude "no conversation" (the view would empty for a second).
    if (failed) {
      const last = lastLoc.get(pane.id)
      return last && (!pane.agentSession || last.session === pane.agentSession) ? last : null
    }
    locCache.set(pane.id, { at: Date.now(), loc, session: pane.agentSession })
    if (loc) lastLoc.set(pane.id, loc)
    return loc
  }

  // ------------------------------------------------------------ reading
  // Reads bytes [start, end) of the file. If `start` falls in the middle of a
  // line, it is skipped: the returned `start` is always a line start. A
  // `start` already at a line start (the byte before is a newline) is kept:
  // re-reading the bottom from a known start must not lose its first message.
  async function readRange(file: string, start: number, end: number) {
    if (start <= 0) return { start: 0, text: (await fs.read(file, 0, end)).toString('utf8') }
    const buf = await fs.read(file, start - 1, end - start + 1)
    const nl = buf.indexOf(0x0a)
    const off = nl < 0 ? buf.length : nl + 1
    return { start: start - 1 + off, text: buf.subarray(off).toString('utf8') }
  }

  // omp session folder, from the file's first line ("session" entry): the
  // slices read further down do not contain it.
  const ompCwds = new Map<string, string>()
  async function ompCwd(file: string): Promise<string> {
    const known = ompCwds.get(file)
    if (known !== undefined) return known
    let cwd = ''
    try {
      // omp 19 writes a "title" entry before the "session" one.
      for (const l of (await readRange(file, 0, 4096)).text.split('\n').slice(0, 4)) {
        let d: Json
        try { d = JSON.parse(l) } catch { continue }
        if (d && d.type === 'session' && typeof d.cwd === 'string') { cwd = d.cwd.replace(/\/+$/, ''); break }
      }
    } catch { /* unreadable: paths stay under ~ */ }
    ompCwds.set(file, cwd)
    if (ompCwds.size > 64) ompCwds.delete(ompCwds.keys().next().value!)
    return cwd
  }

  async function anchorAt(file: string, start: number) {
    const s0 = Math.max(0, start - ANCHOR_BYTES)
    return anchorHash(start > 0 ? await fs.read(file, s0, start - s0) : new Uint8Array())
  }

  // Goes back from `end` by windows up to PAGE_ITEMS messages (or the start).
  async function readBackwards(file: string, end: number, kind: string | null): Promise<TailResult> {
    const cwd = kind === 'omp' ? await ompCwd(file) : ''
    let start = end
    let items: ChatItem[] = []
    let queue: ClaudeQueueEntry[] | null = null
    let popped: ClaudeQueueEntry[] | null = null
    // Windows arrive newest first. Keep only Codex tool events and their image
    // lines to match calls in file order once this page's windows are known.
    const codex = kind === 'codex' ? { windows: [] as CodexToolEvent[][], imageLines: new Map<string, string>() } : undefined
    while (start > 0 && end - start < MAX_READ_BYTES) {
      // Window widened as long as it contains no line start (a
      // multi-MB line: message with images), within the cap.
      let w = WINDOW_BYTES
      let r: { start: number, text: string }
      for (;;) {
        const s0 = Math.max(0, start - w)
        r = await readRange(file, s0, start)
        if (r.start < start || s0 === 0 || w >= MAX_READ_BYTES) break
        w *= 2
      }
      if (r.start === start) break // giant line beyond the cap: stop there
      const tools = codex ? { events: [] as CodexToolEvent[], imageLines: codex.imageLines } : undefined
      const parsed = parseWindow(r.text, kind, r.start, home, ompTemplates.list, cwd, tools)
      if (codex && tools) codex.windows.push(tools.events)
      if (!queue) queue = parsed.queue || [] // the queue lives in the most recent window
      if (!popped) popped = parsed.popped || []
      items = parsed.concat(items)
      start = r.start
      if (items.length >= PAGE_ITEMS) break
    }
    if (codex) {
      const match = codexToolMatcher()
      for (let i = codex.windows.length - 1; i >= 0; i--) {
        for (const event of codex.windows[i]!) match(event)
      }
      if (codex.imageLines.size) {
        for (const item of items) {
          if (!item.ref || !item.images) continue
          const line = codex.imageLines.get(item.ref)
          if (line) hashItemImages(item, item.images, line)
        }
      }
    }
    return { start, items, queue: queue || [], popped: popped || [] }
  }

  // Bottom of the conversation: from `from` (already shown on the phone) or,
  // on first load, the last PAGE_ITEMS messages. Cached by
  // (file, kind, size, generation, from), when read once the state settled.
  // Reads in progress are shared: several devices on one pane cost one read
  // and one parse per change.
  async function tail(file: string, kind: string | null, size: number, gen: string, from: number | null, settled = true, ino?: number): Promise<TailResult> {
    const key = `${file}|${kind}|${from}`
    const c = parseCache.get(key)
    if (c && c.settled && c.size === size && c.gen === gen) return c.r
    const flight = `${key}|${size}|${gen}`
    let read = tailReads.get(flight)
    if (!read) {
      read = readTail(file, kind, size, from, ino).finally(() => { tailReads.delete(flight) })
      tailReads.set(flight, read)
    }
    const r = await read
    parseCache.set(key, { size, gen, settled, r })
    if (parseCache.size > 16) parseCache.delete(parseCache.keys().next().value!)
    return r
  }
  async function readTail(file: string, kind: string | null, size: number, from: number | null, ino?: number): Promise<TailResult> {
    if (from !== null && from <= size && size - from <= MAX_READ_BYTES) {
      return await locked(`${file}|${kind}|${from}`, () => readBelow(file, kind, size, from, ino))
    }
    const r = await readBackwards(file, size, kind)
    r.anchor = await anchorAt(file, r.start)
    return r
  }
  // The whole bottom from `from`, read and parsed again.
  async function readSlice(file: string, kind: string | null, size: number, from: number): Promise<TailResult> {
    // One read for the anchor above `from` and the bottom (as readRange: a
    // `from` in the middle of a line skips to the next line start).
    const s0 = Math.max(0, from - ANCHOR_BYTES)
    const buf = await fs.read(file, s0, size - s0)
    const above = buf.subarray(0, from - s0)
    let off = from - s0
    if (from > 0 && above[above.length - 1] !== 0x0a) {
      const nl = buf.indexOf(0x0a, off)
      off = nl < 0 ? buf.length : nl + 1
    }
    const items = parseLines(buf.subarray(off).toString('utf8'), kind, s0 + off, home, ompTemplates.list, kind === 'omp' ? await ompCwd(file) : '')
    // Start kept even when it moved to the next line: the client then sees a
    // stale anchor (or another start) and reloads from the bottom.
    return { start: from, items, queue: items.queue || [], popped: items.popped || [], anchor: off === from - s0 ? anchorHash(above) : '' }
  }

  // Bottom below a client's cursor, kept between polls: while an agent
  // writes, each poll reads only the bytes appended since (and the few KB
  // around to check the rest is still there) instead of everything from the
  // cursor. Claude's new lines are parsed alone (claudeParser); Codex's and
  // omp's are kept and their last turn parsed again (see lastTurn). omp
  // rewrites its file (retries, see ompTurnEnd): all its bytes below the
  // cursor are checked, not only the last CHECK_BYTES.
  interface Below extends LineStore {
    ino?: number
    start: number // first line start at or after the cursor
    end: number // after the last complete line read
    above: string // anchorHash of the bytes above the cursor
    aligned: boolean // the cursor is a line start
    check: string // anchorHash of the CHECK_BYTES before `end` (omp: from `start`)
    claude: ClaudeParser | null
    turns: { lines: number, items: ChatItem[], templates: readonly CommandTemplate[] } // see lastTurn
  }
  const CHECK_BYTES = 4096
  const MAX_BELOW = 8
  const MAX_KEPT_BYTES = 48 * 1024 * 1024 // Codex lines kept, all bottoms together
  const below = new Map<string, Below>()
  const queues = new Map<string, Promise<unknown>>()
  // One update at a time per bottom (several devices, polls overlapping).
  function locked<T>(key: string, run: () => Promise<T>): Promise<T> {
    const r = (queues.get(key) || Promise.resolve()).then(run)
    const done = r.catch(() => {})
    queues.set(key, done)
    void done.then(() => { if (queues.get(key) === done) queues.delete(key) })
    return r
  }
  // Codex and omp read a turn as a whole (a tool's result marks its call, an
  // image placeholder is declared after its message): the items of the turns
  // before the last one are kept, and only the last turn is parsed again. A
  // turn starts at a message the user typed. Kept items are handed out again
  // as the same objects (chatDelta signs each once).
  function lastTurn(b: Below, kind: string | null, cwd: string): Parsed {
    const all = b.lines
    if (b.turns.templates !== ompTemplates.list) b.turns = { lines: 0, items: [], templates: ompTemplates.list }
    const parse = (from: number, to = all.length) => {
      const lines: Lines = all.slice(from, to)
      lines.refs = all.refs.slice(from, to)
      return kind === 'omp' ? parseOmp(lines, home, ompTemplates.list, cwd) : parseCodex(lines)
    }
    for (let i = all.length - 1; i > b.turns.lines; i--) {
      if (!turnStart(all[i]!, kind)) continue
      b.turns.items.push(...parse(b.turns.lines, i))
      b.turns.lines = i
      break
    }
    return b.turns.items.concat(parse(b.turns.lines))
  }
  async function readBelow(file: string, kind: string | null, size: number, from: number, ino?: number): Promise<TailResult> {
    const key = `${file}|${kind}|${from}`
    const s0 = Math.max(0, from - ANCHOR_BYTES)
    let b = below.get(key)
    below.delete(key) // put back below when up to date (most recent last)
    let above: Buffer = Buffer.alloc(0)
    let known: Buffer = Buffer.alloc(0) // bytes just before b.end, still the same
    let fresh: Buffer = Buffer.alloc(0) // bytes from b.end
    const whole = kind === 'omp'
    // omp: one hash of the bytes from b.start, checked, then extended with the new ones.
    let sum: Hash | null = null
    const c0 = b ? (whole ? b.start : Math.max(b.start, b.end - CHECK_BYTES)) : 0
    if (b && b.ino === ino && size >= b.end) {
      if (c0 - from <= CHECK_BYTES) {
        const buf = await fs.read(file, s0, size - s0)
        above = buf.subarray(0, from - s0)
        known = buf.subarray(c0 - s0, b.end - s0)
        fresh = buf.subarray(b.end - s0)
      } else {
        above = await fs.read(file, s0, from - s0)
        const buf = await fs.read(file, c0, size - c0)
        known = buf.subarray(0, b.end - c0)
        fresh = buf.subarray(b.end - c0)
      }
      // Rewritten, cut or replaced since: read again from the cursor.
      sum = whole ? createHash('sha1').update(known) : null
      const check = sum ? sum.copy().digest('hex').slice(0, 12) : anchorHash(known)
      if (above.length !== from - s0 || known.length !== b.end - c0 || anchorHash(above) !== b.above || check !== b.check) b = undefined
    }
    if (!b || b.ino !== ino || size < b.end) {
      const buf = await fs.read(file, s0, size - s0)
      above = buf.subarray(0, from - s0)
      let off = from - s0
      if (from > 0 && above[above.length - 1] !== 0x0a) {
        const nl = buf.indexOf(0x0a, off)
        off = nl < 0 ? buf.length : nl + 1
      }
      known = Buffer.alloc(0)
      sum = whole ? createHash('sha1') : null
      const lines: Lines & { refs: string[] } = Object.assign([], { refs: [] })
      const claude = kind === 'codex' || kind === 'omp' ? null : claudeParser(home)
      b = { ino, start: s0 + off, end: s0 + off, above: anchorHash(above), aligned: off === from - s0, check: anchorHash(known), lines, hashes: new Map(), keep: !claude, claude,
        turns: { lines: 0, items: [], templates: ompTemplates.list } }
      fresh = buf.subarray(off)
    }
    const nl = fresh.lastIndexOf(0x0a)
    if (nl >= 0) {
      const added = storeLines(b, fresh.subarray(0, nl).toString('utf8'), b.end)
      b.claude?.feed(added)
      b.end += nl + 1
      // From c0 (or the start) to the new end: covers the bytes to check next time.
      if (sum) b.check = sum.update(fresh.subarray(0, nl + 1)).digest('hex').slice(0, 12)
      else {
        const tail = Buffer.concat([known, fresh.subarray(0, nl + 1)])
        b.check = anchorHash(tail.subarray(Math.max(0, tail.length - CHECK_BYTES)))
      }
    }
    below.set(key, b)
    let kept = 0
    for (const x of below.values()) kept += x.keep ? x.end - x.start : 0
    for (const [k, x] of below) {
      if (x === b || (below.size <= MAX_BELOW && kept <= MAX_KEPT_BYTES)) break
      below.delete(k)
      kept -= x.keep ? x.end - x.start : 0
    }
    // A last line not ended yet is left for the next poll, unless it already
    // parses (written whole, its newline still to come): read the whole
    // bottom for this poll, as before.
    const partial = fresh.subarray(nl + 1)
    if (partial.length) {
      try {
        JSON.parse(stripBlobs(partial.toString('utf8')))
        return await readSlice(file, kind, size, from)
      } catch { /* incomplete: ignored as the parsers would */ }
    }
    const items = b.claude ? b.claude.result() : lastTurn(b, kind, kind === 'omp' ? await ompCwd(file) : '')
    withHashes(items, b.hashes)
    return { start: from, items, queue: items.queue || [], popped: items.popped || [], anchor: b.aligned ? b.above : '' }
  }

  // ------------------------------------------------------------ API
  async function search(pane: TranscriptPane, query: string, deadline: number) {
    if (!hasTranscript(pane.agent)) return { hits: [], limited: false, kind: null }
    const loc = await locate(pane)
    if (!loc || Date.now() >= deadline) return { hits: [], limited: Date.now() >= deadline, kind: null }
    if (pane.agent === 'devin') return devin.search({ ...pane, agentSession: loc.session }, query, deadline)
    if (pane.agent === 'agy') return agy.search({ ...pane, agentSession: loc.session }, query, deadline)
    if (pane.agent === 'hermes') return hermes.search(hermesLoc(loc), query, deadline)
    // The transcript path tells the real kind (closed agent mislabeled).
    const kind = transcriptKind(loc.file) || pane.agent
    return { ...await searchFile(fs, loc.file, kind, home, query, deadline), kind }
  }

  // opts.since : token of the last state seen ("unchanged" reply if it has not moved)
  // opts.from  : re-read the bottom from this byte (continuity with older pages)
  // opts.before: load the older slice ending at this byte
  // opts.fresh : look for the file again if none was found lately (see locate)
  // opts.anchor: token as the client sent it, for the join check (anchorOf),
  //              when `since` was dropped (list the server no longer knows)
  async function chat(pane: TranscriptPane, opts: { since?: string, from?: number | null, before?: number | null, fresh?: boolean, anchor?: string } = {}): Promise<ChatResponse> {
    if (!hasTranscript(pane.agent)) return { available: false, reason: 'unsupported' }
    if (pane.agent === 'codex' && codexHistory) {
      const history = await codexHistory.chat(pane, opts)
      if (history) return history
    }
    const loc = await locate(pane, Boolean(opts.fresh))
    if (!loc) return { available: false, reason: 'not_found' }
    if (pane.agent === 'devin') {
      const r = await devin.chat({ ...pane, agentSession: loc.session }, opts)
      for (const item of r.items || []) if (item.role === 'assistant' && item.ref) replyKeys.set(item, `devin:${r.session}:${item.ref}`)
      return r
    }
    if (pane.agent === 'agy') {
      const r = await agy.chat({ ...pane, agentSession: loc.session }, opts)
      for (const item of r.items || []) if (item.role === 'assistant' && item.ref) replyKeys.set(item, `agy:${r.session}:${item.ref}`)
      return r
    }
    if (pane.agent === 'hermes') {
      const r = await hermes.chat(hermesLoc(loc), opts)
      for (const item of r.items || []) if (item.role === 'assistant' && item.ref) replyKeys.set(item, `hermes:${r.session}:${item.ref}`)
      return r
    }
    let st
    try { st = await fs.stat(loc.file) }
    catch (e) {
      // Failed read: an error (the client keeps what it shows), not an empty result.
      if (!isMissing(e)) throw e
      st = null
    }
    // Gone, or a folder where the transcript was expected: no conversation.
    if (!st || !st.isFile) {
      locCache.delete(pane.id)
      lastLoc.delete(pane.id)
      return { available: false, reason: 'not_found' }
    }
    const fileId = path.basename(loc.file)
    const base = { available: true, file: fileId, session: loc.session, guessed: Boolean(loc.guessed) }
    // The transcript path tells the real kind: a pane whose agent changed while
    // its session stayed must not read the file as another agent's (no message).
    const kind = transcriptKind(loc.file) || pane.agent
    if (kind === 'omp') await refreshOmpTemplates()
    if (opts.before !== null && opts.before !== undefined) {
      const r = await readBackwards(loc.file, Math.min(opts.before, st.size), kind)
      return { ...base, older: true, items: r.items, start: r.start }
    }
    const from = opts.from === undefined ? null : opts.from
    const gen = genOf(st)
    const settled = await settledGen(loc.file, st, gen)
    // Token: file, size, cursor, generation (unchanged as long as these are,
    // once settled), then the anchor of the reply's start.
    const head = `${fileId}:${st.size}:${from}:${gen}`
    if (settled && opts.since && opts.since.split('/')[0] === head) return { ...base, unchanged: true, token: opts.since }
    let r = await tail(loc.file, kind, st.size, gen, from, settled, st.ino)
    // The client's list starts at the cursor, and the file was rewritten
    // above it: replaced by another file (inode), shorter, rewritten at the
    // same size (appends always grow it), or other bytes just above the cursor
    // (anchor), or no line start there any more. Read back from the end, and
    // say so: the client starts again.
    const sent = opts.anchor ?? opts.since
    const at = anchorOf(sent)
    const prev = headOf(sent)
    const same = prev !== null && prev.file === fileId
    // A list read before its state settled (whole-second mtimes): rewritten
    // within that second if its part of the file changed since.
    const rewritten = from !== null && from > 0 && at !== null && at.start === from && (r.anchor !== at.hash
      || (same && prev.ino !== null && st.ino !== undefined && prev.ino !== st.ino)
      || (same && st.size < prev.size)
      || (same && st.size === prev.size && prev.gen !== gen)
      || (same && prev.unsettled && !await stillThere(loc.file, prev)))
    if (rewritten) r = await tail(loc.file, kind, st.size, gen, null, settled, st.ino)
    const mark = `${head}${settled ? '' : '!'}`
    const token = r.anchor ? `${mark}/${r.start}.${r.anchor}` : mark
    return { ...base, token, items: r.items, start: r.start, queue: r.queue || [], ...(r.popped?.length ? { popped: r.popped } : {}), ...(rewritten ? { rewritten: true } : {}) }
  }

  // Agent's last reply, for cards and notifications.
  // A stable message identity lets notifications distinguish a new reply
  // from another poll (or more streamed text in the same reply).
  // Previews refresh every few seconds per working agent: the last
  // PREVIEW_BYTES are read first (cached by size and generation once settled),
  // the bottom of the conversation (chat) only if they hold no reply.
  async function latestReply(pane: TranscriptPane): Promise<{ key: string, text: string } | null> {
    try {
      const short = await tailReply(pane)
      if (short) return short
      const r = await chat(pane, {})
      if (!r.available || !r.items) return null
      return lastReplyOf(r.items)
    } catch { /* no preview */ }
    return null
  }
  async function tailReply(pane: TranscriptPane): Promise<{ key: string, text: string } | null> {
    if (pane.agent === 'devin') return null // ATIF is a single JSON document, not JSONL.
    if (pane.agent === 'agy' || pane.agent === 'hermes') return null // A SQLite database, not JSONL.
    if (!hasTranscript(pane.agent)) return null
    const loc = await locate(pane)
    if (!loc) return null
    const st = await fs.stat(loc.file).catch(() => null)
    // Missing (chat forgets the location) or short enough for one read anyway.
    if (!st || !st.isFile || st.size <= PREVIEW_BYTES) return null
    const kind = transcriptKind(loc.file) || pane.agent
    const gen = genOf(st)
    const key = `${loc.file}|${kind}`
    const c = previewCache.get(key)
    if (c && c.size === st.size && c.gen === gen) return c.reply
    const settled = await settledGen(loc.file, st, gen)
    if (kind === 'omp') await refreshOmpTemplates()
    const r = await readRange(loc.file, st.size - PREVIEW_BYTES, st.size)
    const reply = lastReplyOf(parseLines(r.text, kind, r.start, home, ompTemplates.list, kind === 'omp' ? await ompCwd(loc.file) : ''))
    previewCache.delete(key)
    if (settled && reply) previewCache.set(key, { size: st.size, gen, reply })
    if (previewCache.size > 64) previewCache.delete(previewCache.keys().next().value!)
    return reply
  }
  function lastReplyOf(items: ChatItem[]): { key: string, text: string } | null {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!
      if (it.role === 'assistant' && it.text.trim()) {
        const text = it.text.replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180)
        const key = replyKeys.get(it) || codexDaemonReplyKey(it)
        if (key) return { key, text }
      }
    }
    return null
  }
  async function preview(pane: TranscriptPane): Promise<string | null> {
    return (await latestReply(pane))?.text ?? null
  }

  // Image no. `index` of the message at `ref` ("start:length"): we re-read
  // that single line and decode the image it contains (base64).
  async function image(pane: TranscriptPane, fileId: string | null, ref: string | null, index: number) {
    const loc = await locate(pane)
    if (!loc || path.basename(loc.file) !== fileId) return null
    if (pane.agent === 'devin') return devin.image({ ...pane, agentSession: loc.session }, fileId, ref, index)
    if (pane.agent === 'agy') return agy.image({ ...pane, agentSession: loc.session }, fileId, ref, index)
    if (pane.agent === 'hermes') return null
    const m = /^(\d+):(\d+)$/.exec(String(ref || ''))
    if (!m) return null
    const off = Number(m[1])
    const len = Number(m[2])
    if (len > 60 * 1024 * 1024) return null
    let d: Json
    try { d = JSON.parse((await fs.read(loc.file, off, len)).toString('utf8')) }
    catch { return null }
    const img = extractImage(d, index)
    if (!img || !('blob' in img)) return img
    const blob = path.join(home, '.omp/agent/blobs', img.blob)
    try {
      const { size } = await fs.stat(blob)
      return size > 60 * 1024 * 1024 ? null : { type: img.type, body: await fs.read(blob, 0, size) }
    } catch { return null }
  }

  // Last model written in the transcript. Backward reading by windows
  // (up to MODEL_MAX_BYTES), then only the part added since. omp writes its
  // model and its thinking level in separate entries: each is the latest of
  // its kind, so the reading goes on until both are found (`raw`: partial).
  const MODEL_WINDOW = 512 * 1024
  const MODEL_MAX_BYTES = 16 * 1024 * 1024
  const modelCache = new Map<string, { file: string, size: number, raw: ModelInfo | null, info: ModelInfo | null }>()
  async function model(pane: TranscriptPane, exact = false): Promise<ModelInfo | null> {
    if (pane.agent === 'devin') {
      const loc = await locate(pane)
      return loc ? devin.model({ ...pane, agentSession: loc.session }) : null
    }
    if (pane.agent === 'agy') {
      const loc = await locate(pane)
      return loc ? agy.model({ ...pane, agentSession: loc.session }) : null
    }
    if (pane.agent === 'hermes') {
      const loc = await locate(pane)
      return loc ? hermes.model(hermesLoc(loc)) : null
    }
    if (!pane.agent || !['claude', 'codex', 'omp'].includes(pane.agent)) return null
    const loc = await locate(pane)
    if (exact && loc?.guessed) return null
    if (!loc) return null
    // A failed read (SSH dropped, timeout) says nothing about the model: keep
    // the last value of this file, or let the caller keep its own. Only a
    // missing file means "no model".
    const stale = (e: unknown) => {
      if (c && c.file === loc.file) return c.info
      if (isMissing(e)) return null
      throw e
    }
    const c = modelCache.get(pane.id)
    let size: number
    try { size = (await fs.stat(loc.file)).size }
    catch (e) { return stale(e) }
    if (c && c.file === loc.file && c.size === size) return c.info
    const omp = pane.agent === 'omp'
    let raw: ModelInfo | null = null
    let done = size // end of the last complete line (a line being written will be re-read)
    try {
      // Already read up to c.size: only what follows can bring something new. We
      // start from the byte before (the newline): readRange skips the line
      // started at the beginning of the window.
      const floor = c && c.file === loc.file && c.size < size ? c.size : 0
      let end = size
      let w = MODEL_WINDOW
      while (end > floor && size - end < MODEL_MAX_BYTES) {
        const s0 = Math.max(floor ? floor - 1 : 0, end - w)
        const r = await readRange(loc.file, s0, end)
        if (r.start >= end) {
          // No whole line in the window (message with images): we widen it.
          if (s0 <= Math.max(0, floor - 1) || w >= MODEL_MAX_BYTES) break
          w *= 2
          continue
        }
        if (end === size && !r.text.endsWith('\n')) done = size - Buffer.byteLength(r.text.slice(r.text.lastIndexOf('\n') + 1))
        const lines = r.text.split('\n').map(stripBlobs)
        raw = omp ? mergeOmpModel(raw, ompLastModel(lines)) : lastModel(lines, pane.agent)
        if (omp ? ompModelComplete(raw) : raw) break
        end = r.start
      }
      if (floor && c) raw = omp ? mergeOmpModel(raw, c.raw) : raw || c.raw
    } catch (e) { return stale(e) }
    const info = omp ? ompModelResult(raw) : raw
    modelCache.set(pane.id, { file: loc.file, size: done, raw, info })
    return info
  }

  // Tool call waiting for a permission: the last one without a result, read
  // from the end of the transcript (re-read only if the file has grown).
  // `tool`: name shown on screen (omp's dialog title), to pick among parallel calls.
  const PENDING_WINDOW = 1024 * 1024
  const pendingCache = new Map<string, { file: string, size: number, tool: string | null, detail: PromptDetail | null }>()
  async function pendingTool(pane: TranscriptPane, tool: string | null = null): Promise<PromptDetail | null> {
    if (pane.agent !== 'claude' && pane.agent !== 'codex' && pane.agent !== 'omp') return null
    const loc = await locate(pane)
    if (!loc) return null
    let size: number
    try { size = (await fs.stat(loc.file)).size }
    catch { return null }
    const c = pendingCache.get(pane.id)
    if (c && c.file === loc.file && c.size === size && c.tool === tool) return c.detail
    let detail: PromptDetail | null = null
    try {
      const r = await readRange(loc.file, Math.max(0, size - PENDING_WINDOW), size)
      const lines = r.text.split('\n').map(stripBlobs)
      const kind = transcriptKind(loc.file) || pane.agent
      detail = kind === 'codex' ? pendingCodexTool(lines) : kind === 'omp' ? pendingOmpTool(lines, tool) : pendingClaudeTool(lines, home)
    } catch { detail = null }
    pendingCache.set(pane.id, { file: loc.file, size, tool, detail })
    return detail
  }

  // omp: the "ask" call still unanswered (see pendingOmpAsk).
  const askCache = new Map<string, { file: string, size: number, asked: OmpAsked[] }>()
  async function pendingAsk(pane: TranscriptPane): Promise<OmpAsked[]> {
    if (pane.agent !== 'omp') return []
    const loc = await locate(pane)
    if (!loc) return []
    let size: number
    try { size = (await fs.stat(loc.file)).size }
    catch { return [] }
    const c = askCache.get(pane.id)
    if (c && c.file === loc.file && c.size === size) return c.asked
    let asked: OmpAsked[] = []
    try { asked = pendingOmpAsk((await readRange(loc.file, Math.max(0, size - PENDING_WINDOW), size)).text.split('\n').map(stripBlobs)) }
    catch { asked = [] }
    askCache.set(pane.id, { file: loc.file, size, asked })
    return asked
  }

  // Claude: the AskUserQuestion call still unanswered (see pendingClaudeAsk).
  const claudeAskCache = new Map<string, { file: string, size: number, asked: ClaudeAsked[] }>()
  async function pendingClaudeQuestions(pane: TranscriptPane): Promise<ClaudeAsked[]> {
    if (pane.agent !== 'claude') return []
    const loc = await locate(pane)
    if (!loc) return []
    let size: number
    try { size = (await fs.stat(loc.file)).size }
    catch { return [] }
    const c = claudeAskCache.get(pane.id)
    if (c && c.file === loc.file && c.size === size) return c.asked
    let asked: ClaudeAsked[] = []
    try { asked = pendingClaudeAsk((await readRange(loc.file, Math.max(0, size - PENDING_WINDOW), size)).text.split('\n').map(stripBlobs)) }
    catch { asked = [] }
    claudeAskCache.set(pane.id, { file: loc.file, size, asked })
    return asked
  }

  function forget(paneId: string) {
    // The conversation's kept copy leaves with the pane (agyTranscripts).
    const last = lastLoc.get(paneId)
    if (last) agy.forgetFile(last.file)
    locCache.delete(paneId)
    lastLoc.delete(paneId)
    modelCache.delete(paneId)
    pendingCache.delete(paneId)
    askCache.delete(paneId)
    claudeAskCache.delete(paneId)
  }
  // State metadata must never attribute a cwd/birth-time guess to a pane.
  const sessionModel = (pane: TranscriptPane) => model(pane, true)


  return { chat, preview, latestReply, image, forget, locate, model, sessionModel, observe, wasActive: activity.was, search, pendingTool, pendingAsk, pendingClaudeQuestions }
}

export type Transcripts = ReturnType<typeof createTranscripts>
