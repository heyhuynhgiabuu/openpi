import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { respond } from '../server/remote/serverHttp'
import {
  checkUploadDeviceAccess,
  isTextAttachmentMime,
  parseUploadContentType,
  validateUploadContentLength,
} from './attachmentHttpHelpers'
import {
  isBlockedAttachmentFile,
  isExecutableMagic,
  isHtmlOrSvgTextPrefix,
  validateAttachmentContent,
} from './attachmentMime'
import type { ConversationAttachmentStore } from './attachmentStore'
import { unlinkQuietly } from './uploadFiles'

const UPLOAD_BODY_IDLE_MS = 30_000
const HEADER_CHECK_BYTES = 12
const TEXT_SNIFF_BYTES = 4096

export interface AttachmentPutDeps {
  readonly attachments: ConversationAttachmentStore
  readonly isControlEnabled: () => boolean
  readonly isDeviceActive: (deviceId: number) => Promise<boolean>
  readonly canDeviceMutate?: (deviceId: number) => Promise<boolean>
  readonly isAuthorizedConversation: (conversationId: number) => boolean | Promise<boolean>
}

/**
 * Handles streaming `PUT /api/attachments/:ticket` with single-use ticket consumption,
 * executable/HTML/SVG blocking, magic-byte or streaming fatal UTF-8 validation, quotas,
 * `O_EXCL | O_NOFOLLOW` writes, and cleanup on any failure or device revocation.
 */
export async function handleAttachmentPutStream(
  deps: AttachmentPutDeps,
  rawTicket: string,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const consumed = deps.attachments.tickets.consume(rawTicket)
  if (!consumed) {
    respond(response, 401, { error: 'invalid_ticket' }, { closeConnection: true })
    return
  }
  const accessDenied = await checkUploadDeviceAccess(deps, consumed.deviceId)
  if (accessDenied) {
    respond(response, accessDenied.status, { error: accessDenied.error }, { closeConnection: true })
    return
  }
  const { conversationId, fileName, mimeType, maxBytes } = consumed.payload
  if (!(await deps.isAuthorizedConversation(conversationId))) {
    respond(response, 404, { error: 'not_found' }, { closeConnection: true })
    return
  }
  const contentType = parseUploadContentType(request.headers['content-type'])
  if (contentType !== mimeType || isBlockedAttachmentFile(fileName, mimeType)) {
    respond(response, 415, { error: 'unsupported_media_type' }, { closeConnection: true })
    return
  }
  const lenCheck = validateUploadContentLength(request, maxBytes)
  if (!lenCheck.ok) {
    respond(response, lenCheck.status, { error: lenCheck.error }, { closeConnection: true })
    return
  }

  const reserved = deps.attachments.reserveIncoming(conversationId, fileName, maxBytes, mimeType)
  if (!reserved.ok) {
    respond(response, reserved.status, { error: reserved.error }, { closeConnection: true })
    return
  }
  let fd = -1
  try {
    fd = fs.openSync(
      reserved.tempPath,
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
  const textSample: number[] = []
  const textMode = isTextAttachmentMime(mimeType)
  const utf8Decoder = textMode ? new TextDecoder('utf-8', { fatal: true }) : null
  let received = 0
  let headerChecked = false
  let finished = false
  let committed = false
  let revoked = false
  let idleTimer: NodeJS.Timeout | null = null

  const clearIdle = () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
  }
  const closeFd = () => {
    if (fd === -1) return
    try {
      fs.closeSync(fd)
    } catch {
      // Ignore double close.
    }
    fd = -1
  }
  const abortWith = (status: number, error: string) => {
    if (finished) return
    finished = true
    clearIdle()
    closeFd()
    if (!committed) unlinkQuietly(reserved.tempPath)
    reserved.release()
    respond(response, status, { error }, { closeConnection: true })
    const timer = setTimeout(() => request.destroy(), 1_000)
    timer.unref()
    response.once('finish', () => {
      clearTimeout(timer)
      request.destroy()
    })
  }

  await new Promise<void>((resolve) => {
    const unregister = deps.attachments.registerActiveUpload(consumed.deviceId, () => {
      revoked = true
      if (finished) return
      abortWith(401, 'unauthorized')
      clearIdle()
      resolve()
    })
    const done = () => {
      unregister()
      clearIdle()
      resolve()
    }
    const resetIdle = () => {
      clearIdle()
      idleTimer = setTimeout(() => {
        abortWith(408, 'upload_timeout')
        done()
      }, UPLOAD_BODY_IDLE_MS)
      idleTimer.unref()
    }
    resetIdle()

    request.on('data', (chunk: Buffer) => {
      if (finished) return
      resetIdle()
      received += chunk.length
      if (received > maxBytes) {
        abortWith(413, 'attachment_too_large')
        done()
        return
      }
      if (!headerChecked) {
        for (let i = 0; i < chunk.length && headerBuf.length < HEADER_CHECK_BYTES; i += 1) {
          headerBuf.push(chunk[i] ?? 0)
        }
        if (headerBuf.length >= HEADER_CHECK_BYTES) {
          headerChecked = true
          const head = Uint8Array.from(headerBuf)
          if (
            isExecutableMagic(head) ||
            (!textMode && !validateAttachmentContent(mimeType, head))
          ) {
            abortWith(415, 'unsupported_media_type')
            done()
            return
          }
        }
      }
      if (textMode && utf8Decoder) {
        if (chunk.includes(0)) {
          abortWith(415, 'unsupported_media_type')
          done()
          return
        }
        try {
          utf8Decoder.decode(chunk, { stream: true })
        } catch {
          abortWith(415, 'unsupported_media_type')
          done()
          return
        }
        for (let i = 0; i < chunk.length && textSample.length < TEXT_SNIFF_BYTES; i += 1) {
          textSample.push(chunk[i] ?? 0)
        }
      }
      try {
        let written = 0
        while (written < chunk.length) {
          written += fs.writeSync(fd, chunk, written, chunk.length - written)
        }
      } catch {
        abortWith(500, 'upload_write_failed')
        done()
      }
    })

    request.on('end', () => {
      void (async () => {
        if (finished) return
        clearIdle()
        if (received === 0) {
          abortWith(400, 'empty_upload')
          done()
          return
        }
        if (!headerChecked) {
          const head = Uint8Array.from(headerBuf)
          if (
            isExecutableMagic(head) ||
            (!textMode && !validateAttachmentContent(mimeType, head))
          ) {
            abortWith(415, 'unsupported_media_type')
            done()
            return
          }
        }
        if (textMode && utf8Decoder) {
          try {
            utf8Decoder.decode()
          } catch {
            abortWith(415, 'unsupported_media_type')
            done()
            return
          }
          if (isHtmlOrSvgTextPrefix(Uint8Array.from(textSample))) {
            abortWith(415, 'unsupported_media_type')
            done()
            return
          }
        }
        finished = true
        closeFd()
        const failEnd = (status: number, error: string) => {
          unlinkQuietly(reserved.tempPath)
          reserved.release()
          respond(response, status, { error }, { closeConnection: true })
          done()
        }
        let denied: { status: 401 | 403; error: string } | null
        let authorized = false
        try {
          denied = revoked
            ? { status: 401, error: 'unauthorized' }
            : await checkUploadDeviceAccess(deps, consumed.deviceId)
          authorized = !revoked && !denied && (await deps.isAuthorizedConversation(conversationId))
        } catch {
          return failEnd(revoked ? 401 : 500, revoked ? 'unauthorized' : 'upload_failed')
        }
        if (revoked || denied || !authorized) {
          return failEnd(revoked ? 401 : denied ? denied.status : 404, 'upload_aborted')
        }
        try {
          fs.renameSync(reserved.tempPath, reserved.filePath)
        } catch {
          return failEnd(500, 'upload_commit_failed')
        }
        committed = true
        const attachment = deps.attachments.toSummary(
          conversationId,
          reserved.id,
          mimeType,
          received,
          Date.now()
        )
        reserved.release()
        respond(response, 200, { ok: true, attachment })
        done()
      })()
    })

    request.on('error', () => {
      if (!finished) {
        abortWith(400, 'upload_aborted')
        done()
      }
    })
    request.on('close', () => {
      if (!finished) {
        abortWith(400, 'upload_aborted')
        done()
      }
    })
  })
}
