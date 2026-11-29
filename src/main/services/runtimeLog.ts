import { join } from 'node:path'
import { appendRollingLog } from './cacheFiles'

let logPath: string | undefined
let pending = Promise.resolve()
let queued = 0

export function initRuntimeLog(userData: string): void {
  logPath = join(userData, 'logs', 'assetdock.log')
  process.on('uncaughtExceptionMonitor', (error) => {
    runtimeLog('uncaught-exception', { code: errorCode(error), message: errorMessage(error) })
  })
  process.on('unhandledRejection', (reason) => {
    runtimeLog('unhandled-rejection', { code: errorCode(reason), message: errorMessage(reason) })
  })
}

export function runtimeLog(event: string, details: Record<string, string | number | boolean> = {}): void {
  const path = logPath
  if (!path) return
  if (queued >= 256) {
    if (!/error|finish|start|gone|fatal/i.test(event)) return
    queued = 255
  }
  const line = `${JSON.stringify({ time: new Date().toISOString(), pid: process.pid, event, ...details })}\n`
  queued++
  pending = pending.then(() => appendRollingLog(path, line)).catch(() => undefined).finally(() => { queued-- })
}

export function drainRuntimeLog(): Promise<void> {
  return pending
}

export function errorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : 'UNKNOWN'
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/\s+/g, ' ').slice(0, 240)
}
