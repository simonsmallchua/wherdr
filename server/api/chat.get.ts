import { chatDelta } from '../utils/chatDelta'
import { chatPolled } from '../utils/pmTalk'
import { deliveredMemory } from '../utils/delivered'
import { ownQueue, ownSends } from '../utils/agentMessages'
import { nameSenders } from '../utils/agentSenders'
import { pmStore } from '../utils/pmStore'

export default defineApi(async (event) => {
  const q = getQuery(event)
  const p = findPane(String(q.pane || ''))
  if (!p) throw new HerdrError('bad_pane', 'Pane not found')
  // Which conversation is there right now, nothing else: asked before a message that waited is sent (Composer.vue).
  if (q.identity !== undefined) {
    const r = await transcripts.chat(p, { exact: true })
    if (!r.available || r.stale || r.guessed || !r.file || (p.agentSession && r.session !== p.agentSession)) return { available: false }
    return { available: true, file: r.file }
  }
  // Its conversation is open: its agent is not released (pmTalk.ts). A read ahead of a tap (useChatIntent.ts) opens nothing.
  if (q.ahead === undefined) chatPolled(p.coreAddress)
  const num = (k: string) => (q[k] !== undefined ? Math.max(0, Number(q[k]) || 0) : null)
  // Messages taken back after a Stop (see interruptRestore.ts): hidden, and
  // part of the token so that the view reloads when one is added.
  const { hidden, seq } = takenBackOf(p.id)
  const mark = hidden.length ? `~${seq}` : ''
  // Token sent back by the client: the transcript's token, the taken-back
  // mark, then the fingerprint of the list it holds (see chatDelta.ts).
  // A fingerprinted token the server does not remember with that count (server
  // restarted, list forgotten, other count) counts as no token: full list.
  const sent = String(q.since || '')
  const count = num('n')
  const since = chatDelta.sinceOf(p.id, sent, count)
  const from = num('from')
  const r = await transcripts.chat(p, {
    since: mark ? (since.endsWith(mark) ? since.slice(0, -mark.length) : '') : since,
    from, // re-read from this byte (bottom of the conversation already shown)
    anchor: sent, // join check above `from`, even for a list the server forgot
    before: num('before'), // older slice, ending at this byte
  })
  if (r.token) r.token += mark
  if (r.unchanged) r.token = sent
  const sends = p.coreAddress ? deliveredMemory().to(p.coreAddress) : []
  if (r.queue) r.queue = ownQueue(r.queue, sends)
  if (r.items) {
    r.items = await nameSenders(chatPasted(withoutTakenBack(ownSends(r.items, sends, deliveredMemory().keep), hidden)), p, pmStore())
    await addUploadHashes(r.items)
    // Bottom of the conversation: only what changed since the client's list
    // when the server still knows it (`n`: the number of items it holds).
    if (r.token && !r.older) {
      const d = chatDelta.reply(p.id, r.token, r.items, sent, count, from !== null && r.start === from && !r.rewritten)
      r.token = d.token
      r.items = d.items
      if (d.keep !== undefined) r.keep = d.keep
    }
  }
  // Current model ("Opus 5.5", "GPT-6-Sol"): cached by file size. Not read
  // for an unchanged reply (most polls): the client keeps what it has.
  return r.available && !r.unchanged ? { ...r, model: await currentModel(p, r.model).catch(() => r.model ?? null) } : r
})
