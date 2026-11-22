/** Minimal logger contract; the host adapter wires it to ctx.logger or console. */
export interface Logger {
  debug(message: string): void
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

const PREFIX = '[chara-v2]'

export function consoleLogger(debugEnabled = false): Logger {
  return {
    debug: (m) => { if (debugEnabled) console.debug(PREFIX, m) },
    info: (m) => console.info(PREFIX, m),
    warn: (m) => console.warn(PREFIX, m),
    error: (m) => console.error(PREFIX, m),
  }
}

export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}
