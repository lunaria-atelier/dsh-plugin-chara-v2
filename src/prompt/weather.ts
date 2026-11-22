import { normalizeText } from '../util/text.ts'

/**
 * Parse an externally maintained weather status file.
 * Accepts either a JSON object (`{ "weather": "小雨 14°C", "updatedAt": "..." }`)
 * or a plain-text file (first non-empty line). Returns '' when empty.
 */
export function parseWeatherBytes(bytes: Buffer): string {
  const text = normalizeText(bytes.toString('utf8')).trim()
  if (!text) return ''
  if (text.startsWith('{')) {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('weather JSON must be an object')
    }
    const obj = parsed as Record<string, unknown>
    const candidate = obj.weather ?? obj.summary ?? obj.text
    if (typeof candidate !== 'string') throw new Error('weather JSON requires a string "weather" field')
    return candidate.replace(/\s+/g, ' ').trim()
  }
  const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  return firstLine
}
