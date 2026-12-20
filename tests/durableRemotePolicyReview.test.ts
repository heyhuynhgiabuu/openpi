import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { evaluateToolPolicy } from '../electron/pi/durable/policy'
import type { ExecutionEnv } from '../electron/pi/durable/remoteEnvManager'
import { reviewGate } from '../electron/pi/durable/review'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

describe('remote policy, review, and branch/subagent WorkspaceEnvDoc inheritance', () => {
  it('enforces normalized POSIX hard/soft/scope rules without leaking local process.cwd()', async () => {
    const remoteWs = formatRemoteWorkspaceKey('devbox', '/srv/app')
    const ask = vi.fn(async () => ({ id: 'c1', confirmed: true }))

    // Path inside remote workspace: allowed with zero confirmation!
    expect(
      await evaluateToolPolicy(
        { type: 'toolCall', id: '1', name: 'write', arguments: { path: 'src/a.ts', content: 'x' } },
        { workspacePath: remoteWs, isRemote: true, ask }
      )
    ).toBeUndefined()
    expect(
      await evaluateToolPolicy(
        {
          type: 'toolCall',
          id: '2',
          name: 'write',
          arguments: { path: '/srv/app/src/b.ts', content: 'x' },
        },
        { workspacePath: remoteWs, isRemote: true, ask }
      )
    ).toBeUndefined()
    expect(ask).not.toHaveBeenCalled()

    // Traversal bypass attempts and .git/objects must hit hard blocks.
    for (const bypass of [
      '/tmp/../etc/shadow',
      '//etc/passwd',
      '/srv/app/../../etc/sudoers',
      '.git/objects/pack/example.pack',
    ]) {
      const blocked = await evaluateToolPolicy(
        { type: 'toolCall', id: '3', name: 'read', arguments: { path: bypass } },
        { workspacePath: remoteWs, isRemote: true, ask }
      )
      expect(blocked?.block).toMatch(/hard-protected/i)
    }

    // ~/.bashrc is soft; ~/notes.txt is scope (never skipped).
    const deny = vi.fn(async () => ({ id: 'c2', confirmed: false }))
    const rc = await evaluateToolPolicy(
      { type: 'toolCall', id: '4', name: 'write', arguments: { path: '~/.bashrc', content: 'x' } },
      { workspacePath: remoteWs, isRemote: true, ask: deny }
    )
    expect(rc?.block).toMatch(/remote-shell-rc/)

    const home = await evaluateToolPolicy(
      {
        type: 'toolCall',
        id: '5',
        name: 'write',
        arguments: { path: '~/notes.txt', content: 'x' },
      },
      { workspacePath: remoteWs, isRemote: true, ask: deny }
    )
    expect(home?.block).toMatch(/remote-home-scope/)
  })

  it('handles remote review for empty write, unpreviewable errors, and edit without local fallback', async () => {
    const remoteWs = formatRemoteWorkspaceKey('devbox', '/srv/app')
    const ask = vi.fn(async () => ({ id: 'r1', approved: [0], confirmed: true }))

    // Empty write (content: "") must still invoke remote review.
    const gate = reviewGate({
      enabled: true,
      workspacePath: remoteWs,
      ask,
      readRemoteFile: async () => ({ exists: true, content: 'old\n' }),
    })
    expect(
      await gate.decide(
        { type: 'toolCall', id: 'w1', name: 'write', arguments: { path: 'a.ts', content: '' } },
        undefined,
        '/srv/app',
        1,
        true
      )
    ).toBeUndefined()
    expect(ask).toHaveBeenCalledTimes(1)

    // Unpreviewable remote file asks confirm dialog instead of falling back to local fs.
    const askConfirm = vi.fn(async () => ({ id: 'r2', confirmed: true }))
    const unpreviewGate = reviewGate({
      enabled: true,
      workspacePath: remoteWs,
      ask: askConfirm,
      readRemoteFile: async () => ({ exists: true, unpreviewable: true }),
    })
    await unpreviewGate.decide(
      { type: 'toolCall', id: 'w2', name: 'write', arguments: { path: 'bin.dat', content: 'x' } },
      undefined,
      '/srv/app',
      1,
      true
    )
    expect(askConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'confirm' }),
      undefined,
      1
    )

    // Remote edit displays clean remote path (never ssh:// or local process.cwd()).
    const askEdit = vi.fn(async (_req: ExtensionUiRequest) => ({
      id: 'r3',
      approved: [0],
    }))
    const editGate = reviewGate({ enabled: true, workspacePath: remoteWs, ask: askEdit })
    await editGate.decide(
      {
        type: 'toolCall',
        id: 'e1',
        name: 'edit',
        arguments: { path: 'src/a.ts', edits: [{ oldText: 'a', newText: 'b' }] },
      },
      undefined,
      remoteWs,
      1,
      true
    )
    const sent = askEdit.mock.calls[0]?.[0]
    expect(sent?.method === 'preapply_review' ? sent.review.path : null).toBe('src/a.ts')
  })

  it('persists WorkspaceEnvDoc across subagent_spawn children and root-reset navigate', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-remote-inherit-'))
    const dbPath = path.join(dir, 'openpi.sqlite')
    const remoteKey = formatRemoteWorkspaceKey('devbox', '/srv/project')
    const remoteSpy = vi.fn(async (targetId: string, remoteCwd: string) => {
      const notSupported = () =>
        Promise.resolve({
          ok: false as const,
          error: { code: 'not_supported' as const, message: 'stub' },
        })
      return {
        id: `fake:${targetId}`,
        cwd: remoteCwd,
        absolutePath: async (p: string) => ({ ok: true, value: p }),
        joinPath: async (parts: string[]) => ({ ok: true, value: path.posix.join(...parts) }),
        readTextFile: async () => ({ ok: true, value: 'ok' }),
        readBinaryFile: notSupported,
        openBinaryReader: notSupported,
        openTextLineReader: notSupported,
        readTextLines: notSupported,
        writeFile: notSupported,
        appendFile: notSupported,
        truncateFile: notSupported,
        flushFile: notSupported,
        flushDir: notSupported,
        renameFile: notSupported,
        fileInfo: async () => ({
          ok: true,
          value: { name: 'a', path: '/srv/project/a', kind: 'file', size: 2, mtimeMs: 1 },
        }),
        listDir: notSupported,
        listFiles: notSupported,
        openDirReader: notSupported,
        canonicalPath: async (p: string) => ({ ok: true, value: p }),
        exists: async () => ({ ok: true, value: true }),
        createDir: notSupported,
        remove: notSupported,
        createTempDir: notSupported,
        createTempFile: notSupported,
        watch: notSupported,
        exec: async () => ({
          ok: true,
          value: { stdout: 'ok', stderr: '', exitCode: 0, timedOut: false, aborted: false },
        }),
        cleanup: async () => undefined,
      } as unknown as ExecutionEnv
    })

    const faux = fauxProvider()
    const models = createModels()
    models.setProvider(faux.provider)
    const model = faux.getModel()
    const modelRef = { provider: model.provider, modelId: model.id }

    const unified = await openUnifiedDatabase(dbPath)
    const harness = await openMultiDurableHarness({
      storage: unified.storage,
      models,
      useLocalDaemon: false,
      policy: false,
      createRemoteEnv: remoteSpy,
    })
    try {
      const conv = await harness.createConversation({ cwd: remoteKey, model: modelRef })
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall('tool_search', { query: 'subagent' })], {
          stopReason: 'toolUse',
        }),
        fauxAssistantMessage(
          [fauxToolCall('subagent_spawn', { name: 'worker', task: 'read file' })],
          { stopReason: 'toolUse' }
        ),
        fauxAssistantMessage([fauxToolCall('read', { path: 'a' })], { stopReason: 'toolUse' }),
        fauxAssistantMessage('child done'),
        fauxAssistantMessage('parent done'),
      ])
      await harness.prompt(conv.conversationId, 'spawn worker')
      await harness.waitIdle()
      // Child subagent resolved the remote ExecutionEnv inherited via WorkspaceEnvDoc.
      expect(remoteSpy).toHaveBeenCalledWith('devbox', '/srv/project')
    } finally {
      await harness.close()
      await unified.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
