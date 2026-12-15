import { z } from 'zod'

export const PRIMARY_TABS_PREF = 'topbar.open_session_paths'
const MAX_PREF_CHARS = 9_500

export interface PersistedTabEntry {
  path: string
  workspacePath: string | null
  title: string | null
}

export interface CachedSessionMeta {
  title: string
  workspacePath: string
  worktreeBranch: string | null
}

const persistedTabEntrySchema = z.union([
  z
    .string()
    .min(1)
    .transform((path): PersistedTabEntry => ({
      path,
      workspacePath: null,
      title: null,
    })),
  z
    .object({
      path: z.string().min(1),
      workspacePath: z.string().min(1).nullable().optional(),
      title: z.string().nullable().optional(),
    })
    .transform((entry): PersistedTabEntry => ({
      path: entry.path,
      workspacePath: entry.workspacePath ?? null,
      title: entry.title ?? null,
    })),
])

const persistedTabsSchema = z.array(persistedTabEntrySchema)

export function dedupePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const path of paths) {
    if (!path || seen.has(path)) continue
    seen.add(path)
    result.push(path)
  }
  return result
}

export function samePaths(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, idx) => value === b[idx])
}

export function parsePersistedTabEntries(raw: string | null): PersistedTabEntry[] | null {
  if (!raw) return null
  try {
    const parsed = persistedTabsSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) return null
    const seen = new Set<string>()
    const deduped: PersistedTabEntry[] = []
    for (const entry of parsed.data) {
      if (seen.has(entry.path)) continue
      seen.add(entry.path)
      deduped.push(entry)
    }
    return deduped
  } catch {
    return null
  }
}

export function serializePrimaryTabsPref(
  paths: readonly string[],
  cache: ReadonlyMap<string, CachedSessionMeta>,
  activePath: string | null
): string {
  const toPayload = (items: readonly string[]): PersistedTabEntry[] =>
    items.map((path) => {
      const meta = cache.get(path)
      return {
        path,
        workspacePath: meta?.workspacePath ?? null,
        title: meta?.title ?? null,
      }
    })
  const trimmed = [...paths]
  let serialized = JSON.stringify(toPayload(trimmed))
  while (serialized.length > MAX_PREF_CHARS && trimmed.length > 1) {
    const dropIdx = trimmed.findIndex((p) => p !== activePath)
    trimmed.splice(dropIdx === -1 ? 0 : dropIdx, 1)
    serialized = JSON.stringify(toPayload(trimmed))
  }
  return serialized
}
