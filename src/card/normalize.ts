import { asText } from '../util/text.ts'
import type { CardData, CharacterBook, LoreEntry, SelectiveLogic } from './types.ts'

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(asText).filter((x) => x.length > 0) : []

/** SillyTavern exports selectiveLogic as 0..3; some tools write the names. */
const LOGIC_BY_INDEX: readonly SelectiveLogic[] = ['AND_ANY', 'NOT_ALL', 'NOT_ANY', 'AND_ALL']

function parseLogic(v: unknown): SelectiveLogic {
  if (typeof v === 'number') return LOGIC_BY_INDEX[v] ?? 'AND_ANY'
  if (typeof v === 'string') {
    const up = v.toUpperCase()
    if ((LOGIC_BY_INDEX as readonly string[]).includes(up)) return up as SelectiveLogic
  }
  return 'AND_ANY'
}

function parsePosition(v: unknown): string {
  if (typeof v === 'string') return v
  // SillyTavern numeric world-info export: 0 = before_char, 1+ = after_char / others.
  if (v === 0) return 'before_char'
  return 'after_char'
}

/**
 * Accepts both V2 `character_book` entry fields (`id/keys/secondary_keys/insertion_order/enabled/case_sensitive`)
 * and standalone SillyTavern World Info fields (`uid/key/keysecondary/order/disable/caseSensitive`).
 */
function normalizeEntry(raw: unknown, index: number): LoreEntry | undefined {
  if (!isObj(raw)) return undefined
  const ext = isObj(raw.extensions) ? raw.extensions : {}
  return {
    id: num(raw.id) ?? num(raw.uid) ?? index + 1,
    name: asText(raw.name) || asText(raw.comment),
    keys: strList(raw.keys ?? raw.key),
    secondaryKeys: strList(raw.secondary_keys ?? raw.keysecondary),
    content: asText(raw.content),
    constant: raw.constant === true,
    selective: raw.selective === true,
    selectiveLogic: parseLogic(raw.selectiveLogic ?? ext.selectiveLogic),
    insertionOrder: num(raw.insertion_order) ?? num(raw.order) ?? 100,
    priority: num(raw.priority) ?? 0,
    enabled: raw.enabled !== false && raw.disable !== true,
    position: parsePosition(raw.position),
    caseSensitive: raw.case_sensitive === true || raw.caseSensitive === true,
  }
}

function rawEntryList(entries: unknown): unknown[] {
  if (Array.isArray(entries)) return entries
  // Standalone SillyTavern World Info JSON stores entries as an id-keyed dictionary `{ "0": {...}, "1": {...} }`.
  if (isObj(entries)) return Object.values(entries)
  return []
}

export function normalizeBook(raw: unknown): CharacterBook {
  const book = isObj(raw) ? raw : {}
  return {
    name: asText(book.name),
    scanDepth: num(book.scan_depth),
    tokenBudget: num(book.token_budget),
    recursiveScanning: book.recursive_scanning === true,
    entries: rawEntryList(book.entries).map(normalizeEntry).filter((e): e is LoreEntry => e !== undefined),
  }
}

/**
 * Parse a standalone Lorebook JSON (FR-01 P1). Accepts `{ entries: [...] }`,
 * SillyTavern `{ entries: { "0": {...} } }`, or a bare array `[...]`.
 */
export function normalizeExternalLorebook(raw: unknown): LoreEntry[] {
  if (Array.isArray(raw)) {
    return raw.map(normalizeEntry).filter((e): e is LoreEntry => e !== undefined)
  }
  if (isObj(raw) && 'entries' in raw) {
    return rawEntryList(raw.entries).map(normalizeEntry).filter((e): e is LoreEntry => e !== undefined)
  }
  throw new Error('lorebook JSON must be an array or an object with an "entries" field')
}

/**
 * Merge primary card entries with extra lorebooks (primary wins on duplicate non-empty name,
 * or duplicate id+content when unnamed; distinct entries with colliding ids receive fresh unique ids).
 */
export function mergeLoreEntries(primary: readonly LoreEntry[], extras: readonly (readonly LoreEntry[])[]): LoreEntry[] {
  const out: LoreEntry[] = [...primary]
  const seenNames = new Set<string>()
  const seenIds = new Set<number>()
  const unnamedContentById = new Map<number, string>()
  let maxId = 0

  for (const e of out) {
    if (e.name) seenNames.add(e.name)
    else unnamedContentById.set(e.id, e.content)
    seenIds.add(e.id)
    if (e.id > maxId) maxId = e.id
  }

  for (const list of extras) {
    for (const e of list) {
      if (e.name && seenNames.has(e.name)) continue
      if (!e.name && unnamedContentById.get(e.id) === e.content) continue
      const id = seenIds.has(e.id) ? ++maxId : e.id
      if (id > maxId) maxId = id
      seenIds.add(id)
      if (e.name) seenNames.add(e.name)
      else unnamedContentById.set(id, e.content)
      out.push(id === e.id ? e : { ...e, id })
    }
  }
  return out
}

/**
 * Accepts Character Card V2 (`spec: 'chara_card_v2'` + `data`), V3-style
 * wrappers that also carry `data`, and flat V1 cards. Throws on anything
 * that does not look like a card so the loader can keep last-known-good.
 */
export function normalizeCard(raw: unknown): CardData {
  if (!isObj(raw)) throw new Error('card JSON root must be an object')
  const d = isObj(raw.data) ? raw.data : raw
  const name = asText(d.name)
  if (!name) throw new Error('card has no "name" field (expected chara_card_v2 data.name or V1 name)')
  const ext = isObj(d.extensions) ? d.extensions : {}
  return {
    name,
    description: asText(d.description),
    personality: asText(d.personality),
    scenario: asText(d.scenario),
    firstMes: asText(d.first_mes),
    mesExample: asText(d.mes_example),
    systemPrompt: asText(d.system_prompt),
    postHistoryInstructions: asText(d.post_history_instructions),
    alternateGreetings: strList(d.alternate_greetings),
    characterVersion: asText(d.character_version),
    impression: asText(ext.impression),
    book: normalizeBook(d.character_book),
  }
}
