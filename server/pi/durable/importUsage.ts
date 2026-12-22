import type { Usage } from '@earendil-works/pi-ai'
import { z } from 'zod'

/**
 * importUsage.ts — the `usage` of an imported assistant message as a complete pi-ai `Usage`.
 * Older or hand-edited JSONL files can omit it or carry partial counters, while pi's own context
 * estimate (`calculateContextTokens`, run before every generation) reads `usage.totalTokens`
 * unguarded. Missing counters count as zero; a missing or malformed usage becomes zero usage, so
 * the message itself is still imported.
 */

const count = z.number().finite().nonnegative().catch(0).default(0)

const usageSchema = z
  .object({
    input: count,
    output: count,
    cacheRead: count,
    cacheWrite: count,
    totalTokens: count,
    cost: z
      .object({ input: count, output: count, cacheRead: count, cacheWrite: count, total: count })
      .passthrough()
      .catch({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 })
      .default({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }),
  })
  .passthrough()

export function importedUsage(raw: unknown): Usage {
  const parsed = usageSchema.safeParse(raw ?? {})
  return parsed.success ? parsed.data : usageSchema.parse({})
}
