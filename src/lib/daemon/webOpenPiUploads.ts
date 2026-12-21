import type { PromptImage } from '../ipc'
import type { DaemonClient } from './daemonClient'
import { decodeBase64ToBytes } from './daemonTickets'

const EXT_BY_MIME: Record<PromptImage['mimeType'], string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

/**
 * Uploads attached `PromptImage[]` through `POST /api/uploads/ticket` + `PUT /api/uploads/:ticket`
 * so Web mode supports full 8 MB image attachments without hitting the 4 MB JSON RPC limit.
 */
export async function uploadPromptImages(
  client: DaemonClient,
  cwd: string,
  images: readonly PromptImage[]
): Promise<string[]> {
  const uploadIds: string[] = []
  for (let i = 0; i < images.length; i += 1) {
    const img = images[i]
    if (!img) continue
    const bytes = decodeBase64ToBytes(img.data)
    const ticket = await client.requestUploadTicket({
      cwd,
      fileName: `attachment-${i + 1}.${EXT_BY_MIME[img.mimeType]}`,
      mimeType: img.mimeType,
      size: bytes.byteLength,
    })
    const uploaded = await client.uploadTicketBytes(ticket.ticket, img.mimeType, bytes)
    uploadIds.push(uploaded.uploadId)
  }
  return uploadIds
}
