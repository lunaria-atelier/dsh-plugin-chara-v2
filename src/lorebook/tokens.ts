import { CJK_CHAR } from '../util/text.ts'

export interface TokenCoefficients {
  cjk: number
  other: number
}

export const DEFAULT_TOKEN_COEFFICIENTS: TokenCoefficients = { cjk: 0.75, other: 0.35 }

/**
 * Zero-dependency token estimator. DeepSeek's published rule of
 * thumb is ~0.6 token per CJK char and ~0.3 per ASCII char; defaults add ~25%
 * head-room. Whitespace counts as "other".
 */
export function estimateTokens(text: string, k: TokenCoefficients = DEFAULT_TOKEN_COEFFICIENTS): number {
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if (CJK_CHAR.test(ch)) cjk++
    else other++
  }
  return Math.ceil(cjk * k.cjk + other * k.other)
}
