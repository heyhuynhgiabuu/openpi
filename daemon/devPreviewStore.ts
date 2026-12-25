import type { SqliteDatabase } from '@earendil-works/chord/sqlite'

export const DEV_PREVIEW_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
export const MAX_DEV_PREVIEWS = 16
export const MIN_DEV_PREVIEW_PORT = 1024
export const MAX_DEV_PREVIEW_PORT = 65535
export const STATIC_BLOCKED_PREVIEW_PORTS: ReadonlySet<number> = new Set([8787, 8788, 8789])

export interface DevPreviewRow {
  readonly slug: string
  readonly port: number
  readonly label: string
  readonly cwd: string | null
  readonly createdAt: string
}

export interface DevPreviewRuntimeInfo {
  readonly enabled: boolean
  readonly baseDomain: string | null
  readonly previewPort: number | null
}

interface RawDevPreviewRow {
  slug: string
  port: number
  label: string
  cwd: string | null
  created_at: string
}

export function isValidDevPreviewSlug(slug: string): boolean {
  return DEV_PREVIEW_SLUG_RE.test(slug)
}

export function isDevPreviewPortBlocked(
  port: number,
  liveBlockedPorts: ReadonlySet<number>
): boolean {
  if (!Number.isInteger(port) || port < MIN_DEV_PREVIEW_PORT || port > MAX_DEV_PREVIEW_PORT) {
    return true
  }
  return STATIC_BLOCKED_PREVIEW_PORTS.has(port) || liveBlockedPorts.has(port)
}

export function buildDevPreviewUrl(slug: string, runtime: DevPreviewRuntimeInfo): string | null {
  if (!runtime.enabled || !runtime.baseDomain || runtime.previewPort === null) return null
  if (runtime.baseDomain === 'localhost') {
    return `http://p-${slug}.localhost:${runtime.previewPort}`
  }
  return `https://p-${slug}.${runtime.baseDomain}`
}

function mapRow(raw: RawDevPreviewRow): DevPreviewRow {
  return {
    slug: raw.slug,
    port: raw.port,
    label: raw.label,
    cwd: raw.cwd,
    createdAt: raw.created_at,
  }
}

export class DevPreviewStore {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly now: () => number = Date.now
  ) {}

  async list(): Promise<DevPreviewRow[]> {
    const rows = await this.db.all<RawDevPreviewRow>(
      'select slug, port, label, cwd, created_at from dev_previews order by created_at asc, slug asc'
    )
    return rows.map(mapRow)
  }

  async get(slug: string): Promise<DevPreviewRow | null> {
    if (!isValidDevPreviewSlug(slug)) return null
    const row = await this.db.get<RawDevPreviewRow>(
      'select slug, port, label, cwd, created_at from dev_previews where slug = ?',
      slug
    )
    return row ? mapRow(row) : null
  }

  async upsert(input: {
    readonly slug: string
    readonly port: number
    readonly label?: string
    readonly cwd?: string | null
  }): Promise<
    | { readonly ok: true; readonly entry: DevPreviewRow }
    | { readonly ok: false; readonly reason: 'limit_reached' }
  > {
    const normalizedSlug = input.slug.trim().toLowerCase()
    const rawLabel = (input.label ?? normalizedSlug).trim()
    const label = (rawLabel.length > 0 ? rawLabel : normalizedSlug).slice(0, 64)
    const cwd = input.cwd ?? null
    const createdAt = new Date(this.now()).toISOString()

    return this.db.transaction(async (tx) => {
      const existing = await tx.get<{ slug: string }>(
        'select slug from dev_previews where slug = ?',
        normalizedSlug
      )
      if (!existing) {
        const countRow = await tx.get<{ count: number }>(
          'select count(*) as count from dev_previews'
        )
        if ((countRow?.count ?? 0) >= MAX_DEV_PREVIEWS) {
          return { ok: false as const, reason: 'limit_reached' as const }
        }
        await tx.run(
          'insert into dev_previews (slug, port, label, cwd, created_at) values (?, ?, ?, ?, ?)',
          normalizedSlug,
          input.port,
          label,
          cwd,
          createdAt
        )
      } else {
        await tx.run(
          'update dev_previews set port = ?, label = ?, cwd = ? where slug = ?',
          input.port,
          label,
          cwd,
          normalizedSlug
        )
      }
      const saved = await tx.get<RawDevPreviewRow>(
        'select slug, port, label, cwd, created_at from dev_previews where slug = ?',
        normalizedSlug
      )
      if (!saved) throw new Error(`Failed to persist dev preview ${normalizedSlug}`)
      return { ok: true as const, entry: mapRow(saved) }
    })
  }

  async remove(slug: string): Promise<boolean> {
    const normalized = slug.trim().toLowerCase()
    if (!isValidDevPreviewSlug(normalized)) return false
    const existing = await this.db.get<{ slug: string }>(
      'select slug from dev_previews where slug = ?',
      normalized
    )
    if (!existing) return false
    await this.db.run('delete from dev_previews where slug = ?', normalized)
    return true
  }
}
