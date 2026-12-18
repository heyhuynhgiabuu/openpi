import { existsSync } from 'node:fs'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExecutionEnv, FileSearch, FileSearchMatch } from '@earendil-works/pi-durable/env'
import { Connection, localDaemon, LocalExecutionEnv } from '@earendil-works/pi-env'

/**
 * Workspace fuzzy file search backed by `pi-env@1.10.0` `FileSystem.openFileSearch`
 * (built-in nucleo background tree, ~40 B/entry, deferred `node_modules`, identical
 * over local daemon and SSH `RemoteExecutionEnv`).
 *
 * Confined inside `electron/pi/durable/` per `durableConfinement.test.ts`.
 */

export interface PiEnvFileResult {
  relativePath: string
  fileName: string
  dir: string
}

const DEFAULT_DEFER_DIRS = [
  'node_modules',
  '.git',
  'out',
  'dist',
  'dist-electron',
  'release',
  'coverage',
  'playwright-report',
  'test-results',
] as const

export interface EnvFileSearchHandle {
  query(text: string, limit?: number): Promise<PiEnvFileResult[] | null>
  close(): Promise<void>
}

function matchToFileResult(match: FileSearchMatch): PiEnvFileResult {
  const normalized = match.path.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  const dir = idx >= 0 ? normalized.slice(0, idx) : ''
  const fileName = idx >= 0 ? normalized.slice(idx + 1) : normalized
  return { relativePath: normalized, fileName, dir }
}

/**
 * Open a `pi-env` `openFileSearch` handle against any `ExecutionEnv` (local or remote SSH).
 * Returns `null` when the environment does not support `openFileSearch`.
 */
export async function openEnvFileSearch(
  env: Pick<ExecutionEnv, 'openFileSearch'>,
  rootPath: string
): Promise<EnvFileSearchHandle | null> {
  if (!env.openFileSearch) return null
  const opened = await env.openFileSearch(
    rootPath,
    { gitignore: true, defer: DEFAULT_DEFER_DIRS },
    BACKGROUND_CONTEXT
  )
  if (!opened.ok) return null
  const handle: FileSearch = opened.value
  let closed = false

  const runQuery = async (text: string, limit: number): Promise<PiEnvFileResult[] | null> => {
    if (closed) return null
    // Request a slightly larger window so filtering directory entries still fills `limit` files.
    const requestLimit = Math.min(500, Math.max(limit * 2, 40))
    let res = await handle.query(text, { limit: requestLimit }, BACKGROUND_CONTEXT)
    if (!res.ok) return null
    if (res.value.matches.length === 0 && !res.value.complete) {
      await new Promise<void>((resolve) => setTimeout(resolve, 120))
      if (closed) return null
      res = await handle.query(text, { limit: requestLimit }, BACKGROUND_CONTEXT)
      if (!res.ok) return null
    }
    return res.value.matches
      .filter((entry) => !entry.dir)
      .slice(0, limit)
      .map(matchToFileResult)
  }

  return {
    query: (text, limit = 80) => runQuery(text, limit),
    async close(): Promise<void> {
      if (closed) return
      closed = true
      await handle.close(BACKGROUND_CONTEXT).catch(() => undefined)
    },
  }
}

// ── Singleton local pi-env file searcher for Electron main ───────────────────

let sharedConnection: Connection | null = null
let activeCwd: string | null = null
let activeSearchPromise: Promise<EnvFileSearchHandle | null> | null = null

function getLocalConnection(): Connection | null {
  if (sharedConnection) return sharedConnection
  try {
    const binary = localDaemon()
    if (!existsSync(binary)) return null
    sharedConnection = new Connection({ command: [binary] })
    return sharedConnection
  } catch {
    return null
  }
}

/** Initialize or reuse the local `pi-env` `openFileSearch` handle for `cwd`. */
export function initLocalPiEnvFileSearch(cwd: string): Promise<EnvFileSearchHandle | null> {
  if (activeCwd === cwd && activeSearchPromise) return activeSearchPromise
  void closeLocalPiEnvFileSearch(false)
  activeCwd = cwd
  const conn = getLocalConnection()
  if (!conn) {
    activeSearchPromise = Promise.resolve(null)
    return activeSearchPromise
  }
  const env = new LocalExecutionEnv({ cwd, connection: conn })
  const promise = openEnvFileSearch(env, cwd).then(
    (handle) => {
      if (!handle && activeSearchPromise === promise) activeSearchPromise = null
      return handle
    },
    () => {
      if (activeSearchPromise === promise) activeSearchPromise = null
      return null
    }
  )
  activeSearchPromise = promise
  return promise
}

/** Search files in the active local workspace via `pi-env` `openFileSearch`; null if unavailable. */
export async function searchLocalPiEnvFiles(
  cwd: string,
  query: string,
  pageSize = 80
): Promise<PiEnvFileResult[] | null> {
  const handle = await initLocalPiEnvFileSearch(cwd)
  if (!handle) return null
  const result = await handle.query(query, pageSize)
  if (result === null) {
    // Reset handle + connection on stream error so the next query can recover cleanly.
    await closeLocalPiEnvFileSearch(true)
  }
  return result
}

/** List workspace relative file paths via local `pi-env` daemon; returns null if unavailable. */
export async function listLocalPiEnvFiles(
  cwd: string,
  options?: { exclude?: readonly string[]; timeoutMs?: number }
): Promise<string[] | null> {
  const conn = getLocalConnection()
  if (!conn) return null
  try {
    const env = new LocalExecutionEnv({ cwd, connection: conn })
    const res = await env.listFiles(
      cwd,
      {
        hidden: false,
        gitignore: true,
        exclude: options?.exclude ?? DEFAULT_DEFER_DIRS,
        timeoutMs: options?.timeoutMs ?? 3_000,
      },
      BACKGROUND_CONTEXT
    )
    if (!res.ok) return null
    return res.value.entries
      .filter((entry) => entry.kind === 'file')
      .map((entry) => entry.path.replace(/\\/g, '/'))
  } catch {
    return null
  }
}

/** Close the active search handle (and optionally the local daemon connection). */
export async function closeLocalPiEnvFileSearch(closeConnection = true): Promise<void> {
  const prev = activeSearchPromise
  activeSearchPromise = null
  activeCwd = null
  const connToClose = closeConnection ? sharedConnection : null
  if (closeConnection) sharedConnection = null
  if (prev) {
    const handle = await prev.catch(() => null)
    await handle?.close().catch(() => undefined)
  }
  if (connToClose) {
    await connToClose.close().catch(() => undefined)
  }
}
