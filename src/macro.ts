import { collapseCjkSpacing } from './util/text.ts'

export interface MacroValues {
  char: string
  user: string
}

const SUPPORTED = /\{\{\s*(char|user|original)\s*\}\}/gi
const ANY_MACRO = /\{\{[^{}]*\}\}/g

/**
 * SillyTavern macro replacement, case-insensitive.
 * Unsupported macros are left verbatim; `onUnknown` receives each one.
 */
export function resolveMacros(
  text: string,
  values: MacroValues,
  opts: { normalizeCjkSpacing?: boolean; onUnknown?: (macro: string) => void } = {},
): string {
  let out = text.replace(SUPPORTED, (_m, key: string) => {
    const k = key.toLowerCase()
    return k === 'char' ? values.char : k === 'user' ? values.user : ''
  })
  if (opts.onUnknown) for (const m of out.match(ANY_MACRO) ?? []) opts.onUnknown(m)
  if (opts.normalizeCjkSpacing) out = collapseCjkSpacing(out)
  return out
}
