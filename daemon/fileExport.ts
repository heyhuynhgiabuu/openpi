import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ServerResponse } from 'node:http'
import { parseConversationIdParam } from '../server/remote/serverBind'
import { respond } from '../server/remote/serverHttp'

const MAX_CONCURRENT_EXPORTS_PER_DEVICE = 2
const EXPORT_TMP_DIR_NAME = '_export_tmp'
const OPEN_READ_FLAGS =
  fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)

export interface DaemonSessionExportOptions {
  readonly agentDir: string
  readonly isAuthorizedWritableSession: (conversationId: number) => boolean | Promise<boolean>
  readonly exportConversation: (conversationId: number, targetPath: string) => Promise<void>
}

function removeDirQuietly(dirPath: string): void {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true })
  } catch {
    // Already removed or never created.
  }
}

function closeQuietly(fd: number): void {
  try {
    fs.closeSync(fd)
  } catch {
    // Already closed.
  }
}

function ensureExportTmpDir(agentDir: string): string {
  const resolvedAgentDir = path.resolve(agentDir)
  const sessionsDir = path.join(resolvedAgentDir, 'sessions')
  if (fs.existsSync(sessionsDir)) {
    const preStat = fs.lstatSync(sessionsDir)
    if (preStat.isSymbolicLink() || !preStat.isDirectory()) {
      throw new Error('Unsafe export sessions directory')
    }
  } else {
    fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
  }
  const tmpDir = path.join(sessionsDir, EXPORT_TMP_DIR_NAME)
  if (fs.existsSync(tmpDir)) {
    const tmpPreStat = fs.lstatSync(tmpDir)
    if (tmpPreStat.isSymbolicLink() || !tmpPreStat.isDirectory()) {
      throw new Error('Unsafe export temp directory')
    }
  } else {
    fs.mkdirSync(tmpDir, { mode: 0o700 })
  }
  const sessionsStat = fs.lstatSync(sessionsDir)
  const tmpStat = fs.lstatSync(tmpDir)
  if (
    sessionsStat.isSymbolicLink() ||
    !sessionsStat.isDirectory() ||
    tmpStat.isSymbolicLink() ||
    !tmpStat.isDirectory()
  ) {
    throw new Error('Unsafe export temp directory')
  }
  return tmpDir
}

export function createSessionExportHandler(options: DaemonSessionExportOptions) {
  const activeByDevice = new Map<number, number>()

  return async (
    rawConversationId: string,
    deviceId: number,
    response: ServerResponse
  ): Promise<void> => {
    const conversationId = parseConversationIdParam(rawConversationId)
    if (conversationId === null) {
      respond(response, 400, { error: 'invalid_conversation_id' }, { closeConnection: true })
      return
    }
    if (!(await options.isAuthorizedWritableSession(conversationId))) {
      respond(response, 403, { error: 'session_not_authorized' }, { closeConnection: true })
      return
    }
    const active = activeByDevice.get(deviceId) ?? 0
    if (active >= MAX_CONCURRENT_EXPORTS_PER_DEVICE) {
      respond(response, 429, { error: 'export_busy' }, { closeConnection: true })
      return
    }
    activeByDevice.set(deviceId, active + 1)

    let releasedSlot = false
    const releaseSlot = (): void => {
      if (releasedSlot) return
      releasedSlot = true
      const next = (activeByDevice.get(deviceId) ?? 1) - 1
      if (next <= 0) activeByDevice.delete(deviceId)
      else activeByDevice.set(deviceId, next)
    }

    let perExportDir: string | null = null
    let cleanedDir = false
    const cleanupFile = (): void => {
      if (cleanedDir) return
      cleanedDir = true
      if (perExportDir) removeDirQuietly(perExportDir)
    }

    let streamingStarted = false
    try {
      const tmpDir = ensureExportTmpDir(options.agentDir)
      const token = randomBytes(16).toString('hex')
      const candidateDir = path.join(tmpDir, `exp-${conversationId}-${token}`)
      // Exclusive 0o700 dir keeps raw JSONL private while leaving tmpPath non-existent for writeSessionTree.
      fs.mkdirSync(candidateDir, { mode: 0o700 })
      const dirStat = fs.lstatSync(candidateDir)
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        throw new Error('Unsafe per-export temp directory')
      }
      perExportDir = candidateDir
      const tmpPath = path.join(perExportDir, 'session.jsonl')

      await options.exportConversation(conversationId, tmpPath)
      if (response.destroyed || response.writableEnded) return

      const fd = fs.openSync(tmpPath, OPEN_READ_FLAGS)
      let stat: fs.Stats
      try {
        stat = fs.fstatSync(fd)
        if (!stat.isFile()) {
          closeQuietly(fd)
          throw new Error('Export output is not a regular file')
        }
        if (process.platform !== 'win32') fs.fchmodSync(fd, 0o600)
      } catch (err) {
        closeQuietly(fd)
        throw err
      }

      const filename = `coca-session-${conversationId}.jsonl`
      const headers = {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'content-disposition': `attachment; filename="${filename}"`,
        'content-security-policy': "sandbox; default-src 'none'",
        'cross-origin-resource-policy': 'same-origin',
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
        'content-length': stat.size,
      }

      if (stat.size === 0) {
        closeQuietly(fd)
        response.writeHead(200, headers)
        response.end()
        cleanupFile()
        releaseSlot()
        streamingStarted = true
        return
      }

      let stream: fs.ReadStream | null = null
      try {
        stream = fs.createReadStream('', { fd, autoClose: true })
        response.writeHead(200, headers)
      } catch (err) {
        if (stream) stream.destroy()
        else closeQuietly(fd)
        throw err
      }
      const activeStream = stream
      const finish = (): void => {
        cleanupFile()
        releaseSlot()
      }
      activeStream.once('error', () => {
        finish()
        if (!response.writableEnded) response.destroy()
      })
      activeStream.once('close', finish)
      response.once('close', () => {
        if (!activeStream.destroyed) activeStream.destroy()
        finish()
      })
      streamingStarted = true
      activeStream.pipe(response)
    } catch {
      if (!streamingStarted) {
        cleanupFile()
        releaseSlot()
        if (!response.headersSent && !response.destroyed && !response.writableEnded) {
          respond(response, 500, { error: 'export_failed' }, { closeConnection: true })
        }
      }
    } finally {
      if (!streamingStarted) {
        cleanupFile()
        releaseSlot()
      }
    }
  }
}
