import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { respond } from '../server/remote/serverHttp'
import { parseUploadContentType, validateUploadContentLength } from './attachmentHttpHelpers'
import { detectImageMagicMime, unlinkQuietly, type DaemonUploadStore } from './uploadStore'

const UPLOAD_BODY_IDLE_MS = 30_000

export interface UploadPutHandlerDeps {
  readonly uploads: DaemonUploadStore
  readonly isControlEnabled: () => boolean
  readonly isDeviceActive: (deviceId: number) => Promise<boolean>
  readonly canDeviceMutate?: (deviceId: number) => Promise<boolean>
}

/**
 * Handles streaming `PUT /api/uploads/:ticket` after Host/Origin/Sec-Fetch-Site checks.
 * Consumes ticket synchronously, validates MIME + magic bytes on the first 12 bytes,
 * enforces Content-Length and real streamed byte caps, and unlinks partial files on any failure.
 */
export async function handleUploadPutStream(
  deps: UploadPutHandlerDeps,
  rawTicket: string,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const consumed = deps.uploads.tickets.consume(rawTicket)
  if (!consumed) {
    respond(response, 401, { error: 'invalid_ticket' }, { closeConnection: true })
    return
  }
  if (!deps.isControlEnabled()) {
    respond(response, 403, { error: 'control_disabled' }, { closeConnection: true })
    return
  }
  const active = await deps.isDeviceActive(consumed.deviceId).catch(() => false)
  if (!active || !deps.isControlEnabled()) {
    respond(
      response,
      active ? 403 : 401,
      { error: active ? 'control_disabled' : 'unauthorized' },
      { closeConnection: true }
    )
    return
  }
  if (deps.canDeviceMutate) {
    const canMutate = await deps.canDeviceMutate(consumed.deviceId).catch(() => false)
    if (!canMutate || !deps.isControlEnabled()) {
      respond(
        response,
        403,
        { error: canMutate ? 'control_disabled' : 'insufficient_role' },
        { closeConnection: true }
      )
      return
    }
  }

  const contentType = parseUploadContentType(request.headers['content-type'])
  if (contentType !== consumed.payload.mimeType) {
    respond(response, 415, { error: 'unsupported_media_type' }, { closeConnection: true })
    return
  }
  const lengthCheck = validateUploadContentLength(request, consumed.payload.maxBytes)
  if (!lengthCheck.ok) {
    const err =
      lengthCheck.error === 'attachment_too_large' ? 'upload_too_large' : lengthCheck.error
    respond(response, lengthCheck.status, { error: err }, { closeConnection: true })
    return
  }

  const reserved = deps.uploads.reserveIncoming(consumed.deviceId, consumed.payload.maxBytes)
  if (!reserved.ok) {
    respond(response, reserved.status, { error: reserved.error }, { closeConnection: true })
    return
  }

  let fd: number
  try {
    fd = fs.openSync(
      reserved.filePath,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        (fs.constants.O_NOFOLLOW ?? 0),
      0o600
    )
  } catch {
    reserved.release()
    respond(response, 500, { error: 'upload_failed' }, { closeConnection: true })
    return
  }

  const headerBuf: number[] = []
  let received = 0
  let magicChecked = false
  let finished = false
  let committed = false
  let revoked = false
  let bodyIdleTimer: NodeJS.Timeout | null = null

  const clearBodyIdle = (): void => {
    if (bodyIdleTimer) {
      clearTimeout(bodyIdleTimer)
      bodyIdleTimer = null
    }
  }

  const closeFd = (): void => {
    if (fd === -1) return
    try {
      fs.closeSync(fd)
    } catch {
      // Ignore double close.
    }
    fd = -1
  }

  const abortWith = (status: number, error: string): void => {
    if (finished) return
    finished = true
    clearBodyIdle()
    closeFd()
    if (!committed) unlinkQuietly(reserved.filePath)
    reserved.release()
    respond(response, status, { error }, { closeConnection: true })
    // Let the response flush before tearing down an unbounded/invalid upload stream.
    const destroyTimer = setTimeout(() => request.destroy(), 1_000)
    destroyTimer.unref()
    response.once('finish', () => {
      clearTimeout(destroyTimer)
      request.destroy()
    })
  }

  await new Promise<void>((resolve) => {
    let unregisterActive: (() => void) | null = null
    const finishResolve = (): void => {
      unregisterActive?.()
      unregisterActive = null
      clearBodyIdle()
      resolve()
    }
    unregisterActive = deps.uploads.registerActiveUpload(consumed.deviceId, () => {
      revoked = true
      if (finished) return
      abortWith(401, 'unauthorized')
      finishResolve()
    })
    const resetBodyIdle = (): void => {
      clearBodyIdle()
      bodyIdleTimer = setTimeout(() => {
        abortWith(408, 'upload_timeout')
        finishResolve()
      }, UPLOAD_BODY_IDLE_MS)
      bodyIdleTimer.unref()
    }
    resetBodyIdle()

    request.on('data', (chunk: Buffer) => {
      if (finished) return
      resetBodyIdle()
      received += chunk.length
      if (received > consumed.payload.maxBytes) {
        abortWith(413, 'upload_too_large')
        finishResolve()
        return
      }
      if (!magicChecked) {
        for (let i = 0; i < chunk.length && headerBuf.length < 12; i += 1) {
          headerBuf.push(chunk[i] ?? 0)
        }
        if (headerBuf.length >= 12) {
          magicChecked = true
          if (detectImageMagicMime(Uint8Array.from(headerBuf)) !== consumed.payload.mimeType) {
            abortWith(415, 'invalid_image_content')
            finishResolve()
            return
          }
        }
      }
      try {
        let written = 0
        while (written < chunk.length) {
          written += fs.writeSync(fd, chunk, written, chunk.length - written)
        }
      } catch {
        abortWith(500, 'upload_write_failed')
        finishResolve()
      }
    })

    request.on('end', () => {
      void (async () => {
        if (finished) return
        clearBodyIdle()
        if (received === 0) {
          abortWith(400, 'empty_upload')
          finishResolve()
          return
        }
        if (
          !magicChecked &&
          detectImageMagicMime(Uint8Array.from(headerBuf)) !== consumed.payload.mimeType
        ) {
          abortWith(415, 'invalid_image_content')
          finishResolve()
          return
        }
        finished = true
        closeFd()
        if (!deps.isControlEnabled()) {
          unlinkQuietly(reserved.filePath)
          reserved.release()
          respond(response, 403, { error: 'control_disabled' }, { closeConnection: true })
          finishResolve()
          return
        }
        const stillActive = await deps.isDeviceActive(consumed.deviceId).catch(() => false)
        if (revoked || !stillActive || !deps.isControlEnabled()) {
          unlinkQuietly(reserved.filePath)
          reserved.release()
          const unauthorized = revoked || !stillActive
          respond(
            response,
            unauthorized ? 401 : 403,
            { error: unauthorized ? 'unauthorized' : 'control_disabled' },
            { closeConnection: true }
          )
          finishResolve()
          return
        }
        if (deps.canDeviceMutate) {
          const ok = await deps.canDeviceMutate(consumed.deviceId).catch(() => false)
          if (revoked || !ok || !deps.isControlEnabled()) {
            unlinkQuietly(reserved.filePath)
            reserved.release()
            const st = revoked ? 401 : 403
            const err = revoked ? 'unauthorized' : ok ? 'control_disabled' : 'insufficient_role'
            respond(response, st, { error: err }, { closeConnection: true })
            finishResolve()
            return
          }
        }
        committed = true
        const staged = deps.uploads.commitStaged({
          deviceId: consumed.deviceId,
          rootCwd: consumed.payload.rootCwd,
          mimeType: consumed.payload.mimeType,
          size: received,
          filePath: reserved.filePath,
        })
        reserved.release()
        respond(response, 200, {
          ok: true,
          uploadId: staged.id,
          mimeType: staged.mimeType,
          size: staged.size,
        })
        finishResolve()
      })()
    })

    request.on('error', () => {
      if (!finished) {
        abortWith(400, 'upload_aborted')
        finishResolve()
      }
    })

    request.on('close', () => {
      if (!finished) {
        abortWith(400, 'upload_aborted')
        finishResolve()
      }
    })
  })
}
