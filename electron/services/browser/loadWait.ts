/**
 * loadWait.ts — await a guest WebContents navigation the agent kicked off:
 * resolves on `did-finish-load`, rejects on main-frame `did-fail-load`
 * (errorCode -3 = aborted by a follow-up navigation/redirect — ignored),
 * on timeout, or on tool-abort.
 */
import { z } from 'zod'

export const NAV_LOAD_TIMEOUT_MS = 30_000

/** The WebContents event seam the waiter needs — fakeable in tests. */
export interface GuestLoadLike {
  on(event: 'did-finish-load' | 'did-fail-load', listener: (...args: unknown[]) => void): void
  removeListener(
    event: 'did-finish-load' | 'did-fail-load',
    listener: (...args: unknown[]) => void
  ): void
}

export type GuestLoadResult = { type: 'ok' } | { type: 'error'; reason: string }

const failLoadArgs = z.tuple([
  z.unknown(), // event
  z.number(), // errorCode
  z.string().optional(), // errorDescription
  z.string().optional(), // validatedURL
  z.boolean().optional(), // isMainFrame
])

export function awaitGuestLoad(
  wc: GuestLoadLike,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<GuestLoadResult> {
  const timeoutMs = options.timeoutMs ?? NAV_LOAD_TIMEOUT_MS
  return new Promise((resolve) => {
    const cleanup = () => {
      clearTimeout(timer)
      wc.removeListener('did-finish-load', onFinish)
      wc.removeListener('did-fail-load', onFail)
      options.signal?.removeEventListener('abort', onAbort)
    }
    const done = (result: GuestLoadResult) => {
      cleanup()
      resolve(result)
    }
    const onFinish = () => done({ type: 'ok' })
    const onFail = (...args: unknown[]) => {
      const parsed = failLoadArgs.safeParse(args)
      if (!parsed.success) return
      const [, errorCode, errorDescription, validatedURL, isMainFrame] = parsed.data
      // -3 = aborted (a redirect/prevented navigation replaced this load).
      if (isMainFrame === false || errorCode === -3) return
      const detail = [errorDescription, validatedURL].filter(Boolean).join(' ')
      done({ type: 'error', reason: `Load failed (${errorCode}): ${detail || 'unknown error'}` })
    }
    const onAbort = () => done({ type: 'error', reason: 'Aborted while waiting for the page.' })
    const timer = setTimeout(
      () =>
        done({ type: 'error', reason: `Timed out after ${timeoutMs} ms waiting for the page.` }),
      timeoutMs
    )
    wc.on('did-finish-load', onFinish)
    wc.on('did-fail-load', onFail)
    if (options.signal?.aborted)
      return done({ type: 'error', reason: 'Aborted while waiting for the page.' })
    options.signal?.addEventListener('abort', onAbort, { once: true })
  })
}
