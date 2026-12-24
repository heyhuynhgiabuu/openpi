import { z } from 'zod'
import type { PtyData, PtyExit } from '../ipc'
import { DaemonRpcError } from './daemonClient'

// Worst-case JSON-escaped control chars: 8_192 * 6 = 49_152 bytes (< 64 KiB WS maxPayload).
export const MAX_CLIENT_DATA_CHUNK = 8_192
export const MAX_RECONNECT_ATTEMPTS = 8

export const ptyInfoSchema = z.object({
  id: z.string().min(1),
  cwd: z.string().min(1),
  cols: z.number().int().min(1).max(500),
  rows: z.number().int().min(1).max(500),
  createdAt: z.number().int().nonnegative(),
  alive: z.boolean(),
  exitCode: z.number().int().nullable(),
})
export type WebPtyInfo = z.infer<typeof ptyInfoSchema>

export const serverMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('data'), data: z.string() }),
  z.object({ type: z.literal('exit'), code: z.number() }),
  z.object({ type: z.literal('error'), message: z.string() }),
])

export interface WebPtyClient {
  create(cwd: string, cols: number, rows: number): Promise<string>
  attach(ptyId: string): Promise<string>
  list(): Promise<WebPtyInfo[]>
  detach(id: string): void
  write(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  close(id: string): void
  onData(cb: (payload: PtyData) => void): () => void
  onExit(cb: (payload: PtyExit) => void): () => void
  dispose(): void
}

export interface WebPtyClientOptions {
  readonly webSocketCtor?: typeof WebSocket
}

export function splitSurrogateSafeChunks(data: string, maxLen = MAX_CLIENT_DATA_CHUNK): string[] {
  const chunks: string[] = []
  for (let i = 0; i < data.length;) {
    let end = Math.min(data.length, i + maxLen)
    if (end < data.length) {
      const code = data.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    chunks.push(data.slice(i, end))
    i = end
  }
  return chunks
}

export function isPtyNotFoundError(err: unknown): boolean {
  return err instanceof DaemonRpcError && (err.status === 404 || err.code === 'pty_not_found')
}

export interface PtyClientEntry {
  ws: WebSocket
  ready: boolean
  closed: boolean
  remoteClosed: boolean
  exitedRemotely: boolean
  exitEmitted: boolean
  needsClear: boolean
  pendingData: string[]
  pendingExitCode: number | null
  flushTimer: ReturnType<typeof setTimeout> | null
}

export function createPtyClientEntry(ws: WebSocket, needsClear: boolean): PtyClientEntry {
  return {
    ws,
    ready: false,
    closed: false,
    remoteClosed: false,
    exitedRemotely: false,
    exitEmitted: false,
    needsClear,
    pendingData: [],
    pendingExitCode: null,
    flushTimer: null,
  }
}

export function reconnectDelayMs(attempt: number): number {
  return 500 * Math.min(8, 2 ** attempt)
}
