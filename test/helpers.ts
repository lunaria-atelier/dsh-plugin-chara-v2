import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type CharaV2Config, resolveConfig } from '../src/config.ts'
import type { LoaderFs } from '../src/card/lazy-file.ts'
import type { Logger } from '../src/util/log.ts'

const here = dirname(fileURLToPath(import.meta.url))

/** Self-contained Character Card V2 test fixture. */
export const SAMPLE_CARD = resolve(here, './fixtures/sample-card-v2.json')

export function makeConfig(overrides: Partial<CharaV2Config> = {}): CharaV2Config {
  return resolveConfig({ cardPath: SAMPLE_CARD, timezone: 'Asia/Shanghai', ...overrides })
}

export interface CapturedLogger extends Logger {
  lines: Array<{ level: keyof Logger; message: string }>
  count(level: keyof Logger): number
}

export function captureLogger(): CapturedLogger {
  const lines: CapturedLogger['lines'] = []
  const push = (level: keyof Logger) => (message: string) => { lines.push({ level, message }) }
  return {
    lines,
    count: (level) => lines.filter((l) => l.level === level).length,
    debug: push('debug'),
    info: push('info'),
    warn: push('warn'),
    error: push('error'),
  }
}

/** In-memory FS with read/stat counters for lazy-reload tests. */
export class MemFs implements LoaderFs {
  files = new Map<string, { bytes: Buffer; mtimeMs: number }>()
  reads = 0
  stats = 0
  private clock = 1_000

  write(path: string, content: string): void {
    this.clock += 1_000
    this.files.set(path, { bytes: Buffer.from(content, 'utf8'), mtimeMs: this.clock })
  }

  remove(path: string): void {
    this.files.delete(path)
  }

  statSync(path: string): { mtimeMs: number; size: number } {
    this.stats++
    const f = this.files.get(path)
    if (!f) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return { mtimeMs: f.mtimeMs, size: f.bytes.length }
  }

  readFileSync(path: string): Buffer {
    this.reads++
    const f = this.files.get(path)
    if (!f) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return f.bytes
  }
}

/** Build a minimal V2 card JSON string. */
export function cardJson(data: Record<string, unknown>): string {
  return JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: '测试', ...data } })
}

export function entry(id: number, keys: string[], content: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    keys,
    secondary_keys: [],
    content,
    constant: false,
    selective: false,
    insertion_order: id * 10,
    enabled: true,
    position: 'after_char',
    case_sensitive: false,
    name: `entry-${id}`,
    priority: 10,
    extensions: {},
    ...extra,
  }
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}
