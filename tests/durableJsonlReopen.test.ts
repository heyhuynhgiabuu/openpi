import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../electron/session/durableMainHost'
import { parseDurableSessionPath } from '../electron/session/durablePath'
import { SessionIndexStore } from '../electron/session/sessionIndex'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))

vi.mock('../electron/session/durableMainLifecycle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/session/durableMainLifecycle')>()
  return {
    ...actual,
    openMainModelsRuntime: async () => {
      const faux = fauxProvider({ models: [{ id: 'faux-base', reasoning: false }] })
      const models = createModels()
      models.setProvider(faux.provider)
      const primary = faux.getModel('faux-base')
      if (!primary) throw new Error('missing faux model')
      return {
        models,
        chooseModel: async () => ({
          provider: primary.provider,
          modelId: primary.id,
          model: primary,
        }),
        getProviders: async () => [],
        setApiKey: async () => undefined,
        removeApiKey: async () => undefined,
        reload: async () => undefined,
        diagnostics: () => [],
      }
    },
  }
})

function writeJsonl(filePath: string, cwd: string): void {
  const lines = [
    { type: 'session', version: 3, id: 'sess-v3', timestamp: '2026-01-01T00:00:00Z', cwd },
    {
      type: 'message',
      id: 'm1',
      parentId: null,
      timestamp: '2026-01-01T00:00:01Z',
      message: { role: 'user', content: 'hello from v3' },
    },
    {
      type: 'message',
      id: 'm2',
      parentId: 'm1',
      timestamp: '2026-01-01T00:00:02Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'hi back' }],
        provider: 'faux',
        model: 'faux-base',
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
      },
    },
  ]
  fs.writeFileSync(filePath, lines.map((line) => JSON.stringify(line)).join('\n'), 'utf-8')
}

describe('opening a JSONL session file', () => {
  let rootDir: string
  let unified: UnifiedDatabase | null = null
  let sessionIndex: SessionIndexStore | null = null
  let host: DurableMainHost | null = null

  beforeEach(async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-jsonl-reopen-'))
    const agentDir = path.join(rootDir, 'agent')
    fs.mkdirSync(agentDir, { recursive: true })
    unified = await openUnifiedDatabase(path.join(rootDir, 'openpi.sqlite'))
    sessionIndex = await SessionIndexStore.open(unified.db)
    host = createDurableMainHost({
      unifiedDb: unified,
      sessionIndex,
      getAgentDir: () => agentDir,
      emitSidecarMessage: () => undefined,
      emitLoginEvent: () => undefined,
      log: () => undefined,
    })
  })

  afterEach(async () => {
    await host?.close().catch(() => undefined)
    await unified?.close().catch(() => undefined)
    host = null
    sessionIndex = null
    unified = null
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  it('reopens the imported conversation instead of importing the file again', async () => {
    if (!host || !sessionIndex) throw new Error('host not opened')
    const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'ws-')))
    const jsonl = path.join(rootDir, 'legacy.jsonl')
    writeJsonl(jsonl, workspace)

    const first = await host.startSession(workspace, { sessionFile: jsonl })
    const firstId = parseDurableSessionPath(first.sessionFile ?? '')
    expect(firstId).not.toBeNull()
    expect(await sessionIndex.findDurableSessionByJsonl(jsonl)).toBe(firstId)
    expect(sessionIndex.getSessionTitle(first.sessionFile ?? '')).toBe('hello from v3')

    const second = await host.startSession(workspace, { sessionFile: jsonl })
    expect(second.sessionFile).toBe(first.sessionFile)
    const rows = await unified?.db.all<{ path: string }>(
      'select path from sessions where imported_from_jsonl = ?',
      jsonl
    )
    expect(rows?.map((row) => row.path)).toEqual([first.sessionFile])
  })

  it('imports once when two opens of the same file overlap', async () => {
    if (!host || !sessionIndex) throw new Error('host not opened')
    const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'ws-')))
    const jsonl = path.join(rootDir, 'double-click.jsonl')
    writeJsonl(jsonl, workspace)

    const [a, b] = await Promise.all([
      host.startSession(workspace, { sessionFile: jsonl }),
      host.startSession(workspace, { sessionFile: jsonl }),
    ])
    expect(a.sessionFile).toBe(b.sessionFile)
    const rows = await unified?.db.all<{ path: string }>(
      'select path from sessions where imported_from_jsonl = ?',
      jsonl
    )
    expect(rows?.map((row) => row.path)).toEqual([a.sessionFile])
  })

  it('does not record an invalid JSONL file as imported', async () => {
    if (!host || !sessionIndex) throw new Error('host not opened')
    const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'ws-')))
    const jsonl = path.join(rootDir, 'headerless.jsonl')
    fs.writeFileSync(jsonl, '{not valid json\n', 'utf-8')

    await host.startSession(workspace, { sessionFile: jsonl })
    expect(await sessionIndex.findDurableSessionByJsonl(jsonl)).toBeNull()
  })
})
