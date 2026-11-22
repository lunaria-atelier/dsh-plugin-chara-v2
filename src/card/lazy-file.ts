import { readFileSync, statSync } from 'node:fs'
import type { Logger } from '../util/log.ts'

/** Injectable FS surface so tests can count reads (T05). */
export interface LoaderFs {
  statSync(path: string): { mtimeMs: number; size: number }
  readFileSync(path: string): Buffer
}

export const nodeFs: LoaderFs = {
  statSync: (p) => statSync(p),
  readFileSync: (p) => readFileSync(p),
}

export interface LazyFileOptions<T> {
  path: string
  /** Parse + compile raw bytes into the cached value. Throw to reject. */
  compile: (bytes: Buffer) => T
  logger: Logger
  fs?: LoaderFs
  /** Minimum ms between stat() calls; 0 = stat on every get(). */
  statIntervalMs?: number
  now?: () => number
  /** Human label for log lines, e.g. "card". */
  label?: string
  /** Log level for cold-start failure when no cached value exists yet (default 'error'). */
  coldFailLevel?: 'error' | 'warn' | 'debug'
}

interface Cache<T> {
  mtimeMs: number
  size: number
  value: T
}

/**
 * Lazy, stateless-on-disk file cache:
 *  - no fs.watch; a cheap stat() compares mtimeMs + size on demand;
 *  - unchanged file => zero reads / zero parsing;
 *  - broken or missing file => keep last-known-good value, warn once per signature;
 *  - cold-start failure => get() returns undefined (caller degrades), retries on later calls.
 */
export class LazyFile<T> {
  readonly path: string
  private readonly opts: LazyFileOptions<T>
  private readonly fs: LoaderFs
  private cache: Cache<T> | undefined
  private lastStatAt = Number.NEGATIVE_INFINITY
  private lastFailedSig: string | undefined
  /** Exposed for diagnostics. */
  lastError: string | undefined

  constructor(opts: LazyFileOptions<T>) {
    this.opts = opts
    this.path = opts.path
    this.fs = opts.fs ?? nodeFs
  }

  get loaded(): { mtimeMs: number; size: number } | undefined {
    return this.cache && { mtimeMs: this.cache.mtimeMs, size: this.cache.size }
  }

  get(): T | undefined {
    const interval = this.opts.statIntervalMs ?? 0
    if (interval > 0) {
      const now = (this.opts.now ?? Date.now)()
      if (this.cache && now - this.lastStatAt < interval) return this.cache.value
      this.lastStatAt = now
    }

    let st: { mtimeMs: number; size: number }
    try {
      st = this.fs.statSync(this.path)
    } catch (err) {
      this.fail(`missing`, `cannot stat ${this.path}: ${(err as Error).message}`)
      return this.cache?.value
    }

    if (this.cache && this.cache.mtimeMs === st.mtimeMs && this.cache.size === st.size) {
      return this.cache.value
    }
    const sig = `${st.mtimeMs}:${st.size}`
    if (sig === this.lastFailedSig) return this.cache?.value

    try {
      const value = this.opts.compile(this.fs.readFileSync(this.path))
      const reloaded = this.cache !== undefined
      this.cache = { mtimeMs: st.mtimeMs, size: st.size, value }
      this.lastFailedSig = undefined
      this.lastError = undefined
      this.opts.logger.info(`${this.opts.label ?? 'file'} ${reloaded ? 'reloaded' : 'loaded'}: ${this.path}`)
      return value
    } catch (err) {
      this.fail(sig, `failed to load ${this.path}: ${(err as Error).message}`)
      return this.cache?.value
    }
  }

  private fail(sig: string, message: string): void {
    if (this.lastFailedSig === sig) return
    this.lastFailedSig = sig
    this.lastError = message
    if (this.cache) this.opts.logger.warn(`${message} — keeping last-known-good ${this.opts.label ?? 'file'}`)
    else this.opts.logger[this.opts.coldFailLevel ?? 'error'](`${message} — ${this.opts.label ?? 'file'} unavailable, injecting nothing until fixed`)
  }
}
