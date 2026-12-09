/**
 * Canonical synthetic path URI for durable conversations stored in unified `openpi.sqlite`.
 * Keeps `sessions.path` unique and unambiguous without touching the filesystem.
 */

const DURABLE_PATH_RE = /^durable:\/\/([1-9]\d*)$/

export function durableSessionPath(conversationId: number): string {
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0) {
    throw new Error(`Invalid durable conversation ID: ${conversationId}`)
  }
  return `durable://${conversationId}`
}

export function parseDurableSessionPath(sessionPath: string): number | null {
  const match = DURABLE_PATH_RE.exec(sessionPath)
  if (!match?.[1]) return null
  const parsed = Number(match[1])
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function isDurableSessionPath(sessionPath: string): boolean {
  return parseDurableSessionPath(sessionPath) !== null
}
