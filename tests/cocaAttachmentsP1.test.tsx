// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { render, waitFor } from '@solidjs/testing-library'
import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInteractiveDaemonHandles } from '../daemon/runtimeInteractive'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { ComposerAttachmentsRow } from '../src/components/composer/ComposerAttachmentsRow'
import { useAppFileManager } from '../src/hooks/useAppFileManager'
import { createWebAttachmentMethods } from '../src/lib/daemon/webCocaAttachments'
import type { WebTabState } from '../src/lib/daemon/webOpenPiState'
import type { ConversationAttachment } from '../src/lib/ipc/attachments'
import {
  addPendingAttachment,
  takePendingAttachments,
  trackPendingUpload,
} from '../src/lib/pendingAttachments'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.unstubAllGlobals()
  takePendingAttachments(1)
  takePendingAttachments(2)
  while (cleanups.length > 0) {
    await cleanups.pop()?.()
  }
})

describe('PR #522 Greptile P1 regressions', () => {
  it('deduplicates concurrent handleSend calls per session while uploads wait and releases lock on rejection', async () => {
    let finishUpload: ((att: ConversationAttachment) => void) | undefined
    const uploadPromise = new Promise<ConversationAttachment>((resolve) => {
      finishUpload = resolve
    })
    const tracked = trackPendingUpload(1, uploadPromise).then((att) => {
      addPendingAttachment(att)
    })

    let activeKey = 'durable://1'
    const [sessionKey, setSessionKey] = createSignal<string | null>('durable://1')
    const [cwd, setCwd] = createSignal('/repo')
    let rejectFirstSend = true
    const send = vi.fn(async () => {
      if (rejectFirstSend && activeKey === 'durable://1') {
        rejectFirstSend = false
        throw new Error('send failed')
      }
    })

    let fm: ReturnType<typeof useAppFileManager> | undefined
    const dispose = createRoot((d) => {
      fm = useAppFileManager({
        cwd,
        input: () => 'hello',
        send,
        sessionKey,
      })
      return d
    })
    cleanups.push(dispose)

    const first = fm?.handleSend()
    const duplicate = fm?.handleSend()

    // Another session can still send while session 1 is waiting on its upload.
    activeKey = 'durable://2'
    setSessionKey('durable://2')
    setCwd('/repo-2')
    flush()
    await fm?.handleSend()
    expect(send).toHaveBeenCalledTimes(1)

    activeKey = 'durable://1'
    setSessionKey('durable://1')
    setCwd('/repo')
    flush()
    finishUpload?.({
      id: 'aaaaaaaaaaaaaaaa-note.txt',
      conversationId: 1,
      name: 'note.txt',
      mimeType: 'text/plain',
      size: 5,
      path: '/tmp/note.txt',
      url: '/api/files/attachment/1/aaaaaaaaaaaaaaaa-note.txt',
      createdAt: '2026-12-24T00:00:00.000Z',
    })
    await tracked
    await Promise.all([first?.catch(() => undefined), duplicate])
    expect(send).toHaveBeenCalledTimes(2)

    // After the rejected send released the lock, retrying on session 1 succeeds.
    await fm?.handleSend()
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('hides upload UI and clears saved items for remote SSH conversations', async () => {
    const localSaved: ConversationAttachment = {
      id: 'bbbbbbbbbbbbbbbb-local.txt',
      conversationId: 1,
      name: 'local.txt',
      mimeType: 'text/plain',
      size: 5,
      path: '/tmp/local.txt',
      url: '/api/files/attachment/1/bbbbbbbbbbbbbbbb-local.txt',
      createdAt: '2026-12-24T00:00:00.000Z',
    }
    const listSpy = vi.fn(async () => [localSaved])
    vi.stubGlobal('openpi', {
      uploadConversationAttachment: vi.fn(),
      listConversationAttachments: listSpy,
      deleteConversationAttachment: vi.fn(),
    })

    const [cwd, setCwd] = createSignal('ssh://prod/%2Fapp')
    const { queryByLabelText, findByLabelText } = render(() => (
      <ComposerAttachmentsRow conversationId={1} cwd={cwd()} />
    ))
    flush()
    expect(queryByLabelText('Upload file attachment')).toBeNull()
    expect(listSpy).not.toHaveBeenCalled()

    setCwd('/local/repo')
    flush()
    await findByLabelText('Delete saved local.txt')
    expect(listSpy).toHaveBeenCalledTimes(1)

    setCwd('ssh://prod/%2Fapp')
    flush()
    await waitFor(() => {
      expect(queryByLabelText('Upload file attachment')).toBeNull()
      expect(queryByLabelText('Delete saved local.txt')).toBeNull()
    })
    expect(listSpy).toHaveBeenCalledTimes(1)
  })

  it('rejects remote SSH uploads in webCocaAttachments and mintAttachmentTicket', async () => {
    // SAFETY: only active conversation fields are read before the remote guard throws.
    const remoteState = {
      activeConversationId: 1,
      activeCwd: 'ssh://prod/%2Fapp',
      activeRootCwd: null,
      client: { requestJsonTicket: vi.fn(), putTicketBytes: vi.fn(), rpc: vi.fn() },
    } as unknown as WebTabState
    const webAttachments = createWebAttachmentMethods(remoteState)
    await expect(
      webAttachments.uploadConversationAttachment(
        1,
        new File(['hi'], 'note.txt', { type: 'text/plain' })
      )
    ).rejects.toThrow(/remote SSH/i)
    expect(remoteState.client.requestJsonTicket).not.toHaveBeenCalled()

    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-att-ssh-')))
    const dataDir = path.join(root, 'data')
    const wsDir = path.join(root, 'repo')
    fs.mkdirSync(dataDir, { recursive: true })
    fs.mkdirSync(wsDir, { recursive: true })
    const db = await openNodeSqliteDatabase(':memory:')
    const deviceStore = await RemoteDeviceStore.open(db)
    const auth = new RemoteAuth(deviceStore)
    const sessionIndex = await SessionIndexStore.open(db)
    await sessionIndex.upsertWorkspace('ssh://prod/%2Fapp')
    await sessionIndex.upsertWorkspace(wsDir)
    await sessionIndex.upsertDurableSession({
      path: 'durable://1',
      sessionId: 'durable-1',
      cwd: 'ssh://prod/%2Fapp',
      workspacePath: 'ssh://prod/%2Fapp',
      title: 'Remote SSH',
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
      durableConversationId: 1,
    })
    await sessionIndex.upsertDurableSession({
      path: 'durable://2',
      sessionId: 'durable-2',
      cwd: wsDir,
      workspacePath: wsDir,
      title: 'Local',
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
      durableConversationId: 2,
    })
    const interactive = createInteractiveDaemonHandles({
      dataDir,
      auth,
      sessionIndex,
      getDb: () => db,
      isControlEnabled: () => true,
    })
    cleanups.push(async () => {
      interactive.closeAll()
      await db.close()
      fs.rmSync(root, { recursive: true, force: true })
    })

    const remoteRes = await interactive.ticketRoutes.mintAttachmentTicket?.(1, {
      conversationId: 1,
      fileName: 'note.txt',
      mimeType: 'text/plain',
      size: 5,
    })
    expect(remoteRes).toEqual({ status: 400, body: { error: 'remote_attachments_unsupported' } })

    const localRes = await interactive.ticketRoutes.mintAttachmentTicket?.(1, {
      conversationId: 2,
      fileName: 'note.txt',
      mimeType: 'text/plain',
      size: 5,
    })
    expect(localRes?.status).toBe(200)
  })
})
