import { resolve } from 'node:path'
import { resolvePortablePath } from '../util/path.ts'

/** Facts about the assembly being rendered, extracted by the host adapter. */
export interface ScopeInfo {
  workspace?: string
  sessionId?: string
  /** undefined = unknown (treated as not-a-subagent). */
  isSubagent?: boolean
}

export interface ScopeRules {
  scopeMode: 'global' | 'scoped'
  workspacePrefixes: string[]
  workspaceRegex?: string | undefined
  sessionPrefixes: string[]
  excludeWorkspaces: string[]
  excludeSessions: string[]
  skipSubagents: boolean
}

export interface ScopeRouter {
  allows(info: ScopeInfo): boolean
}

/** Normalise for prefix comparison: forward slashes, no trailing slash, case-folded on Windows. */
function normDir(p: string, win: boolean): string {
  let s = p.replace(/\\/g, '/').replace(/\/+$/, '')
  if (win) s = s.toLowerCase()
  return s
}

function underDir(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir + '/')
}

/**
 * Scope routing order: subagent skip -> global pass -> exclude wins -> any include hits.
 * In scoped mode, missing workspace/session facts mean "no match".
 */
export function createScopeRouter(rules: ScopeRules, platform: NodeJS.Platform = process.platform): ScopeRouter {
  const win = platform === 'win32'
  const dir = (p: string) => normDir(resolvePortablePath(p), win)
  const incWs = rules.workspacePrefixes.map(dir)
  const excWs = rules.excludeWorkspaces.map(dir)
  const wsRegex = rules.workspaceRegex ? new RegExp(rules.workspaceRegex) : undefined

  return {
    allows(info) {
      if (rules.skipSubagents && info.isSubagent === true) return false
      if (rules.scopeMode === 'global') return true

      const ws = info.workspace ? normDir(resolve(info.workspace), win) : undefined
      const sid = info.sessionId

      if (ws && excWs.some((d) => underDir(ws, d))) return false
      if (sid && rules.excludeSessions.some((p) => sid.startsWith(p))) return false

      if (ws && incWs.some((d) => underDir(ws, d))) return true
      if (ws && wsRegex?.test(info.workspace ?? '')) return true
      if (sid && rules.sessionPrefixes.some((p) => sid.startsWith(p))) return true
      return false
    },
  }
}
