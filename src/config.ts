import Schema from 'schemastery'
import { DEFAULT_MEMORY_BRIDGE } from './prompt/tail.ts'

/** Plugin configuration schema. Defaults here are the single source of truth. */
export interface CharaV2Config {
  cardPath: string
  extraLorebooks: string[]
  charNameOverride?: string | undefined
  userName: string
  normalizeCjkSpacing: boolean
  includeImpression: boolean
  statCheckIntervalMs: number

  scopeMode: 'global' | 'scoped'
  workspacePrefixes: string[]
  workspaceRegex?: string | undefined
  sessionPrefixes: string[]
  excludeWorkspaces: string[]
  excludeSessions: string[]
  skipSubagents: boolean

  stripHarnessIdentity: boolean
  stripSections: string[]
  coreOrder: number
  memoryBridgeOrder: number
  lorebookOrder: number
  envContextOrder: number
  guardrailsOrder: number
  dynamicChannel: 'section' | 'context'

  enableDynamicLorebook: boolean
  maxScanDepth: number
  tokenBudgetOverride?: number | undefined
  recursiveScanning: boolean
  maxRecursionDepth: number
  tokenEstimator: { cjk: number; other: number }

  styleAnchor: string
  guardrailsDisableIfEmpty: boolean
  enableMemoryBridge: boolean
  memoryBridgePrompt: string

  enableEnvContext: boolean
  timezone: string
  weatherFilePath?: string | undefined

  debug: boolean
}

const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const strings = () => Schema.array(Schema.string()).default([])
const order = (n: number) => Schema.number().default(n)

export const Config: Schema<Partial<CharaV2Config>, CharaV2Config> = Schema.object({
  cardPath: Schema.string().default('').description('角色卡 JSON / PNG 路径，支持 ~ 与 ${DSH_HOME}；留空时保持待机不注入'),
  extraLorebooks: strings().description('附加 Lorebook JSON 路径列表'),
  charNameOverride: Schema.string().description('覆盖 {{char}}，默认读取卡片 name'),
  userName: Schema.string().default('你').description('替换 {{user}} 的称呼'),
  normalizeCjkSpacing: Schema.boolean().default(false),
  includeImpression: Schema.boolean().default(true),
  statCheckIntervalMs: Schema.natural().default(0),

  scopeMode: Schema.union(['global', 'scoped'] as const).default('global'),
  workspacePrefixes: strings(),
  workspaceRegex: Schema.string(),
  sessionPrefixes: strings(),
  excludeWorkspaces: strings(),
  excludeSessions: strings(),
  skipSubagents: Schema.boolean().default(true),

  stripHarnessIdentity: Schema.boolean().default(false),
  stripSections: strings().description('命中作用域时在 system-prompt/assemble 剥离的额外段落名'),
  coreOrder: order(10),
  memoryBridgeOrder: order(5100),
  lorebookOrder: order(10250),
  envContextOrder: order(10260),
  guardrailsOrder: order(10300),
  dynamicChannel: Schema.union(['section', 'context'] as const).default('section'),

  enableDynamicLorebook: Schema.boolean().default(true),
  maxScanDepth: Schema.natural().max(1000).default(50),
  tokenBudgetOverride: Schema.natural(),
  recursiveScanning: Schema.boolean().default(false),
  maxRecursionDepth: Schema.natural().max(10).default(2),
  tokenEstimator: Schema.object({
    cjk: Schema.number().min(0).default(0.75),
    other: Schema.number().min(0).default(0.35),
  }).default({ cjk: 0.75, other: 0.35 }),

  styleAnchor: Schema.string().default(''),
  guardrailsDisableIfEmpty: Schema.boolean().default(true),
  enableMemoryBridge: Schema.boolean().default(true),
  memoryBridgePrompt: Schema.string().default(DEFAULT_MEMORY_BRIDGE),

  enableEnvContext: Schema.boolean().default(false),
  timezone: Schema.string().default(localTimeZone()),
  weatherFilePath: Schema.string(),

  debug: Schema.boolean().default(false),
}) as unknown as Schema<Partial<CharaV2Config>, CharaV2Config>

/** Validate + fill defaults; throws a readable error on invalid input. */
export function resolveConfig(input: unknown): CharaV2Config {
  const cfg = Config((input ?? {}) as Partial<CharaV2Config>)
  if (cfg.workspaceRegex) {
    try {
      new RegExp(cfg.workspaceRegex)
    } catch (err) {
      throw new Error(`chara-v2: invalid workspaceRegex: ${(err as Error).message}`)
    }
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: cfg.timezone })
  } catch {
    throw new Error(`chara-v2: invalid timezone "${cfg.timezone}"`)
  }
  return cfg
}
