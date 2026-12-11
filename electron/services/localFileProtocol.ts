import { pathToFileURL } from 'node:url'
import { net, protocol } from 'electron'
import { resolveLocalFileRequest } from './localFileResolve'
import { handlePreviewProtocol, previewSchemeDefinition } from './previewProtocol'

export function registerLocalFileScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'localfile', privileges: { secure: true, standard: false, supportFetchAPI: false } },
    previewSchemeDefinition(),
  ])
}

export function handleLocalFileProtocol(getCwd: () => string | null): void {
  handlePreviewProtocol()
  protocol.handle('localfile', (request) => {
    const resolved = resolveLocalFileRequest(request.url, getCwd())
    if (resolved.type === 'error')
      return new Response(resolved.message, { status: resolved.status })
    return net.fetch(pathToFileURL(resolved.filePath).toString())
  })
}
