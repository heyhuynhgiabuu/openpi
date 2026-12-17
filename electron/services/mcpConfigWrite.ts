import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { validateMcpServerConfig } from '@earendil-works/pi-mcp'
import type { McpExposure, McpSaveServerRequest, McpUpdateServerRequest } from '../../src/lib/ipc'

/**
 * Atomic, serialized writer for global `~/.pi/agent/mcp.json`.
 * Never mutates project `.pi/mcp.json` and never leaks raw file contents, JSON syntax
 * errors, or secret values in thrown error messages.
 */

const VALID_SERVER_NAME = /^[A-Za-z0-9_-]+$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_EXPOSURES = new Set<McpExposure>(['codemode', 'deferred', 'direct', 'hidden'])
const CONTROL_CHARS = /[\0\r\n]/
const RENAME_RETRIES = 3
const RENAME_DELAY_MS = 30

const writeQueues = new Map<string, Promise<void>>()

function serializeByDir<T>(agentDir: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(agentDir)
  const prev = writeQueues.get(key) ?? Promise.resolve()
  const run = prev.then(fn)
  const tail = run.then(
    () => undefined,
    () => undefined
  )
  writeQueues.set(key, tail)
  void tail.finally(() => {
    if (writeQueues.get(key) === tail) writeQueues.delete(key)
  })
  return run
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertSafeServerName(name: string): string {
  const trimmed = name.trim()
  if (
    trimmed.length === 0 ||
    CONTROL_CHARS.test(trimmed) ||
    !VALID_SERVER_NAME.test(trimmed) ||
    FORBIDDEN_KEYS.has(trimmed)
  ) {
    throw new Error('Invalid MCP server name. Use only letters, numbers, hyphens, and underscores.')
  }
  return trimmed
}

function sanitizeStringRecord(
  input: Record<string, string> | undefined,
  kind: 'env' | 'headers'
): Record<string, string> | undefined {
  if (!input) return undefined
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(input, key)) continue
    if (
      key.length === 0 ||
      FORBIDDEN_KEYS.has(key) ||
      CONTROL_CHARS.test(key) ||
      CONTROL_CHARS.test(value) ||
      (kind === 'env' && key.includes('='))
    ) {
      throw new Error(`Invalid MCP ${kind} entry.`)
    }
    out[key] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function buildValidatedEntry(name: string, input: McpSaveServerRequest): Record<string, unknown> {
  const exposure: McpExposure = input.exposure ?? 'codemode'
  if (!VALID_EXPOSURES.has(exposure)) throw new Error('Invalid MCP exposure mode.')
  if (
    input.timeout !== undefined &&
    (!Number.isInteger(input.timeout) || input.timeout < 1 || input.timeout > 600)
  ) {
    throw new Error('MCP timeout must be a whole number between 1 and 600 seconds.')
  }

  const entry: Record<string, unknown> = {
    enabled: input.enabled ?? true,
    exposure,
  }
  if (input.timeout !== undefined) entry.timeout = input.timeout

  if (input.transport === 'stdio') {
    const command = input.command.trim()
    if (command.length === 0 || CONTROL_CHARS.test(command)) {
      throw new Error('MCP stdio command must be a non-empty single-line string.')
    }
    entry.command = command
    if (input.args && input.args.length > 0) {
      for (const arg of input.args) {
        if (CONTROL_CHARS.test(arg)) throw new Error('MCP stdio arguments cannot contain newlines.')
      }
      entry.args = [...input.args]
    }
    if (input.cwd !== undefined && input.cwd.trim().length > 0) {
      if (CONTROL_CHARS.test(input.cwd)) throw new Error('MCP cwd cannot contain newlines.')
      entry.cwd = input.cwd.trim()
    }
    const env = sanitizeStringRecord(input.env, 'env')
    if (env) entry.env = env
  } else {
    const rawUrl = input.url.trim()
    if (rawUrl.length === 0 || CONTROL_CHARS.test(rawUrl)) {
      throw new Error('MCP HTTP URL must be a valid http:// or https:// URL.')
    }
    let parsedUrl: URL
    try {
      parsedUrl = new URL(rawUrl)
    } catch {
      throw new Error('MCP HTTP URL must be a valid http:// or https:// URL.')
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('MCP HTTP URL must use http:// or https://.')
    }
    entry.type = 'http'
    entry.url = rawUrl
    const headers = sanitizeStringRecord(input.headers, 'headers')
    if (headers) entry.headers = headers
  }

  const check = validateMcpServerConfig(name, entry)
  if (check.kind === 'invalid') {
    throw new Error('Invalid MCP server configuration.')
  }
  return entry
}

function readGlobalMcpDocument(filePath: string): {
  root: Record<string, unknown>
  servers: Record<string, unknown>
} {
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf-8')
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : ''
    if (code === 'ENOENT') {
      const servers: Record<string, unknown> = {}
      return { root: { mcpServers: servers }, servers }
    }
    throw new Error('Unable to read global mcp.json.')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Global mcp.json contains invalid JSON; fix it before editing from OpenPi.')
  }
  if (!isPlainObject(parsed)) {
    throw new Error('Global mcp.json must be a JSON object.')
  }
  if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
    throw new Error('Global mcp.json "mcpServers" field must be an object.')
  }

  const root: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(parsed)) {
    if (!Object.hasOwn(parsed, k) || FORBIDDEN_KEYS.has(k)) continue
    root[k] = v
  }
  const servers: Record<string, unknown> = {}
  const rawServers = parsed.mcpServers
  if (isPlainObject(rawServers)) {
    for (const [k, v] of Object.entries(rawServers)) {
      if (!Object.hasOwn(rawServers, k) || FORBIDDEN_KEYS.has(k)) continue
      servers[k] = v
    }
  }
  root.mcpServers = servers
  return { root, servers }
}

async function renameWithRetry(tempPath: string, targetPath: string): Promise<void> {
  for (let attempt = 0; attempt < RENAME_RETRIES; attempt++) {
    try {
      renameSync(tempPath, targetPath)
      return
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : ''
      if ((code === 'EPERM' || code === 'EBUSY') && attempt + 1 < RENAME_RETRIES) {
        await new Promise<void>((resolve) => setTimeout(resolve, RENAME_DELAY_MS * (attempt + 1)))
        continue
      }
      throw new Error('Unable to save global mcp.json.')
    }
  }
}

async function writeGlobalMcpDocumentAtomic(
  agentDir: string,
  filePath: string,
  root: Record<string, unknown>
): Promise<void> {
  mkdirSync(agentDir, { recursive: true, mode: 0o700 })
  const tempPath = path.join(agentDir, `.mcp.json.${process.pid}.${randomUUID()}.tmp`)
  try {
    writeFileSync(tempPath, `${JSON.stringify(root, null, 2)}\n`, {
      encoding: 'utf-8',
      mode: 0o600,
    })
    await renameWithRetry(tempPath, filePath)
  } catch (error) {
    try {
      unlinkSync(tempPath)
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error instanceof Error ? error : new Error('Unable to save global mcp.json.')
  }
}

export function saveGlobalMcpServer(agentDir: string, input: McpSaveServerRequest): Promise<void> {
  return serializeByDir(agentDir, async () => {
    const name = assertSafeServerName(input.name)
    const entry = buildValidatedEntry(name, input)
    const filePath = path.join(agentDir, 'mcp.json')
    const { root, servers } = readGlobalMcpDocument(filePath)
    if (Object.hasOwn(servers, name)) {
      throw new Error(`MCP server "${name}" already exists in global mcp.json.`)
    }
    servers[name] = entry
    await writeGlobalMcpDocumentAtomic(agentDir, filePath, root)
  })
}

export function updateGlobalMcpServer(
  agentDir: string,
  input: McpUpdateServerRequest
): Promise<void> {
  return serializeByDir(agentDir, async () => {
    const name = assertSafeServerName(input.name)
    if (input.exposure !== undefined && !VALID_EXPOSURES.has(input.exposure)) {
      throw new Error('Invalid MCP exposure mode.')
    }
    const filePath = path.join(agentDir, 'mcp.json')
    const { root, servers } = readGlobalMcpDocument(filePath)
    if (!Object.hasOwn(servers, name) || !isPlainObject(servers[name])) {
      throw new Error(`MCP server "${name}" was not found in global mcp.json.`)
    }
    const next: Record<string, unknown> = { ...servers[name] }
    if (input.enabled !== undefined) next.enabled = input.enabled
    if (input.exposure !== undefined) next.exposure = input.exposure
    servers[name] = next
    await writeGlobalMcpDocumentAtomic(agentDir, filePath, root)
  })
}

export function removeGlobalMcpServer(agentDir: string, rawName: string): Promise<void> {
  return serializeByDir(agentDir, async () => {
    const name = assertSafeServerName(rawName)
    const filePath = path.join(agentDir, 'mcp.json')
    const { root, servers } = readGlobalMcpDocument(filePath)
    if (!Object.hasOwn(servers, name)) {
      throw new Error(`MCP server "${name}" was not found in global mcp.json.`)
    }
    delete servers[name]
    await writeGlobalMcpDocumentAtomic(agentDir, filePath, root)
  })
}
