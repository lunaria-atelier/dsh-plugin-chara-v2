/**
 * Pure-JS PNG Character Card V2/V3 metadata extractor.
 * Uses only node:buffer and node:zlib — zero image-library or native deps.
 * Reads tEXt, zTXt, and iTXt chunks for `ccv3` (preferred) or `chara` Base64 JSON.
 */
import { inflateSync } from 'node:zlib'
import { normalizeText } from '../util/text.ts'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function isPngBytes(bytes: Buffer): boolean {
  return bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)
}

function decodeTextChunk(type: string, data: Buffer): { keyword: string; value: string } | undefined {
  const nul = data.indexOf(0)
  if (nul <= 0) return undefined
  const keyword = data.toString('latin1', 0, nul).toLowerCase()

  if (type === 'tEXt') {
    return { keyword, value: data.toString('latin1', nul + 1) }
  }
  if (type === 'zTXt') {
    // keyword \0 compressionMethod(0=zlib) compressedText
    if (nul + 2 > data.length || data[nul + 1] !== 0) return undefined
    const inflated = inflateSync(data.subarray(nul + 2))
    return { keyword, value: inflated.toString('latin1') }
  }
  if (type === 'iTXt') {
    // keyword \0 compressionFlag compressionMethod languageTag \0 translatedKeyword \0 text
    if (nul + 3 > data.length) return undefined
    const compFlag = data[nul + 1]
    const compMethod = data[nul + 2]
    const langEnd = data.indexOf(0, nul + 3)
    if (langEnd < 0) return undefined
    const transEnd = data.indexOf(0, langEnd + 1)
    if (transEnd < 0) return undefined
    const payload = data.subarray(transEnd + 1)
    if (compFlag === 1) {
      if (compMethod !== 0) return undefined
      return { keyword, value: inflateSync(payload).toString('utf8') }
    }
    return { keyword, value: payload.toString('utf8') }
  }
  return undefined
}

function decodeBase64Json(b64: string): unknown {
  const raw = Buffer.from(b64.trim(), 'base64').toString('utf8')
  return JSON.parse(normalizeText(raw))
}

/**
 * Extract and parse embedded `ccv3` or `chara` JSON from a PNG character card.
 * Prefers `ccv3` when present, falling back to `chara`.
 */
export function extractPngCardJson(bytes: Buffer): unknown {
  if (!isPngBytes(bytes)) throw new Error('not a valid PNG file (bad signature)')

  const candidates = new Map<string, string[]>()
  let offset = 8
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) throw new Error(`truncated PNG chunk header at offset ${offset}`)
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > bytes.length) throw new Error(`truncated PNG chunk "${type}" at offset ${offset}`)

    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const decoded = decodeTextChunk(type, bytes.subarray(dataStart, dataEnd))
      if (decoded && (decoded.keyword === 'ccv3' || decoded.keyword === 'chara')) {
        const list = candidates.get(decoded.keyword) ?? []
        list.push(decoded.value)
        candidates.set(decoded.keyword, list)
      }
    }
    offset = dataEnd + 4 // skip 4-byte CRC
    if (type === 'IEND') break
  }

  let lastError: unknown
  for (const key of ['ccv3', 'chara'] as const) {
    for (const payload of candidates.get(key) ?? []) {
      try {
        return decodeBase64Json(payload)
      } catch (err) {
        lastError = err
      }
    }
  }
  if (lastError) throw new Error(`failed to decode PNG character metadata: ${(lastError as Error).message}`)
  throw new Error('PNG contains no "ccv3" or "chara" metadata chunk')
}
