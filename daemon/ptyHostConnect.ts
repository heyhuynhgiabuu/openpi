import { spawn } from 'node:child_process'
import net from 'node:net'
import { withFileMutex } from './lockGuard'
import { MAX_IPC_LINE_BYTES } from './ptyHostProtocol'
import { createNdjsonLineReader } from './ptyNdjson'
import { assertOwnedSocketFile, buildPtyHostEnv } from './ptySocketPath'

const CONNECT_TIMEOUT_MS = 5_000
const CONNECT_POLL_MS = 50

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const isMissingSocket = (err: unknown): boolean => {
  const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : ''
  return code === 'ENOENT' || code === 'ECONNREFUSED'
}

export interface ConnectPtyHostOptions {
  readonly socketPath: string
  readonly scriptPath: string
  readonly idleExitMs?: number
  readonly onLine: (line: string) => void
  readonly onActiveClose: (conn: net.Socket, reason: Error) => void
}

function openPtyHostSocket(options: ConnectPtyHostOptions): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    try {
      assertOwnedSocketFile(options.socketPath)
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
      return
    }
    const conn = net.createConnection(options.socketPath)
    let settled = false
    const readChunk = createNdjsonLineReader({
      maxLineBytes: MAX_IPC_LINE_BYTES,
      onLine: options.onLine,
      onOverflow: (err) => {
        conn.destroy()
        options.onActiveClose(conn, err)
      },
    })
    conn.once('connect', () => {
      settled = true
      resolve(conn)
    })
    conn.on('data', readChunk)
    conn.once('error', (err) => {
      if (!settled) {
        settled = true
        reject(err)
      } else {
        conn.destroy()
        options.onActiveClose(conn, err)
      }
    })
    conn.once('close', () => {
      options.onActiveClose(conn, new Error('PTY host disconnected'))
    })
  })
}

async function tryOpenLive(options: ConnectPtyHostOptions): Promise<net.Socket> {
  const conn = await openPtyHostSocket(options)
  if (conn.destroyed) throw new Error('PTY host disconnected during connect')
  return conn
}

/**
 * Connects to an existing detached `pty-host` Unix socket or spawns one under
 * `${socketPath}.spawn.lock` with a permanent `'error'` listener and fail-fast polling.
 */
export async function connectOrSpawnPtyHostSocket(
  options: ConnectPtyHostOptions
): Promise<net.Socket> {
  try {
    return await tryOpenLive(options)
  } catch (err) {
    if (!isMissingSocket(err)) throw err
  }
  return withFileMutex(`${options.socketPath}.spawn.lock`, async () => {
    try {
      return await tryOpenLive(options)
    } catch (err) {
      if (!isMissingSocket(err)) throw err
    }
    let spawnFailure: Error | null = null
    const child = spawn(process.execPath, [options.scriptPath], {
      detached: true,
      stdio: 'ignore',
      env: buildPtyHostEnv(options.socketPath, process.env, options.idleExitMs),
    })
    child.on('error', (err) => {
      spawnFailure = err
    })
    child.once('exit', (code, signal) => {
      if (!spawnFailure) {
        spawnFailure = new Error(
          `Detached pty-host exited before ready (code=${code ?? 'null'}, signal=${signal ?? 'null'})`
        )
      }
    })
    child.unref()
    const deadline = Date.now() + CONNECT_TIMEOUT_MS
    while (Date.now() < deadline) {
      await delay(CONNECT_POLL_MS)
      try {
        return await tryOpenLive(options)
      } catch (err) {
        if (!isMissingSocket(err)) throw err
      }
      if (spawnFailure) {
        try {
          return await tryOpenLive(options)
        } catch (err) {
          if (!isMissingSocket(err)) throw err
        }
        throw spawnFailure
      }
    }
    throw spawnFailure ?? new Error('Timed out waiting for detached pty-host to start')
  })
}
