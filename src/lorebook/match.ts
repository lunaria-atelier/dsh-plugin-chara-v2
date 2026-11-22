import type { LoreEntry, SelectiveLogic } from '../card/types.ts'

/** Pre-lowered view of the scan buffer so case-insensitive keys don't re-lower per key. */
export interface ScanText {
  raw: string
  lower: string
}

export const toScanText = (raw: string): ScanText => ({ raw, lower: raw.toLowerCase() })

export type KeyMatcher = (text: ScanText) => boolean

export const MAX_REGEX_SOURCE = 200
const REGEX_KEY = /^\/(.+)\/([a-z]*)$/s

/**
 * Compile one lorebook key. `/pattern/flags` keys become RegExp (g/y flags are
 * dropped to keep `test` stateless); invalid or oversized patterns return
 * undefined and are skipped. Plain keys use substring matching.
 */
export function compileKey(key: string, caseSensitive: boolean): KeyMatcher | undefined {
  const m = REGEX_KEY.exec(key)
  if (m) {
    const source = m[1] ?? ''
    if (source.length > MAX_REGEX_SOURCE) return undefined
    try {
      const re = new RegExp(source, (m[2] ?? '').replace(/[gy]/g, ''))
      return (t) => re.test(t.raw)
    } catch {
      return undefined
    }
  }
  if (!key) return undefined
  if (caseSensitive) return (t) => t.raw.includes(key)
  const lowered = key.toLowerCase()
  return (t) => t.lower.includes(lowered)
}

export interface CompiledEntry {
  entry: LoreEntry
  primary: KeyMatcher[]
  secondary: KeyMatcher[]
  /** Keys that failed to compile (for diagnostics). */
  invalidKeys: string[]
}

export function compileEntry(entry: LoreEntry): CompiledEntry {
  const invalidKeys: string[] = []
  const compileAll = (keys: string[]) =>
    keys.flatMap((k) => {
      const m = compileKey(k, entry.caseSensitive)
      if (!m) invalidKeys.push(k)
      return m ? [m] : []
    })
  return { entry, primary: compileAll(entry.keys), secondary: compileAll(entry.secondaryKeys), invalidKeys }
}

function secondaryPasses(logic: SelectiveLogic, secondary: KeyMatcher[], text: ScanText): boolean {
  switch (logic) {
    case 'AND_ANY': return secondary.some((m) => m(text))
    case 'AND_ALL': return secondary.every((m) => m(text))
    case 'NOT_ANY': return !secondary.some((m) => m(text))
    case 'NOT_ALL': return !secondary.every((m) => m(text))
  }
}

/** Primary: any key hits. Selective with secondary keys: apply selectiveLogic on top. */
export function entryMatches(c: CompiledEntry, text: ScanText): boolean {
  if (!c.primary.some((m) => m(text))) return false
  if (c.entry.selective && c.secondary.length > 0) return secondaryPasses(c.entry.selectiveLogic, c.secondary, text)
  return true
}
