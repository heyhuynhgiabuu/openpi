import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  formatFileSessionClearCookie,
  formatFileSessionSetCookie,
  type FileSessionStore,
} from '../../daemon/fileSession'
import { firstForwardedProto } from '../../daemon/httpOrigin'
import { checkServerHost, checkServerOrigin, type BoundServerState } from './serverBind'
import { respond } from './serverHttp'

export interface RemoteFileRouteOptions {
  readonly fileSessions: FileSessionStore
  readonly serveFile: (request: IncomingMessage, response: ServerResponse) => Promise<void>
  readonly servePreview?: (token: string, deviceId: number, response: ServerResponse) => void
  readonly serveAttachment?: (
    conversationIdParam: string,
    idParam: string,
    request: IncomingMessage,
    response: ServerResponse
  ) => Promise<void>
  readonly serveArtifact?: (id: string, response: ServerResponse) => Promise<void>
  readonly serveExport?: (
    conversationIdParam: string,
    deviceId: number,
    response: ServerResponse
  ) => Promise<void>
  readonly isDeviceActive: (deviceId: number) => Promise<boolean>
  readonly trustProxy?: boolean
  readonly allowedOrigins?: readonly string[]
  readonly socketPath?: string
}

function isSecureRequest(request: IncomingMessage, trustProxy: boolean): boolean {
  return trustProxy && firstForwardedProto(request) === 'https'
}

function hasAllowedFetchSite(request: IncomingMessage): boolean {
  const raw = request.headers['sec-fetch-site']
  const header = Array.isArray(raw) ? raw[0] : raw
  if (typeof header !== 'string' || header.trim() === '') return true
  const value = header.trim().toLowerCase()
  return value === 'same-origin' || value === 'none'
}

export async function handleFileSessionMint(
  fileOpts: RemoteFileRouteOptions,
  deviceId: number,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const { token, ttlSeconds } = await fileOpts.fileSessions.mintDurable(deviceId)
  const secure = isSecureRequest(request, fileOpts.trustProxy === true)
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'set-cookie': formatFileSessionSetCookie(token, ttlSeconds, secure),
  })
  response.end(JSON.stringify({ ok: true, ttlSeconds }))
}

export async function handleFileSessionLogout(
  fileOpts: RemoteFileRouteOptions,
  state: BoundServerState,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const originError = checkServerOrigin(fileOpts, request, state)
  if (originError) {
    respond(response, 403, { error: originError }, { closeConnection: true })
    return
  }
  await fileOpts.fileSessions.revokeDurable(request.headers.cookie)
  const secure = isSecureRequest(request, fileOpts.trustProxy === true)
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'set-cookie': formatFileSessionClearCookie(secure),
  })
  response.end(JSON.stringify({ ok: true }))
}

export async function handleFileRead(
  fileOpts: RemoteFileRouteOptions,
  state: BoundServerState,
  request: IncomingMessage,
  response: ServerResponse,
  target?:
    | { kind: 'preview'; token: string }
    | { kind: 'attachment'; conversationId: string; id: string }
    | { kind: 'artifact'; id: string }
    | { kind: 'export'; id: string }
): Promise<void> {
  if (checkServerHost(fileOpts, request, state) !== null) {
    respond(response, 403, { error: 'forbidden_host' }, { closeConnection: true })
    return
  }
  if (!hasAllowedFetchSite(request)) {
    respond(response, 403, { error: 'forbidden_origin' }, { closeConnection: true })
    return
  }
  const deviceId = await fileOpts.fileSessions.verify(
    request.headers.cookie,
    fileOpts.isDeviceActive
  )
  if (deviceId === null) {
    respond(response, 401, { error: 'unauthorized' }, { closeConnection: true })
    return
  }
  if (target?.kind === 'preview') {
    if (!fileOpts.servePreview) {
      respond(response, 501, { error: 'not_in_allowlist' })
      return
    }
    fileOpts.servePreview(target.token, deviceId, response)
    return
  }
  if (target?.kind === 'attachment') {
    if (!fileOpts.serveAttachment) {
      respond(response, 501, { error: 'not_in_allowlist' })
      return
    }
    await fileOpts.serveAttachment(target.conversationId, target.id, request, response)
    return
  }
  if (target?.kind === 'artifact') {
    if (!fileOpts.serveArtifact) {
      respond(response, 501, { error: 'not_in_allowlist' })
      return
    }
    await fileOpts.serveArtifact(target.id, response)
    return
  }
  if (target?.kind === 'export') {
    if (!fileOpts.serveExport) {
      respond(response, 501, { error: 'not_in_allowlist' })
      return
    }
    await fileOpts.serveExport(target.id, deviceId, response)
    return
  }
  await fileOpts.serveFile(request, response)
}

export type FileRouteHandler =
  | 'file-session'
  | 'file-logout'
  | 'files'
  | 'files-preview'
  | 'files-attachment'
  | 'files-artifact'
  | 'files-export'

export function isFileRouteHandler(
  handler: string
): handler is Exclude<FileRouteHandler, 'file-session'> {
  return (
    handler === 'file-logout' ||
    handler === 'files' ||
    handler === 'files-preview' ||
    handler === 'files-attachment' ||
    handler === 'files-artifact' ||
    handler === 'files-export'
  )
}

export async function dispatchFileRoute(
  handler: FileRouteHandler,
  options: {
    fileRoutes?: Omit<RemoteFileRouteOptions, 'trustProxy' | 'allowedOrigins' | 'socketPath'>
    trustProxy?: boolean
    allowedOrigins?: readonly string[]
    socketPath?: string
  },
  state: BoundServerState,
  request: IncomingMessage,
  response: ServerResponse,
  deviceId?: number,
  params?: { token?: string; id?: string; conversationId?: string }
): Promise<void> {
  if (!options.fileRoutes) {
    respond(response, 501, { error: 'not_in_allowlist' })
    return
  }
  const fullOpts: RemoteFileRouteOptions = {
    ...options.fileRoutes,
    trustProxy: options.trustProxy,
    allowedOrigins: options.allowedOrigins,
    socketPath: options.socketPath,
  }
  if (handler === 'file-logout') {
    await handleFileSessionLogout(fullOpts, state, request, response)
    return
  }
  if (
    handler === 'files' ||
    handler === 'files-preview' ||
    handler === 'files-attachment' ||
    handler === 'files-artifact' ||
    handler === 'files-export'
  ) {
    const target =
      handler === 'files-preview'
        ? { kind: 'preview' as const, token: params?.token ?? '' }
        : handler === 'files-attachment'
          ? {
              kind: 'attachment' as const,
              conversationId: params?.conversationId ?? '',
              id: params?.id ?? '',
            }
          : handler === 'files-artifact'
            ? { kind: 'artifact' as const, id: params?.id ?? '' }
            : handler === 'files-export'
              ? { kind: 'export' as const, id: params?.id ?? '' }
              : undefined
    await handleFileRead(fullOpts, state, request, response, target)
    return
  }
  if (deviceId === undefined) {
    respond(response, 401, { error: 'unauthorized' }, { closeConnection: true })
    return
  }
  await handleFileSessionMint(fullOpts, deviceId, request, response)
}
