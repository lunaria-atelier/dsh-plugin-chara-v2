/** Text helpers shared by every module. Pure functions, no I/O. */

/** Strip a leading UTF-8 BOM and normalise CRLF / CR line endings to LF. */
export function normalizeText(input: string): string {
  let s = input
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
  return s.replace(/\r\n?/g, '\n')
}

/** Coerce an unknown card field to a normalised string ('' when absent). */
export function asText(value: unknown): string {
  return typeof value === 'string' ? normalizeText(value) : ''
}

/** CJK ideographs, kana, hangul, CJK punctuation and full-width forms. */
export const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u

/**
 * Remove a single ASCII space sitting between two CJK characters,
 * e.g. "小满 的名字" -> "小满的名字". Opt-in (normalizeCjkSpacing).
 */
export function collapseCjkSpacing(input: string): string {
  return input.replace(
    /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]) (?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef])/gu,
    '',
  )
}
