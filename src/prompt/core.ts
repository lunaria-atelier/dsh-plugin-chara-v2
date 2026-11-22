import type { CardData, LoreEntry } from '../card/types.ts'

export const CORE_HEADERS = {
  description: '【角色设定】',
  personality: '【性格】',
  scenario: '【当前情境】',
  impression: '【初始印象】',
  examples: '【对话示例（仅供语气参考，并非真实聊天记录）】',
} as const

/** Split mes_example on lines consisting solely of <START> (case-insensitive). */
export function renderExamples(mesExample: string): string {
  return mesExample
    .split(/^[ \t]*<START>[ \t]*$/gim)
    .map((b) => b.trim())
    .filter((b) => b.length > 0)
    .join('\n\n')
}

/** Stable order for lore entries: insertion_order asc, then id asc. */
export function byInsertion(a: LoreEntry, b: LoreEntry): number {
  return a.insertionOrder - b.insertionOrder || a.id - b.id
}

const block = (header: string, body: string): string => (body.trim() ? (header ? `${header}\n${body.trim()}` : body.trim()) : '')

/**
 * Fixed `chara-v2:core` template. Input card must already be
 * macro-resolved. Empty blocks are dropped; blocks are joined by a blank line.
 */
export function composeCore(card: CardData, opts: { includeImpression: boolean }): string {
  const constants = card.book.entries.filter((e) => e.enabled && e.constant).sort(byInsertion)
  const before = constants.filter((e) => e.position === 'before_char')
  const after = constants.filter((e) => e.position !== 'before_char')
  const joinEntries = (list: LoreEntry[]) => list.map((e) => e.content.trim()).filter(Boolean).join('\n\n')

  return [
    block('', card.systemPrompt),
    block('', joinEntries(before)),
    block(CORE_HEADERS.description, card.description),
    block(CORE_HEADERS.personality, card.personality),
    block(CORE_HEADERS.scenario, card.scenario),
    block('', joinEntries(after)),
    opts.includeImpression ? block(CORE_HEADERS.impression, card.impression) : '',
    block(CORE_HEADERS.examples, renderExamples(card.mesExample)),
  ]
    .filter(Boolean)
    .join('\n\n')
}
