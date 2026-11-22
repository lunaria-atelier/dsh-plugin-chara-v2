import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import { LazyFile, type LoaderFs } from './card/lazy-file.ts'
import { mergeLoreEntries, normalizeCard, normalizeExternalLorebook } from './card/normalize.ts'
import { extractPngCardJson, isPngBytes } from './card/png.ts'
import type { CardData, LoreEntry } from './card/types.ts'
import type { CharaV2Config } from './config.ts'
import { type DialogueMessage, scanBuffer } from './host/history.ts'
import { createScopeRouter, type ScopeRouter } from './host/scope.ts'
import { type CompiledEntry, compileEntry } from './lorebook/match.ts'
import { activateEntries, applyBudget, renderEntries } from './lorebook/select.ts'
import { estimateTokens } from './lorebook/tokens.ts'
import { resolveMacros } from './macro.ts'
import { composeCore } from './prompt/core.ts'
import { composeEnvContext } from './prompt/env.ts'
import { composeGuardrails, composeMemoryBridge } from './prompt/tail.ts'
import { parseWeatherBytes } from './prompt/weather.ts'
import type { Logger } from './util/log.ts'
import { resolvePortablePath } from './util/path.ts'
import { normalizeText } from './util/text.ts'

export interface CompiledCard {
  name: string
  version: string
  core: string
  coreHash: string
  guardrails: string
  dynamic: CompiledEntry[]
  scanDepth: number | undefined
  tokenBudget: number | undefined
  recursive: boolean
  greetings: string[]
  invalidKeys: string[]
}

export const shortHash = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12)

/** Macro-resolve every model-visible text field of the card. */
function resolveCard(card: CardData, cfg: CharaV2Config, logger: Logger): CardData {
  const values = { char: cfg.charNameOverride?.trim() || card.name, user: cfg.userName.trim() || '你' }
  const unknown = new Set<string>()
  const r = (s: string) => resolveMacros(s, values, { normalizeCjkSpacing: cfg.normalizeCjkSpacing, onUnknown: (m) => unknown.add(m) })
  const out: CardData = {
    ...card,
    description: r(card.description),
    personality: r(card.personality),
    scenario: r(card.scenario),
    firstMes: r(card.firstMes),
    mesExample: r(card.mesExample),
    systemPrompt: r(card.systemPrompt),
    postHistoryInstructions: r(card.postHistoryInstructions),
    alternateGreetings: card.alternateGreetings.map(r),
    impression: r(card.impression),
    book: { ...card.book, entries: card.book.entries.map((e) => ({ ...e, content: r(e.content) })) },
  }
  if (unknown.size) logger.debug(`unsupported macros kept verbatim: ${[...unknown].join(', ')}`)
  return out
}

function compileNormalizedCard(base: CardData, cfg: CharaV2Config, logger: Logger): CompiledCard {
  const card = resolveCard(base, cfg, logger)
  const core = composeCore(card, { includeImpression: cfg.includeImpression })
  const dynamic = card.book.entries.filter((e) => e.enabled && !e.constant).map(compileEntry)
  return {
    name: card.name,
    version: card.characterVersion,
    core,
    coreHash: shortHash(core),
    guardrails: composeGuardrails(card.postHistoryInstructions, cfg.styleAnchor),
    dynamic,
    scanDepth: card.book.scanDepth,
    tokenBudget: card.book.tokenBudget,
    recursive: card.book.recursiveScanning,
    greetings: [card.firstMes, ...card.alternateGreetings].filter(Boolean),
    invalidKeys: dynamic.flatMap((c) => c.invalidKeys),
  }
}

export function compileCard(
  raw: unknown,
  cfg: CharaV2Config,
  logger: Logger,
  extraEntries?: readonly (readonly LoreEntry[])[],
): CompiledCard {
  const base = normalizeCard(raw)
  const merged = extraEntries && extraEntries.length > 0
    ? { ...base, book: { ...base.book, entries: mergeLoreEntries(base.book.entries, extraEntries) } }
    : base
  return compileNormalizedCard(merged, cfg, logger)
}

export function parseCardBytes(path: string, bytes: Buffer): unknown {
  if (extname(path).toLowerCase() === '.png' || isPngBytes(bytes)) return extractPngCardJson(bytes)
  return JSON.parse(normalizeText(bytes.toString('utf8')))
}

/** Pure greeting selector for headless / IM Gateway callers. */
export function pickGreeting(
  greetings: readonly string[],
  selector: number | 'random' = 'random',
  rng: () => number = Math.random,
): string | undefined {
  if (greetings.length === 0) return undefined
  if (selector === 'random') {
    const r = Math.min(0.999999999, Math.max(0, rng()))
    return greetings[Math.floor(r * greetings.length)]
  }
  if (!Number.isInteger(selector) || selector < 0 || selector >= greetings.length) return undefined
  return greetings[selector]
}

export interface EngineDeps {
  logger: Logger
  fs?: LoaderFs
  now?: () => Date
  platform?: NodeJS.Platform
}

export interface FileDiagnostics {
  path: string
  loaded: { mtimeMs: number; size: number } | undefined
  lastError: string | undefined
}

export interface ExtraLorebookDiagnostics extends FileDiagnostics {
  entries: number
}

export interface WeatherDiagnostics extends FileDiagnostics {
  value: string | undefined
}

export interface Diagnostics {
  cardPath: string
  loaded: { mtimeMs: number; size: number } | undefined
  lastError: string | undefined
  name?: string
  version?: string
  coreHash?: string
  coreTokens?: number
  memoryBridgeTokens?: number
  guardrailsTokens?: number
  dynamicCount?: number
  greetingsCount?: number
  invalidKeys?: string[]
  extraLorebooks: ExtraLorebookDiagnostics[]
  weather?: WeatherDiagnostics
  lastScan?: { messages: number; hits: Array<{ id: number; name: string }>; dropped: number[]; tokens: number }
}

/** Concise human-readable status report for logs or /chara-status. */
export function formatDiagnostics(d: Diagnostics): string {
  if (!d.cardPath) {
    return '[chara-v2] not configured: set "cardPath" in plugin settings or cordis.patch.yml'
  }
  if (!d.name) {
    return `[chara-v2] card unavailable: ${d.cardPath}${d.lastError ? ` (${d.lastError})` : ''}`
  }
  const lines = [
    `[chara-v2] ${d.name}${d.version ? ` v${d.version}` : ''} (core#${d.coreHash ?? '?'})`,
    `card: ${d.cardPath}${d.loaded ? ` (mtime ${new Date(d.loaded.mtimeMs).toISOString()}, ${d.loaded.size} B)` : ''}`,
    `tokens: core ~${d.coreTokens ?? 0} | guardrails ~${d.guardrailsTokens ?? 0} | memory-bridge ~${d.memoryBridgeTokens ?? 0} | dynamic: ${d.dynamicCount ?? 0} | greetings: ${d.greetingsCount ?? 0}`,
  ]
  if (d.extraLorebooks.length > 0) {
    const summary = d.extraLorebooks
      .map((e) => `${e.path} (${e.loaded ? `${e.entries} entries` : `err: ${e.lastError ?? 'unloaded'}`})`)
      .join('; ')
    lines.push(`extraLorebooks: ${summary}`)
  }
  if (d.weather) {
    lines.push(`weather: ${d.weather.value ?? '(none)'}${d.weather.lastError ? ` [err: ${d.weather.lastError}]` : ''}`)
  }
  if (d.lastScan) {
    const hits = d.lastScan.hits.length
      ? d.lastScan.hits.map((h) => `${h.id}:${h.name || '?'}`).join(', ')
      : 'none'
    const dropped = d.lastScan.dropped.length ? `, dropped [${d.lastScan.dropped.join(',')}]` : ''
    lines.push(`last scan: ${d.lastScan.messages} msgs -> [${hits}] (~${d.lastScan.tokens} tokens${dropped})`)
  }
  if (d.invalidKeys?.length) lines.push(`invalid regex keys: ${d.invalidKeys.join(', ')}`)
  if (d.lastError) lines.push(`last error: ${d.lastError}`)
  return lines.join('\n')
}

const sigOf = (m: { mtimeMs: number; size: number } | undefined): string => (m ? `${m.mtimeMs}:${m.size}` : '-')

/**
 * Host-independent core. Every public method is safe to call on each
 * assembly; all return '' when the card is unavailable (cold-start degrade).
 */
export class CharaEngine {
  readonly cfg: CharaV2Config
  readonly scope: ScopeRouter
  private readonly file: LazyFile<CardData> | undefined
  private readonly extraFiles: LazyFile<LoreEntry[]>[]
  private readonly extraCounts: number[]
  private readonly weatherFile: LazyFile<string> | undefined
  private readonly deps: EngineDeps
  private compiledCache: { sig: string; value: CompiledCard } | undefined
  private lastScan: Diagnostics['lastScan']
  private lastHitSig = ''

  constructor(cfg: CharaV2Config, deps: EngineDeps) {
    this.cfg = cfg
    this.deps = deps
    this.scope = createScopeRouter(cfg, deps.platform)
    const fsOpt = deps.fs ? { fs: deps.fs } : {}
    const rawCard = cfg.cardPath.trim()
    if (rawCard) {
      const path = resolvePortablePath(rawCard)
      this.file = new LazyFile({
        path,
        label: 'card',
        logger: deps.logger,
        statIntervalMs: cfg.statCheckIntervalMs,
        ...fsOpt,
        compile: (bytes) => normalizeCard(parseCardBytes(path, bytes)),
      })
    }
    this.extraFiles = cfg.extraLorebooks
      .map((p) => p.trim())
      .filter(Boolean)
      .map((rawPath) => {
        const ep = resolvePortablePath(rawPath)
        return new LazyFile({
          path: ep,
          label: 'lorebook',
          coldFailLevel: 'warn',
          logger: deps.logger,
          statIntervalMs: cfg.statCheckIntervalMs,
          ...fsOpt,
          compile: (bytes) => normalizeExternalLorebook(JSON.parse(normalizeText(bytes.toString('utf8')))),
        })
      })
    this.extraCounts = this.extraFiles.map(() => 0)
    const rawWeather = cfg.weatherFilePath?.trim()
    if (rawWeather) {
      const wp = resolvePortablePath(rawWeather)
      this.weatherFile = new LazyFile({
        path: wp,
        label: 'weather',
        coldFailLevel: 'debug',
        logger: deps.logger,
        statIntervalMs: cfg.statCheckIntervalMs,
        ...fsOpt,
        compile: parseWeatherBytes,
      })
    }
  }

  card(): CompiledCard | undefined {
    if (!this.file) return undefined
    const base = this.file.get()
    if (!base) return undefined
    let sig = sigOf(this.file.loaded)
    const extraLists: LoreEntry[][] = []
    for (let i = 0; i < this.extraFiles.length; i++) {
      const f = this.extraFiles[i]!
      const entries = f.get()
      this.extraCounts[i] = entries?.length ?? 0
      if (entries && entries.length > 0) extraLists.push(entries)
      sig += `|${sigOf(f.loaded)}`
    }
    if (this.compiledCache && this.compiledCache.sig === sig) return this.compiledCache.value
    const merged: CardData = extraLists.length > 0
      ? { ...base, book: { ...base.book, entries: mergeLoreEntries(base.book.entries, extraLists) } }
      : base
    const value = compileNormalizedCard(merged, this.cfg, this.deps.logger)
    this.compiledCache = { sig, value }
    return value
  }

  core(): string {
    return this.card()?.core ?? ''
  }

  memoryBridge(): string {
    return this.card() ? composeMemoryBridge(this.cfg.enableMemoryBridge, this.cfg.memoryBridgePrompt) : ''
  }

  guardrails(): string {
    return this.card()?.guardrails ?? ''
  }

  /** Effective number of messages to scan: min(config, card scan_depth ?? 50). */
  scanDepth(): number {
    return Math.min(this.cfg.maxScanDepth, this.card()?.scanDepth ?? 50)
  }

  dynamicLorebook(messages: readonly DialogueMessage[]): string {
    const card = this.card()
    if (!card || !this.cfg.enableDynamicLorebook || card.dynamic.length === 0) return ''
    const window = messages.slice(-this.scanDepth())
    const active = activateEntries(card.dynamic, scanBuffer(window), {
      recursive: this.cfg.recursiveScanning || card.recursive,
      maxRecursionDepth: this.cfg.maxRecursionDepth,
    })
    const budget = this.cfg.tokenBudgetOverride ?? card.tokenBudget ?? 1200
    const { selected, dropped, usedTokens } = applyBudget(active, budget, this.cfg.tokenEstimator)
    this.recordScan(window.length, selected, dropped, usedTokens)
    return renderEntries(selected)
  }

  weather(): string | undefined {
    const w = this.weatherFile?.get()?.trim()
    return w ? w : undefined
  }

  envContext(messages: readonly DialogueMessage[], weather?: string): string {
    if (!this.card() || !this.cfg.enableEnvContext) return ''
    const w = weather !== undefined ? weather : this.weather()
    return composeEnvContext({ now: (this.deps.now ?? (() => new Date()))(), timeZone: this.cfg.timezone, messages, weather: w })
  }

  greetings(): string[] {
    return this.card()?.greetings ?? []
  }

  pickGreeting(selector: number | 'random' = 'random', rng?: () => number): string | undefined {
    return pickGreeting(this.greetings(), selector, rng)
  }

  diagnostics(): Diagnostics {
    const card = this.card()
    if (!card) {
      for (let i = 0; i < this.extraFiles.length; i++) {
        this.extraCounts[i] = this.extraFiles[i]!.get()?.length ?? 0
      }
    }
    const k = this.cfg.tokenEstimator
    const bridgeText = card ? composeMemoryBridge(this.cfg.enableMemoryBridge, this.cfg.memoryBridgePrompt) : ''
    const weatherDiag: WeatherDiagnostics | undefined = this.weatherFile
      ? {
          path: this.weatherFile.path,
          value: this.weather(),
          loaded: this.weatherFile.loaded,
          lastError: this.weatherFile.lastError,
        }
      : undefined
    return {
      cardPath: this.file?.path ?? '',
      loaded: this.file?.loaded,
      lastError: this.file ? this.file.lastError : 'cardPath is not configured',
      ...(card && {
        name: card.name,
        version: card.version,
        coreHash: card.coreHash,
        coreTokens: estimateTokens(card.core, k),
        memoryBridgeTokens: estimateTokens(bridgeText, k),
        guardrailsTokens: estimateTokens(card.guardrails, k),
        dynamicCount: card.dynamic.length,
        greetingsCount: card.greetings.length,
        invalidKeys: card.invalidKeys,
      }),
      extraLorebooks: this.extraFiles.map((f, i) => ({
        path: f.path,
        loaded: f.loaded,
        lastError: f.lastError,
        entries: this.extraCounts[i] ?? 0,
      })),
      ...(weatherDiag ? { weather: weatherDiag } : {}),
      lastScan: this.lastScan,
    }
  }

  private recordScan(messages: number, selected: LoreEntry[], dropped: LoreEntry[], tokens: number): void {
    this.lastScan = {
      messages,
      hits: selected.map((e) => ({ id: e.id, name: e.name })),
      dropped: dropped.map((e) => e.id),
      tokens,
    }
    const sig = selected.map((e) => e.id).join(',')
    if (sig !== this.lastHitSig) {
      this.lastHitSig = sig
      this.deps.logger.debug(`lorebook hits changed -> [${sig}] (${tokens} est. tokens, dropped [${this.lastScan.dropped.join(',')}])`)
    }
  }
}
