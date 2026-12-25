import type { ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readThemeTokensFromRoots } from '../daemon/rpc/themeReader'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { clearPending } from '../server/remote/extensionUiBridge'
import { GateRegistry } from '../server/remote/gates'
import { SseHub } from '../server/remote/sse'
import type { DurableMainHost } from '../server/session/durableMainTypes'

const tempDirs: string[] = []

afterEach(() => {
  clearPending()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function makeFakeSseResponse() {
  const emitter = new EventEmitter()
  const chunks: string[] = []
  const res = Object.assign(emitter, {
    writableLength: 0,
    write(chunk: string) {
      chunks.push(chunk)
      return true
    },
    destroy() {
      emitter.emit('close')
    },
  })
  // SAFETY: fake SSE stream implements only the members `SseHub` uses.
  return { res: res as unknown as ServerResponse, chunks }
}

function asHost(partial: Record<string, unknown>): DurableMainHost {
  // SAFETY: test double provides only the host methods exercised by each test.
  return partial as unknown as DurableMainHost
}

describe('DaemonUiEventController async inFlight guard, thrown-relay retry, and SSE scoping', () => {
  it('blocks concurrent same-id resolves, retries after thrown relay, emits single dismissal, and scopes prompt events', async () => {
    const registry = new GateRegistry()
    const uiEvents = createDaemonUiEventController(registry)
    const hub = new SseHub(registry)
    const dismissed = vi.spyOn(hub, 'broadcastExtensionUiDismissed')
    uiEvents.bindHub(hub)
    hub.start()

    let release: (ok: boolean) => void = () => {}
    let shouldThrow = false
    const asyncResolve = vi.fn(async () => {
      if (shouldThrow) throw new Error('signal write failed')
      return new Promise<boolean>((resolve) => {
        release = resolve
      })
    })
    const host = asHost({
      resolveExtensionUi: () => false,
      resolveExtensionUiAsync: asyncResolve,
    })
    uiEvents.handleRuntimeMessage(
      {
        type: 'extension_ui_request',
        request: { id: 'gate:9', method: 'confirm', title: 'Run?', message: 'Proceed?' },
      },
      () => host
    )

    // Concurrent same-id call while first is in flight returns 409 already_resolved.
    const first = uiEvents.resolveWebExtensionUi(
      { id: 'gate:9', confirmed: true },
      { controlEnabled: true, resolveHost: () => host }
    )
    const concurrent = await uiEvents.resolveWebExtensionUi(
      { id: 'gate:9', confirmed: true },
      { controlEnabled: true, resolveHost: () => host }
    )
    expect(concurrent.status).toBe(409)
    expect(concurrent.body).toEqual({ error: 'already_resolved' })
    release(false)
    expect((await first).status).toBe(409)
    expect(uiEvents.getPendingRequests().some((r) => r.id === 'gate:9')).toBe(true)

    // Throwing async relay leaves prompt pending for retry.
    shouldThrow = true
    const failed = await uiEvents.resolveWebExtensionUi(
      { id: 'gate:9', confirmed: true },
      { controlEnabled: true, resolveHost: () => host }
    )
    expect(failed.status).toBe(409)
    expect(failed.body).toEqual({ error: 'relay_rejected' })
    expect(uiEvents.getPendingRequests().some((r) => r.id === 'gate:9')).toBe(true)

    // Retry succeeds and broadcasts dismissal exactly once even if ui_prompt_end already fired.
    shouldThrow = false
    asyncResolve.mockImplementationOnce(async () => {
      uiEvents.handleRuntimeMessage(
        {
          type: 'session_event',
          event: { type: 'ui_prompt_end', id: 'gate:9', conversationId: 7 },
        },
        () => host
      )
      return true
    })
    const ok = await uiEvents.resolveWebExtensionUi(
      { id: 'gate:9', confirmed: true },
      { controlEnabled: true, resolveHost: () => host }
    )
    expect(ok.status).toBe(200)
    expect(dismissed.mock.calls.filter((c) => c[0] === 'gate:9')).toHaveLength(1)

    // Prompt events reach only the matching pinned conversation client.
    const globalClient = makeFakeSseResponse()
    const pinned7 = makeFakeSseResponse()
    const pinned8 = makeFakeSseResponse()
    hub.attachMultiplexed(globalClient.res, 1, { conversationId: null })
    hub.attachConversation(pinned7.res, 1, 7)
    hub.attachConversation(pinned8.res, 1, 8)
    uiEvents.handleRuntimeMessage(
      {
        type: 'session_event',
        event: { type: 'ui_prompt_start', id: 'gate:10', conversationId: 7 },
      },
      () => host
    )
    uiEvents.handleRuntimeMessage(
      {
        type: 'session_event',
        event: { type: 'ui_prompt_end', id: 'gate:10', conversationId: 7 },
      },
      () => host
    )
    const p7 = pinned7.chunks.join('')
    const p8 = pinned8.chunks.join('')
    const gl = globalClient.chunks.join('')
    expect(p7).toContain('event: session_event')
    expect(p7).toContain('"conversationId":7')
    expect(p7).toContain('ui_prompt_start')
    expect(p7).toContain('ui_prompt_end')
    expect(p8).not.toContain('ui_prompt_start')
    expect(p8).not.toContain('ui_prompt_end')
    expect(gl).not.toContain('ui_prompt_start')
    expect(gl).not.toContain('ui_prompt_end')

    hub.stop()
    uiEvents.clear()
  })
})

describe('themeReader Zod section parsing', () => {
  it('parses valid vars when colors is null and rejects corrupt JSON', () => {
    const agentDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'openpi-theme-')))
    tempDirs.push(agentDir)
    const themesDir = path.join(agentDir, 'themes')
    mkdirSync(themesDir)
    const partialPath = path.join(themesDir, 'partial.json')
    const corruptPath = path.join(themesDir, 'corrupt.json')
    writeFileSync(partialPath, JSON.stringify({ vars: { accent: '#00ff00' }, colors: null }))
    writeFileSync(corruptPath, '{not valid json')

    expect(readThemeTokensFromRoots(partialPath, agentDir)).toEqual({
      vars: { accent: '#00ff00' },
      colors: {},
    })
    expect(readThemeTokensFromRoots(corruptPath, agentDir)).toBeNull()
  })
})
