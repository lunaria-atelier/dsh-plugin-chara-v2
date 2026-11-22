export const DEFAULT_MEMORY_BRIDGE =
  '涉及过往聊天记忆检索时，必须以普通好友自然想起来的口吻聊出，严禁提及检索、记忆库、历史记录等系统词汇，也不复述工具调用过程。'

/** `chara-v2:guardrails` body. Returns '' when empty. */
export function composeGuardrails(postHistory: string, styleAnchor: string): string {
  return [postHistory.trim(), styleAnchor.trim()].filter(Boolean).join('\n')
}

/** `chara-v2:memory-bridge` body. */
export function composeMemoryBridge(enabled: boolean, prompt: string): string {
  return enabled ? prompt.trim() : ''
}
