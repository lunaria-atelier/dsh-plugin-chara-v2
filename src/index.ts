/**
 * dsh-plugin-chara-v2 — Headless, zero-dependency Character Card V2/V3 & Lorebook
 * plugin for DeepSeek Harness (DSH).
 *
 * Runtime imports are restricted to `node:*` only (no `@deepseek-ai/*` runtime imports).
 * Host integration highlights:
 *  - `inject = ['systemPrompt']` (Cordis array form; optional services use `ctx.get()` / `ctx.inject()`);
 *  - `section.text` and `context.text` are strictly synchronous;
 *  - `agent/inbox/claimed` captures the current user message before `step()` commits it;
 *  - `system-prompt/assemble` waterfall supports scope-aware section stripping and
 *    host-persona conflict warnings.
 */
import { extractPngCardJson } from './card/png.ts'
import { Config, type CharaV2Config, resolveConfig } from './config.ts'
import { CharaEngine, type Diagnostics, formatDiagnostics, pickGreeting } from './engine.ts'
import {
  type DialogueMessage,
  extractDialogueHistory,
  mergePendingUserMessages,
  type PendingUserEntry,
} from './host/history.ts'
import type { ScopeInfo } from './host/scope.ts'
import { consoleLogger, type Logger } from './util/log.ts'

export { Config, CharaEngine, formatDiagnostics, pickGreeting, extractPngCardJson }
export type { CharaV2Config, Diagnostics }

export const name = 'dsh-plugin-chara-v2'

/** Hard dependency only; optional services (workingDirectory, sessions) use ctx.get(). */
export const inject = ['systemPrompt']

export const SECTION = {
  core: 'chara-v2:core',
  memoryBridge: 'chara-v2:memory-bridge',
  lorebook: 'chara-v2:lorebook-dynamic',
  env: 'chara-v2:env-context',
  guardrails: 'chara-v2:guardrails',
} as const

const HARNESS_IDENTITY_SECTION = 'harness:identity'
const HOST_PERSONA_SECTIONS = ['deployment:persona-prefix', 'deployment:persona-suffix'] as const

type Obj = Record<string, any>

export interface SectionSpec {
  name: string
  order: number
  interpolate: false
  text: (assembly?: unknown) => string
}

export interface ContextSpec extends SectionSpec {
  required?: boolean
}

export interface AssembledSection {
  name: string
  text: string
  interpolate?: boolean
}

export interface PromptPresentation {
  sections: AssembledSection[]
  contexts?: AssembledSection[]
  variables?: Record<string, string | undefined>
}

export interface CommandResult {
  readonly kind: 'success' | 'error'
  readonly text?: string
}

export interface CommandRegistration {
  readonly name: string
  readonly description: string
  readonly input?: { readonly hint: string; readonly attachments?: boolean }
  readonly handler: (invocation: { readonly rawInput?: string }) => CommandResult | Promise<CommandResult>
}

export interface CommandRegistry {
  register(definition: CommandRegistration): unknown
}

/** The subset of the Cordis context this plugin touches. */
export interface HostContext {
  systemPrompt: {
    section(spec: SectionSpec): unknown
    context?(spec: ContextSpec): unknown
  }
  get?(service: string): unknown
  on?(event: string, listener: (...args: any[]) => any): unknown
  inject?(deps: string[], callback: (ctx: any) => any): unknown
  commands?: CommandRegistry
  sessions?: unknown
  logger?: unknown
}

/** Translates host objects into plugin-neutral facts. Replaceable in tests. */
export interface HostBridge {
  scope(assembly: unknown): ScopeInfo
  events(assembly: unknown): readonly unknown[] | undefined
  pending?(assembly: unknown): readonly PendingUserEntry[]
}

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null

function readSessionEvents(session: unknown): readonly unknown[] | undefined {
  if (!isObj(session)) return undefined
  // Prefer surviving surface nodes + eventAt so compacted history is excluded while preserving event.time.
  if (isObj(session.surface) && Array.isArray(session.surface.nodes) && typeof session.eventAt === 'function') {
    const out: unknown[] = []
    for (const seq of session.surface.nodes) {
      const ev = session.eventAt(seq)
      if (ev !== undefined) out.push(ev)
    }
    return out
  }
  if (typeof session.snapshotEvents === 'function') return session.snapshotEvents() as readonly unknown[]
  if (typeof session.deriveMessages === 'function') return session.deriveMessages() as readonly unknown[]
  if (Array.isArray(session.events)) return session.events as readonly unknown[]
  return undefined
}

function getService(ctx: HostContext, key: string): Obj | undefined {
  const svc = typeof ctx.get === 'function' ? ctx.get(key) : (ctx as Obj)[key]
  return isObj(svc) ? svc : undefined
}

/** Extracts scope, session events, and pending inbox messages from a DSH host context. */
export function defaultHostBridge(
  ctx: HostContext,
  pendingOf?: (agent: unknown) => readonly PendingUserEntry[],
): HostBridge {
  const agentOf = (a: unknown): Obj | undefined => (isObj(a) && isObj(a.agent) ? a.agent : undefined)
  const sessionIdOf = (a: unknown): string | undefined => {
    const agent = agentOf(a)
    const v = agent?.id ?? agent?.sessionId ?? agent?.session?.id ?? (isObj(a) ? a.sessionId : undefined)
    return typeof v === 'string' && v ? v : undefined
  }
  return {
    scope(a) {
      const agent = agentOf(a)
      const session = isObj(agent?.session) ? agent.session : undefined
      const header = isObj(session?.header) ? session.header : undefined
      const wd = getService(ctx, 'workingDirectory')
      const wdPath = session && typeof wd?.get === 'function' ? wd.get(session) : undefined
      const ws = wdPath ?? header?.cwd ?? agent?.cwd ?? agent?.workspace ?? (isObj(a) ? a.cwd : undefined)

      const info: ScopeInfo = {}
      if (typeof ws === 'string' && ws) info.workspace = ws
      const sid = sessionIdOf(a)
      if (sid) info.sessionId = sid

      // Authoritative subagent classification is header.origin === 'subagent' / delegationDepth > 0.
      // Presence of parentSession alone is NOT a subagent (ordinary forks may also carry it).
      const depth = typeof header?.delegationDepth === 'number'
        ? header.delegationDepth
        : typeof agent?.options?.subagentDepth === 'number'
          ? agent.options.subagentDepth
          : 0
      if (header?.origin === 'subagent' || depth > 0) info.isSubagent = true
      else if (header !== undefined) info.isSubagent = false
      else if (typeof agent?.isSubagent === 'boolean') info.isSubagent = agent.isSubagent
      return info
    },
    events(a) {
      const agent = agentOf(a)
      const fromSession = readSessionEvents(agent?.session)
      if (fromSession !== undefined) return fromSession
      const direct = agent?.history ?? agent?.messages
      if (Array.isArray(direct)) return direct
      const sessions = getService(ctx, 'sessions')
      const sid = sessionIdOf(a)
      if (!sessions || !sid || typeof sessions.get !== 'function') return undefined
      return readSessionEvents(sessions.get(sid))
    },
    pending(a) {
      const agent = agentOf(a)
      return agent && pendingOf ? pendingOf(agent) : []
    },
  }
}

function hostLogger(ctx: HostContext, debug: boolean): Logger {
  const l = typeof ctx.logger === 'function' ? (ctx.logger as (n: string) => unknown)(name) : ctx.logger
  if (isObj(l) && typeof l.warn === 'function' && typeof l.info === 'function') {
    return {
      debug: (m) => { if (debug) (l.debug ?? l.info).call(l, m) },
      info: (m) => l.info(m),
      warn: (m) => l.warn(m),
      error: (m) => (l.error ?? l.warn).call(l, m),
    }
  }
  return consoleLogger(debug)
}

function wrapTransient(text: string): string {
  return text ? `<chara_transient_context>\n${text}\n</chara_transient_context>` : ''
}

function handleGreetingCommand(engine: CharaEngine, rawInput: string): CommandResult {
  const list = engine.greetings()
  if (list.length === 0) {
    return { kind: 'error', text: 'No greetings available (card not loaded or has no greetings).' }
  }
  const arg = rawInput.trim()
  const lower = arg.toLowerCase()
  if (lower === 'list') {
    const lines = list.map((g, i) => {
      const flat = g.replace(/\s+/g, ' ').trim()
      return `${i}: ${flat.length > 48 ? `${flat.slice(0, 48)}…` : flat}`
    })
    return { kind: 'success', text: lines.join('\n') }
  }
  if (arg === '' || lower === 'random') {
    return { kind: 'success', text: engine.pickGreeting('random') ?? list[0]! }
  }
  if (/^\d+$/.test(arg)) {
    const n = Number(arg)
    const picked = engine.pickGreeting(n)
    if (picked !== undefined) return { kind: 'success', text: picked }
    return { kind: 'error', text: `Greeting index ${n} out of range (0..${list.length - 1}).` }
  }
  return { kind: 'error', text: 'Usage: /chara-greeting [index | random | list]' }
}

function mountOptionalCommands(ctx: HostContext, engine: CharaEngine, logger: Logger): void {
  const register = (cmdCtx: HostContext) => {
    const commands = isObj(cmdCtx.commands) ? (cmdCtx.commands as CommandRegistry) : undefined
    if (!commands || typeof commands.register !== 'function') return
    try {
      commands.register({
        name: 'chara-status',
        description: 'Show character card status, core hash, and last lorebook scan',
        handler: () => ({ kind: 'success', text: formatDiagnostics(engine.diagnostics()) }),
      })
      commands.register({
        name: 'chara-greeting',
        description: 'Preview a greeting from the active character card',
        input: { hint: '[index | random | list]' },
        handler: (inv) => handleGreetingCommand(engine, inv?.rawInput ?? ''),
      })
    } catch (err) {
      logger.warn(`optional slash commands skipped: ${(err as Error).message}`)
    }
  }
  if (typeof ctx.inject === 'function') ctx.inject(['commands'], register)
  else register(ctx)
}

export interface ApplyOptions {
  bridge?: HostBridge
  logger?: Logger
  now?: () => Date
}

interface ClaimedBuffer {
  turn: number
  entries: PendingUserEntry[]
}

export function apply(ctx: HostContext, rawConfig: unknown, opts: ApplyOptions = {}): CharaEngine {
  const cfg = resolveConfig(rawConfig)
  const logger = opts.logger ?? hostLogger(ctx, cfg.debug)
  const now = opts.now ?? (() => new Date())
  const engine = new CharaEngine(cfg, { logger, now })

  // ReactLoopAgent claims inbox messages and emits `agent/inbox/claimed` synchronously
  // right before `systemPrompt.assemble()`, before `step()` commits them as `user/message`.
  const claimed = new WeakMap<object, ClaimedBuffer>()
  if (typeof ctx.on === 'function') {
    ctx.on('agent/inbox/claimed', (payload: unknown) => {
      if (!isObj(payload) || !isObj(payload.agent) || !isObj(payload.message)) return
      const turn = typeof payload.turn === 'number' ? payload.turn : -1
      const entry: PendingUserEntry = { message: payload.message, time: now().getTime() }
      const cur = claimed.get(payload.agent)
      if (!cur || cur.turn !== turn) claimed.set(payload.agent, { turn, entries: [entry] })
      else cur.entries.push(entry)
    })
    ctx.on('agent/disposed', (payload: unknown) => {
      if (isObj(payload) && isObj(payload.agent)) claimed.delete(payload.agent)
    })
  }

  const bridge = opts.bridge ?? defaultHostBridge(ctx, (agent) =>
    (isObj(agent) ? claimed.get(agent)?.entries : undefined) ?? [])

  engine.card() // cold-start load; failures degrade silently to empty output

  const allowed = (a: unknown) => engine.scope.allows(bridge.scope(a))

  const history = (a: unknown): DialogueMessage[] => {
    const limit = engine.scanDepth()
    try {
      const committed = extractDialogueHistory(bridge.events(a) ?? [], limit)
      const pending = bridge.pending ? bridge.pending(a) : []
      return mergePendingUserMessages(committed, pending, limit)
    } catch (err) {
      logger.debug(`history unavailable: ${(err as Error).message}`)
      return []
    }
  }

  const registerSection = (sectionName: string, order: number, render: (a: unknown) => string) =>
    ctx.systemPrompt.section({
      name: sectionName,
      order,
      interpolate: false,
      text: (a) => (allowed(a) ? render(a) : ''),
    })

  const useContextChannel = cfg.dynamicChannel === 'context' && typeof ctx.systemPrompt.context === 'function'
  if (cfg.dynamicChannel === 'context' && !useContextChannel) {
    logger.warn('dynamicChannel "context" requested, but host systemPrompt.context() is unavailable; falling back to "section"')
  }

  const registerDynamic = (sectionName: string, order: number, render: (a: unknown) => string) => {
    if (useContextChannel) {
      ctx.systemPrompt.context!({
        name: sectionName,
        order,
        interpolate: false,
        required: true,
        text: (a) => (allowed(a) ? wrapTransient(render(a)) : ''),
      })
    } else {
      registerSection(sectionName, order, render)
    }
  }

  // Config changes trigger a Cordis plugin reload, so disabled sections are simply not registered.
  registerSection(SECTION.core, cfg.coreOrder, () => engine.core())
  if (cfg.enableMemoryBridge) registerSection(SECTION.memoryBridge, cfg.memoryBridgeOrder, () => engine.memoryBridge())
  if (cfg.enableDynamicLorebook) registerDynamic(SECTION.lorebook, cfg.lorebookOrder, (a) => engine.dynamicLorebook(history(a)))
  if (cfg.enableEnvContext) registerDynamic(SECTION.env, cfg.envContextOrder, (a) => engine.envContext(history(a)))
  registerSection(SECTION.guardrails, cfg.guardrailsOrder, () => engine.guardrails())

  // Strip configured host sections within scope and warn once on lingering host persona.
  const stripSet = new Set<string>(cfg.stripSections)
  if (cfg.stripHarnessIdentity) stripSet.add(HARNESS_IDENTITY_SECTION)
  const warnedConflicts = new Set<string>()

  if (typeof ctx.on === 'function') {
    ctx.on('system-prompt/assemble', async (
      _assembly: PromptPresentation,
      context: unknown,
      next: () => Promise<PromptPresentation>,
    ): Promise<PromptPresentation> => {
      const result = await next()
      if (!allowed(context) || !engine.card()) return result
      if (stripSet.size > 0) {
        result.sections = result.sections.filter((s) => !stripSet.has(s.name))
      }
      for (const s of result.sections) {
        if (
          (HOST_PERSONA_SECTIONS as readonly string[]).includes(s.name)
          && s.text.trim().length > 0
          && !warnedConflicts.has(s.name)
        ) {
          warnedConflicts.add(s.name)
          logger.warn(
            `detected non-empty host section "${s.name}" alongside chara-v2; `
            + 'clear personaPrefix/personaSuffix in cordis.patch.yml or add it to stripSections',
          )
        }
      }
      return result
    })
  }

  mountOptionalCommands(ctx, engine, logger)

  const d = engine.diagnostics()
  logger.info(
    d.name
      ? `ready: ${d.name} v${d.version || '?'} core#${d.coreHash} (~${d.coreTokens} tokens)`
      : d.cardPath
        ? `waiting for card: ${d.cardPath}`
        : 'standby: set "cardPath" in plugin settings or cordis.patch.yml',
  )
  return engine
}
