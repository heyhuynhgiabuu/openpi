import { z } from 'zod'

/**
 * Phase 8.3: which agent runtime a session uses.
 *
 * The durable runtime (pi-durable) is the default once every required capability
 * is wired; `sdk` (`pi-coding-agent`) remains available as an explicit opt-out and as the
 * fail-closed fallback in `cutover.ts` when a build lacks durable support or capabilities.
 */

export const runtimePreferenceSchema = z.enum(['sdk', 'durable'])

export type RuntimePreference = z.infer<typeof runtimePreferenceSchema>

/** Preference key as stored by the existing preferences IPC (`GET_PREF`/`SET_PREF`). */
export const RUNTIME_PREF_KEY = 'agent.runtime'

/** The default when nothing is stored, or when the stored value is unreadable. */
export const DEFAULT_RUNTIME: RuntimePreference = 'durable'

/**
 * Resolve the runtime from the stored preference string.
 *
 * Unknown or corrupted values fall back to `DEFAULT_RUNTIME` (`durable`); `cutover.ts` still
 * fails closed to `sdk` whenever the build does not support durable or misses a required
 * capability.
 */
export function resolveRuntime(stored: string | null | undefined): RuntimePreference {
  if (stored === null || stored === undefined || stored === '') return DEFAULT_RUNTIME
  const parsed = runtimePreferenceSchema.safeParse(stored)
  return parsed.success ? parsed.data : DEFAULT_RUNTIME
}

/** True when the durable runtime may be used: resolved preference is durable and the build supports it. */
export function isDurableRuntimeEnabled(options: {
  stored: string | null | undefined
  durableAvailable: boolean
}): boolean {
  return options.durableAvailable && resolveRuntime(options.stored) === 'durable'
}
