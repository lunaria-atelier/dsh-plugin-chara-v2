import type { LoreEntry } from '../card/types.ts'
import { byInsertion } from '../prompt/core.ts'
import { type CompiledEntry, entryMatches, toScanText } from './match.ts'
import { estimateTokens, type TokenCoefficients } from './tokens.ts'

export interface ActivationOptions {
  recursive: boolean
  maxRecursionDepth: number
}

/**
 * Activate dynamic entries against the scan buffer.
 * With recursion, contents of newly activated entries become additional scan
 * text for up to `maxRecursionDepth` extra rounds; an entry activates at most once.
 */
export function activateEntries(entries: CompiledEntry[], scan: string, opts: ActivationOptions): LoreEntry[] {
  const active: LoreEntry[] = []
  let pending = entries
  let text = toScanText(scan)
  const rounds = opts.recursive ? 1 + Math.max(0, opts.maxRecursionDepth) : 1

  for (let round = 0; round < rounds && pending.length > 0 && text.raw; round++) {
    const hit: CompiledEntry[] = []
    const miss: CompiledEntry[] = []
    for (const c of pending) (entryMatches(c, text) ? hit : miss).push(c)
    if (hit.length === 0) break
    for (const c of hit) active.push(c.entry)
    pending = miss
    text = toScanText(hit.map((c) => c.entry.content).join('\n'))
  }
  return active
}

/** Selection order: priority desc -> insertion_order asc -> id asc. */
export function bySelection(a: LoreEntry, b: LoreEntry): number {
  return b.priority - a.priority || byInsertion(a, b)
}

export interface BudgetResult {
  selected: LoreEntry[]
  dropped: LoreEntry[]
  usedTokens: number
}

/**
 * Greedy budget fill in selection order; an entry that does not fit is skipped
 * (never truncated) and later entries are still tried. Output is in
 * insertion order so a given selected set always renders byte-identically.
 */
export function applyBudget(active: LoreEntry[], budget: number, k: TokenCoefficients): BudgetResult {
  const selected: LoreEntry[] = []
  const dropped: LoreEntry[] = []
  let used = 0
  for (const e of [...active].sort(bySelection)) {
    const cost = estimateTokens(e.content, k)
    if (used + cost <= budget) {
      selected.push(e)
      used += cost
    } else {
      dropped.push(e)
    }
  }
  return { selected: selected.sort(byInsertion), dropped, usedTokens: used }
}

export const renderEntries = (list: LoreEntry[]): string =>
  list.map((e) => e.content.trim()).filter(Boolean).join('\n\n')
