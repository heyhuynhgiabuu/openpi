import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'
import type { DaemonClient } from '../src/lib/daemon/daemonClient'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import type { SseFrame } from '../src/lib/daemon/sseStream'
import { createWebOpenPiAdapter } from '../src/lib/daemon/webOpenPiAdapter'
import { localFileUrl } from '../src/lib/localFileUrl'

afterEach(() => {
  resetRuntimeCapabilities()
  flush()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function makeClient() {
  let onGlobal: ((frame: SseFrame) => void) | null = null
  const openFileSession = vi.fn(async () => 1800)
  const closeFileSession = vi.fn(async () => undefined)
  const rpc = vi.fn(
    async (
      method: string,
      params?: Record<string, unknown>,
      schema?: { parse: (v: unknown) => unknown }
    ) => {
      let result: unknown = null
      switch (method) {
        case 'sessions.list':
          result = [
            {
              path: 'durable://1',
              id: 'durable-1',
              cwd: '/repo/one',
              workspacePath: '/repo/one',
              workspaceName: 'one',
              title: 'One',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
              messageCount: 1,
              firstMessage: 'hi',
              parentSessionPath: null,
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              cost: 0,
              entryCount: 1,
              branchCount: 1,
              lastModel: '',
              active: true,
            },
          ]
          break
        case 'sessions.openMeta':
          result = {
            runtime: 'durable',
            cwd: params?.conversationId === 2 ? '/repo/two' : '/repo/one',
            rootCwd: params?.conversationId === 2 ? '/repo/two' : '/repo/one',
            model: null,
            thinkingLevel: 'off',
            sessionFile: `durable://${String(params?.conversationId ?? 1)}`,
            sessionId: `durable-${String(params?.conversationId ?? 1)}`,
            sessionName: 'One',
          }
          break
        case 'files.read':
          result = { content: 'hello', size: 5, truncated: false }
          break
        case 'files.checkProtection':
          result = { protected: true, level: 'hard', rule: '.env', reason: 'secret' }
          break
        case 'files.write':
          result = { ok: true }
          break
        case 'git.status':
          result = {
            branch: 'main',
            upstream: null,
            ahead: 0,
            behind: 0,
            isDetached: false,
            hasConflicts: false,
            operation: 'none',
            stashCount: 0,
            totalAdded: 1,
            totalRemoved: 0,
            files: [{ path: 'a.ts', status: 'M', staged: false, added: 1, removed: 0 }],
          }
          break
        case 'agentReview.list':
          result = { changes: [] }
          break
        default:
          result = null
      }
      return schema ? schema.parse(result) : result
    }
  )

  const client: DaemonClient = {
    baseUrl: 'http://127.0.0.1:8788',
    pair: vi.fn(async () => ({ deviceToken: 'tok', deviceName: 'Web' })),
    health: vi.fn(async () => ({ ok: true })),
    capabilities: vi.fn(async () => ({ controlEnabled: true, hasActiveSession: false })),
    rpc: rpc as DaemonClient['rpc'],
    openEventsStream: vi.fn(({ onFrame }) => {
      onGlobal = onFrame
      return vi.fn()
    }),
    openGlobalEvents: vi.fn(({ onFrame }) => {
      onGlobal = onFrame
      return vi.fn()
    }),
    openConversationEvents: vi.fn(() => vi.fn()),
    openFileSession,
    closeFileSession,
    ...STUB_DAEMON_TICKET_METHODS,
  }
  return {
    client,
    rpc,
    openFileSession,
    closeFileSession,
    emitGlobal: (frame: SseFrame) => onGlobal?.(frame),
  }
}

describe('WebOpenPiAdapter files, git, review, SSE filtering, and localFileUrl', () => {
  it('mints and refreshes file session cookie, rewrites localFileUrl, and filters SSE by cwd/session', async () => {
    vi.useFakeTimers()
    const { client, rpc, openFileSession, emitGlobal } = makeClient()
    const adapter = createWebOpenPiAdapter({
      client,
      requestWorkspacePick: async () => ({ cancelled: true }),
    })

    await adapter.bootstrap()
    flush()
    expect(openFileSession).toHaveBeenCalledTimes(1)
    expect(localFileUrl('assets/a.png')).toBe(
      `/api/files/?cwd=${encodeURIComponent('/repo/one')}&path=${encodeURIComponent('assets/a.png')}`
    )
    expect(localFileUrl('/repo/two/pic.png', '/repo/two')).toBe(
      `/api/files/?cwd=${encodeURIComponent('/repo/two')}&path=${encodeURIComponent('/repo/two/pic.png')}`
    )

    // 15-minute refresh interval.
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(openFileSession).toHaveBeenCalledTimes(2)

    expect(await adapter.api.readFile('README.md')).toEqual({
      content: 'hello',
      size: 5,
      truncated: false,
    })
    expect(await adapter.api.checkPathProtection('.env')).toEqual({
      protected: true,
      level: 'hard',
      rule: '.env',
      reason: 'secret',
    })
    await adapter.api.writeFile('a.txt', 'data')
    expect(rpc).toHaveBeenCalledWith('files.write', {
      cwd: '/repo/one',
      path: 'a.txt',
      content: 'data',
    })

    const status = await adapter.api.git.getStatus()
    expect(status?.branch).toBe('main')

    const onTree = vi.fn()
    const onGit = vi.fn()
    const onReview = vi.fn()
    adapter.api.git.onFileTreeChanged(onTree)
    adapter.api.git.onStatusChanged(onGit)
    adapter.api.agentReview.onChanged(onReview)

    emitGlobal({ event: 'file_tree_changed', data: { cwd: '/repo/other' } })
    emitGlobal({ event: 'file_tree_changed', data: { cwd: '/repo/one' } })
    expect(onTree).toHaveBeenCalledTimes(1)

    emitGlobal({
      event: 'git_status_changed',
      data: {
        cwd: '/repo/other',
        status: {
          branch: 'other',
          upstream: null,
          ahead: 0,
          behind: 0,
          isDetached: false,
          hasConflicts: false,
          operation: 'none',
          stashCount: 0,
          totalAdded: 0,
          totalRemoved: 0,
          files: [],
        },
      },
    })
    emitGlobal({
      event: 'git_status_changed',
      data: {
        cwd: '/repo/one',
        status: {
          branch: 'main',
          upstream: null,
          ahead: 1,
          behind: 0,
          isDetached: false,
          hasConflicts: false,
          operation: 'none',
          stashCount: 0,
          totalAdded: 0,
          totalRemoved: 0,
          files: [],
        },
      },
    })
    expect(onGit).toHaveBeenCalledTimes(1)
    expect(onGit).toHaveBeenCalledWith(expect.objectContaining({ ahead: 1 }))

    // Agent review events filtered strictly by both cwd and sessionKey.
    emitGlobal({
      event: 'agent_review_changed',
      data: { cwd: '/repo/one', sessionKey: 'durable://999', summary: { changes: [] } },
    })
    emitGlobal({
      event: 'agent_review_changed',
      data: { cwd: '/repo/other', sessionKey: 'durable://1', summary: { changes: [] } },
    })
    emitGlobal({
      event: 'agent_review_changed',
      data: { cwd: '/repo/one', sessionKey: 'durable://1', summary: { changes: [] } },
    })
    expect(onReview).toHaveBeenCalledTimes(1)

    adapter.dispose()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(openFileSession).toHaveBeenCalledTimes(2)
  })

  it('refreshes git.status periodically, syncs SSE dedup cache, and stops on dispose', async () => {
    vi.useFakeTimers()
    const { client, rpc, emitGlobal } = makeClient()
    const adapter = createWebOpenPiAdapter({
      client,
      requestWorkspacePick: async () => ({ cancelled: true }),
    })
    await adapter.bootstrap()
    flush()
    const onGit = vi.fn()
    adapter.api.git.onStatusChanged(onGit)
    adapter.api.notifyGitPanelMounted()
    await Promise.resolve()
    await Promise.resolve()
    expect(onGit).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onGit).toHaveBeenCalledTimes(1) // unchanged status deduplicated
    // SSE updates status to ahead=2; subsequent poll returning ahead=0 (revert) MUST emit.
    emitGlobal({
      event: 'git_status_changed',
      data: {
        cwd: '/repo/one',
        status: {
          branch: 'main',
          upstream: null,
          ahead: 2,
          behind: 0,
          isDetached: false,
          hasConflicts: false,
          operation: 'none',
          stashCount: 0,
          totalAdded: 1,
          totalRemoved: 0,
          files: [],
        },
      },
    })
    expect(onGit).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onGit).toHaveBeenCalledTimes(3)
    const callsBeforeDispose = rpc.mock.calls.filter((c) => c[0] === 'git.status').length
    adapter.dispose()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(rpc.mock.calls.filter((c) => c[0] === 'git.status').length).toBe(callsBeforeDispose)
  })

  it('keeps localfile: scheme in desktop mode and returns empty string in web mode with no cwd', () => {
    expect(localFileUrl('assets/logo.png')).toBe('localfile:///?path=assets%2Flogo.png')
    setRuntimeCapabilities({ isWebMode: true })
    flush()
    expect(localFileUrl('assets/logo.png')).toBe('')
  })
})
