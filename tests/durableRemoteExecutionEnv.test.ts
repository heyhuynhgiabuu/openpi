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
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

function makeFakeRemoteEnv(
  targetId: string,
  remoteCwd: string,
  files: Record<string, string>,
  execLog: Array<{ targetId: string; cwd: string; cmd: string }>
): ExecutionEnv {
  const notSupported = () =>
    Promise.resolve({
      ok: false as const,
      error: { code: 'not_supported' as const, message: 'stub' },
    })
  return {
    id: `fake-remote:${targetId}`,
    cwd: remoteCwd,
    absolutePath: async (p: string) => ({
      ok: true,
      value: p.startsWith('/') ? p : path.posix.join(remoteCwd, p),
    }),
    joinPath: async (parts: string[]) => ({ ok: true, value: path.posix.join(...parts) }),
    readTextFile: async (p: string) => {
      const resolved = p.startsWith('/') ? p : path.posix.join(remoteCwd, p)
      const text = files[resolved]
      return text !== undefined
        ? { ok: true, value: text }
        : { ok: false, error: { code: 'not_found', message: `ENOENT: ${resolved}` } }
    },
    readBinaryFile: notSupported,
    openBinaryReader: notSupported,
    openTextLineReader: notSupported,
    readTextLines: notSupported,
    writeFile: async (p: string, content: string | Uint8Array) => {
      const resolved = p.startsWith('/') ? p : path.posix.join(remoteCwd, p)
      files[resolved] =
        typeof content === 'string' ? content : Buffer.from(content).toString('utf-8')
      return { ok: true, value: undefined }
    },
    appendFile: notSupported,
    truncateFile: notSupported,
    flushFile: notSupported,
    flushDir: notSupported,
    renameFile: notSupported,
    fileInfo: async (p: string) => {
      const resolved = p.startsWith('/') ? p : path.posix.join(remoteCwd, p)
      const text = files[resolved]
      if (text === undefined) return { ok: false, error: { code: 'not_found', message: 'ENOENT' } }
      return {
        ok: true,
        value: {
          name: path.posix.basename(resolved),
          path: resolved,
          kind: 'file',
          size: Buffer.byteLength(text),
          mtimeMs: 1,
        },
      }
    },
    listDir: notSupported,
    listFiles: notSupported,
    openDirReader: notSupported,
    canonicalPath: async (p: string) => ({
      ok: true,
      value: p.startsWith('/') ? p : path.posix.join(remoteCwd, p),
    }),
    exists: async (p: string) => {
      const resolved = p.startsWith('/') ? p : path.posix.join(remoteCwd, p)
      return { ok: true, value: resolved in files }
    },
    createDir: notSupported,
    remove: notSupported,
    createTempDir: notSupported,
    createTempFile: notSupported,
    watch: notSupported,
    exec: async (
      cmd: string | readonly string[],
      options?: { cwd?: string; onOutput?: (text: string) => void }
    ) => {
      const command = typeof cmd === 'string' ? cmd : cmd.join(' ')
      execLog.push({ targetId, cwd: options?.cwd ?? remoteCwd, cmd: command })
      const text = `remote:${targetId}:${command}\n`
      options?.onOutput?.(text)
      return {
        ok: true,
        value: { stdout: text, stderr: '', exitCode: 0, timedOut: false, aborted: false },
      }
    },
    cleanup: async () => undefined,
  } as unknown as ExecutionEnv
}

describe('durable remote ExecutionEnv routing & safety', () => {
  it('routes remote conversations to remote ExecutionEnv, persists WorkspaceEnvDoc across reopen, and isolates bash runners', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-remote-env-'))
    const dbPath = path.join(dir, 'openpi.sqlite')
    const localCwd = path.join(dir, 'local-ws')
    fs.mkdirSync(localCwd, { recursive: true })
    const remoteKey = formatRemoteWorkspaceKey('devbox', '/srv/project')
    const remoteFiles: Record<string, string> = { '/srv/project/hello.txt': 'hello from remote\n' }
    const execLog: Array<{ targetId: string; cwd: string; cmd: string }> = []

    const faux = fauxProvider()
    const models = createModels()
    models.setProvider(faux.provider)
    const model = faux.getModel()
    const modelRef = { provider: model.provider, modelId: model.id }

    const unified1 = await openUnifiedDatabase(dbPath)
    const h1 = await openMultiDurableHarness({
      storage: unified1.storage,
      models,
      useLocalDaemon: false,
      policy: false,
      createRemoteEnv: async (targetId, remoteCwd) =>
        makeFakeRemoteEnv(targetId, remoteCwd, remoteFiles, execLog),
    })

    let remoteConvId = 0
    try {
      const localConv = await h1.createConversation({ cwd: localCwd, model: modelRef })
      const remoteConv = await h1.createConversation({ cwd: remoteKey, model: modelRef })
      remoteConvId = remoteConv.conversationId

      // Remote bash runs on remote ExecutionEnv; local bash runs locally.
      const remoteBash = await h1.executeBash(remoteConvId, 'pwd')
      expect(remoteBash.output).toContain('remote:devbox:pwd')
      expect(execLog).toEqual([{ targetId: 'devbox', cwd: '/srv/project', cmd: 'pwd' }])

      const localBash = await h1.executeBash(localConv.conversationId, 'echo local-ok')
      expect(localBash.output).toContain('local-ok')

      // Agent tool call inside remote conversation reads from remote ExecutionEnv.
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall('read', { path: 'hello.txt' })], {
          stopReason: 'toolUse',
        }),
        fauxAssistantMessage('Read remote file ok'),
      ])
      await h1.prompt(remoteConvId, 'read hello.txt')
      await h1.waitIdle()
    } finally {
      await h1.close()
      await unified1.close()
    }

    // Reopen on same openpi.sqlite — WorkspaceEnvDoc persists without re-passing remoteKey to Harness!
    const unified2 = await openUnifiedDatabase(dbPath)
    const createRemoteSpy = vi.fn(async (targetId: string, remoteCwd: string) =>
      makeFakeRemoteEnv(targetId, remoteCwd, remoteFiles, execLog)
    )
    const h2 = await openMultiDurableHarness({
      storage: unified2.storage,
      models,
      useLocalDaemon: false,
      policy: false,
      createRemoteEnv: createRemoteSpy,
    })
    try {
      await h2.openConversation({ conversationId: remoteConvId, cwd: remoteKey })
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall('read', { path: 'hello.txt' })], {
          stopReason: 'toolUse',
        }),
        fauxAssistantMessage('Still remote after reopen'),
      ])
      await h2.prompt(remoteConvId, 'read again')
      await h2.waitIdle()
      expect(createRemoteSpy).toHaveBeenCalledWith('devbox', '/srv/project')
      h2.evictRemoteTarget('devbox')
    } finally {
      await h2.close()
      await unified2.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)

  it('fails closed on protected remote paths and uses async readRemoteFile for remote review', async () => {
    const res = await evaluateToolPolicy(
      {
        type: 'toolCall',
        id: 'tc-policy-1',
        name: 'write',
        arguments: { path: '~/.ssh/authorized_keys', content: 'x' },
      },
      {
        workspacePath: formatRemoteWorkspaceKey('devbox', '/srv/app'),
        isRemote: true,
        ask: async () => ({ id: '1', confirmed: true }),
      }
    )
    expect(res).toEqual(
      expect.objectContaining({ block: expect.stringMatching(/hard-protected/i) })
    )

    const askReview = vi.fn(async () => ({
      id: 'r1',
      approved: [0],
    }))
    const gate = reviewGate({
      enabled: true,
      workspacePath: formatRemoteWorkspaceKey('devbox', '/srv/app'),
      ask: askReview,
      readRemoteFile: async () => ({ exists: true, content: 'const x = 1\n' }),
    })
    const reviewVerdict = await gate.decide(
      {
        type: 'toolCall',
        id: 'tc-review-1',
        name: 'write',
        arguments: { path: 'app.ts', content: 'const x = 2\n' },
      },
      undefined,
      undefined,
      42
    )
    expect(reviewVerdict).toBeUndefined()
    expect(askReview).toHaveBeenCalledTimes(1)

    // Missing SSH target must fail closed (never fall back to local ExecutionEnv).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-remote-failclosed-'))
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    const faux = fauxProvider()
    const models = createModels()
    models.setProvider(faux.provider)
    const model = faux.getModel()
    const harness = await openMultiDurableHarness({
      storage: unified.storage,
      models,
      useLocalDaemon: false,
      policy: false,
      resolveSshTarget: async () => null,
    })
    try {
      const conv = await harness.createConversation({
        cwd: formatRemoteWorkspaceKey('deleted-target', '/srv/app'),
        model: { provider: model.provider, modelId: model.id },
      })
      await expect(harness.executeBash(conv.conversationId, 'pwd')).rejects.toThrow(
        /not configured or was deleted/
      )
    } finally {
      await harness.close()
      await unified.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)
})
