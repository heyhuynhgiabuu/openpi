import type { DaemonClient } from '../src/lib/daemon/daemonClient'

export const STUB_DAEMON_TICKET_METHODS: Pick<
  DaemonClient,
  | 'requestPtyTicket'
  | 'requestPtyAttachTicket'
  | 'buildPtyWsUrl'
  | 'buildPtyAttachWsUrl'
  | 'requestUploadTicket'
  | 'uploadTicketBytes'
  | 'requestJsonTicket'
  | 'putTicketBytes'
> = {
  requestPtyTicket: async () => ({
    ok: true,
    ticket: 'stub-pty-ticket-0123456789abcdef',
    expiresAt: Date.now() + 30_000,
    ttlSeconds: 30,
  }),
  requestPtyAttachTicket: async (ptyId) => ({
    ok: true,
    ticket: 'stub-pty-attach-ticket-0123456789',
    expiresAt: Date.now() + 30_000,
    ttlSeconds: 30,
    ptyId,
    wsPath: `/api/v1/pty/${encodeURIComponent(ptyId)}/attach`,
  }),
  buildPtyWsUrl: (ticket) => `ws://127.0.0.1:8788/api/pty/ws?ticket=${ticket}`,
  buildPtyAttachWsUrl: (ptyId, ticket) =>
    `ws://127.0.0.1:8788/api/v1/pty/${encodeURIComponent(ptyId)}/attach?ticket=${ticket}`,
  requestUploadTicket: async (_input) => ({
    ok: true,
    ticket: 'stub-upload-ticket-0123456789abcd',
    uploadUrl: '/api/uploads/stub-upload-ticket-0123456789abcd',
    expiresAt: Date.now() + 30_000,
    ttlSeconds: 30,
    maxBytes: 8 * 1024 * 1024,
  }),
  uploadTicketBytes: async (_ticket, mimeType, bytes) => ({
    ok: true,
    uploadId: 'stub-upload-id-0123456789abcdef',
    mimeType,
    size: bytes.byteLength,
  }),
  requestJsonTicket: async () => {
    throw new Error('requestJsonTicket not stubbed')
  },
  putTicketBytes: async () => {
    throw new Error('putTicketBytes not stubbed')
  },
}
