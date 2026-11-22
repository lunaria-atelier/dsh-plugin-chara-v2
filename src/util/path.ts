import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'

export interface PathEnv {
  env?: Record<string, string | undefined>
  cwd?: string
  home?: string
}

/**
 * Resolve a portable path from config:
 *  - `~` / `~/...` expands to the user home directory;
 *  - `${DSH_HOME}` / `$DSH_HOME` expands to the DSH_HOME env var;
 *  - relative paths resolve against $DSH_HOME, falling back to cwd.
 */
export function resolvePortablePath(input: string, opts: PathEnv = {}): string {
  const env = opts.env ?? process.env
  const cwd = opts.cwd ?? process.cwd()
  const home = opts.home ?? homedir()
  const dshHome = env.DSH_HOME

  let p = input.trim()
  p = p.replace(/\$\{DSH_HOME\}|\$DSH_HOME(?![A-Za-z0-9_])/g, () => {
    if (!dshHome) throw new Error(`path "${input}" references DSH_HOME but the environment variable is not set`)
    return dshHome
  })
  if (p === '~') p = home
  else if (p.startsWith('~/') || p.startsWith('~\\')) p = home + p.slice(1)

  if (isAbsolute(p)) return resolve(p)
  return resolve(dshHome ? resolve(cwd, dshHome) : cwd, p)
}
