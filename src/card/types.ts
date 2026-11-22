/** Normalised Character Card V2 shapes used internally (all fields present). */

export type SelectiveLogic = 'AND_ANY' | 'NOT_ALL' | 'NOT_ANY' | 'AND_ALL'

export interface LoreEntry {
  id: number
  name: string
  keys: string[]
  secondaryKeys: string[]
  content: string
  constant: boolean
  selective: boolean
  selectiveLogic: SelectiveLogic
  insertionOrder: number
  priority: number
  enabled: boolean
  position: string
  caseSensitive: boolean
}

export interface CharacterBook {
  name: string
  scanDepth: number | undefined
  tokenBudget: number | undefined
  recursiveScanning: boolean
  entries: LoreEntry[]
}

export interface CardData {
  name: string
  description: string
  personality: string
  scenario: string
  firstMes: string
  mesExample: string
  systemPrompt: string
  postHistoryInstructions: string
  alternateGreetings: string[]
  characterVersion: string
  impression: string
  book: CharacterBook
}
