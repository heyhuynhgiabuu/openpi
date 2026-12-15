import { createHash } from 'node:crypto'

/** Replace non-identifier characters with `_` for MCP tool/server segments. */
export function sanitizeMcpSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9_]/g, '_')
}

/**
 * Collision-safe server identifier segment.
 * Idempotent on already-clean `[A-Za-z0-9_]` names (including previously hashed segments).
 */
export function uniqueServerSegment(server: string): string {
  const clean = sanitizeMcpSegment(server)
  if (clean === server) return clean
  const suffix = createHash('sha256').update(server).digest('hex').slice(0, 6)
  return `${clean}_${suffix}`
}

/** Per-server code-mode / durable tool namespace: `mcp__<server>`, collision-safe. */
export function mcpNamespace(server: string): string {
  return `mcp__${uniqueServerSegment(server)}`
}

/** Per-server durable extension name for isolated namespace registration. */
export function mcpExtensionName(server: string, scopeTag?: string): string {
  const seg = uniqueServerSegment(server)
  return scopeTag ? `openpi.mcp.${scopeTag}.${seg}` : `openpi.mcp.${seg}`
}

/** Tool name as the model and code-mode scripts see it: `mcp__<server>__<tool>`, sanitized. */
export function mcpToolName(server: string, tool: string): string {
  return `${mcpNamespace(server)}__${sanitizeMcpSegment(tool)}`
}
