<script setup lang="ts">
// Input bar (UChatPrompt): on touch, one row at rest; while editing, the
// model toolbar moves below the full-width field. Working and empty: "Stop" (Escape),
// via UChatPromptSubmit ("streaming" state).
// Photos shrunk in the browser (2048 px, JPEG) then stored on the server;
// their path goes with the message. Other files the agent can read (PDF,
// text, code, notebooks) are stored on its machine as they are (/api/attach).
import type { ChatResponse, Pane, QueuedMessage } from '#shared/types'
import type { DraftAtt } from '~/composables/useDraft'
import { unreference } from '#shared/reference'
import { quotesIn, removeQuote } from '~/utils/questionReply'
import { attachQuoteMirror } from '~/utils/quoteMirror'
import { fileTile, pasteTile, photoTile } from '~/utils/attachTiles'
import { isBareBang, isSlashCommand } from '#shared/queuedMatch'
import { hasSlashList, type SlashCommand } from '#shared/slashCommands'
import { viaPrompt } from '#shared/sendRoute'
import { attachmentDisplayName, type AttachKind } from '#shared/attachments'
import { refusalText, sortForAgent } from '~/utils/fileDrop'
import { uploadPhoto } from '~/utils/photoUpload'
import { keepPreview } from '~/utils/sentPreviews'
import { lostPhotosText, restoreDraft } from '~/utils/queuedCancel'
import { isLongPaste, messageBody } from '#shared/pastedText'
import { rememberPastes } from '~/utils/sentPastes'
import { enterSends as enterSendsFor } from '~/utils/layoutMode'
import { kbOpen } from '~/composables/useViewport'
import { PromptHistory, caretOnVisualEdge, historyDirection } from '~/utils/promptHistory'
import { createTouchTap } from '~/utils/touchTap'
import { ESC_CONFIRM_MS, type EscapeArm, pressEscape } from '~/utils/escapeStop'
import { pasteHtmlText } from '~/utils/pasteHtml'
import { firstSlash, matchSlash, slashKey, slashToken } from '~/utils/slashList'

// `escStops`: Escape is free for Stop (the conversation search, which closes on it, is shut).
// `termShown`: the terminal is on screen, so no notice offers to open it.
// `takeBack`: conversation view; a prompt Claude puts back into its field on Stop
// comes back here instead (never in the terminal view, where the user sees Claude's field).
// `shownFile`: the transcript of the conversation on screen, when one is.
const props = defineProps<{ pane: Pane | undefined, paneId: string, sendKeys: (keys: string[]) => Promise<void>, conversation?: boolean, escStops?: boolean, takeBack?: boolean, unanswered?: number, termShown?: boolean, shownFile?: string | null }>()
const emit = defineEmits<{ sent: [queued: QueuedMessage | null], showTerminal: [], showUnanswered: [] }>()

// Text left in Codex's field (pane.codexField): it would be sent glued before
// the next message. Clear: Ctrl+U and Backspace, line by line (a field of a
// few lines; harmless on an empty field), only offered while Codex rests.
const codexFieldHint = computed(() => tl('Text typed in Codex’s terminal, or arrived there by mistake: your next message would be sent after it.', 'Texte tapé dans le terminal de Codex, ou arrivé là par erreur : ton prochain message serait envoyé à sa suite.'))
// Chrome 123+ sizes the field to its content itself (field-sizing: content):
// no JS resize pass — UTextarea's autoresize collapses the field to one row and
// reads its scrollHeight on every keystroke, and the conversation above loses
// its bottom position to the browser's clamping while the field is down. Where
// the CSS property exists the autoresize prop stays off (main.css, sized-content);
// elsewhere (iOS Safari) the JS pass stays.
const fieldSizing = typeof CSS !== 'undefined' && Boolean(CSS.supports?.('field-sizing', 'content'))
const clearingField = ref(false)
async function clearCodexField() {
  clearingField.value = true
  try { await props.sendKeys(Array.from({ length: 10 }, () => ['ctrl+u', 'backspace']).flat()) }
  finally { clearingField.value = false }
}
// Conversation draft (text + photos), kept when switching conversations.
const draft = useDraft(props.paneId)
// Ticks put on the agent's task lists: they join the next message (composables/useChecklist.ts).
const checklist = useChecklist(props.paneId)
const checklistChip = computed(() => {
  const { ticked, changed } = checklist.counts.value
  if (!changed) return ''
  return ticked ? tl(`${ticked} ticked item${ticked > 1 ? 's' : ''} will be sent`) : t('Checklist changes will be sent')
})
const text = toRef(draft, 'text')
const promptRef = ref<{ textareaRef?: HTMLTextAreaElement } | null>(null)
const ta = computed(() => promptRef.value?.textareaRef || null)
// Dictation (Settings › Conversation): the mic before the plugins' buttons, the take above the field.
const mic = useComposerDictation({ text, ta, pane: () => props.pane })
const fieldFocused = ref(false)
let pointerHeld = false
let collapseAfterPress = false
let collapseFrame = 0
let collapseTimer: ReturnType<typeof setTimeout> | undefined
// When the last press ended: a finger's blur comes after it (see fieldBlur).
let releasedAt = 0
function fieldFocus() {
  cancelAnimationFrame(collapseFrame)
  clearTimeout(collapseTimer)
  collapseAfterPress = false
  fieldFocused.value = true
}
function collapse() {
  collapseFrame = requestAnimationFrame(() => {
    collapseFrame = 0
    fieldFocused.value = document.activeElement === ta.value
  })
}
function fieldBlur() {
  // A press outside the empty editor blurs it before the click is delivered.
  // Keep that press's target still; collapsing now can move an answer away
  // from the finger and lose the tap. A finger's blur comes with the
  // mouse events that follow its touch, after the press ended: the field
  // folds once that click is through. Keyboard blur stays immediate.
  if (coarse.value && pointerHeld) collapseAfterPress = true
  else if (coarse.value && Date.now() - releasedAt < 600) collapseTimer = setTimeout(collapse, 300)
  else fieldFocused.value = false
}
function holdEditor() { pointerHeld = true }
function releaseEditor() {
  pointerHeld = false
  releasedAt = Date.now()
  if (!collapseAfterPress) return
  collapseAfterPress = false
  collapse()
}
onMounted(() => {
  document.addEventListener('pointerdown', holdEditor, true)
  window.addEventListener('pointerup', releaseEditor, true)
  window.addEventListener('pointercancel', releaseEditor, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', holdEditor, true)
  window.removeEventListener('pointerup', releaseEditor, true)
  window.removeEventListener('pointercancel', releaseEditor, true)
  cancelAnimationFrame(collapseFrame)
  clearTimeout(collapseTimer)
})
// Android can dismiss the keyboard while leaving the textarea focused.
watch(kbOpen, open => { if (!open) fieldFocused.value = false })
// iOS can resume a web app from the background with the field still focused
// but no keyboard (and the page left panned): taps on it then do nothing.
// Drop that stale focus so the next tap focuses it again normally.
function onResume() {
  if (document.visibilityState !== 'visible' || !coarse.value || kbOpen.value) return
  if (!ta.value || document.activeElement !== ta.value) return
  ta.value.blur()
  window.scrollTo(0, 0)
}
onMounted(() => document.addEventListener('visibilitychange', onResume))
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onResume))
const fileInput = ref<HTMLInputElement | null>(null)
const anyFileInput = ref<HTMLInputElement | null>(null)
const sending = ref(false)
// On a touch keyboard, Enter adds a line; the button below the field sends.
// An iPad with a proven hardware keyboard (utils/layoutMode.ts): Enter sends.
const enterSends = computed(() => enterSendsFor({ desk: desk.value, touch: Boolean(isIOS || touchKeyboard), tablet: tablet.value, hardwareKeyboard: hardwareKeyboard.value, softKeyboard: kbOpen.value }))

type Att = DraftAtt
const attachments = toRef(draft, 'atts')
const expanded = computed(() => fieldFocused.value || kbOpen.value || text.value.length > 0 || attachments.value.length > 0)
// What the text refers to ("↳ … —" lines, see shared/reference.ts): one chip
// each above the field, to remove it.
const quotes = computed(() => quotesIn(text.value))
// The reference lines of the field drawn as tokens by a mirror behind it
// (utils/quoteMirror.ts), while the text holds one.
let mirror: ReturnType<typeof attachQuoteMirror> | null = null
watch([() => quotes.value.length > 0, ta], ([on, el]) => {
  if (mirror && (!on || !el)) { mirror.destroy(); mirror = null }
  if (on && el && !mirror) mirror = attachQuoteMirror(el)
}, { immediate: true, flush: 'post' })
// Text set from script (a quote added, a send): no input event, redraw once rendered.
watch(text, () => nextTick(() => mirror?.render()), { flush: 'post' })
onBeforeUnmount(() => { mirror?.destroy(); mirror = null })

// A lone "!" is nothing to send (shared/queuedMatch.ts isBareBang): no Send,
// and Enter adds no line. It is not an empty field either: no Stop, no suggestion.
const typedText = computed(() => (isBareBang(text.value) ? '' : text.value))
const fieldEmpty = computed(() => !text.value.trim() && !attachments.value.length)
const canSend = computed(() => Boolean(typedText.value.trim() || attachments.value.length))
const readOnly = computed(() => Boolean(props.pane?.stopped || props.pane?.prompt?.unavailable) || !linkShown.value || offlineView.value || paneStale(props.pane))
// Offline, no Stop: UChatPromptSubmit ignores `disabled` in "streaming" mode.
// omp running the user's "!" / "$" command stays idle: Stop cancels the command.
const shellRun = computed(() => Boolean(props.pane && props.pane.agent === 'omp' && props.pane.ompShell && props.pane.status !== 'working'))
// Right after Send the button stays Send (inert) a moment: a double tap must
// not stop the agent the message just reached.
const SEND_GUARD_MS = 1500
const justSent = ref(false)
let justSentTimer: ReturnType<typeof setTimeout> | undefined
function guardSend() {
  justSent.value = true
  clearTimeout(justSentTimer)
  justSentTimer = setTimeout(() => { justSent.value = false }, SEND_GUARD_MS)
}
onBeforeUnmount(() => clearTimeout(justSentTimer))
const stopMode = computed(() => Boolean(!readOnly.value && !connecting.value && !justSent.value && props.pane && props.pane.agent && (props.pane.status === 'working' || shellRun.value) && fieldEmpty.value))
// Claude Code's grayed-out suggestion (see parseClaudeSuggestion): placeholder of the
// empty field; Tab puts it in the field, without sending it. A touch screen has no Tab:
// a "Use" button inside the field, on the right, does the same (`suggestTap`).
const suggestion = computed(() => (!readOnly.value && fieldEmpty.value && props.pane?.claudeSuggestion) || null)
const suggestTap = computed(() => Boolean(suggestion.value && !enterSends.value))
function useSuggestion() {
  const s = suggestion.value
  if (!s) return
  text.value = s
  focusEnd()
}
// The field's text stops before the button, whatever the language's label.
const suggestBtn = ref<HTMLButtonElement | null>(null)
const suggestRoom = ref(0)
watch(suggestTap, () => nextTick(() => { suggestRoom.value = suggestBtn.value ? suggestBtn.value.offsetWidth + 16 : 0 }), { immediate: true })
// The button keeps the keyboard as it is: up, the caret goes to the end of the text;
// down, it stays down (a tap on the field opens it to edit).
function tapSuggestion() {
  const s = suggestion.value
  if (!s) return
  const typing = Boolean(ta.value && document.activeElement === ta.value)
  text.value = s
  if (typing) focusEnd()
}
const placeholder = computed(() => {
  const p = props.pane
  if (!p) return t('Message to agent…')
  if (p.status === 'blocked') return t('Type a reply…')
  if (suggestion.value) return suggestion.value
  if (isAlfredPane(p)) return tl(`Message to ${alfred.value?.name || 'Alfred'}…`)
  if (p.agent) return tl(`Message to ${kindLabel(p.agent)}…`, `Message à ${kindLabel(p.agent)}…`)
  return t('Command…')
})

// Enter: UChatPrompt only sends text; a photo alone, or an empty field
// while the agent is working (Stop), go through here.
function onKeydown(e: KeyboardEvent) {
  if (slashOpen.value && slashKeydown(e)) return
  if (e.key === 'Tab' && !e.shiftKey && !imeComposing(e) && suggestion.value && !text.value) {
    e.preventDefault()
    useSuggestion()
    return
  }
  if (enterSends.value && e.key === 'Enter' && !e.shiftKey && !imeComposing(e) && !text.value.trim()) {
    // Nothing to send (no Stop, no attachment; UChatPrompt's own submit-on-enter
    // is off then): Enter goes on to a "Your turn" card (useCardKeys on
    // document); onEmptyEnter drops the newline otherwise.
    if (!readOnly.value && !stopMode.value && !attachments.value.length) return
    e.preventDefault()
    submit()
  }
}
function onEmptyEnter(e: KeyboardEvent) {
  if (e.defaultPrevented || e.target !== ta.value || e.key !== 'Enter' || e.shiftKey || imeComposing(e) || !enterSends.value || typedText.value.trim()) return
  e.preventDefault()
}
onMounted(() => window.addEventListener('keydown', onEmptyEnter))
onBeforeUnmount(() => window.removeEventListener('keydown', onEmptyEnter))
// Bubble on window, after useCardKeys on document: the active card owns
// arrows in an empty field.
const history = new PromptHistory()
function onHistoryKey(e: KeyboardEvent) {
  const el = ta.value
  if (!el || e.target !== el || sending.value) return
  const current = { text: el.value, start: el.selectionStart, end: el.selectionEnd }
  const direction = historyDirection(e, current, edge => caretOnVisualEdge(el, edge))
  if (direction === null) return
  const recalled = history.move(direction, current, promptHistoryFor(props.paneId))
  if (!recalled) return
  e.preventDefault()
  text.value = recalled.text
  nextTick(() => el.setSelectionRange(recalled.start, recalled.end))
}
onMounted(() => window.addEventListener('keydown', onHistoryKey))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onHistoryKey)
  // Leaving the pane while browsing must keep the original unsent draft.
  if (history.draft) text.value = history.draft.text
})
function rememberSent(typed: string) {
  rememberPrompt(props.paneId, typed)
  history.reset()
}
// The button handles Send and Stop itself (one click = one action, without
// going back through the form). In Stop mode ("streaming" status),
// UChatPromptSubmit replaces our @click with its "stop" event:
// @stop is what triggers the interruption.
function onSubmitClick(e: MouseEvent) {
  e.preventDefault()
  submit()
}
// "streaming" status (Stop) ignores :disabled, as UChatPromptSubmit does.
const sendDisabled = computed(() => readOnly.value || (!canSend.value && !stopMode.value) || sending.value || interrupting.value === 'running')
// A touch acts on its own, without the browser's click: on an iPhone with the
// keyboard open, a tap that drifts a pixel becomes a pan and the click never
// comes (utils/touchTap.ts). The field keeps the focus, the keyboard stays up.
const sendPressed = ref(false)
const sendTap = createTouchTap({
  enabled: () => stopMode.value || !sendDisabled.value,
  run: () => { if (stopMode.value) interrupt(); else submit() },
  press: (on) => { sendPressed.value = on },
})
const hint = computed(() => desk.value && !stopMode.value)

// A task's agent told something: if it waited on a question, its task leaves Tasks to review at once (POST /api/pm/answer).
const answered = (p?: Pane) => { if (p?.task && p.coreAddress) api('/api/pm/answer', { id: p.task, terminal: p.coreAddress }).then(taskChanged, () => {}) }
const CONNECTING_WAIT = 'Still connecting: try again in a moment'
// Send while connecting: the text stays in the field, marked, and goes by the ordinary
// send, once, when the live state shows the same agent (paneIdentity) and the server
// confirms it is still in the conversation that was on screen: core's state does not tell
// one session of a terminal from the next, so it is asked after the earlier sends. Another
// tap or an edit cancels it; offline, or anything else there, it stays as a draft.
interface Waiting { agent: string, file: string, check?: symbol }
const waitingFor = shallowRef<Waiting | null>(null)
const IDENTITY_WAIT_MS = 8000
let waitingSince = 0
const DOUBLE_TAP_MS = 600
watch([text, attachments], () => { waitingFor.value = null }, { deep: true, flush: 'sync' })
// After the render: `pane` is then the live one.
watch([connecting, readOnly, () => props.pane], async () => {
  const w = waitingFor.value
  // Cut again: what the server is answering is about before the cut.
  if (w && connecting.value) w.check = undefined
  if (!w || !stillWaiting(w) || w.check) return
  const check = w.check = Symbol()
  // Cancelled, edited, cut or gone meanwhile.
  const over = () => waitingFor.value !== w || w.check !== check || !stillWaiting(w)
  let before: Promise<unknown> | undefined
  let file: string | null | undefined
  // Checked after the earlier sends, and again if another started meanwhile: nothing delays the message after the answer.
  do {
    before = outboxLast(props.paneId)
    await before?.catch(() => {})
    if (over()) return
    file = await api<ChatResponse>(`/api/chat?pane=${encodeURIComponent(props.paneId)}&identity=1`, undefined, AbortSignal.timeout(IDENTITY_WAIT_MS))
      .then(r => (r.available ? r.file : null), () => null)
    if (over()) return
  } while (before !== outboxLast(props.paneId))
  waitingFor.value = null
  if (file === w.file) void submit()
  else if (file) keepDraft(tl('The conversation changed meanwhile: your message was not sent, it is still in the field', 'La conversation a changé entre-temps : ton message n’est pas parti, il est toujours dans le champ'))
  else keepDraft(tl('Could not check the conversation: your message was not sent, it is still in the field', 'Conversation non vérifiée : ton message n’est pas parti, il est toujours dans le champ'))
}, { flush: 'post' })
// Live, with the same agent ready for it. Connecting again: it waits on; anything else ends the wait.
function stillWaiting(w: Waiting) {
  if (connecting.value) return false
  const p = props.pane
  if (readOnly.value || !herdrState.value.ok) keepDraft(tl('No connection: your message was not sent, it is still in the field', 'Pas de connexion : ton message n’est pas parti, il est toujours dans le champ'))
  else if (!p || w.agent !== paneIdentity(p, herdrState.value.session) || p.status === 'blocked' || !viaPrompt(p)) keepDraft(tl('The agent changed meanwhile: your message was not sent, it is still in the field', 'L’agent a changé entre-temps : ton message n’est pas parti, il est toujours dans le champ'))
  else return true
  return false
}
function keepDraft(why: string) {
  waitingFor.value = null
  toast(why, true)
}
onBeforeUnmount(() => { waitingFor.value = null })
async function submit() {
  if (readOnly.value) return toast(t('Sending unavailable offline'), true)
  if (stopMode.value) return interrupt()
  if (attachments.value.some(a => a.error)) return toast(t('Remove the attachment that failed'), true)
  if (attachments.value.some(a => !a.paste && !a.path)) return toast(t(attachments.value.some(a => !a.path && a.file) ? 'File is uploading…' : 'Photo is uploading…'))
  // Photos and files go as file paths (`@<path>` for a text file given to
  // Claude): Claude Code and Codex open them themselves. Pasted texts go as
  // they are, after the typed text (the agent gets one message, as from a paste).
  const pastes = attachments.value.flatMap(a => (a.paste ? [a.paste] : []))
  const paths = attachments.value.flatMap(a => (a.paste ? [] : [a.ref || a.path!]))
  const typed = typedText.value
  const body = messageBody(typed, pastes, paths)
  if (!body || sending.value) return
  if (waitingFor.value) {
    if (Date.now() - waitingSince > DOUBLE_TAP_MS) waitingFor.value = null
    return
  }
  if (connecting.value) {
    // Only a message to a known conversation waits, never an answer nor a command: the screen may be old.
    if (isSlashCommand(body) || props.pane?.status === 'blocked' || !viaPrompt(props.pane) || !props.shownFile) return toast(t(CONNECTING_WAIT), true)
    waitingFor.value = { agent: paneIdentity(props.pane!, herdrState.value.session), file: props.shownFile }
    waitingSince = Date.now()
    haptic()
    return
  }
  // The ticks since the last message go after it, never after a slash command.
  const block = isSlashCommand(body) ? null : checklist.takeBlock()
  const msg = block ? `${body}\n\n${block.text}` : body
  // The same text sent here a moment ago: an echo (a dictation app pressing
  // Enter again while the page lags), not a new message. Its copy goes.
  if (!claimSend(props.paneId, msg)) {
    text.value = ''
    clearAttachments()
    toast(t('Already sent'))
    return
  }
  guardSend()
  const p = props.pane
  if (p?.status === 'working') sentWhileWorking.value = true
  // omp question with "Other": the message is its free answer.
  const prompt = p && p.status === 'blocked' ? p.prompt : null
  const free = prompt ? prompt.options.findIndex(o => o.free) : -1
  // A message for the agent: its bubble at once, the field emptied, the send
  // after any earlier one still going (see composables/useOutbox.ts). Failed:
  // the bubble says "Not sent" with Retry / Cancel, nothing is lost.
  if (free < 0 && viaPrompt(p) && !isSlashCommand(msg)) {
    rememberSent(typed)
    text.value = ''
    clearAttachments(true)
    rememberPastes(pastes)
    haptic()
    emit('sent', null)
    outboxSend(p, props.paneId, msg).then(() => { if (block) checklist.confirmSent(block.marks); emit('sent', null); answered(p) }, (err: Error) => toast(err.message, true))
    return
  }
  sending.value = true
  // Before the send: it tells the server where they sit (see sendMessage).
  rememberPastes(pastes)
  // The field empties before the request: another Enter while it runs finds
  // nothing to send. Not sent: the message comes back.
  const atts = attachments.value
  text.value = ''
  attachments.value = []
  const giveBack = () => {
    releaseSend(props.paneId, msg)
    if (!text.value && !attachments.value.length) {
      text.value = typed
      attachments.value = atts
    } else restoreDraft(draft, body, pastes)
  }
  try {
    let queued: QueuedMessage | null = null
    if (prompt && free >= 0) {
      if (!(await choose(props.paneId, free, prompt.options[free]!.label, prompt.identity, { text: msg, question: prompt.question }))) return giveBack()
    } else queued = await sendMessage(p, props.paneId, msg)
    if (block) checklist.confirmSent(block.marks)
    rememberSent(typed)
    for (const a of atts) releaseAtt(a, true)
    haptic()
    emit('sent', queued)
    if (!isSlashCommand(msg)) answered(p)
  } catch (err) {
    giveBack()
    toast((err as Error).message, true)
  } finally {
    sending.value = false
  }
}

// A message sent without the field (a choice tapped in the conversation,
// ChatView.vue): the same route as a typed one; the draft stays as it is.
async function sendText(msg: string) {
  if (readOnly.value) return toast(t('Sending unavailable offline'), true)
  if (connecting.value) return toast(t(CONNECTING_WAIT), true)
  if (!claimSend(props.paneId, msg)) return toast(t('Already sent'))
  const p = props.pane
  if (p?.status === 'working') sentWhileWorking.value = true
  haptic()
  if (viaPrompt(p)) {
    emit('sent', null)
    return outboxSend(p, props.paneId, msg).then(() => { emit('sent', null); answered(p) }, (err: Error) => toast(err.message, true))
  }
  try { emit('sent', await sendMessage(p, props.paneId, msg)); answered(p) } catch (err) {
    releaseSend(props.paneId, msg)
    toast((err as Error).message, true)
  }
}

// ------------------------------------------------------------ Stop
// The server sends Escape, sends it again if the agent is still working, stops
// Claude's background tasks then says whether the agent
// stopped. Otherwise: lasting message with access to the terminal.
// A message sent while the agent was busy waits in its queue (the screen does not always say so).
const sentWhileWorking = ref(false)
watch(() => props.pane?.status, st => { if (st !== 'working') sentWhileWorking.value = false })
const interrupting = ref<'running' | 'failed' | null>(null)
// What the last Stop targeted: the user's omp command, or the agent's turn.
const stoppingShell = ref(false)
async function interrupt() {
  if (interrupting.value === 'running') return
  haptic()
  interrupting.value = 'running'
  stoppingShell.value = shellRun.value
  // A queued message starts as soon as Escape interrupts the turn: the agent is
  // then "still working" on that message, which is not a failure.
  const hadQueued = Boolean(props.pane?.queued?.length) || sentWhileWorking.value
  sentWhileWorking.value = false
  try {
    const r = await api<{ stopped: boolean, outcome?: string, background: number, shell?: boolean, restored?: string, lost?: number }>('/api/interrupt', { pane_id: props.paneId, restore: Boolean(props.takeBack) })
    const nextStarted = r.outcome === 'still_working' && !r.stopped && !r.shell && hadQueued
    interrupting.value = r.stopped || nextStarted ? null : 'failed'
    stoppingShell.value = Boolean(r.shell)
    if (nextStarted) { toast(tl('Interrupted, next message started', 'Interrompu, message suivant lancé')); return }
    if (r.shell) {
      if (r.stopped) toast(tl('Command cancelled', 'Commande annulée'))
      return
    }
    // Stopped before any reply: like Claude, the message comes back into the field.
    if (r.restored !== undefined) {
      restoreDraft(draft, r.restored)
      outboxTakenBack(props.paneId, r.restored)
      focusEnd()
      const back = tl('Stopped: your message is back in the field', 'Arrêté : ton message est revenu dans le champ')
      if (r.lost) toast(back, true, lostPhotosText(r.lost))
      else toast(back)
    } else if (r.stopped) toast(r.background ? tl(`Agent stopped (${r.background} background task${r.background > 1 ? 's' : ''} stopped)`, `Agent arrêté (${r.background} tâche${r.background > 1 ? 's' : ''} de fond arrêtée${r.background > 1 ? 's' : ''})`) : t('Agent stopped'))
  } catch (err) {
    interrupting.value = null
    toast((err as Error).message, true)
  }
}
// The agent eventually stops (or the user acts in the terminal): the message goes away.
watch(() => props.pane?.status, s => { if (interrupting.value === 'failed' && !stoppingShell.value && s !== 'working') interrupting.value = null })
watch(shellRun, on => { if (interrupting.value === 'failed' && stoppingShell.value && !on) interrupting.value = null })
// Escape (composables/useShortcuts.ts): the Stop button, only while it is shown and
// clickable, on the second press within a moment (utils/escapeStop.ts): one stray
// Escape from another app must not stop the agent. The field blurs itself on
// Escape: it gets the focus back for what comes next.
const escArm: EscapeArm = { at: null }
const escArmed = ref(false)
let escTimer: ReturnType<typeof setTimeout> | undefined
function stop() {
  if (!props.escStops || !stopMode.value || sending.value || interrupting.value === 'running') return false
  clearTimeout(escTimer)
  escArmed.value = !pressEscape(escArm, Date.now())
  if (escArmed.value) escTimer = setTimeout(() => { escArmed.value = false }, ESC_CONFIRM_MS)
  else interrupt()
  ta.value?.focus()
  return true
}
onBeforeUnmount(() => clearTimeout(escTimer))

// ------------------------------------------------------------ photos
// `sent`: a photo's local preview goes on to its bubble (utils/sentPreviews.ts).
function releaseAtt(a: Att, sent = false) {
  if (sent && a.name && a.url.startsWith('blob:')) keepPreview(a.name, a.url)
  else if (a.url) URL.revokeObjectURL(a.url)
}
function clearAttachments(sent = false) {
  for (const a of attachments.value) releaseAtt(a, sent)
  attachments.value = []
}
// Large preview (same viewer as the conversation), including while
// sending: the local URL (blob) is enough.
function viewAtt(a: Att) {
  if (a.paste) pasteOpen.value = a.paste
  else lightboxSrc.value = a.url
}
// The pasted text opened from its tile (PastedSheet).
const pasteOpen = ref<string | null>(null)
// One tile (AttachTile) for a photo, a file or pasted text: its preview, badge, name, size or lines, and upload state.
function tileOf(a: Att) {
  const status = a.error ? 'error' as const : a.paste || a.path ? 'idle' as const : 'uploading' as const
  if (a.paste) return { status, ...pasteTile(a.paste) }
  if (a.file) {
    const tile = fileTile(a.file.label, a.file.kind, a.file.size, a.file.head)
    return { ...tile, status, description: a.error || tile.description }
  }
  return { status, ...photoTile(a.label || attachmentDisplayName(a.name || '')), description: a.error || '', url: a.url }
}
function removeAtt(i: number) {
  const [a] = attachments.value.splice(i, 1)
  if (a && a.url) URL.revokeObjectURL(a.url)
}
// The attachments' row: the right edge fades while more tiles follow.
const attRow = ref<HTMLElement | null>(null)
const attMore = ref(false)
function attEdge() {
  const e = attRow.value
  attMore.value = Boolean(e && e.scrollLeft + e.clientWidth < e.scrollWidth - 1)
}
onMounted(() => window.addEventListener('resize', attEdge))
onBeforeUnmount(() => window.removeEventListener('resize', attEdge))
watch(() => attachments.value.length, () => nextTick(() => { layout(); attEdge() }))
// Long text: keep the caret in view once the field reaches its max height.
watch(text, () => nextTick(() => {
  const el = ta.value
  if (!el || el.scrollHeight <= el.clientHeight || document.activeElement !== el) return
  if (el.selectionEnd >= el.value.length - 1) el.scrollTop = el.scrollHeight
}))

async function addImages(files: File[]) {
  for (const f of files) {
    // A pasted image may come without a name: its type gives the extension.
    const label = f.name || `image.${(f.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg')}`
    const a = reactive<Att>({ url: URL.createObjectURL(f), path: null, label })
    attachments.value.push(a)
    try {
      const r = await uploadPhoto(props.paneId, f)
      a.path = r.path
      a.name = r.name
    } catch (err) {
      a.error = `${t('Photo upload failed')}: ${(err as Error).message}`
    }
  }
}
// Any file (drop, +, paste): images take the photo path, files the agent
// reads are attached, the others are refused with the reason.
async function addFiles(files: File[]) {
  const p = props.pane
  const { images, files: readable, refused } = await sortForAgent(files, p?.agent)
  if (refused.length) {
    const who = kindLabel(p?.agent)
    const names = refused.map(r => r.file.name).join(', ')
    const why = [...new Set(refused.map(r => refusalText(r.reason, who, r.kind)))]
    toast(tl(`Not attached: ${names}`, `Non joint : ${names}`), true, why.join(' · '))
  }
  if (images.length) addImages(images)
  for (const r of readable) uploadFile(r.file, r.kind)
  return images.length + readable.length
}
async function uploadFile(f: File, kind: AttachKind) {
  // herdr-core's terminal.put takes 8 MB at most: say so before sending anything.
  if (useRuntimeConfig().public.core && f.size > 8 * 1024 * 1024) return toast(`${f.name} : ${t('File too large for herdr-core (8 MB max)')}`, true)
  const a = reactive<Att>({ url: '', path: null, file: { label: f.name, size: f.size, kind } })
  attachments.value.push(a)
  // A text's first lines for its tile (kept with the draft).
  if (kind === 'text') f.slice(0, 1024).text().then((s) => { if (a.file) a.file.head = firstLines(s) }, () => {})
  try {
    const r = await fetch(`/api/attach?pane=${encodeURIComponent(props.paneId)}&name=${encodeURIComponent(f.name)}`, {
      method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: f,
    })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(t(d.error || `HTTP ${r.status}`))
    a.path = d.path
    a.name = d.name
    a.ref = d.ref
  } catch (err) {
    a.error = `${t('File upload failed')}: ${(err as Error).message}`
  }
}
function onFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = [...(input.files || [])]
  input.value = ''
  addFiles(files)
}

// Paste an image: straight into the field (Mac, iPad, and iPhone when
// Safari offers it)…
function onPaste(e: ClipboardEvent) {
  handlePaste(e, e.clipboardData)
}
function onBeforeInput(e: InputEvent) {
  if (e.inputType === 'insertFromPaste') handlePaste(e, e.dataTransfer, e.data || '')
}
function handlePaste(e: Event, data: DataTransfer | null, fallback = '') {
  const el = e.target as HTMLTextAreaElement
  // Snapshot the event payload before returning control to a dictation tool.
  // Never read the system clipboard here: it may already have been restored.
  const raw = data?.getData('text/plain') || fallback
    || pasteHtmlText(data?.getData('text/html') || '')
  // Some IME beforeinput events cannot be cancelled; let their native edit run.
  if (!e.cancelable) return
  const files = [...(data?.items || [])]
    .filter(i => i.kind === 'file')
    .map(i => i.getAsFile()).filter((f): f is File => Boolean(f))
  if (files.length) {
    e.preventDefault()
    addFiles(files)
    haptic()
    return
  }
  // Empty/absent event data: leave native beforeinput insertion available.
  if (!raw) return
  e.preventDefault()
  const s = raw.replace(/\r\n?/g, '\n')
  if (isLongPaste(s)) return addPaste(s)
  const plain = unreference(s)
  const before = el.value
  // Preserve the native undo stack where supported, with a synchronous fallback.
  const done = document.activeElement === el && typeof document.execCommand === 'function' && document.execCommand('insertText', false, plain)
  if (!done) {
    const from = el.selectionStart ?? before.length
    el.value = before.slice(0, from) + plain + before.slice(el.selectionEnd ?? from)
    el.setSelectionRange(from + plain.length, from + plain.length)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  // Commit the draft in this tick too, before any reactive refresh.
  text.value = el.value
}
// A card is sent as it was pasted, to the character: nothing reads it as the
// user's words (it is not in the field, and shows as a card once sent).
function addPaste(s: string) {
  attachments.value.push({ url: '', path: null, paste: s })
  haptic()
}

// …or via the + menu, which reads the clipboard (Safari asks for a
// "Paste" confirmation).
async function pasteFromClipboard() {
  if (!navigator.clipboard || !navigator.clipboard.read) return toast(t('Clipboard unavailable here — paste into the message field.'), true)
  try {
    const found: File[] = []
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(x => x.startsWith('image/'))
      if (type) found.push(new File([await item.getType(type)], `presse-papiers.${type.split('/')[1]}`, { type }))
    }
    if (!found.length) return toast(t('No image in the clipboard'), true)
    addImages(found)
  } catch (err) {
    const e = err as Error
    toast(e.name === 'NotAllowedError' ? t('Paste denied') : `${t('Paste failed')} : ${e.message}`, true)
  }
}

// ------------------------------------------------------------ "/" list
// "/" at the start of the field lists what the agent offers after it, commands and skills (omp
// and Claude Code say what they have: composables/useSlashCommands.ts), narrowing as the word
// grows. Up and Down move, Tab and Enter complete the highlighted one (a tap does too), Escape
// closes the list. For another agent, a message that goes on past its first word, or while
// there is no answer, the field is as it always was.
const slash = useSlashCommands(() => props.pane)
const slashWord = computed(() => (hasSlashList(props.pane?.agent) && !readOnly.value ? slashToken(text.value) : null))
const slashMatches = computed(() => (slashWord.value === null ? [] : matchSlash(slash.commands.value, slashWord.value)))
// The skeleton of a load only once it lasts (useDelayedFlag); a failure is shown at once.
const slashLoading = useDelayedFlag(computed(() => slashWord.value !== null && slash.status.value === 'loading'))
const slashClosed = ref(false)
const slashActive = ref(-1)
let slashMoved = false
const slashOpen = computed(() => slashWord.value !== null && fieldFocused.value && !slashClosed.value
  && (slashMatches.value.length > 0 || slashLoading.value || slash.status.value === 'failed'))
const slashRowId = (i: number | 'list') => `slash-${props.paneId.replace(/\W/g, '_')}-${i}`
// Asked when the list is about to show, not for a draft that only waits in the field.
watch([slashWord, fieldFocused], ([word, focused]) => { if (word !== null && focused) slash.ensure() }, { immediate: true })
watch(slashWord, (word) => { if (word === null) slashClosed.value = false })
// The highlight starts on the best match, again when the word changes or the first matches arrive.
watch([slashWord, () => slashMatches.value.length], ([word, n], [was, wasN]) => {
  if (word === was && wasN && slashActive.value < n) return
  slashActive.value = firstSlash(slashMatches.value, word ?? '')
  slashMoved = false
})
watch([slashActive, slashWord], ([i, word], [, was]) => nextTick(() => {
  const list = document.getElementById(slashRowId('list'))
  if (list && word !== was) list.scrollTop = 0
  document.getElementById(slashRowId(i))?.scrollIntoView({ block: 'nearest' })
}))
function hoverSlash(i: number) {
  if (slashActive.value === i) return
  slashActive.value = i
  slashMoved = true
}
function pickSlash(cmd: SlashCommand) {
  text.value = `/${cmd.name} `
  focusEnd()
}
// True when the key was the list's.
function slashKeydown(e: KeyboardEvent) {
  if (imeComposing(e)) return false
  const matches = slashMatches.value
  const action = slashKey(e, { count: matches.length, active: slashActive.value, current: matches[slashActive.value], moved: slashMoved })
  if (!action) return false
  e.preventDefault()
  e.stopImmediatePropagation()
  if (action.type === 'close') slashClosed.value = true
  else if (action.type === 'move') { slashActive.value = action.to; slashMoved = true }
  else pickSlash(matches[action.index]!.cmd)
  return true
}
// The "+" menu's way in: a tap with no "/" key at hand.
function browseSlash() {
  text.value = '/'
  focusEnd()
}

// ------------------------------------------------------------ menu +
const SLASH: Record<string, [string, string][]> = {
  claude: [['/compact', 'Summarize context'], ['/clear', 'New conversation'], ['/context', 'Context usage'],
    ['/usage', 'Plan usage'], ['/model', 'Change model'], ['/review', 'Code review']],
  codex: [['/compact', 'Summarize context'], ['/new', 'New conversation'], ['/status', 'Session status'],
    ['/model', 'Change model'], ['/review', 'Code review'], ['/diff', 'View diff']],
  omp: [['/compact', 'Summarize context'], ['/new', 'New conversation'], ['/plan', 'Plan mode'],
    ['/model', 'Change model'], ['/fast', 'Priority service tier']],
  // Antigravity CLI: its panels and model picker open the interactive terminal.
  agy: [['/compact', 'Summarize context'], ['/clear', 'New conversation'], ['/context', 'Context usage'],
    ['/usage', 'Plan usage'], ['/model', 'Change model'], ['/diff', 'View diff']],
}
// Images first, then interruption and the agent's commands.
function openPlus() {
  const p = props.pane
  if (!p) return
  if (connecting.value) return toast(t(CONNECTING_WAIT), true)
  const items: MenuItem[] = [
    { label: t('Photo or screenshot'), icon: 'i-lucide-image', run: () => fileInput.value?.click() },
    { label: p.agent === 'claude' ? t('File (PDF, text, code)') : t('File (text, code)'), icon: 'i-lucide-paperclip', run: () => anyFileInput.value?.click() },
    { label: t('Paste copied image'), icon: 'i-lucide-clipboard-paste', run: pasteFromClipboard },
  ]
  if (p.agent) {
    items.push({ kind: 'separator' })
    items.push({ kind: 'command', cmd: 'esc', desc: t('Interrupt agent'), run: () => props.sendKeys(['esc']) })
    if (hasSlashList(p.agent) && !text.value) items.push({ kind: 'command', cmd: '/', desc: t('Browse commands and skills'), run: browseSlash })
    for (const [cmd, desc] of SLASH[p.agent] || []) {
      items.push({ kind: 'command', cmd, desc: t(desc), run: () => runSlash(cmd) })
    }
    items.push({ kind: 'note', label: t('Commands that open a menu (model…) can then be controlled in the Terminal tab.') })
  }
  openMenu(items)
}
async function runSlash(cmd: string) {
  try {
    await api('/api/prompt', { pane_id: props.paneId, text: cmd })
    rememberPrompt(props.paneId, cmd)
    haptic()
  } catch (err) { toast((err as Error).message, true) }
}

// Focus, cursor at the end (text set from outside: "Problem" of the Project
// panel). The focus is given right away, within the gesture, so that the iPhone
// opens the keyboard; the cursor is placed once the text is rendered.
function focusEnd() {
  focusAt(null)
}
function focusAt(at: number | null) {
  ta.value?.focus()
  nextTick(() => {
    const el = ta.value
    if (!el) return
    el.focus()
    const pos = at === null ? el.value.length : Math.min(at, el.value.length)
    el.setSelectionRange(pos, pos)
    if (at === null) el.scrollTop = el.scrollHeight
  })
}
// A one-tap answer written in the field (ChatView's Yes / No / OK to all):
// the caret right after it, so that Enter sends it. Only where Enter sends: on
// a touch keyboard Enter adds a line, and the focus would only open the
// keyboard over the next question.
function focusAnswer(at: number) {
  if (enterSends.value) focusAt(at)
}

defineExpose({
  focus: () => ta.value?.focus(),
  focusEnd,
  focusAnswer,
  blur: () => ta.value?.blur(),
  addImages, addFiles, stop, sendText,
})
</script>

<template>
  <div class="composer" data-wherdr="composer" :data-agent="pane?.agent || undefined">
    <div v-if="interrupting" class="composer-notice restart" :class="{ failed: interrupting === 'failed' }" role="status">
      <template v-if="interrupting === 'failed'">
        <span class="restart-text">{{ stoppingShell ? tl('The command is still running.', 'La commande tourne encore.') : t('The agent is still working.') }}</span>
        <button v-if="!termShown" type="button" class="notice-btn" @click="emit('showTerminal')">{{ t('View terminal') }}</button>
        <button type="button" class="notice-btn" @click="interrupting = null">{{ t('Hide') }}</button>
      </template>
      <template v-else>
        <span class="notice-spin" aria-hidden="true" />
        <span class="restart-text">{{ stoppingShell ? tl('Cancelling the command…', 'Annulation de la commande…') : t('Stopping…') }}</span>
      </template>
    </div>
    <div v-if="pane?.agent === 'codex' && pane.codexField && !interrupting" class="composer-notice codex-field" role="status">
      <UIcon name="i-lucide-text-cursor-input" class="notice-icon" />
      <span class="restart-text" :title="codexFieldHint">{{ tl('In Codex’s field:', 'Dans le champ de Codex :') }} <code>{{ pane.codexField }}</code></span>
      <button type="button" class="notice-btn" :disabled="readOnly || connecting || clearingField" :title="codexFieldHint" @click="clearCodexField">{{ tl('Clear', 'Vider') }}</button>
      <button v-if="!termShown" type="button" class="notice-btn" @click="emit('showTerminal')"><UIcon name="i-lucide-terminal" /><span class="notice-label">{{ t('View terminal') }}</span></button>
    </div>
    <!-- Questions of the agent's last message the draft does not answer yet
         (ChatView.vue): a tab on the top edge, out of the flow, so that it
         comes and goes without moving the field or the conversation. -->
    <div v-if="waitingFor" class="composer-ask-anchor">
      <button type="button" class="composer-ask" data-testid="sends-once-connected" @mousedown.prevent @click="waitingFor = null">
        <UIcon name="i-lucide-clock" /><span>{{ tl('Sends once connected · tap to cancel', 'Part une fois connecté · toucher pour annuler') }}</span>
      </button>
    </div>
    <div v-else-if="unanswered && !readOnly" class="composer-ask-anchor">
      <button type="button" class="composer-ask" @mousedown.prevent @click="emit('showUnanswered')">
        <UIcon name="i-lucide-arrow-up" /><span>{{ unanswered > 1 ? tl(`${unanswered} questions unanswered`, `${unanswered} questions sans réponse`) : tl('1 question unanswered', '1 question sans réponse') }}</span>
      </button>
    </div>
    <div v-if="mic.shown.value" class="composer-notice dictation" role="status" data-testid="dictation-take">
      <template v-if="mic.status.value === 'rewriting'">
        <span class="notice-spin" aria-hidden="true" />
        <span class="restart-text">{{ tl('Rewriting…', 'Reformulation…') }}</span>
      </template>
      <template v-else-if="mic.status.value === 'transcribing'">
        <span class="notice-spin" aria-hidden="true" />
        <span class="restart-text">{{ tl('Recognizing…', 'Reconnaissance…') }}</span>
        <!-- Stopped while the model still downloads (first use): its progress. -->
        <span v-if="mic.loading.value" class="dictation-clock">{{ mic.loading.value }}</span>
      </template>
      <template v-else>
        <span class="dictation-dot" aria-hidden="true" />
        <span class="dictation-wave" aria-hidden="true">{{ mic.wave.value }}</span>
        <span class="dictation-clock">{{ mic.loading.value || mic.clock.value }}</span>
      </template>
      <button type="button" class="notice-btn" :aria-label="tl('Cancel dictation', 'Annuler la dictée')" @mousedown.prevent @click="mic.cancel()"><UIcon name="i-lucide-x" /></button>
    </div>
    <div v-if="quotes.length" class="composer-quotes" role="list" :aria-label="t('Quoted questions')">
      <span class="composer-quotes-label">↳ {{ quotes.length }}</span>
      <span v-for="q in quotes" :key="q.start" class="composer-quote" role="listitem">
        <span class="composer-quote-text">{{ q.excerpt }}</span>
        <button type="button" class="composer-quote-x" :aria-label="t('Remove quote')" @mousedown.prevent @click="text = removeQuote(text, q)">
          <UIcon name="i-lucide-x" />
        </button>
      </span>
    </div>
    <div v-if="checklistChip" class="composer-quotes" data-testid="checklist-chip">
      <span class="composer-quote">
        <span class="composer-quote-text">{{ checklistChip }}</span>
        <button type="button" class="composer-quote-x" :aria-label="t('Do not send the checklist')" @mousedown.prevent @click="checklist.discard()">
          <UIcon name="i-lucide-x" />
        </button>
      </span>
    </div>
    <!-- What the agent offers after "/": over the conversation, out of the flow like the tab above, so
         that it comes and goes without moving the field. A press keeps the keyboard where it is. -->
    <div v-if="slashOpen" class="composer-slash-anchor">
      <div :id="slashRowId('list')" class="composer-slash" role="listbox" :aria-label="t('Commands and skills')" data-testid="slash-list" @mousedown.prevent>
        <template v-if="slashMatches.length">
          <button
            v-for="(m, i) in slashMatches" :id="slashRowId(i)" :key="m.cmd.name" type="button" role="option" tabindex="-1"
            class="slash-row" :class="{ active: i === slashActive }" :aria-selected="i === slashActive" :data-name="m.cmd.name"
            @mousemove="hoverSlash(i)" @click="pickSlash(m.cmd)"
          >
            <span class="slash-name">/{{ m.cmd.name }}</span>
            <span v-if="m.cmd.hint" class="slash-hint">{{ m.cmd.hint }}</span>
            <span v-if="m.cmd.desc" class="slash-desc">{{ m.cmd.desc }}</span>
            <span class="slash-kind">{{ t(m.cmd.kind) }}</span>
          </button>
        </template>
        <div v-else-if="slash.status.value === 'failed'" class="slash-state failed" role="alert">
          <span>{{ t('Couldn’t list this agent’s commands') }}</span>
          <button type="button" class="slash-retry" @click="slash.ensure(true)">{{ t('Try again') }}</button>
        </div>
        <div v-else class="slash-state" role="status" :aria-label="t('Loading…')" aria-busy="true">
          <i v-for="n in 3" :key="n" class="skel slash-skel" :style="{ width: `${88 - n * 18}%` }" />
        </div>
      </div>
    </div>
    <UChatPrompt
      ref="promptRef" v-model="text" :disabled="Boolean(pane?.stopped)" :placeholder="pane?.stopped ? t('Restart Codex before sending a message') : readOnly ? t('Draft saved — sending unavailable offline') : placeholder" variant="outline" color="neutral"
      :rows="1" :maxrows="7" :autoresize="!fieldSizing" :autofocus="false" :submit-on-enter="enterSends && (canSend || stopMode || readOnly)"
      :enterkeyhint="enterSends ? 'send' : 'enter'" autocapitalize="sentences"
      :aria-autocomplete="slashOpen ? 'list' : undefined" :aria-controls="slashOpen ? slashRowId('list') : undefined" :aria-activedescendant="slashOpen && slashActive >= 0 ? slashRowId(slashActive) : undefined"
      data-wherdr="composer-field" class="prompt" :class="{ suggesting: suggestTap, expanded, 'has-mic': Boolean(mic.engine.value), 'sized-content': fieldSizing }" :style="suggestRoom ? { '--suggest-room': `${suggestRoom}px` } : undefined" :ui="{ header: 'prompt-head', body: 'prompt-body', base: 'prompt-input', footer: 'prompt-foot' }"
      @focus="fieldFocus" @blur="fieldBlur"
      @submit="submit" @keydown="onKeydown" @paste="onPaste" @beforeinput="onBeforeInput"
    >
      <template v-if="attachments.length" #header>
        <div ref="attRow" class="attachments" :class="{ more: attMore }" @scroll.passive="attEdge">
          <template v-for="(a, i) in attachments" :key="a.url || a.path || a.file?.label || `paste:${i}`">
            <AttachTile v-bind="tileOf(a)" @open="viewAtt(a)" @remove="removeAtt(i)" />
          </template>
        </div>
        <PastedSheet :open="pasteOpen !== null" :text="pasteOpen || ''" @update:open="(o: boolean) => { if (!o) pasteOpen = null }" />
      </template>
      <template #footer>
        <!-- The focused field's ring (main.css, focused field): out of the footer's flow, over
             the field's border; a turning square under a fixed mask, so only the compositor works. -->
        <span class="fx-ring" aria-hidden="true"><span class="fx-spin" /></span>
        <span class="fx-halo" aria-hidden="true"><span class="fx-spin" /></span>
        <!-- Out of the footer's flow: top right of the field, over its first line. -->
        <button
          v-if="suggestTap" ref="suggestBtn" type="button" class="prompt-suggest" :aria-label="t('Use suggestion')"
          @mousedown.prevent @click="tapSuggestion"
        >
          <UIcon name="i-lucide-corner-down-left" /><span>{{ tl('Use', 'Utiliser') }}</span>
        </button>
        <UButton
          icon="i-lucide-plus" color="neutral" variant="outline" size="sm" class="prompt-plus" :disabled="readOnly"
          :aria-label="t('Photo, file, paste, commands')" @click="openPlus"
        />
        <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="onFiles">
        <input ref="anyFileInput" type="file" multiple hidden data-testid="attach-any" @change="onFiles">
        <button
          v-if="mic.engine.value" type="button" class="prompt-mic" :class="{ on: mic.shown.value }" data-testid="dictation-mic"
          :disabled="readOnly || mic.status.value === 'busy'" :aria-pressed="mic.live.value"
          :aria-label="mic.live.value ? tl('Stop dictation', 'Arrêter la dictée') : tl('Dictate: hold, or tap to start and stop', 'Dicter : maintenir, ou toucher pour démarrer et arrêter')"
          @mousedown.prevent @touchstart.prevent @contextmenu.prevent
          @pointerdown="mic.down" @pointerup="mic.up" @pointercancel="mic.up" @click="mic.click"
        >
          <UIcon :name="mic.live.value ? 'i-lucide-square' : 'i-lucide-mic'" />
        </button>
        <!-- Public marker (docs/plugins.md): plugins append their buttons here, before Send. -->
        <span data-wherdr="composer-actions" class="composer-actions" />
        <span v-if="hint && suggestion" class="prompt-hint"><UKbd value="tab" size="sm" /> {{ t('suggestion') }} <span class="sep">·</span> <UKbd value="enter" size="sm" /> {{ t('send') }}</span>
        <span v-else-if="hint" class="prompt-hint"><UKbd value="enter" size="sm" /> {{ t('send') }} <span class="sep">·</span> <UKbd value="shift" size="sm" /><UKbd value="enter" size="sm" /> {{ t('new line') }}</span>
        <span v-else-if="desk && escStops && stopMode && interrupting !== 'running'" class="prompt-hint" :class="{ armed: escArmed }" data-testid="esc-hint">
          <template v-if="escArmed"><UKbd value="escape" size="sm" /> {{ t('again to stop') }}</template>
          <template v-else><UKbd value="escape" size="sm" /><UKbd value="escape" size="sm" /> {{ tl('stop', 'arrêter') }}</template>
        </span>
        <UChatPromptSubmit
          :status="stopMode ? 'streaming' : 'ready'" :disabled="sendDisabled"
          color="primary" variant="solid" streaming-color="neutral" streaming-variant="solid" streaming-icon="i-herdr-stop" size="sm"
          class="prompt-send" :class="{ stop: stopMode, pressed: sendPressed }" :aria-label="stopMode && shellRun ? tl('Cancel the command', 'Annuler la commande') : waitingFor ? tl('Do not send', 'Ne pas envoyer') : t(stopMode ? 'Stop the agent' : 'Send')"
          @mousedown.prevent @click="onSubmitClick" @stop="interrupt"
          @touchstart="sendTap.start" @touchend="sendTap.end" @touchcancel="sendTap.cancel"
        />
      </template>
    </UChatPrompt>
  </div>
</template>
