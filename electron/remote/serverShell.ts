import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RemoteRoute } from './allowlist'
import { respond } from './serverHttp'
import { serveShellFile, type ShellRoute } from './shell'
import { isResponseClosed } from './staticAsset'

export interface StaticShellOptions {
  readonly shellDir?: string
  readonly serveWebUi?: (
    request: IncomingMessage,
    pathname: string,
    response: ServerResponse
  ) => boolean | Promise<boolean>
}

export async function dispatchStaticRoute(
  handler: RemoteRoute['handler'],
  options: StaticShellOptions,
  request: IncomingMessage,
  pathname: string,
  response: ServerResponse
): Promise<boolean> {
  if (handler === 'shell') {
    if (options.serveWebUi) {
      if (!(await options.serveWebUi(request, pathname, response)) && !isResponseClosed(response)) {
        respond(response, 404, { error: 'shell_not_built' })
      }
      return true
    }
    if (!options.shellDir) {
      respond(response, 404, { error: 'shell_not_built' })
      return true
    }
    await serveShellFile(options.shellDir, pathname as ShellRoute, response, request)
    return true
  }
  if (handler === 'web-asset') {
    const served = options.serveWebUi
      ? await options.serveWebUi(request, pathname, response)
      : false
    if (!served && !isResponseClosed(response)) respond(response, 404, { error: 'not_found' })
    return true
  }
  return false
}
