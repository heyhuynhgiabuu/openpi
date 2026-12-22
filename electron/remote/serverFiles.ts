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

export function handleFileSessionMint(
  fileOpts: RemoteFileRouteOptions,
  deviceId: number,
  request: IncomingMessage,
  response: ServerResponse
): void {
  const { token, ttlSeconds } = fileOpts.fileSessions.mint(deviceId)
  const secure = isSecureRequest(request, fileOpts.trustProxy === true)
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'set-cookie': formatFileSessionSetCookie(token, ttlSeconds, secure),
  })
  response.end(JSON.stringify({ ok: true, ttlSeconds }))
}

export function handleFileSessionLogout(
  fileOpts: RemoteFileRouteOptions,
  state: BoundServerState,
  request: IncomingMessage,
  response: ServerResponse
): void {
  const originError = checkServerOrigin(fileOpts, request, state)
  if (originError) {
    respond(response, 403, { error: originError }, { closeConnection: true })
    return
  }
  fileOpts.fileSessions.revoke(request.headers.cookie)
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
  previewToken?: string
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
  if (previewToken !== undefined) {
    if (!fileOpts.servePreview) {
      respond(response, 501, { error: 'not_in_allowlist' })
      return
    }
    fileOpts.servePreview(previewToken, deviceId, response)
    return
  }
  await fileOpts.serveFile(request, response)
}

export async function dispatchFileRoute(
  handler: 'file-session' | 'file-logout' | 'files' | 'files-preview',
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
  previewToken?: string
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
    handleFileSessionLogout(fullOpts, state, request, response)
    return
  }
  if (handler === 'files' || handler === 'files-preview') {
    await handleFileRead(
      fullOpts,
      state,
      request,
      response,
      handler === 'files-preview' ? (previewToken ?? '') : undefined
    )
    return
  }
  if (deviceId === undefined) {
    respond(response, 401, { error: 'unauthorized' }, { closeConnection: true })
    return
  }
  handleFileSessionMint(fullOpts, deviceId, request, response)
}
