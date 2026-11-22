/**
 * Session-history adapter for DeepSeek Harness v4 SessionEvents.
 *
 * Translates DSH SessionEvents (and plain Message objects) into DialogueMessage:
 *  - `user/message`: event.data is a UserMessage; ONLY source.kind === 'user' is kept
 *    (synthetic runtime-context, time-context, working-directory, etc. are dropped).
 *  - `assistant/message`: event.data.message is an AssistantMessage; ONLY `type: 'text'`
 *    content blocks are kept (reasoning and tool-call blocks are dropped).
 *  - All other event types (system/message, developer/message, tool/call, tool/result,
 *    turn/*, step/*, request/*, agent/inbox/spliced, assistant/attempt) are ignored.
 */

export interface DialogueMessage {
  id?: string
  role: 'user' | 'assistant'
  text: string
  /** Epoch ms, when available (SessionEvent.time or claim time). */
  timestamp?: number
}

export interface PendingUserEntry {
  message: unknown
  time: number
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null

const THINK_BLOCK = /<think>[\s\S]*?(<\/think>|$)/gi

function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((p): p is Obj => isObj(p) && (p.type === 'text' || p.type === undefined) && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('\n')
}

function parseTimestamp(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v
  if (typeof v === 'string') {
    const t = Date.parse(v)
    return Number.isNaN(t) ? undefined : t
  }
  return undefined
}

/** True when a user message represents real human input (not runtime/time/tool context). */
function isHumanUserMessage(msg: Obj): boolean {
  if (!isObj(msg.source)) return true // allow bare { role: 'user', content } in minimal mocks
  return msg.source.kind === 'user'
}

function toDialogue(role: 'user' | 'assistant', msg: Obj, time: number | undefined): DialogueMessage | undefined {
  if (role === 'user' && !isHumanUserMessage(msg)) return undefined
  const raw = msg.content ?? msg.text
  const text = extractText(raw).replace(THINK_BLOCK, '').trim()
  if (!text) return undefined
  const out: DialogueMessage = { role, text }
  if (typeof msg.id === 'string' && msg.id) out.id = msg.id
  if (time !== undefined) out.timestamp = time
  return out
}

function parseEvent(e: unknown): DialogueMessage | undefined {
  if (!isObj(e)) return undefined
  const time = parseTimestamp(e.time ?? e.timestamp ?? e.createdAt ?? e.created_at)

  // 1. Canonical DSH SessionEvent shapes (dsh-session v4)
  if (e.type === 'user/message') {
    const payload = isObj(e.data) ? e.data : e
    return toDialogue('user', payload, time)
  }
  if (e.type === 'assistant/message') {
    const data = isObj(e.data) ? e.data : e
    const msg = isObj(data.message) ? data.message : data
    return toDialogue('assistant', msg, time)
  }
  if (typeof e.type === 'string') return undefined // ignore tool/*, system/*, turn/*, step/*, etc.

  // 2. Derived Message / plain { role, content } shapes (session.deriveMessages() or mocks)
  if (e.role === 'user' || e.role === 'assistant') return toDialogue(e.role, e, time)
  return undefined
}

/**
 * Extract the last `maxMessages` real user/assistant dialogue entries.
 */
export function extractDialogueHistory(events: readonly unknown[], maxMessages: number): DialogueMessage[] {
  if (maxMessages <= 0) return []
  const rev: DialogueMessage[] = []
  for (let i = events.length - 1; i >= 0 && rev.length < maxMessages; i--) {
    const msg = parseEvent(events[i])
    if (msg) rev.push(msg)
  }
  return rev.reverse()
}

/**
 * Merge human user messages captured from `agent/inbox/claimed` (before the loop
 * commits them as `user/message` events in step()) without duplicating messages
 * already present in the session log.
 */
export function mergePendingUserMessages(
  history: readonly DialogueMessage[],
  pending: readonly PendingUserEntry[],
  maxMessages: number,
): DialogueMessage[] {
  if (maxMessages <= 0) return []
  if (pending.length === 0) return history.slice(-maxMessages)
  const seen = new Set<string>()
  for (const m of history) if (m.id) seen.add(m.id)

  const extra: DialogueMessage[] = []
  for (const p of pending) {
    if (!isObj(p.message)) continue
    const msg = toDialogue('user', p.message, p.time)
    if (!msg) continue
    if (msg.id && seen.has(msg.id)) continue
    if (msg.id) seen.add(msg.id)
    extra.push(msg)
  }
  return extra.length === 0 ? history.slice(-maxMessages) : [...history, ...extra].slice(-maxMessages)
}

export const scanBuffer = (messages: readonly DialogueMessage[]): string => messages.map((m) => m.text).join('\n')
