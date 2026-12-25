import type { ServerResponse } from 'node:http'
import type { ArtifactStore } from '../server/services/artifactStore'
import { PREVIEW_CSP, PREVIEW_PERMISSIONS_POLICY } from '../server/services/previewPolicy'
import { ARTIFACT_ID_RE } from '../src/lib/ipc/sandboxedArtifacts'

export interface ServeArtifactOptions {
  readonly artifactStore: ArtifactStore
  readonly isAuthorizedConversation: (conversationId: number) => boolean | Promise<boolean>
}

function writeNotFound(response: ServerResponse): void {
  response.writeHead(404, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end('Artifact not found')
}

/**
 * Serves persisted HTML artifacts for `GET /api/files/artifact/:id` after file-cookie auth.
 * Always enforces opaque-origin `sandbox allow-scripts; PREVIEW_CSP` (`connect-src 'none'`).
 */
export async function serveAuthorizedArtifactRequest(
  options: ServeArtifactOptions,
  rawId: string,
  response: ServerResponse
): Promise<void> {
  if (!ARTIFACT_ID_RE.test(rawId)) {
    writeNotFound(response)
    return
  }
  const artifact = await options.artifactStore.getForServe(rawId)
  if (!artifact || !(await options.isAuthorizedConversation(artifact.conversationId))) {
    writeNotFound(response)
    return
  }
  const body = Buffer.from(artifact.html, 'utf8')
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `sandbox allow-scripts; ${PREVIEW_CSP}`,
    'permissions-policy': PREVIEW_PERMISSIONS_POLICY,
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'private, no-store',
    'content-length': String(body.byteLength),
  })
  response.end(body)
}
