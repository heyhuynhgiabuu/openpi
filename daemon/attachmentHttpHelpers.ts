import type { IncomingMessage } from 'node:http'

export function parseUploadContentType(raw: string | string[] | undefined): string | null {
  const header = Array.isArray(raw) ? raw[0] : raw
  if (typeof header !== 'string') return null
  const mime = header.split(';')[0]?.trim().toLowerCase() ?? ''
  return mime.length > 0 ? mime : null
}

export function validateUploadContentLength(
  request: IncomingMessage,
  maxBytes: number
): { ok: true } | { ok: false; status: 400 | 413; error: string } {
  let count = 0
  let rawValue: string | null = null
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    if (request.rawHeaders[i]?.toLowerCase() === 'content-length') {
      count += 1
      rawValue = request.rawHeaders[i + 1] ?? ''
    }
  }
  if (count === 0) return { ok: true }
  if (count > 1 || rawValue === null || !/^\d+$/.test(rawValue.trim())) {
    return { ok: false, status: 400, error: 'invalid_content_length' }
  }
  const parsed = Number(rawValue.trim())
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return { ok: false, status: 400, error: 'invalid_content_length' }
  }
  if (parsed > maxBytes) return { ok: false, status: 413, error: 'attachment_too_large' }
  return { ok: true }
}

export function isTextAttachmentMime(mime: string): boolean {
  return mime.startsWith('text/') || /\/(?:json|xml|yaml|x-yaml)$/.test(mime)
}

export async function checkUploadDeviceAccess(
  deps: {
    readonly isControlEnabled: () => boolean
    readonly isDeviceActive: (deviceId: number) => Promise<boolean>
    readonly canDeviceMutate?: (deviceId: number) => Promise<boolean>
  },
  deviceId: number
): Promise<{ status: 401 | 403; error: string } | null> {
  if (!deps.isControlEnabled()) return { status: 403, error: 'control_disabled' }
  const active = await deps.isDeviceActive(deviceId).catch(() => false)
  if (!active) return { status: 401, error: 'unauthorized' }
  if (deps.canDeviceMutate) {
    const allowed = await deps.canDeviceMutate(deviceId).catch(() => false)
    if (!allowed) return { status: 403, error: 'insufficient_role' }
  }
  return deps.isControlEnabled() ? null : { status: 403, error: 'control_disabled' }
}
