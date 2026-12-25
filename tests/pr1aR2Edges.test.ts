import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileSessionStore } from '../daemon/fileSession'
import { createWebTabState } from '../src/lib/daemon/webOpenPiState'
import type { DaemonClient } from '../src/lib/daemon/daemonClient'
import type { SseFrame, SseStatus } from '../src/lib/daemon/sseStream'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'

let activeDb: UnifiedDatabase | null = null
const tempDirs: string[] = []

afterEach(async () => {
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('PR 1a R2 race & edge regressions', () => {
  it('refreshes file session after 404 fallback that happened during reconnect', async () => {
    const calls: Array<{
      conv: number | null | undefined
      onFrame: (f: SseFrame) => void
      onStatus?: (s: SseStatus) => void
    }> = []
    const openFileSession = vi.fn(async () => 1800)
    const client: DaemonClient = {
      baseUrl: 'http://127.0.0.1:8788',
      pair: vi.fn(),
      health: vi.fn(),
      capabilities: vi.fn(),
      rpc: vi.fn() as DaemonClient['rpc'],
      openEventsStream: vi.fn(({ conversationId, onFrame, onStatus }) => {
        calls.push({ conv: conversationId, onFrame, onStatus })
        return () => onStatus?.('closed')
      }),
      openGlobalEvents: vi.fn(() => vi.fn()),
      openConversationEvents: vi.fn(() => vi.fn()),
      openFileSession,
      closeFileSession: vi.fn(async () => undefined),
      ...STUB_DAEMON_TICKET_METHODS,
    }
    const state = createWebTabState(client)
    state.openConversationStream(42)
    calls[0]?.onStatus?.('reconnecting')
    calls[0]?.onStatus?.('closed')
    calls[0]?.onFrame({ event: 'not_found', data: {} })
    expect(calls[1]?.conv).toBeNull()
    calls[1]?.onStatus?.('connected')
    expect(openFileSession).toHaveBeenCalledTimes(1)
    state.dispose()
  })

  it('retains all 256 valid persisted file sessions on init()', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1a-fs-')))
    tempDirs.push(root)
    activeDb = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
    const store1 = new FileSessionStore({ db: activeDb.db, now: () => 1000, ttlMs: 60_000 })
    await store1.init()
    const tokens: string[] = []
    for (let i = 1; i <= 256; i += 1) {
      tokens.push((await store1.mintDurable(i)).token)
    }
    store1.clear()
    const store2 = new FileSessionStore({ db: activeDb.db, now: () => 2000, ttlMs: 60_000 })
    await store2.init()
    expect(await store2.verify(`coca_file_session=${tokens[0]}`, async () => true)).toBe(1)
    expect(await store2.verify(`coca_file_session=${tokens[255]}`, async () => true)).toBe(256)
  })
})
