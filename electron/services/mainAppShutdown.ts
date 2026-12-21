import type { App } from 'electron'
import type { DurableMainHost } from '../session/durableMainHost'
import type { UnifiedDatabase } from './unifiedDb'

/**
 * Bounded `before-quit` teardown for Electron Main: closes `DurableMainHost` before
 * `UnifiedDatabase` inside a 2s timeout so Playwright `app.close()` never hangs.
 */
export function registerUnifiedShutdown(
  app: App,
  getDurableHost: () => DurableMainHost | null,
  getUnifiedDb: () => UnifiedDatabase | null,
  onQuit: () => void,
  onAfterDbClose?: () => void
): void {
  let closed = false
  let closing: Promise<void> | null = null
  app.on('before-quit', (event) => {
    const durable = getDurableHost()
    const db = getUnifiedDb()
    // Defer lock release to `quit` if DB isn't open yet (startup open may still be in flight).
    if ((!db && !durable) || closed) return
    event.preventDefault()
    let dbClosed = false
    closing ??= Promise.race([
      (async () => {
        await durable?.close().catch(() => undefined)
        await db?.close().catch(() => undefined)
        dbClosed = true
      })(),
      new Promise<void>((resolve) => setTimeout(resolve, 2000)),
    ]).finally(() => {
      closed = true
      if (dbClosed) onAfterDbClose?.()
      setImmediate(() => app.quit())
    })
  })
  app.on('quit', () => {
    onQuit()
    onAfterDbClose?.()
  })
}
